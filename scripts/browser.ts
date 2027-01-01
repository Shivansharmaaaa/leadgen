import { appendFileSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { getProvider } from "@/server/agent/providers";
import { printable, runBrowserTask } from "@/server/browser/agent";
import { connectBridge } from "@/server/browser/bridge";
import { EXTENSION_DIR, installHost } from "@/server/browser/setup";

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

mkdirSync("data", { recursive: true });
const log = (entry: Record<string, unknown>) => {
  appendFileSync("data/browser-log.jsonl", `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
  if (entry.event === "tool") {
    console.log(printable(`  · ${entry.name} ${JSON.stringify(entry.input)}${entry.error ? ` ✗ ${entry.error}` : ""}`));
  }
};

const ask = async (question: string) => {
  // Nobody there to answer is a no.
  if (!process.stdin.isTTY) { console.log(`\n${question} no (not a terminal)`); return false; }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.on("SIGINT", () => process.exit(130));
  const answer = await rl.question(`\n${question} [y/N] `);
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
};

try {
  const bridge = await connectBridge();
  const provider = getProvider();
  if (!provider.productionGrade) console.log(`Using ${provider.model}, a local model: expect mistakes. Set ANTHROPIC_API_KEY for Claude.`);
  const answer = await runBrowserTask(task, { provider, bridge, ask, log });
  console.log(`\n${answer.split("\n").map(printable).join("\n")}`);
  bridge.close();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
