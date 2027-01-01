/**
 * Turns a page into text, links and script addresses. Nothing is run.
 *
 * Hand-written so it stays linear on hostile input: each step either moves
 * forward or gives up. It is not a full HTML parser, and doesn't need to be.
 */
export type Link = { href: string; text: string };
export type Page = {
  url: string; truncated: boolean;
  title: string; description: string; siteName: string; headings: string[];
  /** Visible text, one block per line. */
  text: string;
  links: Link[];
  /** Addresses of scripts and frames, and of hosts the page warms up for them. */
  embeds: string[];
  /** Code inside the page, only ever searched for known product addresses. */
  inline: string;
  /** Objects from schema.org JSON-LD, flattened. */
  data: Record<string, unknown>[];
  /** A form with a message box. */
  form: boolean;
  /** An address the site hides from bots. Left hidden. */
  hiddenEmail: boolean;
};

const MAX_TAG = 64_000, MAX_TEXT = 400_000, MAX_INLINE = 1_000_000, MAX_LINKS = 1500;
const INLINE_TAGS = new Set(["a", "abbr", "b", "bdi", "cite", "em", "font", "i", "img", "ins", "mark", "s", "small", "span", "strong", "sub", "sup", "time", "u", "wbr"]);
const SKIP = new Set(["style", "template", "svg", "noscript"]);

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”",
  copy: "©", reg: "®", trade: "™", bull: "•", middot: "·", hellip: "…", pound: "£", eacute: "é", commat: "@", period: ".", colon: ":", sol: "/", plus: "+", lpar: "(", rpar: ")", num: "#",
};
export function entities(s: string): string {
  return s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));?/gi, (all, dec, hex, name) => {
    if (name) return NAMED[name.toLowerCase()] ?? all;
    const n = dec ? Number(dec) : parseInt(hex, 16);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "";
  });
}

/** Half of a character pair breaks encoders, and cutting text can leave one. */
export const whole = (s: string) => s.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");

/** Control characters, terminal codes and invisible direction marks go; spaces collapse. */
export const clean = (s: string, max = 200): string =>
  whole(s.replace(/[\u0000-\u001f\u007f-\u009f\u00a0\u2028\u2029]+/g, " ").replace(/[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]+/g, "").replace(/ {2,}/g, " ").trim().slice(0, max));

/** Where the tag ends. Quotes only count as a value's, or one stray quote would swallow the page. */
function tagEnd(html: string, from: number): number {
  const limit = Math.min(html.length, from + MAX_TAG);
  for (let i = from; i < limit; i++) {
    const c = html[i];
    if (c === ">") return i;
    if (c !== "=") continue;
    let j = i + 1;
    while (j < limit && /\s/.test(html[j])) j++;
    if (html[j] === '"' || html[j] === "'") {
      const close = html.indexOf(html[j], j + 1);
      if (close < 0 || close >= limit) break;
      i = close;
    } else i = j - 1;
  }
  return html.indexOf(">", from);
}

