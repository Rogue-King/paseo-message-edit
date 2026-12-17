import type { PaseoApi, PaseoAgent } from "@getpaseo/client";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import {
  applyEdit,
  busyHint,
  type EditState,
  type Preferences,
} from "../shared/contracts";
import type { LocalClient } from "./daemon";
import { boundary, history, identify, type Row } from "./timeline";
import type { CanceledStore } from "./store";

export const contextKey = "message-edit/forkContext";
const busy = (a: PaseoAgent) =>
  a.status === "running" || a.status === "initializing" || !!a.activeTurn;
export async function snapshot(client: LocalClient, agentId: string) {
  const result = await client.fetchAgent(agentId);
  if (!result) throw new Error("Agent not found; reopen the conversation.");
  return result.agent;
}
export async function readState(
  client: LocalClient,
  store: CanceledStore,
  preferences: Preferences,
  agentId: string,
  ids?: string[],
  needPrevious = false,
) {
  const [agent, { rows, epoch, tail }] = await Promise.all([
    snapshot(client, agentId),
    history(client, agentId, ids, needPrevious),
  ]);
  const caps = agent.capabilities;
  const both = !!caps?.supportsRewindBoth,
    conversation = !!caps?.supportsRewindConversation;
  const messages = identify(
    rows,
    store.forAgent(agentId),
    agent.status === "idle" && !busy(agent),
  );
  const state: EditState = {
    agentId,
    serverId: client.getLastServerInfoMessage()?.serverId ?? "",
    provider: agent.provider,
    busy: busy(agent),
    native: both || conversation,
    both,
    conversation,
    epoch,
    tail,
    preferences,
    messages,
  };
  return { state, rows, agent };
}

async function fork(
  client: LocalClient,
  agent: PaseoAgent,
  rows: Row[],
  epoch: string,
  seq: number,
) {
  if (!agent.workspaceId) throw new Error("Original workspace not found; cannot fork.");
  const inherited = agent.metadata?.[contextKey];
  let context = typeof inherited === "string" ? inherited : "";
  if (rows.some((row) => row.user && row.start < seq)) {
    const end = boundary(rows, seq);
    if (end === undefined) throw new Error("Cannot determine the fork point before the message.");
    const result = await client.buildAgentForkContext(agent.id, {
      boundaryCursor: { epoch, seq: end },
    });
    if (
      result.error ||
      result.attachment?.type !== "text" ||
      !result.attachment.text ||
      result.boundaryCursor?.seq !== end
    )
      throw new Error("Fork context failed; no new conversation was created.");
    context = [context, result.attachment.text].filter(Boolean).join("\n\n");
  }
  if (context && !agent.capabilities?.supportsAppendSystemPrompt)
    throw new Error("This provider cannot inject history; choose write-back in settings.");
  const created = await client.createAgent({
    workspaceId: agent.workspaceId,
    config: {
      provider: agent.provider,
      cwd: agent.cwd,
      model: agent.model ?? agent.runtimeInfo?.model ?? undefined,
      modeId: agent.currentModeId ?? undefined,
      thinkingOptionId: agent.thinkingOptionId ?? undefined,
      providerOptions: agent.options ?? undefined,
    },
    ...(context ? { metadata: { [contextKey]: context } } : {}),
  });
  return created.id;
}
type Input = RpcInput<typeof applyEdit>;
export class Editor {
  private locks = new Set<string>();
  constructor(
    private store: CanceledStore,
    private notify: (id: string) => void,
  ) {}
  async rewind(
    client: LocalClient,
    preferences: Preferences,
    agentId: string,
    messageId: string,
  ) {
    if (this.locks.has(agentId))
      throw new Error("This conversation is being edited; wait.");
    this.locks.add(agentId);
    try {
      const { state } = await readState(
        client,
        this.store,
        preferences,
        agentId,
        [messageId],
      );
      if (state.busy) throw new Error(busyHint);
      const target = state.messages.find((m) => m.messageId === messageId);
      if (!target)
        throw new Error("Cannot locate this message; refresh the conversation.");
      if (!state.native)
        throw new Error("This provider cannot rewind this message.");
      const scope =
        state.both && (!state.conversation || preferences.mode === "both")
          ? "both"
          : "conversation";
      await client.rewindAgent(agentId, messageId, scope);
      try {
        this.store.retire(agentId, target.seq);
      } catch {}
    } finally {
      this.locks.delete(agentId);
    }
  }
  async execute(
    client: LocalClient,
    paseo: PaseoApi,
    preferences: Preferences,
    input: Input,
  ): Promise<RpcOutput<typeof applyEdit>> {
    const { agentId, action, mode } = input;
    if (this.locks.has(agentId)) throw new Error("This conversation is being edited; wait.");
    this.locks.add(agentId);
    try {
      const { state, agent, rows } = await readState(
        client,
        this.store,
        preferences,
        agentId,
        [input.itemId],
        true,
      );
      if (state.busy) throw new Error(busyHint);
      const target = state.messages.find(
        (m) =>
          m.seq === input.seq &&
          m.itemId === input.itemId &&
          m.messageId === input.messageId,
      );
      if (!target || state.epoch !== input.epoch || state.tail !== input.tail)
        throw new Error("Timeline changed; reopen the message to avoid a wrong rewind.");
      const text = action === "restore" ? target.text : input.text;
      if (!text?.trim()) throw new Error("Message cannot be empty.");
      if (action === "resend" && target.canceled)
        throw new Error("This turn was canceled; use restore and edit.");
      let id = agentId;
      let warning: string | undefined;
      const result = {
        workspaceId: agent.workspaceId ?? null,
        policy: preferences.draft,
      };
      if (state.native) {
        if (
          !target.messageId ||
          state.messages.filter((m) => m.messageId === target.messageId)
            .length !== 1
        )
          throw new Error("Cannot locate this message uniquely; cannot rewind safely.");
        const scope =
          state.both &&
          (!state.conversation || (mode ?? preferences.mode) === "both")
            ? "both"
            : "conversation";
        if (busy(await snapshot(client, agentId))) throw new Error(busyHint);
        try {
          await client.rewindAgent(agentId, target.messageId, scope);
        } catch {
          throw new Error("Cannot rewind this message; check provider support and conversation state.");
        }
        try {
          this.store.retire(agentId, target.seq);
        } catch {
          warning = "Rewound, but the local cancellation record was not updated.";
        }
      } else if (preferences.fallback === "composer_only") {
        return { ...result, agentId, draft: text };
      } else {
        id = await fork(client, agent, rows, state.epoch, target.seq);
      }
      if (action === "resend") {
        try {
          await paseo.agents
            .ref(id)
            .send(text, { activeTurnBehavior: "queue" });
          return { ...result, agentId: id, draft: null, warning };
        } catch {
          warning =
            "Rewound or forked, but the send result is unconfirmed. Draft restored; review the conversation before sending.";
        }
      }
      return { ...result, agentId: id, draft: text, warning };
    } finally {
      this.locks.delete(agentId);
      this.notify(agentId);
    }
  }
}
