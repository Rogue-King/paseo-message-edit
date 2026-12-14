# Message editing and recall for Paseo

Correct an earlier prompt or recover text after stopping a turn. The desktop and web clients add controls beneath your messages. The Command Center can restore the latest message on native clients too.

**Read before using recall.** A native rewind removes the selected message and everything after it from the conversation. It can also undo file changes. If a provider supports only combined rewind, files are rewound even with the conversation-only preference. Restoring text does not erase copies already sent to a provider.

## Installation

Enable trusted plugins on the target Paseo daemon and review the source before installing. Plugins run without a sandbox.

```sh
paseo plugin add github:UESTC-Simon/paseo-message-edit
```

The daemon needs npm on its command path. Git installation uses the committed lockfile to install production dependencies with lifecycle scripts disabled.

## Usage

The plugin controls currently use Simplified Chinese.

1. Wait for the agent to become idle. Click the pencil under your message to edit the text.
2. Check the rewind scope. Press **Ctrl+Enter** or **Cmd+Enter** to save and resend, or **Esc** to cancel.
3. For a canceled turn, click the undo arrow to restore the text without sending. To restore the latest message, search for `restore` in the Command Center and choose **撤回并编辑上一条消息**. Both actions can rewind history immediately.
4. Review the draft and reattach any images or files before sending.

In **Settings → Plugins → 消息编辑与撤回**, choose the rewind scope, fallback and draft behavior. Restoring replaces existing draft text by default. Choose **追加到末尾** to append instead.

If the provider cannot rewind, the default fallback creates a new agent in the same workspace and preserves the original conversation. Earlier history may be condensed or truncated. Choose **仅回写到当前输入框** to put text in the current composer without forking or sending on such providers.

## Compatibility and privacy

Requires Paseo 0.21.1 or later. Inline controls depend on the web message layout and React properties and can break after a Paseo update. The server connects to the daemon over IPv4 loopback. Canceled prompts are saved in plaintext on the daemon host, up to 2 MiB in total. Fork history can reach the provider through the system prompt. See [requirements and data access](OVERVIEW.md).

## 中文说明

点击铅笔编辑，Ctrl+Enter 或 Cmd+Enter 重发，Esc 取消。撤回会恢复文字草稿，默认替换现有草稿。原生回退会移除所选消息及后续对话，部分提供方还会回退文件。无回退能力时默认分叉，可改为仅回写。终止记录以明文保存在守护进程所在主机。

## Development

From a checkout with Node.js 22.13+ and npm, run `npm ci --ignore-scripts`, `npm run typecheck` and `npm test`.

## License

[MIT](LICENSE) © 2026 Shiteng Lu.
