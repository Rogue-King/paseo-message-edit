import {
  defineRpc,
  defineSettings,
  defineSubscription,
} from "@getpaseo/plugin";
import { z } from "zod";

const mode = z.enum(["conversation", "both"]);
const preferences = z.object({
  mode: mode.default("conversation"),
  fallback: z.enum(["fork", "composer_only"]).default("fork"),
  draft: z.enum(["replace", "append"]).default("replace"),
});
export const settings = defineSettings({
  id: "preferences",
  version: 1,
  scope: "host",
  schema: preferences,
});
export type Preferences = z.infer<typeof preferences>;
const id = z.string().min(1);
const message = z.object({
  messageId: id.nullable(),
  itemId: id,
  seq: z.number().int(),
  turnId: id.nullable(),
  text: z.string(),
  canceled: z.boolean(),
  hasImages: z.boolean(),
});
const state = z.object({
  agentId: id,
  serverId: id,
  provider: id,
  busy: z.boolean(),
  native: z.boolean(),
  both: z.boolean(),
  conversation: z.boolean(),
  epoch: id,
  tail: z.number(),
  preferences,
  messages: z.array(message),
});
export type EditState = z.infer<typeof state>;
export type Message = z.infer<typeof message>;
export const getAgentEditState = defineRpc({
  name: "get-agent-edit-state",
  input: z.object({ agentId: id, ids: z.array(id).optional() }),
  output: state,
});
export const rewindMessage = defineRpc({
  name: "rewind-message",
  input: z.object({ agentId: id, messageId: id }),
  output: z.object({ ok: z.literal(true) }),
});
export const applyEdit = defineRpc({
  name: "apply-edit",
  input: z.object({
    agentId: id,
    epoch: id,
    tail: z.number(),
    itemId: id,
    seq: z.number(),
    messageId: id.nullable(),
    action: z.enum(["restore", "resend"]),
    text: z.string().optional(),
    mode: mode.optional(),
  }),
  output: z.object({
    agentId: id,
    workspaceId: z.string().nullable(),
    draft: z.string().nullable(),
    policy: z.enum(["replace", "append"]),
    warning: z.string().optional(),
  }),
});
export const changed = defineSubscription({
  name: "changes",
  input: z.object({}),
  event: z.object({ agentId: id.nullable() }),
});
export const busyHint = "Agent is running or initializing; wait for the turn to finish.";
