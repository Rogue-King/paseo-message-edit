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
  if (!result) throw new Error("找不到此 Agent，请重新打开会话。");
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
  if (!agent.workspaceId) throw new Error("找不到原工作区，无法分叉。");
  const inherited = agent.metadata?.[contextKey];
  let context = typeof inherited === "string" ? inherited : "";
  if (rows.some((row) => row.user && row.start < seq)) {
    const end = boundary(rows, seq);
    if (end === undefined) throw new Error("无法确定消息之前的分叉位置。");
    const result = await client.buildAgentForkContext(agent.id, {
      boundaryCursor: { epoch, seq: end },
    });
    if (
      result.error ||
      result.attachment?.type !== "text" ||
      !result.attachment.text ||
      result.boundaryCursor?.seq !== end
    )
      throw new Error("获取分叉上下文失败，未创建新对话。");
    context = [context, result.attachment.text].filter(Boolean).join("\n\n");
  }
  if (context && !agent.capabilities?.supportsAppendSystemPrompt)
    throw new Error("此提供方不支持注入历史，请在设置中选择仅回写。");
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
  async execute(
    client: LocalClient,
    paseo: PaseoApi,
    preferences: Preferences,
    input: Input,
  ): Promise<RpcOutput<typeof applyEdit>> {
    const { agentId, action, mode } = input;
    if (this.locks.has(agentId)) throw new Error("此会话正在编辑，请稍候。");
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
        throw new Error("时间线已变化，请重新打开消息以免误撤回。");
      const text = action === "restore" ? target.text : input.text;
      if (!text?.trim()) throw new Error("消息不能为空。");
      if (action === "resend" && target.canceled)
        throw new Error("此轮已终止，请使用撤回并编辑。");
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
          throw new Error("无法唯一定位此消息，不能安全回退。");
        const scope =
          state.both &&
          (!state.conversation || (mode ?? preferences.mode) === "both")
            ? "both"
            : "conversation";
        if (busy(await snapshot(client, agentId))) throw new Error(busyHint);
        try {
          await client.rewindAgent(agentId, target.messageId, scope);
        } catch {
          throw new Error("无法回退此消息，请检查提供方支持和当前会话状态。");
        }
        try {
          this.store.retire(agentId, target.seq);
        } catch {
          warning = "已回退，但未能更新本地终止记录。";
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
            "已回退或分叉，但无法确认发送结果。已恢复草稿，请检查对话后再发送。";
        }
      }
      return { ...result, agentId: id, draft: text, warning };
    } finally {
      this.locks.delete(agentId);
      this.notify(agentId);
    }
  }
}
