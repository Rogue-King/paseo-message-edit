import { Platform } from "react-native";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import {
  busyHint,
  changed,
  getAgentEditState,
  rewindMessage,
  type EditState,
  type Message,
  type Preferences,
} from "../shared/contracts";
import { explain, type Actions, type Notice } from "./actions";

// Deliberately keep the Web surface local. Native builds have no DOM library.
interface Key {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  isComposing: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}
interface ElementNode {
  parentElement: ElementNode | null;
  previousElementSibling: ElementNode | null;
  isConnected: boolean;
  textContent: string | null;
  className: string;
  innerHTML: string;
  title: string;
  disabled: boolean;
  type: string;
  value: string;
  rows: number;
  scrollHeight: number;
  style: {
    height: string;
    color: string;
    fontSize: string;
    fontFamily: string;
    backgroundColor: string;
    marginRight: string;
    padding: string;
    stroke: string;
  };
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  removeAttribute(k: string): void;
  querySelector(s: string): ElementNode | null;
  closest(s: string): ElementNode | null;
  matches(s: string): boolean;
  insertBefore(n: ElementNode, before: ElementNode): void;
  append(...children: ElementNode[]): void;
  remove(): void;
  focus(): void;
  setSelectionRange(a: number, b: number): void;
  addEventListener(event: string, handler: (e: Key) => void): void;
}
declare const document: {
  head: ElementNode;
  body: ElementNode;
  createElement(tag: string): ElementNode;
  createElementNS(ns: string, tag: string): ElementNode;
  querySelectorAll(s: string): ArrayLike<ElementNode>;
};
declare const window: {
  getComputedStyle(e: ElementNode): ElementNode["style"];
  MutationObserver: new (fn: () => void) => {
    observe(e: ElementNode, opts: object): void;
    disconnect(): void;
  };
};
const selector = '[data-testid="user-message-trailing-row"]';
// beautiful-chat replaces the host bubble with its own renderer; its surface
// carries the agent id and the provider message id instead of host testids.
const bcSelector = "[data-bcagent][data-history-row-id]";
const css = `
.me-action,.me-edit button,.me-note button,.me-edit select{appearance:auto;cursor:pointer;font:inherit;font-size:13px;color:inherit;border:0;border-radius:8px;padding:6px 10px;background:transparent}
.me-action{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:4px;flex-shrink:0}
.me-action svg{width:13px;height:13px}
/* beautiful-chat's footer spaces children by 8px; cancel it between our two
   buttons so they sit as tightly as they do on native rows. */
.me-rewind{margin-right:-8px}
.me-action:hover,.me-edit button:hover,.me-note button:hover,.me-edit select{background-color:color-mix(in srgb,currentColor 10%,transparent)}
.me-action:disabled,.me-edit button:disabled{cursor:not-allowed;opacity:.5}
[data-me-content]{width:min(100%,720px)!important;min-width:0}
[data-me-bubble]{width:100%!important;max-width:100%;box-sizing:border-box}
[data-me-bubble]>:not(.me-edit){display:none!important}
[data-me-content]>[data-testid="user-message-trailing-row"]{visibility:hidden}
.me-edit{width:100%;min-width:0;display:flex;flex-direction:column;gap:10px}
.me-edit textarea,.me-note textarea{display:block;resize:none;box-sizing:border-box;width:100%;min-height:3em;max-height:45vh;overflow-y:auto;line-height:1.45;font:inherit;color:inherit;outline:none;background:transparent;border:0;padding:2px;white-space:pre-wrap;overflow-wrap:anywhere}
.me-bar{display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:6px}
.me-bar select{max-width:100%;color-scheme:light dark;margin-right:auto}
.me-bar option{background:Canvas;color:CanvasText}
.me-bar .me-primary{font-weight:600;border-radius:16px;padding:7px 14px}
.me-help{font-size:12px;line-height:1.5;opacity:.8;overflow-wrap:anywhere}
.me-help:empty{display:none}
.me-note{position:fixed;z-index:2147483646;bottom:20px;left:50%;transform:translateX(-50%);border:1px solid GrayText;box-shadow:0 4px 22px #0002;border-radius:12px;background:Canvas;color:CanvasText;max-width:90vw;width:max-content;box-sizing:border-box;padding:12px;font:14px/1.5 system-ui;overflow-wrap:anywhere;white-space:pre-wrap;color-scheme:light dark}
`;
function el(tag: string, cls = "", text?: string) {
  const node = document.createElement(tag);
  node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(text: string, cls = "") {
  const node = el("button", cls, text);
  node.type = "button";
  return node;
}
function iconEl(undo: boolean): ElementNode {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute(
    "d",
    undo
      ? "M9 14 4 9l5-5M4 9h10a6 6 0 1 1 0 12h-2"
      : "M16 4l4 4M3 21l5-1L21 7a2.83 2.83 0 0 0-4-4L4 16z",
  );
  svg.append(path);
  return svg;
}
function icon(undo: boolean) {
  const path = undo
    ? '<path d="M9 14 4 9l5-5M4 9h10a6 6 0 1 1 0 12h-2"/>'
    : '<path d="M16 4l4 4M3 21l5-1L21 7a2.83 2.83 0 0 0-4-4L4 16z"/>';
  return (
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">' +
    path +
    "</svg>"
  );
}
type Identity = {
  agentId: string;
  serverId: string;
  itemId: string;
  messageId?: string;
};
// 0.21.1 UserMessage gets both the provider id and the locally reconciled item id.
// Never infer a destructive target from text or from the mounted row index.
function identity(row: ElementNode): Identity | undefined {
  const root = row.closest('[data-testid="user-message"]');
  if (!root || root.getAttribute("aria-busy") === "true") return;
  // The virtual list writes the stream item id (often clientMessageId)
  // to data-message-id. The provider's rewind id can be different.
  const anchor = root
    .closest("[data-message-id]")
    ?.getAttribute("data-message-id");
  const key = Object.keys(root).find((k) => k.startsWith("__reactFiber$"));
  type Fiber = {
    return?: Fiber;
    memoizedProps?: Partial<Identity> & { message?: string };
  };
  let fiber = key ? (Reflect.get(root, key) as Fiber | undefined) : undefined;
  let fallback: Identity | undefined;
  for (let n = 0; fiber && n < 120; n++, fiber = fiber.return) {
    const p = fiber.memoizedProps;
    if (!p?.agentId || !p.serverId) continue;
    if (anchor && !fallback)
      fallback = { agentId: p.agentId, serverId: p.serverId, itemId: anchor };
    if (
      p.itemId &&
      typeof p.message === "string" &&
      (!anchor || p.itemId === anchor)
    )
      return {
        agentId: p.agentId,
        serverId: p.serverId,
        itemId: p.itemId,
        messageId: p.messageId,
      };
  }
  return fallback;
}

// beautiful-chat renders user messages with its own surface: data-bcagent
// plus data-history-row-id (the provider id). Host testids and serverId are
// absent, so match on the attributes and the renderer's fiber props.
function bcIdentity(row: ElementNode): Identity | undefined {
  if (!row.matches(bcSelector)) return;
  const messageId = row.getAttribute("data-history-row-id") || undefined;
  if (!messageId) return;
  const key = Object.keys(row).find((k) => k.startsWith("__reactFiber$"));
  type Fiber = {
    return?: Fiber;
    memoizedProps?: { agentId?: string; item?: { data?: unknown } };
  };
  // SAFETY: key was found on this node via Object.keys, so the value is the
  // React fiber React attached under that __reactFiber$* name.
  let fiber = key
    ? ((row as unknown as Record<string, unknown>)[key] as Fiber | undefined)
    : undefined;
  for (let n = 0; fiber && n < 120; n++, fiber = fiber.return) {
    const p = fiber.memoizedProps;
    if (p?.agentId && p.item?.data) break;
  }
  if (!fiber?.memoizedProps?.agentId) return;
  return {
    agentId: row.getAttribute("data-bcagent") ?? "",
    serverId: "",
    itemId: messageId,
    messageId,
  };
}

type Binding = {
  id: Identity;
  node: ElementNode;
  state?: EditState;
  message?: Message;
  pending: boolean;
  editor?: { remove(): void; update(): void };
  rewind?: ElementNode;
};
function inline(row: ElementNode, b: Binding, api: Actions, recover: Notice) {
  const bc = row.matches(bcSelector),
    bubble = bc ? row : row.previousElementSibling,
    content = bc ? row : row.parentElement;
  const state = b.state!,
    m = b.message!;
  if (!bubble || !content) throw new Error("Message bubble unavailable; reopen the conversation.");
  const source = bubble.querySelector("[data-message-text]") ?? bubble;
  const style = window.getComputedStyle(source);
  const form = el("div", "me-edit"),
    input = el("textarea"),
    bar = el("div", "me-bar"),
    help = el("div", "me-help"),
    error = el("div", "me-help");
  form.style.color = style.color;
  form.style.fontSize = style.fontSize;
  form.style.fontFamily = style.fontFamily;
  input.rows = 1;
  input.value = m.text;
  input.setAttribute("aria-label", "Edit message");
  const only = !state.native && state.preferences.fallback === "composer_only";
  const save = button(only ? "Write to composer" : "Save and resend", "me-primary"),
    cancel = button("Cancel");
  save.style.backgroundColor = style.color;
  save.style.color = window.getComputedStyle(bubble).backgroundColor;
  const select = el("select");
  if (state.both) {
    select.setAttribute("aria-label", "Rewind scope");
    for (const [value, label] of [
      ["conversation", "Conversation only"],
      ["both", "Conversation and files"],
    ]) {
      if (!state.conversation && value === "conversation") continue;
      const o = el("option", "", label);
      o.value = value;
      select.append(o);
    }
    select.value = state.conversation ? state.preferences.mode : "both";
    bar.append(select);
  }
  const hints = state.native
    ? ["This message and everything after it will be rewound"]
    : [only ? "Writes to the composer only; nothing is sent" : "Forks to a new tab from here"];
  if (m.hasImages) hints.push("Text only; re-add images");
  help.textContent = hints.join(" · ");
  error.setAttribute("role", "alert");
  bar.append(cancel, save);
  form.append(input, help, error, bar);
  bubble.setAttribute("data-me-bubble", "");
  content.setAttribute("data-me-content", "");
  bubble.append(form);
  function resize() {
    input.style.height = "auto";
    input.style.height = input.scrollHeight + 4 + "px";
  }
  function remove() {
    form.remove();
    bubble!.removeAttribute("data-me-bubble");
    content!.removeAttribute("data-me-content");
    b.editor = undefined;
  }
  function update() {
    const busy = !b.state || b.state.busy;
    save.disabled = b.pending || busy || !input.value.trim();
    save.title = busy ? busyHint : "Ctrl / ⌘ + Enter";
    cancel.disabled = input.disabled = select.disabled = b.pending;
  }
  async function submit() {
    if (save.disabled) return;
    b.pending = true;
    update();
    try {
      const mode: Preferences["mode"] =
        select.value === "both" ? "both" : "conversation";
      await api.run(state, m, { text: input.value, mode });
      remove();
    } catch (e) {
      if (form.isConnected) error.textContent = explain(e);
      else recover(explain(e), input.value);
    } finally {
      b.pending = false;
      update();
      if (form.isConnected) input.focus();
    }
  }
  input.addEventListener("input", () => {
    resize();
    update();
  });
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.isComposing || b.pending) return;
    if (e.key === "Escape") {
      e.preventDefault();
      remove();
    }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void submit();
    }
  });
  cancel.addEventListener("click", remove);
  save.addEventListener("click", () => void submit());
  b.editor = { remove, update };
  update();
  resize();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

