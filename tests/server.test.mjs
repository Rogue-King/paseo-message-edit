import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CanceledStore } from "../server/store";
import {
  identify,
  compact,
  canceledTurn,
  boundary,
  history,
} from "../server/timeline";
import { Editor, contextKey } from "../server/actions";
import { settings } from "../shared/contracts";
import { register } from "../index.server";

const entry = (seq, type, data = {}, turnId = "t" + Math.ceil(seq / 2)) => ({
  seqStart: seq,
  seqEnd: seq,
  item: { type, ...data },
  turnId,
});
const user = (n) =>
  entry(n, "user_message", {
    text: "same text",
    clientMessageId: "c" + n,
    messageId: "m" + n,
  });
const answer = (n) => entry(n, "assistant_message", { text: "answer" });
const historyRows = [user(1), answer(2), user(3), answer(4)];
const mark = {
  agentId: "a",
  itemId: "c3",
  seq: 3,
  messageId: "m3",
  text: "same text",
  turnId: "t2",
  canceledAt: "2026-12-13",
};
const paths = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "paseo-test-"));
  paths.push(dir);
  return join(dir, "canceled-turns.json");
}
afterEach(() => {
  for (const dir of paths.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
describe("cancellation records", () => {
  it("matches turnId exactly and searches backwards when the tail moved to a new turn", async () => {
    const refetch = vi
      .fn()
      .mockResolvedValueOnce({ entries: [user(3)] })
      .mockResolvedValue({ entries: historyRows });
    expect(await canceledTurn({ refetch }, "a", "t1")).toMatchObject({
      itemId: "c1",
      seq: 1,
      messageId: "m1",
    });
    expect(refetch).toHaveBeenCalledWith({
      direction: "tail",
      limit: 1,
      wholeTurns: true,
    });
    expect(await canceledTurn({ refetch }, "a", "t3")).toBeUndefined();
    expect(await canceledTurn({ refetch }, "a", null)).toMatchObject({
      itemId: "c3",
    });
  });
  it("atomic write, dedupe, UTF-8 byte limit, per-session cleanup and re-read", () => {
    const file = temp(),
      store = new CanceledStore(file, 360);
    for (let n = 0; n < 12; n++) store.add({ ...mark, itemId: "m" + n });
    store.add(mark);
    store.add(mark);
    const buf = readFileSync(file);
    expect(buf.length).toBeLessThanOrEqual(360);
    expect(buf[0]).toBe(91);
    expect(readdirSync(paths.at(-1))).toEqual(["canceled-turns.json"]);
    expect(
      new CanceledStore(file).forAgent("a").filter((m) => m.itemId === "c3"),
    ).toEqual([mark]);
    store.retire("a", 3);
    expect(new CanceledStore(file).forAgent("a")).toHaveLength(0);
  });
  it("distinguishes same text, cancelled tool, termination error, idle without reply and running", () => {
    const read = (rows, idle = true, marks = []) =>
      identify(rows.map(compact), marks, idle).map((m) => m.canceled);
    expect(read(historyRows, true, [mark])).toEqual([false, true]);
    expect(read([...historyRows.slice(0, 2), user(3)], false)).toEqual([
      false,
      false,
    ]);
    expect(read([...historyRows.slice(0, 2), user(3)])).toEqual([false, true]);
    for (const evidence of [
      entry(2, "error", { message: "Turn interrupted" }),
      entry(2, "tool_call", { status: "canceled" }),
    ])
      expect(read([user(1), answer(2), evidence, user(3), answer(4)])).toEqual([
        true,
        false,
      ]);
  });
  it("searches backwards by projection page; earlier questions are not treated as first", async () => {
    const fetchAgentTimeline = vi
      .fn()
      .mockResolvedValueOnce({
        entries: historyRows.slice(2),
        epoch: "e",
        hasOlder: true,
        startCursor: { epoch: "e", seq: 3 },
      })
      .mockResolvedValueOnce({ entries: historyRows.slice(0, 2), epoch: "e" });
    const { rows } = await history({ fetchAgentTimeline }, "a", ["m3"], true);
    expect(fetchAgentTimeline.mock.calls[1][1].direction).toBe("before");
    expect(boundary([...rows, { start: 1, end: 6 }], 3)).toBe(2);
  });
});
function setup(native = true) {
  const agent = {
    id: "a",
    status: "idle",
    cwd: "D:/work",
    workspaceId: "w",
    provider: native ? "codex" : "antigravity",
    model: "model",
    currentModeId: "mode",
    thinkingOptionId: "medium",
    capabilities: {
      supportsRewindConversation: native,
      supportsAppendSystemPrompt: true,
    },
  };
  const client = {
    fetchAgent: vi.fn(async () => ({ agent })),
    getLastServerInfoMessage: () => ({ serverId: "s" }),
    fetchAgentTimeline: vi.fn(async () => ({
      entries: historyRows,
      epoch: "e",
      endCursor: { seq: 4 },
    })),
    rewindAgent: vi.fn(),
    createAgent: vi.fn(async () => ({ id: "b" })),
    buildAgentForkContext: vi.fn(async () => ({
      boundaryCursor: { seq: 2 },
      attachment: { type: "text", text: "prior" },
    })),
  };
  const store = new CanceledStore(temp()),
    notify = vi.fn();
  const editor = new Editor(store, notify),
    send = vi.fn(),
    ref = vi.fn(() => ({ send }));
  const run = (patch = {}, prefs = {}) =>
    editor.execute(client, { agents: { ref } }, settings.schema.parse(prefs), {
      agentId: "a",
      messageId: "m3",
      itemId: "c3",
      seq: 3,
      tail: 4,
      epoch: "e",
      text: "edited",
      action: "resend",
      ...patch,
    });
  return { run, agent, store, client, send, ref, notify };
}
describe("rewind and fork", () => {
  it("Codex rewinds then resends; uses conversation when both is unsupported", async () => {
    const { run, client, send, ref } = setup();
    expect((await run({ mode: "both" })).draft).toBeNull();
    expect(client.rewindAgent).toHaveBeenCalledWith("a", "m3", "conversation");
    expect(client.rewindAgent.mock.invocationCallOrder[0]).toBeLessThan(
      send.mock.invocationCallOrder[0],
    );
    expect(ref).toHaveBeenCalledWith("a");
    expect(send.mock.calls[0][0]).toBe("edited");
  });
  it("with both supported, rewinds the canceled turn per settings and clears the marker without resending", async () => {
    const { run, agent, store, client, send } = setup();
    agent.capabilities.supportsRewindBoth = true;
    store.add(mark);
    const res = await run(
      { action: "restore" },
      { mode: "both", draft: "append" },
    );
    expect(client.rewindAgent).toHaveBeenCalledWith("a", "m3", "both");
    expect(res).toMatchObject({
      draft: mark.text,
      policy: "append",
      agentId: "a",
    });
    expect(send).not.toHaveBeenCalled();
    expect(store.forAgent("a")).toEqual([]);
  });
  it.each(["running", "initializing"])("blocks rewind while %s", async (status) => {
    const { run, agent, client } = setup();
    agent.status = status;
    await expect(run()).rejects.toThrow("running");
    expect(client.rewindAgent).not.toHaveBeenCalled();
  });
  it("prevents duplicate submit, stale timeline, rewind failure; send failure returns a recoverable draft", async () => {
    const { run, client, send } = setup();
    const first = run({ epoch: "old" });
    await expect(run()).rejects.toThrow("being edited");
    await expect(first).rejects.toThrow("Timeline");
    client.rewindAgent.mockRejectedValueOnce(new Error("bad id"));
    await expect(run()).rejects.toThrow("rewind");
    expect(send).not.toHaveBeenCalled();
    send.mockRejectedValueOnce(new Error("offline"));
    expect((await run()).draft).toBe("edited");
  });
  it("AGY uses the previous cursor, same workspace and config; sends only the edited text", async () => {
    const { run, client, send, ref } = setup(false);
    expect((await run()).agentId).toBe("b");
    expect(client.buildAgentForkContext).toHaveBeenCalledWith("a", {
      boundaryCursor: { epoch: "e", seq: 2 },
    });
    expect(client.createAgent).toHaveBeenCalledWith({
      workspaceId: "w",
      config: {
        provider: "antigravity",
        cwd: "D:/work",
        model: "model",
        modeId: "mode",
        thinkingOptionId: "medium",
      },
      metadata: { [contextKey]: "prior" },
    });
    expect(ref).toHaveBeenCalledWith("b");
    expect(send.mock.calls[0][0]).toBe("edited");
    expect(client.rewindAgent).not.toHaveBeenCalled();
  });
  it.each(["restore", "resend"])(
    "AGY first message %s creates an empty session",
    async (action) => {
      const { run, client, send } = setup(false);
      const res = await run({ itemId: "c1", seq: 1, messageId: "m1", action });
      expect(client.buildAgentForkContext).not.toHaveBeenCalled();
      expect(client.createAgent.mock.calls[0][0].metadata).toBeUndefined();
      expect(res.agentId).toBe("b");
      expect(send).toHaveBeenCalledTimes(action === "restore" ? 0 : 1);
    },
  );
  it("AGY restore forks only; composer_only writes back only", async () => {
    const { run, client, send } = setup(false);
    expect(await run({ action: "restore" })).toMatchObject({
      draft: mark.text,
      agentId: "b",
    });
    expect(await run({}, { fallback: "composer_only" })).toMatchObject({
      draft: "edited",
      agentId: "a",
    });
    expect(client.createAgent).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });
  it("does not create or send when fork context read fails", async () => {
    const { run, client, send } = setup(false);
    client.buildAgentForkContext.mockResolvedValueOnce({ error: "changed" });
    await expect(run()).rejects.toThrow("context");
    expect(client.createAgent).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it("opening a conversation keeps the existing system prompt; subscription pushes and cleans up", async () => {
    const hooks = {},
      handlers = {},
      push = vi.fn();
    const file = temp();
    const dispose = register(
      {
        registerSettings: () => ({ subscribe: () => () => {} }),
        handle: ({ name }, fn) => (handlers[name] = fn),
        addHook: (name, fn) => {
          hooks[name] = fn;
          return () => delete hooks[name];
        },
      },
      new CanceledStore(file),
    );
    const request = {
      metadata: { [contextKey]: "prior" },
      capabilities: { appendSystemPrompt: true },
      appendSystemPrompt: ["existing"],
    };
    const result = await hooks["agent.open.before"]({ request });
    expect(result.appendSystemPrompt[0]).toBe("existing");
    expect(result.appendSystemPrompt[1]).toContain("prior");
    const stop = handlers.changes({}, { push: async (e) => push(e) });
    const refetch = vi.fn(async () => ({ entries: historyRows }));
    await hooks["agent.turn.after"](
      { agent: { id: "a" }, turnId: "t2", outcome: { kind: "canceled" } },
      { paseo: { agents: { ref: () => ({ timeline: { refetch } }) } } },
    );
    expect(new CanceledStore(file).forAgent("a")[0]).toMatchObject({
      itemId: "c3",
      seq: 3,
      turnId: "t2",
      text: "same text",
    });
    expect(push).toHaveBeenCalledWith({ agentId: "a" });
    stop();
    await dispose();
    expect(hooks).toEqual({});
  });
});
