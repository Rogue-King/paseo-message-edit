import { createHostClient } from "@getpaseo/client/node";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export type LocalClient = ReturnType<typeof createHostClient>;
export class Connection {
  private client?: LocalClient;
  private connecting?: Promise<LocalClient>;
  private stopped = false;
  async get() {
    if (this.stopped) throw new Error("Plugin stopped");
    if (this.client?.isConnected) return this.client;
    return (this.connecting ??= this.open().finally(() => {
      this.connecting = undefined;
    }));
  }
  private async open() {
    await this.client?.close();
    if (this.stopped) throw new Error("Plugin stopped");
    const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
    const { listen } = JSON.parse(
      readFileSync(join(home, "paseo.pid"), "utf8"),
    );
    const port = /^(?:127\.0\.0\.1|0\.0\.0\.0|localhost):(\d+)$/.exec(
      listen,
    )?.[1];
    if (!port) throw new Error("Cannot locate the local Paseo listening port");
    const client = (this.client = createHostClient("127.0.0.1:" + port, {
      clientId: "message-edit-" + randomUUID(),
      reconnect: { enabled: false },
    }));
    // Only reconnect at the start of a new operation. Never replay a rewind or a send.
    await client.connect();
    return client;
  }
  async close() {
    this.stopped = true;
    await this.client?.close();
  }
}
