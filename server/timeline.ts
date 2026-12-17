import type { PaseoAgentTimelineHandle } from "@getpaseo/client";
import type { Message } from "../shared/contracts";
import type { Mark } from "./store";
import type { LocalClient } from "./daemon";
type Entry = Awaited<
  ReturnType<PaseoAgentTimelineHandle["refetch"]>
>["entries"][number];
export type Row = ReturnType<typeof compact>;

export function compact(e: Entry) {
  const i = e.item;
  const interrupted =
    (i.type === "tool_call" && i.status === "canceled") ||
    ((i.type === "error" || i.type === "notification") &&
      /\b(cancelled|canceled|interrupt(?:ed)?|abort(?:ed)?|stopped by (the )?user)\b|已取消|被中断|已终止|用户停止/i.test(
        i.message,
      ));
  const user =
    i.type === "user_message"
      ? {
          itemId: i.clientMessageId || i.messageId || "seq:" + e.seqStart,
          messageId: i.messageId || null,
          text: i.text,
          hasImages: !!i.images?.length,
          seq: e.seqStart,
          turnId: e.turnId ?? null,
        }
      : null;
  return {
    user,
    start: e.seqStart,
    end: e.seqEnd,
    turnId: e.turnId ?? null,
    interrupted,
    reply: i.type === "assistant_message" && !!i.text.trim(),
    type: i.type,
  };
}

export async function canceledTurn(
  timeline: PaseoAgentTimelineHandle,
  agentId: string,
  turnId: string | null,
): Promise<Mark | undefined> {
  const tail = await timeline.refetch(
    turnId
      ? { direction: "tail", limit: 1, wholeTurns: true }
      : { direction: "tail", limit: 128, wholeTurns: true },
  );
  let rows = tail.entries.map(compact);
  const lookup = () => {
    if (!turnId) return rows.findLast((r) => r.user)?.user;
    let inTurn = false;
    for (let n = rows.length - 1; n >= 0; n--) {
      const row = rows[n];
      // An imported prompt may lack a turn id while its events have one.
      if (row.turnId) inTurn = row.turnId === turnId;
      if (row.user && inTurn) return row.user;
    }
  };
  let user = lookup();
  if (!user && turnId) {
    rows = (
      await timeline.refetch({
        direction: "tail",
        limit: 160,
        wholeTurns: true,
      })
    ).entries.map(compact);
    user = lookup();
  }
  if (!user) return;
  const { hasImages, ...data } = user;
  return {
    ...data,
    turnId: turnId ?? data.turnId,
    agentId,
    canceledAt: new Date().toISOString(),
  };
}

export function identify(rows: Row[], marks: Mark[], idle: boolean) {
  const messages: Message[] = [];
  let current: Message | undefined;
  let replied = false;
  for (const row of rows) {
    if (row.user) {
      const u = row.user;
      current = {
        ...u,
        canceled: marks.some(
          (m) =>
            m.itemId === u.itemId &&
            m.text === u.text &&
            (m.messageId ? m.messageId === u.messageId : m.seq === u.seq) &&
            (!m.turnId || !u.turnId || m.turnId === u.turnId),
        ),
      };
      messages.push(current);
      replied = false;
    } else if (
      current &&
      (!row.turnId || !current.turnId || row.turnId === current.turnId)
    ) {
      if (row.interrupted) current.canceled = true;
      if (row.reply) replied = true;
    }
  }
  if (current && idle && !replied) current.canceled = true;
  return messages;
}

// Projected cursors are inclusive in fork_context. A folded tool may end AFTER
// the selected user row, so array index - 1 is not necessarily a safe boundary.
export function boundary(rows: Row[], seq: number) {
  let end: number | undefined;
  for (const row of rows)
    if (row.end < seq && (end === undefined || row.end > end)) end = row.end;
  return end;
}

export async function history(
  client: LocalClient,
  agentId: string,
  ids?: string[],
  needPrevious = false,
) {
  const targets = new Set(ids);
  let page = await client.fetchAgentTimeline(agentId, {
    direction: "tail",
    projection: "projected",
    limit: 120,
    wholeTurns: true,
  });
  const epoch = page.epoch,
    tail = page.endCursor?.seq ?? 0;
  const rows: Row[] = [];
  let matched = false,
    previous = false;
  for (;;) {
    if (page.error || page.staleCursor || page.epoch !== epoch)
      throw new Error("Timeline changed; reopen the message.");
    const chunk = page.entries.map(compact);
    for (let i = chunk.length - 1; i >= 0; i--) {
      const row = chunk[i];
      if (!row.user) continue;
      if (matched) previous = true;
      if (
        !ids?.length ||
        targets.has(row.user.itemId) ||
        targets.has(row.user.messageId ?? "")
      ) {
        matched = true;
        targets.delete(row.user.itemId);
        targets.delete(row.user.messageId ?? "");
      }
    }
    rows.unshift(...chunk);
    if (
      !page.hasOlder ||
      !page.startCursor ||
      (matched && !targets.size && (!needPrevious || previous))
    )
      break;
    const cursor = page.startCursor;
    page = await client.fetchAgentTimeline(agentId, {
      direction: "before",
      cursor,
      limit: 240,
      projection: "projected",
      wholeTurns: true,
    });
    if (page.startCursor && page.startCursor.seq >= cursor.seq)
      throw new Error("Cannot read earlier timeline.");
  }
  return { epoch, tail, rows };
}
