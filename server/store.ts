import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";

const schema = z.object({
  agentId: z.string(),
  messageId: z.string().nullable(),
  itemId: z.string(),
  seq: z.number(),
  turnId: z.string().nullable(),
  text: z.string(),
  canceledAt: z.string(),
});
export type Mark = z.infer<typeof schema>;
export class CanceledStore {
  private rows: Mark[] = [];
  constructor(
    private file = join(
      homedir(),
      ".paseo",
      "plugin-data",
      "message-edit",
      "canceled-turns.json",
    ),
    private limit = 2 * 1024 * 1024,
  ) {
    try {
      this.rows = z.array(schema).parse(JSON.parse(readFileSync(file, "utf8")));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.warn("Cancellation record unreadable; re-detecting from the timeline.");
    }
  }
  forAgent(agentId: string) {
    return this.rows.filter((m) => m.agentId === agentId);
  }
  add(row: Mark) {
    this.commit([
      ...this.rows.filter(
        (m) => m.agentId !== row.agentId || m.itemId !== row.itemId,
      ),
      row,
    ]);
  }
  retire(agentId: string, seq: number) {
    const next = this.rows.filter((m) => m.agentId !== agentId || m.seq < seq);
    if (next.length !== this.rows.length) this.commit(next);
  }
  // Serialize the entire mutation synchronously so concurrent hooks cannot lose a write.
  private commit(rows: Mark[]) {
    let bytes = 2;
    const parts: string[] = [];
    for (let i = rows.length - 1; i >= 0; i--) {
      const part = JSON.stringify(rows[i]);
      const size = Buffer.byteLength(part);
      if (size + 2 > this.limit) continue;
      bytes += size + (parts.length ? 1 : 0);
      if (bytes > this.limit) break;
      parts.push(part);
    }
    const data = "[" + parts.reverse().join(",") + "]";
    this.rows = JSON.parse(data);
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = this.file + "." + randomUUID() + ".tmp";
    try {
      writeFileSync(tmp, data, { encoding: "utf8", mode: 0o600 });
      renameSync(tmp, this.file);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
}
