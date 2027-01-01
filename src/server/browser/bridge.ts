import { randomUUID } from "node:crypto";
import net from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

export const socketPath = () => join(homedir(), ".leadgen", "browser.sock");

/** The page is on a site the user has not approved yet. */
export class SiteNotApproved extends Error {
  /** `embeddedIn`: the site of the page, when `site` is that of a frame inside it. */
  constructor(readonly site: string, readonly embeddedIn?: string) {
    super(`${site} is not approved`);
  }
}

/** The tab was closed, or was never the agent's. */
export class TabGone extends Error {}

/** Nothing more can be done in Chrome: the user stopped it, or the connection is gone. */
export class BrowserStopped extends Error {}

export interface Bridge {
  send<T>(action: string, params?: Record<string, unknown>): Promise<T>;
  close(): void;
}

export type Reply = {
  id?: string; result?: unknown; error?: string; needsSite?: string; embeddedIn?: string;
  code?: "noTab" | "stopped"; fatal?: string;
};
type Waiting = { resolve: (value: never) => void; reject: (err: Error) => void; timer: NodeJS.Timeout };

/** The error in the extension's reply, if it is one. */
export function errorOf(reply: Reply): Error | null {
  if (reply.needsSite) return new SiteNotApproved(reply.needsSite, reply.embeddedIn);
  if (reply.code === "stopped") return new BrowserStopped(reply.error);
  if (reply.code === "noTab") return new TabGone(reply.error);
  return reply.error ? new Error(reply.error) : null;
}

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
      let reply: Reply;
      try {
        reply = JSON.parse(line) as Reply;
      } catch {
        fail(new BrowserStopped("Chrome sent something unreadable."));
        return void socket.destroy();
      }
      if (reply.fatal) { fail(new BrowserStopped(reply.fatal)); continue; }
      // A late answer to a request that timed out, or to an earlier agent, has no one waiting.
      const w = reply.id ? waiting.get(reply.id) : undefined;
      if (!w) continue;
      waiting.delete(reply.id!);
      clearTimeout(w.timer);
      const error = errorOf(reply);
      if (error) w.reject(error);
      else w.resolve(reply.result as never);
    }
  });
  socket.on("error", (err) => fail(new BrowserStopped(`The connection to Chrome broke: ${err.message}`)));
  socket.on("close", () => fail(new BrowserStopped("Chrome closed the connection.")));

  return {
    send<T>(action: string, params: Record<string, unknown> = {}) {
      if (dead) return Promise.reject(dead);
      const id = randomUUID();
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error(`Chrome did not answer "${action}" in time. It may still have happened: read the page to find out before you repeat it.`));
        }, timeoutMs);
        waiting.set(id, { resolve, reject, timer });
        socket.write(`${JSON.stringify({ id, action, params })}\n`);
      });
    },
    close: () => socket.end(),
  };
}
