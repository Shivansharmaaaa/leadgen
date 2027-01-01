import { appendFileSync, chmodSync, mkdirSync } from "node:fs";
import { getProvider } from "@/server/agent/providers";
import { runBrowserTask } from "@/server/browser/agent";
import { askOwner } from "@/server/browser/ask";
import { connectBridge, type Bridge } from "@/server/browser/bridge";
import { checkVersion, EXTENSION_DIR, installHost } from "@/server/browser/setup";
import { printable } from "@/server/browser/wording";

/**
 * The browser agent, in the owner's own Chrome.
 *
 *   npm run browser:setup            once: installs the native host
 *   npm run browser -- "the task"    asks before new sites, clicks and typing
 */
const task = process.argv.slice(2).join(" ").trim();

if (task === "--setup") {
  console.log(`Installed ${installHost()}

Now add the extension to Chrome (once):
  1. Open chrome://extensions and turn on "Developer mode"
  2. Click "Load unpacked" and choose ${EXTENSION_DIR}`);
  process.exit(0);
}
if (!task) {
  console.error('Usage: npm run browser -- "what to do"');
  process.exit(1);
}

const LOG = "data/browser-log.jsonl";
mkdirSync("data", { recursive: true });
appendFileSync(LOG, "", { mode: 0o600 });
chmodSync(LOG, 0o600); // it may already exist, readable by others
const log = (entry: Record<string, unknown>) => {
  appendFileSync(LOG, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  if (entry.event === "tool") {
    console.log(printable(`  · ${entry.name} ${JSON.stringify(entry.input)}${entry.error ? ` ✗ ${entry.error}` : ""}`));
  }
};

let bridge: Bridge | undefined;
try {
  bridge = await connectBridge();
  await checkVersion(bridge);
  const provider = getProvider();
  if (!provider.productionGrade) console.log(`Using ${provider.model}, a local model: expect mistakes. Set ANTHROPIC_API_KEY for Claude.`);
  const { done, answer } = await runBrowserTask(task, { provider, bridge, ask: askOwner, log });
  console.log(`\n${done ? "Done." : "Not finished."}\n${answer.split("\n").map(printable).join("\n")}`);
  if (!done) process.exitCode = 1;
} catch (err) {
  console.error(printable(err instanceof Error ? err.message : String(err)));
  process.exitCode = 1;
} finally {
  bridge?.close(); // an open connection would keep the command running
}
