// @vitest-environment jsdom
import { it, expect, vi, afterEach } from "vitest";
import { Platform } from "react-native";
import { installWeb } from "../client/web";
import { actions } from "../client/actions";
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

function mount(n) {
  const wrapper = document.createElement("div");
  wrapper.innerHTML =
    '<div data-testid="user-message"><div><div style="background-color: rgb(38,38,38)"><div data-message-text="true">duplicate</div></div><div data-testid="user-message-trailing-row"><span data-testid="user-message-timestamp">12:00</span><button>Rewind</button><button>Copy</button></div></div></div>';
  const root = wrapper.firstChild;
  root.__reactFiber$test = {
    return: {
      memoizedProps: {
        agentId: "a",
        serverId: "s",
        messageId: "m" + n,
        itemId: "c" + n,
        message: "duplicate",
      },
    },
  };
  document.body.append(wrapper);
  return wrapper;
}
function mountBc(n) {
  const el = document.createElement("div");
  el.setAttribute("data-bcagent", "a");
  el.setAttribute("data-history-row-id", "m" + n);
  el.__reactFiber$test = {
    memoizedProps: { agentId: "a", item: { data: { text: "duplicate" } } },
  };
  // beautiful-chat's footer carries a copy control; the plugin anchors to it.
  const copy = document.createElement("button");
  copy.setAttribute("aria-label", "Copy prompt");
  el.append(copy);
  document.body.append(el);
  return el;
}
let dispose;
async function setup(
  patch = {},
  result = { agentId: "a", draft: "duplicate", policy: "replace" },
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
      text: "duplicate",
      canceled: n === 2,
    })),
    ...patch,
  };
  const one = mount(1),
    two = mount(2),
    bc = mountBc(2),
    setPrompt = vi.fn(),
    focus = vi.fn(),
    stop = vi.fn(),
    sub = vi.fn();
  sub.ready = Promise.resolve();
  let push;
  const rpc = vi.fn(async ({ name }) =>
    name === "get-agent-edit-state" ? state : result,
  );
  const composers = vi.fn(() => [{ prompt: "draft", setPrompt, focus }]);
  const client = {
    rpc,
    composers,
    subscribe: (_, _input, onEvent) => {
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
    bc,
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
it("binds beautiful-chat user surfaces", async () => {
  const { bc } = await setup();
  const btn = bc.querySelector("button.me-action:not(.me-rewind)");
  expect(btn).toBeTruthy();
  expect(btn.getAttribute("aria-label")).toBe("Restore and edit");
  expect(btn.disabled).toBe(false);
  const rewind = bc.querySelector(".me-rewind");
  expect(rewind).toBeTruthy();
  expect(rewind.getAttribute("aria-label")).toBe("Rewind");
  // Footer order: rewind, pencil, then beautiful-chat's copy control.
  const kids = [...btn.parentElement.children];
  expect(kids.indexOf(rewind)).toBeLessThan(kids.indexOf(btn));
  expect(
    kids.indexOf(btn),
  ).toBeLessThan(kids.indexOf(bc.querySelector('[aria-label="Copy prompt"]')));
});

it("same text with different IDs injects into the original row, keeps native actions, Esc restores the bubble, unmount cleans up", async () => {
  const { one, two, edit, undo, sub, stop } = await setup();
  expect(edit.title).toBe("Edit");
  expect(undo.title).toContain("Restore");
  expect(one.querySelectorAll("button")).toHaveLength(3);
  edit.click();
  const input = one.querySelector("textarea");
  expect(input.value).toBe("duplicate");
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
  "%s + Enter submits the selected scope and multi-line text",
  async (mod) => {
    const { one, edit, rpc } = await setup({}, { draft: null, agentId: "a" });
    edit.click();
    one.querySelector("select").value = "both";
    const input = one.querySelector("textarea");
    input.value = "edited\ncontent";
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
it("canceled message does not expand the editor; writes back directly and focuses the end", async () => {
  const { undo, setPrompt, focus, rpc } = await setup();
  undo.click();
  await vi.advanceTimersByTimeAsync(60);
  expect(document.querySelector("textarea")).toBeNull();
  expect(rpc.mock.calls[1][1]).toMatchObject({
    messageId: "m2",
    action: "restore",
  });
  expect(setPrompt).toHaveBeenCalledWith("duplicate");
  expect(focus).toHaveBeenCalledWith({ selection: { start: 9, end: 9 } });
});
it("AGY shows the fork hint; after restore waits for the new tab then appends the draft", async () => {
  const { one, edit, undo, composers, setPrompt, focus } = await setup(
    { native: false, both: false },
    { agentId: "b", draft: "duplicate", policy: "append" },
  );
  edit.click();
  expect(one.textContent).toContain("Forks to a new tab from here");
  key(one.querySelector("textarea"), "Escape");
  composers.mockReturnValueOnce([]);
  undo.click();
  await vi.advanceTimersByTimeAsync(180);
  expect(composers).toHaveBeenLastCalledWith({ agentId: "b" });
  expect(setPrompt).toHaveBeenCalledWith("draft\nduplicate");
  expect(focus).toHaveBeenCalledWith({ selection: { start: 15, end: 15 } });
});
it("AGY focuses the new session after save without writing the draft", async () => {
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
it("rewind failure keeps the edited text; status subscription refreshes disabled and restore button", async () => {
  const { one, edit, rpc, state, push } = await setup();
  edit.click();
  const field = one.querySelector("textarea");
  field.value = "kept";
  rpc.mockRejectedValueOnce(new Error("Cannot rewind"));
  one.querySelector(".me-primary").click();
  await vi.advanceTimersByTimeAsync(50);
  expect(one.textContent).toContain("Cannot rewind");
  expect(field.value).toBe("kept");
  key(field, "Escape");
  state.busy = true;
  push({ agentId: "a" });
  await vi.advanceTimersByTimeAsync(100);
  expect(edit.disabled).toBe(true);
  state.busy = false;
  state.messages[0].canceled = true;
  push({ agentId: "a" });
  await vi.advanceTimersByTimeAsync(100);
  expect(edit.getAttribute("aria-label")).toBe("Restore and edit");
});
it("Command Center restores the last message", async () => {
  const { api, rpc } = await setup();
  await api.latest("a");
  expect(rpc.mock.calls.at(-1)[1]).toMatchObject({
    action: "restore",
    itemId: "c2",
  });
});
it("virtualized list reused rows do not mis-restore before scanning; row id may differ from provider id", async () => {
  const { two, undo, rpc } = await setup();
  two.setAttribute("data-message-id", "c1");
  undo.click();
  expect(rpc).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(150);
  const edit = two.querySelector(".me-action");
  expect(edit.title).toBe("Edit");
  edit.click();
  two.querySelector(".me-primary").click();
  await vi.advanceTimersByTimeAsync(20);
  expect(rpc.mock.calls.at(-1)[1]).toMatchObject({
    itemId: "c1",
    messageId: "m1",
  });
});
it("keeps text for recovery after new-tab lookup times out", async () => {
  const { state } = await setup();
  const notice = vi.fn();
  const api = actions(
    {
      composers: () => [],
      rpc: async () => ({ agentId: "b", draft: "unsent", policy: "replace" }),
    },
    notice,
  );
  const pending = api.run(state, state.messages[1]);
  await vi.advanceTimersByTimeAsync(5200);
  await pending;
  expect(notice).toHaveBeenCalledWith(
    expect.stringContaining("copy"),
    "unsent",
  );
  api.dispose();
});
it("native fallback", () => {
  Platform.OS = "ios";
  const web = installWeb({}, {});
  web.dispose();
  expect(document.querySelector("style")).toBeNull();
});
