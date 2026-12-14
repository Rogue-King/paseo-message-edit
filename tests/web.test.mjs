// @vitest-environment jsdom
import { it, expect, vi, afterEach } from "vitest";
import { Platform } from "react-native";
import { installWeb } from "../client/web";
import { actions } from "../client/actions";
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

function mount(n) {
  const wrapper = document.createElement("div");
  wrapper.innerHTML =
    '<div data-testid="user-message"><div><div style="background-color: rgb(38,38,38)"><div data-message-text="true">重复</div></div><div data-testid="user-message-trailing-row"><span data-testid="user-message-timestamp">12:00</span><button>Rewind</button><button>Copy</button></div></div></div>';
  const root = wrapper.firstChild;
  root.__reactFiber$test = {
    return: {
      memoizedProps: {
        agentId: "a",
        serverId: "s",
        messageId: "m" + n,
        itemId: "c" + n,
        message: "重复",
      },
    },
  };
  document.body.append(wrapper);
  return wrapper;
}
let dispose;
async function setup(
  patch = {},
  result = { agentId: "a", draft: "重复", policy: "replace" },
) {
  vi.useFakeTimers();
  const state = {
    agentId: "a",
    serverId: "s",
    epoch: "e",
    tail: 2,
    busy: false,
    native: true,
    both: true,
    conversation: true,
    preferences: { mode: "conversation", fallback: "fork" },
    messages: [1, 2].map((n) => ({
      itemId: "c" + n,
      messageId: "m" + n,
      seq: n,
      text: "重复",
      canceled: n === 2,
    })),
    ...patch,
  };
  const one = mount(1),
    two = mount(2),
    setPrompt = vi.fn(),
    focus = vi.fn(),
    stop = vi.fn(),
    sub = vi.fn();
  sub.ready = Promise.resolve();
  let push;
  const rpc = vi.fn(async ({ name }) =>
    name === "get-agent-edit-state" ? state : result,
  );
  const composers = vi.fn(() => [{ prompt: "草稿", setPrompt, focus }]);
  const client = {
    rpc,
    composers,
    subscribe: (_, input, onEvent) => {
      push = onEvent;
      return sub;
    },
    paseo: { agents: { subscribe: () => stop } },
  };
  const api = actions(client, vi.fn()),
    web = installWeb(client, api);
  dispose = () => {
    api.dispose();
    web.dispose();
  };
  await vi.advanceTimersByTimeAsync(100);
  return {
    api,
    one,
    two,
    edit: one.querySelector(".me-action"),
    undo: two.querySelector(".me-action"),
    setPrompt,
    focus,
    composers,
    state,
    rpc,
    sub,
    stop,
    push,
  };
}
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.useRealTimers();
  document.body.replaceChildren();
  Platform.OS = "web";
});
const key = (node, key, options = {}) =>
  node.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, ...options }),
  );
