import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { isPrivateAddress } from "@/server/features/webhooks";
import { whole } from "./html";

/**
 * Reads public pages politely, and only public ones.
 *
 * The addresses come from a list someone made and from redirects a stranger
 * controls, so every hop is checked: http(s), standard port, no login in the
 * address, and a resolved IP that is public. The IP check runs inside the
 * connection's own lookup, so what is checked is what is connected to.
 *
 * It sends no cookies, runs no scripts, and treats a refusal as a refusal.
 */

/** Honest and generic: says it is a bot, names nobody. */
export const BOT = "SiteResearchBot";
const USER_AGENT = `${BOT}/1.0 (automated; reads a few public pages; obeys robots.txt)`;

const MAX_REDIRECTS = 4;
/** A site asking for longer gaps than this is left after its home page. */
export const MAX_CRAWL_DELAY_MS = 10_000;

/* ── which addresses are public ─────────────────────────────────────────── */

/** Reserved ranges the webhook guard doesn't list, and IPv6 forms that carry an IPv4 address. */
const RESERVED = new BlockList();
for (const [net, bits] of [["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24]] as const) {
  RESERVED.addSubnet(net, bits, "ipv4");
}
/** Everything outside 2000::/3 is refused below. These are the special parts inside it. */
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) RESERVED.addSubnet(net, bits, "ipv6");

export function isBlockedAddress(ip: string): boolean {
  const family = isIP(ip);
  if (!family || isPrivateAddress(ip)) return true;
  if (family === 4) return RESERVED.check(ip, "ipv4");
  return !/^[23][0-9a-f]{3}:/i.test(ip) || RESERVED.check(ip, "ipv6");
}

/* ── robots.txt ─────────────────────────────────────────────────────────── */

export type Robots = { allowed: (path: string) => boolean; delayMs: number };
const ALL: Robots = { allowed: () => true, delayMs: 0 };
const NONE: Robots = { allowed: () => false, delayMs: 0 };

const normal = (s: string) => s.replace(/[^\x00-\x7f]+/g, (c) => encodeURIComponent(whole(c))).replace(/%[0-9a-f]{2}/gi, (c) => c.toUpperCase());

/** `*` and a final `$`, matched piece by piece so a hostile rule can't make it slow. */
function ruleMatches(rule: string, path: string): boolean {
  const anchored = rule.endsWith("$");
  const [first, ...rest] = (anchored ? rule.slice(0, -1) : rule).split("*");
  if (!path.startsWith(first)) return false;
  let at = first.length;
  const last = anchored ? rest.pop() : undefined;
  for (const piece of rest) {
    const found = path.indexOf(piece, at);
    if (found < 0) return false;
    at = found + piece.length;
  }
  if (!anchored) return true;
  return last === undefined ? at === path.length : path.length - last.length >= at && path.endsWith(last);
}

/** RFC 9309: our own group if there is one, else `*`; the longest rule wins, and Allow wins a tie. */
export function parseRobots(text: string): Robots {
  type Group = { rules: { allow: boolean; path: string }[]; delay: number };
  const groups = new Map<string, Group>();
  let agents: string[] = [], open = false;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/).slice(0, 5000)) {
    const line = raw.split("#", 1)[0], colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase(), value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (!open) agents = [];
      open = true;
      agents.push(value.toLowerCase());
      if (!groups.has(value.toLowerCase())) groups.set(value.toLowerCase(), { rules: [], delay: 0 });
      continue;
    }
    if (key !== "allow" && key !== "disallow" && key !== "crawl-delay") continue;
    open = false;
    for (const a of agents) {
      const g = groups.get(a)!;
      if (key === "crawl-delay") g.delay = Math.max(g.delay, Number(value) > 0 ? Number(value) * 1000 : 0);
      else if (value) g.rules.push({ allow: key === "allow", path: normal(value) });
    }
  }
  const group = groups.get(BOT.toLowerCase()) ?? groups.get("*");
  if (!group) return ALL;
  return {
    delayMs: group.delay,
    allowed(path) {
      const p = normal(path);
      let best = { allow: true, length: -1 };
      for (const r of group.rules) {
        if (r.path.length < best.length || (r.path.length === best.length && !r.allow) || !ruleMatches(r.path, p)) continue;
        best = { allow: r.allow, length: r.path.length };
      }
      return best.allow;
    },
  };
}

/* ── fetching ───────────────────────────────────────────────────────────── */

export type Fetched =
  | { ok: true; url: string; html: string; truncated: boolean }
  /** `stop`: the site said no, so ask it for nothing else. */
  | { ok: false; reason: string; stop: boolean };

