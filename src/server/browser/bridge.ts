import { randomUUID } from "node:crypto";
import net from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

export const socketPath = () => join(homedir(), ".leadgen", "browser.sock");

/** The page is on a site the user has not approved yet. */
export class SiteNotApproved extends Error {
  constructor(readonly site: string) {
    super(`${site} is not approved`);
  }
}

export interface Bridge {
  send<T>(action: string, params?: Record<string, unknown>): Promise<T>;
  close(): void;
}

type Reply = { id?: string; result?: unknown; error?: string; needsSite?: string; fatal?: string };
type Waiting = { resolve: (value: never) => void; reject: (err: Error) => void; timer: NodeJS.Timeout };

/** Connect to the extension in the user's Chrome, through the native host. */
export async function connectBridge(timeoutMs = 45_000): Promise<Bridge> {
  const socket = net.connect(socketPath());
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", () => reject(new Error(
      "Chrome is not connected. Open Chrome with the Leadgen extension on. First time: npm run browser:setup",
    )));
  });

  const waiting = new Map<string, Waiting>();
  let dead: Error | null = null;
  const fail = (err: Error) => {
    dead ??= err;
    for (const w of waiting.values()) { clearTimeout(w.timer); w.reject(dead); }
    waiting.clear();
  };

  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const reply = JSON.parse(line) as Reply;
      if (reply.fatal) { fail(new Error(reply.fatal)); continue; }
      // A late answer to a request that timed out, or to an earlier agent, has no one waiting.
      const w = reply.id ? waiting.get(reply.id) : undefined;
      if (!w) continue;
      waiting.delete(reply.id!);
      clearTimeout(w.timer);
      if (reply.needsSite) w.reject(new SiteNotApproved(reply.needsSite));
      else if (reply.error) w.reject(new Error(reply.error));
      else w.resolve(reply.result as never);
    }
  });
  socket.on("error", fail);
  socket.on("close", () => fail(new Error("Chrome closed the connection.")));

  return {
    send<T>(action: string, params: Record<string, unknown> = {}) {
      if (dead) return Promise.reject(dead);
      const id = randomUUID();
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error(`Chrome did not answer "${action}" in time.`));
        }, timeoutMs);
        waiting.set(id, { resolve, reject, timer });
        socket.write(`${JSON.stringify({ id, action, params })}\n`);
      });
    },
    close: () => socket.end(),
  };
}