it("同文不同 ID 按原行注入、保留原生操作、Esc 恢复气泡、卸载清理", async () => {
  const { one, two, edit, undo, sub, stop } = await setup();
  expect(edit.title).toBe("编辑");
  expect(undo.title).toContain("回写到输入框");
  expect(one.querySelectorAll("button")).toHaveLength(3);
  edit.click();
  const input = one.querySelector("textarea");
  expect(input.value).toBe("重复");
  expect(input.closest("[data-me-bubble]")).toBeTruthy();
  expect(two.querySelector("textarea")).toBeNull();
  key(input, "Escape");
  expect(one.querySelector("textarea")).toBeNull();
  edit.click();
  dispose();
  dispose = undefined;
  expect(sub).toHaveBeenCalled();
  expect(stop).toHaveBeenCalled();
  expect(
    document.querySelector(".me-action,textarea,style,[data-me-bubble]"),
  ).toBeNull();
  expect(one.textContent).toContain("RewindCopy");
});
it.each(["ctrlKey", "metaKey"])(
  "%s + Enter 提交选定范围和多行文字",
  async (mod) => {
    const { one, edit, rpc } = await setup({}, { draft: null, agentId: "a" });
    edit.click();
    one.querySelector("select").value = "both";
    const input = one.querySelector("textarea");
    input.value = "修改\n内容";
    input.dispatchEvent(new Event("input"));
    key(input, "Enter", { [mod]: true });
    await vi.advanceTimersByTimeAsync(10);
    expect(rpc.mock.calls[1][1]).toMatchObject({
      itemId: "c1",
      messageId: "m1",
      mode: "both",
      action: "resend",
      text: input.value,
    });
    expect(one.querySelector("textarea")).toBeNull();
  },
);
it("已终止消息不展开编辑器，直接回写并聚焦末尾", async () => {
  const { undo, setPrompt, focus, rpc } = await setup();
  undo.click();
  await vi.advanceTimersByTimeAsync(60);
  expect(document.querySelector("textarea")).toBeNull();
  expect(rpc.mock.calls[1][1]).toMatchObject({
    messageId: "m2",
    action: "restore",
  });
  expect(setPrompt).toHaveBeenCalledWith("重复");
  expect(focus).toHaveBeenCalledWith({ selection: { start: 2, end: 2 } });
});
it("AGY 显示分叉提示，撤回后等待新标签再追加草稿", async () => {
  const { one, edit, undo, composers, setPrompt, focus } = await setup(
    { native: false, both: false },
    { agentId: "b", draft: "重复", policy: "append" },
  );
  edit.click();
  expect(one.textContent).toContain("将从此处分叉到新标签页");
  key(one.querySelector("textarea"), "Escape");
  composers.mockReturnValueOnce([]);
  undo.click();
  await vi.advanceTimersByTimeAsync(180);
  expect(composers).toHaveBeenLastCalledWith({ agentId: "b" });
  expect(setPrompt).toHaveBeenCalledWith("草稿\n重复");
  expect(focus).toHaveBeenCalledWith({ selection: { start: 5, end: 5 } });
});
it("AGY 保存后聚焦新会话，不写入草稿", async () => {
  const { edit, one, focus, setPrompt } = await setup(
    { native: false, both: false },
    { agentId: "b", draft: null },
  );
  edit.click();
  one.querySelector(".me-primary").click();
  await vi.advanceTimersByTimeAsync(60);
  expect(focus).toHaveBeenCalled();
  expect(setPrompt).not.toHaveBeenCalled();
});
it("回退失败保留编辑文字，状态订阅刷新禁用与撤回按钮", async () => {
  const { one, edit, rpc, state, push } = await setup();
  edit.click();
  const field = one.querySelector("textarea");
  field.value = "保留";
  rpc.mockRejectedValueOnce(new Error("无法回退"));
  one.querySelector(".me-primary").click();
  await vi.advanceTimersByTimeAsync(50);
  expect(one.textContent).toContain("无法回退");
  expect(field.value).toBe("保留");
  key(field, "Escape");
  state.busy = true;
  push({ agentId: "a" });
  await vi.advanceTimersByTimeAsync(100);
  expect(edit.disabled).toBe(true);
  state.busy = false;
  state.messages[0].canceled = true;
  push({ agentId: "a" });
  await vi.advanceTimersByTimeAsync(100);
  expect(edit.getAttribute("aria-label")).toBe("撤回并编辑");
});
it("Command Center 撤回最后一条", async () => {
  const { api, rpc } = await setup();
  await api.latest("a");
  expect(rpc.mock.calls.at(-1)[1]).toMatchObject({
    action: "restore",
    itemId: "c2",
  });
});
it("虚拟列表在扫描前复用行时不会误撤回，行标识与提供方 ID 可不同", async () => {
  const { two, undo, rpc } = await setup();
  two.setAttribute("data-message-id", "c1");
  undo.click();
  expect(rpc).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(150);
  const edit = two.querySelector(".me-action");
  expect(edit.title).toBe("编辑");
  edit.click();
  two.querySelector(".me-primary").click();
  await vi.advanceTimersByTimeAsync(20);
  expect(rpc.mock.calls.at(-1)[1]).toMatchObject({
    itemId: "c1",
    messageId: "m1",
  });
});
it("新标签页查找超时后保留文本供恢复", async () => {
  const { state } = await setup();
  const notice = vi.fn();
  const api = actions(
    {
      composers: () => [],
      rpc: async () => ({ agentId: "b", draft: "未发送", policy: "replace" }),
    },
    notice,
  );
  const pending = api.run(state, state.messages[1]);
  await vi.advanceTimersByTimeAsync(5200);
  await pending;
  expect(notice).toHaveBeenCalledWith(
    expect.stringContaining("复制"),
    "未发送",
  );
  api.dispose();
});
it("原生端降级", () => {
  Platform.OS = "ios";
  const web = installWeb({}, {});
  web.dispose();
  expect(document.querySelector("style")).toBeNull();
});
