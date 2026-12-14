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
    text: "同一段文字",
    clientMessageId: "c" + n,
    messageId: "m" + n,
  });
const answer = (n) => entry(n, "assistant_message", { text: "答复" });
const historyRows = [user(1), answer(2), user(3), answer(4)];
const mark = {
  agentId: "a",
  itemId: "c3",
  seq: 3,
  messageId: "m3",
  text: "同一段文字",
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
describe("终止记录", () => {
  it("精确匹配 turnId，尾部已进入新轮次时往前找", async () => {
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
  it("原子落盘、去重、限制 UTF-8 字节、按会话清理并重新读取", () => {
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
  it("区分相同文字、取消工具、终止错误、空闲无回复和运行中", () => {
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
  it("按投影页向前查找，更早的提问不会被当作首条", async () => {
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
describe("回退与分叉", () => {
  it("Codex 先回退再重发，不支持 both 时用 conversation", async () => {
    const { run, client, send, ref } = setup();
    expect((await run({ mode: "both" })).draft).toBeNull();
    expect(client.rewindAgent).toHaveBeenCalledWith("a", "m3", "conversation");
    expect(client.rewindAgent.mock.invocationCallOrder[0]).toBeLessThan(
      send.mock.invocationCallOrder[0],
    );
    expect(ref).toHaveBeenCalledWith("a");
    expect(send.mock.calls[0][0]).toBe("edited");
  });
  it("支持 both 时按设置撤回取消轮次并清理标记，不重发", async () => {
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
  it.each(["running", "initializing"])("阻止 %s 的回退", async (status) => {
    const { run, agent, client } = setup();
    agent.status = status;
    await expect(run()).rejects.toThrow("正在运行");
    expect(client.rewindAgent).not.toHaveBeenCalled();
  });
  it("防重复提交、陈旧时间线、回退失败，发送失败返回可恢复草稿", async () => {
    const { run, client, send } = setup();
    const first = run({ epoch: "old" });
    await expect(run()).rejects.toThrow("正在编辑");
    await expect(first).rejects.toThrow("时间线");
    client.rewindAgent.mockRejectedValueOnce(new Error("bad id"));
    await expect(run()).rejects.toThrow("无法回退");
    expect(send).not.toHaveBeenCalled();
    send.mockRejectedValueOnce(new Error("offline"));
    expect((await run()).draft).toBe("edited");
  });
  it("AGY 使用前一条游标、同工作区及同配置，发送内容只含编辑文本", async () => {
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
    "AGY 首条消息 %s 创建空会话",
    async (action) => {
      const { run, client, send } = setup(false);
      const res = await run({ itemId: "c1", seq: 1, messageId: "m1", action });
      expect(client.buildAgentForkContext).not.toHaveBeenCalled();
      expect(client.createAgent.mock.calls[0][0].metadata).toBeUndefined();
      expect(res.agentId).toBe("b");
      expect(send).toHaveBeenCalledTimes(action === "restore" ? 0 : 1);
    },
  );
  it("AGY 撤回仅分叉，composer_only 仅回写", async () => {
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
  it("分叉上下文读取失败时不创建或发送", async () => {
    const { run, client, send } = setup(false);
    client.buildAgentForkContext.mockResolvedValueOnce({ error: "changed" });
    await expect(run()).rejects.toThrow("上下文");
    expect(client.createAgent).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
  it("打开会话保留已有系统提示，订阅推送并清理", async () => {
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
      text: "同一段文字",
    });
    expect(push).toHaveBeenCalledWith({ agentId: "a" });
    stop();
    await dispose();
    expect(hooks).toEqual({});
  });
});
