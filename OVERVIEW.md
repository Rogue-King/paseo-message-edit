Message editing and recall lets you revise a prompt and send it again, or restore a canceled prompt as a text draft. A Command Center action restores the latest user message.

## How it works

With native rewind, editing or restoring removes the selected message and subsequent conversation. Conversation-only rewind is preferred. File changes are also undone when you choose combined rewind or the provider supports only combined rewind.

Without native rewind, the default fallback creates another agent in the same workspace. The original conversation remains available. You can instead return text to the current composer without creating an agent or sending a message. Drafts are replaced by default or appended to by preference.

## Requirements

Use Paseo 0.21.1 or later on the app and daemon. Desktop and web support inline editing. Native clients can use the Command Center action. Controls are in Simplified Chinese. The server uses Node.js on Windows, macOS or Linux and needs npm for the locked client dependency during Git setup. It reads paseo.pid under PASEO_HOME or ~/.paseo and connects to the daemon over IPv4 loopback. No separate account is needed.

## Data access and limits

The plugin reads agent configuration and timelines and returns message text and identifiers to the app. It stores canceled text, identifiers and timestamps in plaintext at `~/.paseo/plugin-data/message-edit/canceled-turns.json` on the daemon host. The file is capped at 2 MiB. Older records may be evicted and oversized records are skipped.

Resending passes edited text to the provider through Paseo. Forks store earlier context in agent metadata. While enabled, the plugin adds that context, which may include prior prompts and tool results, to the new agent's system prompt. History may be shortened and requires provider support. Rewind cannot retract data already sent.

Editing is unavailable while the agent is busy. Images and attachments must be added again. Older canceled turns are inferred and may be misidentified. Inline controls depend on the app's message layout and React properties.
