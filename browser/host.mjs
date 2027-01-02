// Native messaging host. Chrome starts this and talks to it over stdio (a
// 4-byte length, then JSON); the browser agent talks to it over a Unix socket
// (one JSON object per line). It only relays: the rules live at the two ends.
//
// `npm run browser:setup` copies this file to ~/.leadgen, because macOS can
// refuse a Chrome child process access to a project under ~/Desktop.
import { chmodSync, mkdirSync, unlinkSync } from "node:fs";
import net from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

const DIR = join(homedir(), ".leadgen");
const SOCKET = join(DIR, "browser.sock");
/** Chrome's own limit on a message from a native host. */
const MAX_TO_CHROME = 1024 * 1024;

// Nothing made here is for other users, not even for a moment.
process.umask(0o077);

let client = null;

function toChrome(text) {
  const body = Buffer.from(text, "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([head, body]));
}

let inbox = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  inbox = Buffer.concat([inbox, chunk]);
  while (inbox.length >= 4) {
    const size = inbox.readUInt32LE(0);
    if (inbox.length < 4 + size) return;
    client?.write(`${inbox.toString("utf8", 4, 4 + size)}\n`);
    inbox = inbox.subarray(4 + size);
  }
});

const server = net.createServer((socket) => {
  // One agent at a time: two would fight over the same tabs.
  if (client) {
    socket.on("error", () => {});
    socket.end(`${JSON.stringify({ fatal: "Another browser agent is already running." })}\n`);
    return;
  }
  client = socket;
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    buffer += chunk;
    if (buffer.length > MAX_TO_CHROME / 4) return void socket.destroy();
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      try {
        JSON.parse(line);
      } catch {
        return void socket.destroy();
      }
      toChrome(line);
    }
  });
  socket.on("error", () => {});
  socket.on("close", () => {
    client = null;
    toChrome(JSON.stringify({ action: "release" }));
  });
});

/** True when another live host (a second browser or profile) has the socket. */
function inUse() {
  return new Promise((resolve) => {
    const probe = net.connect(SOCKET);
    probe.on("connect", () => { probe.destroy(); resolve(true); });
    probe.on("error", () => resolve(false));
  });
}

function stop() {
  if (server.listening) server.close();
  client?.destroy();
  process.exit(0);
}
process.stdin.on("end", stop);
process.stdout.on("error", stop);
process.on("SIGTERM", stop);

mkdirSync(DIR, { recursive: true, mode: 0o700 });
chmodSync(DIR, 0o700);
if (await inUse()) {
  console.error("Another browser already has the Leadgen bridge open.");
  process.exit(1);
}
try { unlinkSync(SOCKET); } catch { /* none left behind */ }
server.on("error", (err) => { console.error(err.message); process.exit(1); });
server.listen(SOCKET, () => chmodSync(SOCKET, 0o600));
