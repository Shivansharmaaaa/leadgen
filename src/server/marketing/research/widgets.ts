import type { Page } from "./html";

/**
 * Products we can recognise from the address a page loads them from.
 *
 * Only addresses count. A sentence that mentions a product, or a plain link to
 * the company that makes it, doesn't show the business uses it.
 */
type Product = { name: string; kind: "booking" | "chat" | "ai"; hosts: string[]; /** Must also appear in the address. */ path?: RegExp; /** A link to it is the product itself. */ link?: true };

const PRODUCTS: Product[] = [
  { name: "Schedule Engine", kind: "booking", hosts: ["scheduleengine.net", "scheduler.servicetitan.com"] },
  { name: "ServiceTitan", kind: "booking", hosts: ["static.servicetitan.com", "go.servicetitan.com"], path: /webscheduler|scheduler|book/i },
  { name: "Housecall Pro", kind: "booking", hosts: ["book.housecallpro.com", "online-booking.housecallpro.com"] },
  { name: "Jobber", kind: "booking", hosts: ["clienthub.getjobber.com"], path: /booking/i },
  { name: "Workiz", kind: "booking", hosts: ["online-booking.workiz.com"] },
  { name: "ServiceM8", kind: "booking", hosts: ["book.servicem8.com"] },
  { name: "Calendly", kind: "booking", hosts: ["calendly.com"] },
  { name: "Acuity", kind: "booking", hosts: ["acuityscheduling.com"] },
  { name: "Square Appointments", kind: "booking", hosts: ["squareup.com", "square.site"], path: /appointments|book/i },
  { name: "Setmore", kind: "booking", hosts: ["setmore.com"] },
  { name: "SimplyBook.me", kind: "booking", hosts: ["simplybook.me", "simplybook.it"] },
  { name: "Zenbooker", kind: "booking", hosts: ["zenbooker.com"] },
  { name: "BookingKoala", kind: "booking", hosts: ["bookingkoala.com"] },

  { name: "WhatsApp", kind: "chat", hosts: ["wa.me", "api.whatsapp.com"], path: /\d{8}|send|message/i, link: true },
  { name: "Podium", kind: "chat", hosts: ["connect.podium.com"] },
  { name: "Chiirp", kind: "chat", hosts: ["chiirp.com"] },
  { name: "Tawk.to", kind: "chat", hosts: ["embed.tawk.to"] },
  { name: "Intercom", kind: "chat", hosts: ["widget.intercom.io", "js.intercomcdn.com"] },
  { name: "Drift", kind: "chat", hosts: ["js.driftt.com", "js.drift.com"] },
  { name: "LiveChat", kind: "chat", hosts: ["cdn.livechatinc.com"] },
  { name: "Tidio", kind: "chat", hosts: ["code.tidio.co"] },
  { name: "Crisp", kind: "chat", hosts: ["client.crisp.chat"] },
  { name: "Zendesk", kind: "chat", hosts: ["static.zdassets.com", "v2.zopim.com"] },
  { name: "Olark", kind: "chat", hosts: ["static.olark.com"] },
  { name: "JivoChat", kind: "chat", hosts: ["code.jivosite.com"] },
  { name: "HubSpot chat", kind: "chat", hosts: ["js.usemessages.com"] },
  { name: "HighLevel chat", kind: "chat", hosts: ["widgets.leadconnectorhq.com", "beta.leadconnectorhq.com"], path: /chat|loader\.js/i },
  { name: "Ngage", kind: "chat", hosts: ["messenger.ngageics.com"] },
  { name: "ApexChat", kind: "chat", hosts: ["apexchat.com", "blazeo.com"] },
  { name: "Broadly", kind: "chat", hosts: ["chat.broadly.com"] },
  { name: "Hatch", kind: "chat", hosts: ["usehatchapp.com"] },

  { name: "Avoca", kind: "ai", hosts: ["avoca.ai"] },
  { name: "Goodcall", kind: "ai", hosts: ["goodcall.com", "goodcall.ai"] },
  { name: "Rosie", kind: "ai", hosts: ["heyrosie.com"] },
  { name: "Sameday", kind: "ai", hosts: ["gosameday.com"] },
  { name: "Netic", kind: "ai", hosts: ["netic.ai"] },
  { name: "Numa", kind: "ai", hosts: ["numa.com"] },
];

const under = (host: string, list: string[]) => list.some((h) => host === h || host.endsWith(`.${h}`));

/** These load other scripts later, so what the HTML doesn't show may still be there. */
const LOADERS = ["cdn.segment.com", "tags.tiqcdn.com", "assets.adobedtm.com"];
/** Tag Manager proper. Its sibling /gtag/js only measures visits. */
const isLoader = (u: URL) => under(u.hostname, LOADERS) || (under(u.hostname, ["googletagmanager.com"]) && /^\/gtm/.test(u.pathname));

/** Full addresses written inside a script, including "//host/x" and "https:\/\/host". */
function inlineAddresses(code: string): URL[] {
  const out: URL[] = [];
  for (const m of code.replace(/\\\//g, "/").matchAll(/\/\/([a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,5})(\/[^\s"'`<>\\)]{0,200})?/gi)) {
    if (out.length >= 2000) break;
    try { out.push(new URL(`https://${m[1]}${m[2] ?? "/"}`)); } catch { /* not an address */ }
  }
  return out;
}

export type Widget = { name: string; kind: Product["kind"]; address: string };

export function findWidgets(page: Page): { widgets: Widget[]; loader: string | null } {
  const parse = (list: string[]) => list.flatMap((h) => { try { return [new URL(h)]; } catch { return []; } });
  const loaded = [...parse(page.embeds), ...inlineAddresses(page.inline)];
  const linked = parse(page.links.map((l) => l.href));
  const found = new Map<string, Widget>();
  let loader: string | null = null;
  const look = (urls: URL[], isLink: boolean) => {
    for (const u of urls) {
      if (!isLink && isLoader(u)) loader ??= u.hostname;
      for (const p of PRODUCTS) {
        if (found.has(p.name) || !under(u.hostname, p.hosts) || (p.path && !p.path.test(u.pathname + u.hostname))) continue;
        // "Book online" is often just a link. A link to the maker's home page, or to a chat product, proves nothing.
        if (isLink && !p.link && (p.kind !== "booking" || u.pathname.length < 2 && !/^book|booking/.test(u.hostname))) continue;
        found.set(p.name, { name: p.name, kind: p.kind, address: `${u.hostname}${u.pathname}`.slice(0, 100) });
      }
    }
  };
  look(loaded, false);
  look(linked, true);
  return { widgets: [...found.values()], loader };
}