export type FetchOptions = {
  delayMs?: number; timeoutMs?: number; maxBytes?: number;
  /** For tests, which serve pages from this machine. Nothing in the app passes these. */
  test?: { lookup: (host: string) => string; blocked: (ip: string) => boolean; port: number };
};

type Raw = { status: number; headers: IncomingMessage["headers"]; body: Buffer; truncated: boolean };
const REDIRECT = new Set([301, 302, 303, 307, 308]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, "");

class Refused extends Error {
  constructor(message: string, readonly stop = false) { super(message); }
}

export class Fetcher {
  private readonly delayMs: number;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly test: FetchOptions["test"];
  private readonly queue = new Map<string, Promise<unknown>>();
  private readonly lastAt = new Map<string, number>();
  private readonly robots = new Map<string, Promise<Robots>>();

  constructor(o: FetchOptions = {}) {
    this.delayMs = o.delayMs ?? 1500;
    this.timeoutMs = o.timeoutMs ?? 10_000;
    this.maxBytes = o.maxBytes ?? 2_000_000;
    this.test = o.test;
  }

  /** One HTML page. `within` decides which addresses still count as the same site. */
  async page(start: string, within: (u: URL) => boolean): Promise<Fetched> {
    try {
      let url = this.check(start);
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        if (!within(url)) throw new Refused(`it leads to another site (${url.hostname})`);
        const robots = await this.robotsFor(url);
        if (!robots.allowed(url.pathname + url.search)) throw new Refused("robots.txt asks bots not to read it");
        const res = await this.get(url, "text/html,application/xhtml+xml", robots.delayMs);
        if (REDIRECT.has(res.status) && res.headers.location) {
          url = this.check(new URL(res.headers.location, url).href);
          continue;
        }
        if ([401, 403, 407, 429, 451, 503].includes(res.status)) throw new Refused(`the site refused it (HTTP ${res.status})`, true);
        if (res.status !== 200) throw new Refused(`HTTP ${res.status}`);
        const type = String(res.headers["content-type"] ?? "");
        if (type && !/^\s*(?:text\/html|application\/xhtml\+xml)/i.test(type)) throw new Refused("it is not a web page");
        const html = decode(res.body, type, res.truncated);
        if (isChallenge(html)) throw new Refused("the site asks visitors to prove they are human", true);
        return { ok: true, url: url.href, html, truncated: res.truncated };
      }
      throw new Refused("too many redirects");
    } catch (err) {
      return { ok: false, reason: explain(err), stop: err instanceof Refused && err.stop };
    }
  }

  /** The gap the site asks for, once its robots.txt has been read. */
  async crawlDelay(url: string): Promise<number> {
    return (await this.robotsFor(this.check(url))).delayMs;
  }

  private check(raw: string): URL {
    let url: URL;
    try { url = new URL(raw); } catch { throw new Refused("the address is not valid"); }
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Refused("only http and https are read");
    if (url.username || url.password) throw new Refused("the address holds a login");
    if (url.port && Number(url.port) !== this.test?.port) throw new Refused("it uses an unusual port");
    const host = url.hostname.replace(/^\[|\]$/g, "");
    // A literal IP never reaches the connection's lookup, so it is checked here.
    if (isIP(host) ? this.blocked(host) : !host.includes(".")) throw new Refused("it is not a public address");
    url.hash = "";
    return url;
  }

  private blocked(ip: string) { return (this.test?.blocked ?? isBlockedAddress)(ip); }

  /** A missing file allows everything. A refused or broken one allows nothing. */
  private robotsFor(url: URL): Promise<Robots> {
    const known = this.robots.get(url.origin);
    if (known) return known;
    const read = (async (): Promise<Robots> => {
      let at = new URL("/robots.txt", url);
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const res = await this.get(at, "text/plain", 0);
        if (REDIRECT.has(res.status) && res.headers.location) { at = this.check(new URL(res.headers.location, at).href); continue; }
        if (res.status === 200) return parseRobots(res.body.subarray(0, 500_000).toString("utf8"));
        return res.status >= 400 && res.status < 500 && ![401, 403, 429].includes(res.status) ? ALL : NONE;
      }
      return NONE;
    })();
    this.robots.set(url.origin, read);
    return read;
  }

  /** One request at a time per host, with a gap after each. */
  private get(url: URL, accept: string, siteDelay: number): Promise<Raw> {
    const host = bareHost(url.hostname);
    const run = (this.queue.get(host) ?? Promise.resolve()).then(async () => {
      const last = this.lastAt.get(host);
      if (last !== undefined) await sleep(Math.max(0, last + Math.max(this.delayMs, Math.min(siteDelay, MAX_CRAWL_DELAY_MS)) - Date.now()));
      try { return await this.request(url, accept); } finally { this.lastAt.set(host, Date.now()); }
    });
    this.queue.set(host, run.catch(() => {}));
    return run;
  }

  private request(url: URL, accept: string): Promise<Raw> {
    const lookup: LookupFunction = (host, options, callback) => {
      const done = (err: NodeJS.ErrnoException | null, list: LookupAddress[]) => {
        if (err) return callback(err, "", 0);
        if (!list.length || list.some((a) => this.blocked(a.address))) return callback(new Refused("it is not a public address"), "", 0);
        if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
        callback(null, list[0].address, list[0].family);
      };
      if (this.test) { const address = this.test.lookup(host); return done(null, [{ address, family: isIP(address) }]); }
      dnsLookup(host, { ...options, all: true }, (err, list) => done(err, list as LookupAddress[]));
    };
    return new Promise((resolve, reject) => {
      const transport = url.protocol === "https:" ? httpsRequest : httpRequest;
      const req = transport(url, {
        // A fresh connection each time, so the lookup above always runs.
        method: "GET", lookup, agent: false,
        headers: { "user-agent": USER_AGENT, accept, "accept-encoding": "gzip, deflate, br", "accept-language": "en" },
      });
      // The whole request, not idle time: a page that drips a byte a second still ends.
      const timer = setTimeout(() => finish(new Refused("it took too long")), this.timeoutMs);
      const finish = (err: Error | null, raw?: Raw) => {
        clearTimeout(timer);
        if (err) reject(err); else resolve(raw!);
        req.destroy();
      };
      req.on("error", finish);
      req.on("response", (res) => {
        const status = res.statusCode ?? 0, headers = res.headers;
        if (status !== 200) return finish(null, { status, headers, body: Buffer.alloc(0), truncated: false });
        const encoding = String(headers["content-encoding"] ?? "identity").trim().toLowerCase();
        const unzip = encoding === "gzip" || encoding === "x-gzip" ? createGunzip() : encoding === "br" ? createBrotliDecompress() : encoding === "deflate" ? createInflate() : null;
        if (!unzip && encoding !== "identity" && encoding !== "") return finish(new Refused("it uses an unknown compression"));
        const out = unzip ? res.pipe(unzip) : res;
        const chunks: Buffer[] = [];
        let size = 0;
        // Counted after unpacking, so a tiny file can't unfold into a huge one.
        out.on("data", (c: Buffer) => {
          chunks.push(c);
          size += c.length;
          if (size > this.maxBytes) { unzip?.destroy(); finish(null, { status, headers, body: Buffer.concat(chunks).subarray(0, this.maxBytes), truncated: true }); }
        });
        out.on("end", () => finish(null, { status, headers, body: Buffer.concat(chunks), truncated: false }));
        out.on("error", finish);
        res.on("aborted", () => finish(new Refused("the connection was cut off")));
      });
      req.end();
    });
  }
}