function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  for (const m of tag.matchAll(/([^\s=>"'/]{1,100})(?:\s{0,20}=\s{0,20}(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    const key = m[1].toLowerCase();
    if (!(key in out)) out[key] = entities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

export function parsePage(html: string, url: string, truncated = false): Page {
  const page: Page = { url, truncated, title: "", description: "", siteName: "", headings: [], text: "", links: [], embeds: [], inline: "", data: [], form: false, hiddenEmail: false };
  const text: string[] = [], inline: string[] = [];
  let size = 0, inlineSize = 0, base = url, inForm = false;
  let link: { href: string; parts: string[] } | null = null, heading: string[] | null = null;
  const add = (raw: string) => {
    if (!raw || size > MAX_TEXT) return;
    const t = entities(raw.slice(0, MAX_TEXT)).replace(/\s+/g, " ");
    size += t.length;
    text.push(t);
    link?.parts.push(t);
    heading?.push(t);
  };
  const absolute = (href: string) => { try { return new URL(href.trim(), base).href; } catch { return null; } };
  const endLink = () => {
    if (link && page.links.length < MAX_LINKS) page.links.push({ href: link.href, text: clean(link.parts.join(""), 120) });
    link = null;
  };

  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) { add(html.slice(i)); break; }
    if (lt > i) add(html.slice(i, lt));
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    if (!/[a-z/!?]/i.test(html[lt + 1] ?? "")) { add("<"); i = lt + 1; continue; }
    const end = tagEnd(html, lt + 1);
    if (end < 0) break;
    const tag = html.slice(lt + 1, Math.min(end, lt + MAX_TAG));
    i = end + 1;
    const closing = tag[0] === "/";
    const name = /^\/?([a-z][a-z0-9-]{0,30})/i.exec(tag)?.[1].toLowerCase() ?? "";
    if (!name) continue;
    if (!INLINE_TAGS.has(name)) text.push("\n");

    if (closing) {
      if (name === "a") endLink();
      if (name === "form") inForm = false;
      if (/^h[1-3]$/.test(name) && heading) { page.headings.push(clean(heading.join(""), 200)); heading = null; }
      continue;
    }
    if (SKIP.has(name) || name === "script" || name === "title") {
      const close = new RegExp(`</${name}`, "gi");
      close.lastIndex = i;
      const stop = close.exec(html)?.index ?? html.length;
      const body = html.slice(i, stop);
      i = stop;
      if (name === "title") page.title ||= clean(entities(body.slice(0, 2000)), 300);
      if (name !== "script") continue;
      const a = attributes(tag.slice(6));
      // Speed plugins hold a script back by renaming its address.
      const src = (a.src || a["data-rocket-src"] || a["data-src"]) && absolute(a.src || a["data-rocket-src"] || a["data-src"]);
      if (src) page.embeds.push(src);
      if (/^application\/ld\+json/i.test(a.type ?? "")) readData(body, page.data);
      else if (inlineSize < MAX_INLINE) { inline.push(body.slice(0, MAX_INLINE - inlineSize)); inlineSize += body.length; }
      continue;
    }
    if (/^h[1-3]$/.test(name)) heading = [];
    if (name === "form") inForm = true;
    if (name === "textarea" && inForm) page.form = true;
    if (!["a", "iframe", "link", "meta", "base", "span", "img", "area"].includes(name)) continue;
    const a = attributes(tag.slice(name.length));
    if (a["data-cfemail"] || a.href?.includes("/cdn-cgi/l/email-protection")) page.hiddenEmail = true;
    if (name === "a") {
      endLink();
      const href = a.href && absolute(a.href);
      if (href) link = { href, parts: a["aria-label"] ? [`${a["aria-label"]} `] : [] };
    } else if (name === "iframe") {
      const src = (a.src || a["data-src"]) && absolute(a.src || a["data-src"]);
      if (src) page.embeds.push(src);
    } else if (name === "link") {
      const src = /\b(?:preload|modulepreload|preconnect|dns-prefetch)\b/i.test(a.rel ?? "") && a.href && absolute(a.href);
      if (src) page.embeds.push(src);
    } else if (name === "meta") {
      const key = (a.name || a.property || "").toLowerCase();
      if (key === "description") page.description ||= clean(a.content ?? "", 400);
      if (key === "og:site_name") page.siteName ||= clean(a.content ?? "", 100);
    } else if (name === "base" && a.href) base = absolute(a.href) ?? base;
  }
  endLink();
  page.text = text.join("").split("\n").map((l) => clean(l, 5000)).filter(Boolean).join("\n");
  page.inline = inline.join("\n");
  return page;
}

/** Every object in a JSON-LD block. Broken or enormous ones are ignored. */
function readData(body: string, out: Record<string, unknown>[]) {
  if (body.length > 300_000) return;
  let root: unknown;
  try { root = JSON.parse(body.replace(/^\s*<!--|-->\s*$/g, "").trim()); } catch { return; }
  const queue: unknown[] = [root];
  for (let n = 0; queue.length && n < 5000 && out.length < 500; n++) {
    const v = queue.shift();
    if (Array.isArray(v)) { for (const x of v.slice(0, 500)) queue.push(x); continue; }
    if (!v || typeof v !== "object") continue;
    out.push(v as Record<string, unknown>);
    queue.push(...Object.values(v).slice(0, 200).filter((x) => x && typeof x === "object"));
  }
}