export function installWeb(
  client: PluginClientContext,
  api: Actions,
): { notice: Notice; dispose(): void } {
  if (Platform.OS !== "web" || typeof document === "undefined")
    return { notice() {}, dispose() {} };
  const style = el("style", "", css);
  document.head.append(style);
  const notes = new Set<ElementNode>();
  const notice: Notice = (message, recovery) => {
    if (disposed) return;
    const box = el("div", "me-note", message),
      close = button("Close");
    box.setAttribute("role", "alert");
    if (recovery) {
      const area = el("textarea");
      area.value = recovery;
      area.rows = 5;
      box.append(area);
    }
    close.addEventListener("click", () => {
      box.remove();
      notes.delete(box);
    });
    box.append(close);
    notes.add(box);
    document.body.append(box);
  };
  const rows = new Map<ElementNode, Binding>();
  type Cache = { key: string; state?: EditState; error?: string };
  const cache = new Map<string, Cache>();
  let disposed = false,
    timer: ReturnType<typeof setTimeout> | undefined;
  function schedule() {
    if (!disposed && !timer)
      timer = setTimeout(() => {
        timer = undefined;
        scan();
      }, 32);
  }
  function refresh(id: string | null) {
    if (id) cache.delete(id);
    else cache.clear();
    schedule();
  }
  function paint(b: Binding, data: Cache) {
    const s = data.state;
    const matches = s?.messages.filter((m) =>
      b.id.messageId
        ? m.messageId === b.id.messageId
        : m.itemId === b.id.itemId,
    );
    const m = matches?.length === 1 ? matches[0] : undefined;
    b.state = s;
    b.message = m;
    b.editor?.update();
    const undo = !!m?.canceled;
    const hint =
      data.error ||
      (!s
        ? "Reading timeline…"
        : s.busy
          ? busyHint
          : !m
            ? "Cannot locate the message uniquely; refresh the conversation."
            : s.native && !m.messageId
              ? "This message has no rewound ID."
              : "");
    const title = hint || (undo ? "Restore the canceled message to the composer" : "Edit");
    const btn = b.node;
    const label = undo ? "Restore and edit" : "Edit";
    if (btn.title !== title || btn.getAttribute("aria-label") !== label) {
      btn.title = title;
      btn.setAttribute("aria-label", label);
      btn.innerHTML = icon(undo);
    }
    btn.disabled = !!hint || b.pending;
  }
  function bind(row: ElementNode, id: Identity) {
    const bc = row.matches(bcSelector),
      node = button("", "me-action"),
      b: Binding = { node, id, pending: false };
    // Tighter horizontal padding than the host's 4px so the injected pair
    // reads as closely packed as the native row's pencil + timestamp.
    node.style.padding = "4px 2px";
    function tint() {
      // beautiful-chat paints its copy glyph with an SVG stroke, not a CSS
      // color, so read the stroke; fall back to the inherited text color.
      const glyph = row.querySelector('[aria-label="Copy prompt"] svg');
      const stroke = glyph
        ? window.getComputedStyle(glyph).stroke
        : undefined;
      const timestamp = row.querySelector(
        '[data-testid="user-message-timestamp"]',
      );
      if (stroke && stroke !== "none") node.style.color = stroke;
      else if (timestamp)
        node.style.color = window.getComputedStyle(timestamp).color;
    }
    tint();
    // The copy glyph's stroke can resolve a frame late under beautiful-chat,
    // so retry the tint after paint; the hover path alone left it uncolored.
    let retint = () => {};
    const retryTint = () => {
      tint();
      retint();
    };
    requestAnimationFrame(retryTint);
    node.addEventListener("pointerenter", () => {
      tint();
      if (cache.get(id.agentId)?.error) refresh(id.agentId);
    });
    node.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (node.disabled || !b.state || !b.message || b.editor) return;
      const original = b.message;
      const live = identity(row);
      if (
        !live ||
        live.agentId !== id.agentId ||
        live.itemId !== id.itemId ||
        live.messageId !== id.messageId
      ) {
        schedule();
        return;
      }
      try {
        if (!b.message.canceled) {
          inline(row, b, api, notice);
          return;
        }
        node.disabled = b.pending = true;
        await api.run(b.state, b.message);
      } catch (e) {
        notice(explain(e), !row.isConnected ? original.text : undefined);
      } finally {
        if (!b.editor) {
          b.pending = false;
          refresh(id.agentId);
        }
      }
    });
    // beautiful-chat keeps its copy control beside the timestamp; put the
    // pencil on that line instead of at the end of the surface.
    const copy = row.querySelector('[aria-label="Copy prompt"]');
    // The pencil goes in first: the rewind is placed relative to it, and
    // insertBefore throws when the reference node is not yet a child.
    if (copy?.parentElement) copy.parentElement.insertBefore(node, copy);
    else row.append(node);
    if (bc) {
      // The host's trailing row (with its Rewind button) is gone under
      // beautiful-chat, so restore a rewind control of our own.
      const rewind = button("", "me-action me-rewind");
      // Inline so it survives any stylesheet ordering or caching quirks.
      rewind.style.marginRight = "-8px";
      rewind.style.padding = "4px 2px";
      rewind.append(iconEl(true));
      rewind.title = "Rewind";
      rewind.setAttribute("aria-label", "Rewind");
      const tintRewind = () => {
        const glyph = row.querySelector('[aria-label="Copy prompt"] svg');
        const stroke = glyph
          ? window.getComputedStyle(glyph).stroke
          : undefined;
        if (stroke && stroke !== "none") rewind.style.color = stroke;
      };
      retint = tintRewind;
      tintRewind();
      rewind.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (rewind.disabled || b.pending) return;
        rewind.disabled = b.pending = true;
        try {
          await client.rpc(rewindMessage, {
            agentId: id.agentId,
            messageId: id.messageId ?? "",
          });
          refresh(id.agentId);
        } catch (err) {
          notice(explain(err));
        } finally {
          b.pending = false;
        }
      });
      if (copy?.parentElement)
        copy.parentElement.insertBefore(rewind, node);
      else row.append(rewind);
      b.rewind = rewind;
    }
    rows.set(row, b);
    return b;
  }
  function unbind(row: ElementNode, b: Binding) {
    b.editor?.remove();
    b.node.remove();
    b.rewind?.remove();
    rows.delete(row);
  }
  function scan() {
    const groups = new Map<string, { row: ElementNode; id: Identity }[]>();
    for (const [row, b] of rows)
      if (!row.isConnected || !b.node.isConnected) unbind(row, b);
    for (const row of Array.from(
      document.querySelectorAll(selector + "," + bcSelector),
    )) {
      const id = identity(row) ?? bcIdentity(row),
        old = rows.get(row);
      if (
        old &&
        (!id ||
          old.id.itemId !== id.itemId ||
          old.id.agentId !== id.agentId ||
          old.id.messageId !== id.messageId)
      )
        unbind(row, old);
      if (!id) continue;
      const group = groups.get(id.agentId) ?? [];
      group.push({ row, id });
      groups.set(id.agentId, group);
    }
    for (const id of cache.keys()) if (!groups.has(id)) cache.delete(id);
    for (const [agentId, group] of groups) {
      const ids = Array.from(
        new Set(group.map(({ id }) => id.messageId || id.itemId)),
      );
      const key = JSON.stringify(ids);
      let data = cache.get(agentId);
      if (data?.key !== key) {
        const entry: Cache = { key };
        cache.set(agentId, entry);
        data = entry;
        void client
          .rpc(getAgentEditState, { agentId, ids })
          .then(
            (s) => {
              entry.state = s;
            },
            (e) => {
              entry.error = explain(e);
            },
          )
          .finally(() => {
            if (cache.get(agentId) === entry) schedule();
          });
      }
      for (const { row, id } of group) {
        if (data.state && id.serverId && data.state.serverId !== id.serverId) {
          const old = rows.get(row);
          if (old) unbind(row, old);
          continue;
        }
        const b = rows.get(row) ?? bind(row, id);
        paint(b, data);
      }
    }
  }
  const observer = new window.MutationObserver(schedule);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["aria-busy", "data-message-id"],
  });
  const sub = client.subscribe(changed, {}, ({ agentId }) => refresh(agentId));
  void sub.ready.catch(() => refresh(null));
  const stop = client.paseo.agents.subscribe((update) => {
    if (update.kind !== "upsert") return;
    const a = update.agent,
      entry = cache.get(a.id);
    if (
      entry &&
      (entry.error ||
        (entry.state &&
          entry.state.busy !==
            (a.status === "running" ||
              a.status === "initializing" ||
              !!a.activeTurn)))
    )
      refresh(a.id);
  });
  scan();
  return {
    notice,
    dispose() {
      disposed = true;
      observer.disconnect();
      if (timer) clearTimeout(timer);
      sub();
      stop();
      for (const [row, b] of rows) unbind(row, b);
      cache.clear();
      for (const note of notes) note.remove();
      notes.clear();
      style.remove();
    },
  };
}