/** The byte-order mark, then the header, then the page's own tag, then UTF-8 if it is valid. */
export function decode(body: Buffer, contentType: string, truncated = false): string {
  const bom = body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf ? "utf-8" : body[0] === 0xff && body[1] === 0xfe ? "utf-16le" : body[0] === 0xfe && body[1] === 0xff ? "utf-16be" : null;
  const named = /charset\s{0,5}=\s{0,5}["']?([\w-]{1,40})/i;
  const label = bom ?? named.exec(contentType)?.[1] ?? named.exec(body.subarray(0, 2048).toString("latin1"))?.[1];
  if (label) {
    try { return new TextDecoder(label).decode(body); } catch { /* an encoding nobody knows: work it out below */ }
  }
  // stream forgives a character cut in half by the size limit.
  try { return new TextDecoder("utf-8", { fatal: true }).decode(body, { stream: truncated }); } catch { return new TextDecoder("windows-1252").decode(body); }
}

const isChallenge = (html: string) => /<title>\s{0,20}(?:just a moment|attention required|access denied|are you a robot|robot challenge screen|pardon our interruption)/i.test(html.slice(0, 20_000)) ||
  (html.length < 20_000 && /cf-challenge|_Incapsula_Resource|px-captcha|sgcaptcha/i.test(html));

function explain(err: unknown): string {
  if (err instanceof Refused) return err.message;
  const code = (err as NodeJS.ErrnoException)?.code ?? "";
  if (/ENOTFOUND|EAI_AGAIN/.test(code)) return "the name does not resolve";
  if (/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO/.test(code)) return "its security certificate has a problem";
  return `it could not be read${/^[A-Z_0-9]+$/.test(code) ? ` (${code})` : ""}`;
}
