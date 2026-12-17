import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { RpcOutput } from "@getpaseo/plugin";
import {
  applyEdit,
  busyHint,
  getAgentEditState,
  type EditState,
  type Message,
  type Preferences,
} from "../shared/contracts";

export type Result = RpcOutput<typeof applyEdit>;
export type Notice = (message: string, recovery?: string) => void;
export function actions(client: PluginClientContext, notice: Notice) {
  const pending = new Set<string>();
  const lifetime = new AbortController();
  async function focus(result: Result) {
    const { agentId, draft, policy } = result;
    for (let attempt = 0; attempt < 50 && !lifetime.signal.aborted; attempt++) {
      const composer = client.composers({ agentId })[0];
      if (composer) {
        if (draft === null) {
          await composer.focus();
          return;
        }
        const prompt =
          policy === "append" && composer.prompt
            ? composer.prompt + "\n" + draft
            : draft;
        composer.setPrompt(prompt);
        await composer.focus({
          selection: { start: prompt.length, end: prompt.length },
        });
        return;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Composer not found");
  }
  async function run(
    state: EditState,
    m: Message,
    edit?: { text: string; mode: Preferences["mode"] },
  ) {
    const { agentId, epoch, tail } = state;
    if (state.busy) throw new Error(busyHint);
    if (pending.has(agentId)) throw new Error("A previous action is still processing.");
    pending.add(agentId);
    try {
      const result = await client.rpc(applyEdit, {
        agentId,
        epoch,
        tail,
        seq: m.seq,
        itemId: m.itemId,
        messageId: m.messageId,
        action: edit ? "resend" : "restore",
        ...edit,
      });
      if (lifetime.signal.aborted) return;
      // focus() uses Paseo's own cross-platform navigation for hidden and new tabs.
      if (result.draft !== null || result.agentId !== agentId) {
        try {
          await focus(result);
        } catch {
          if (!lifetime.signal.aborted)
            notice(
              result.draft === null
                ? "Message submitted; open the new tab in your workspace."
                : "Could not focus the composer; copy the preserved message.",
              result.draft ?? undefined,
            );
          return;
        }
      }
      if (result.warning) notice(result.warning);
    } finally {
      pending.delete(agentId);
    }
  }
  return {
    run,
    async latest(agentId: string) {
      const state = await client.rpc(getAgentEditState, { agentId });
      if (state.busy) throw new Error(busyHint);
      const message = state.messages.at(-1);
      if (!message?.text.trim()) throw new Error("No restorable text message found.");
      await run(state, message);
    },
    dispose() {
      lifetime.abort();
    },
  };
}
export type Actions = ReturnType<typeof actions>;
export function explain(e: unknown) {
  return e instanceof Error ? e.message : "Action did not complete; check the connection and retry.";
}
