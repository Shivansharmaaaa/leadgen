import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { BrowserStopped, type Bridge } from "./bridge";

export const EXTENSION_DIR = resolve("browser/extension");

/** Chrome derives an extension's id from the public key in its manifest. */
export function extensionId(): string {
  const { key } = JSON.parse(readFileSync(join(EXTENSION_DIR, "manifest.json"), "utf8")) as { key: string };
  const hex = createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
}

/** Chrome keeps running the extension it loaded, whatever the files say now. */
export async function checkVersion(bridge: Bridge) {
  const { version } = JSON.parse(readFileSync(join(EXTENSION_DIR, "manifest.json"), "utf8")) as { version: string };
  const loaded = await bridge.send<string>("version").catch((err) => { if (err instanceof BrowserStopped) throw err; return "an older one"; });
  if (loaded !== version) {
    throw new Error(`Chrome has version ${loaded} of the Leadgen extension loaded, and this is ${version}. Reload it on chrome://extensions, then try again.`);
  }
}

/** Install the native host for one Chrome data folder, open to our extension only. */
export function installHost(
  // shortcut: macOS Chrome only, add the other paths when someone runs this elsewhere
  chromeDir = join(homedir(), "Library/Application Support/Google/Chrome"),
  home = homedir(),
) {
  const dir = join(home, ".leadgen");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700); // it may already exist, open to others
  copyFileSync(resolve("browser/host.mjs"), join(dir, "host.mjs"));
  // Chrome starts programs without the shell's PATH, so name node in full.
  const launcher = join(dir, "host.sh");
  const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
  writeFileSync(launcher, `#!/bin/sh\nexport HOME=${quote(home)}\nexec ${quote(process.execPath)} ${quote(join(dir, "host.mjs"))}\n`);
  chmodSync(launcher, 0o700);

  const hosts = join(chromeDir, "NativeMessagingHosts");
  mkdirSync(hosts, { recursive: true });
  const manifest = join(hosts, "com.leadgen.browser.json");
  writeFileSync(manifest, `${JSON.stringify({
    name: "com.leadgen.browser",
    description: "Leadgen browser agent",
    path: launcher,
    type: "stdio",
    allowed_origins: [`chrome-extension://${extensionId()}/`],
  }, null, 2)}\n`);
  return manifest;
}
