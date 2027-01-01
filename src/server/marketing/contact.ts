import { playsFor, type Play } from "./plays";

/**
 * Which route section 12.0 of docs/MASTER_PROMPT.md leaves open, per country.
 *
 * It reads the basis a person recorded and never invents one. Anything it
 * doesn't recognise is "don't contact". It only advises: nothing in
 * src/server/marketing can send.
 */
export type Route = { channel: "email" | "contact form" | "phone, by a person" | null; rule: string };

const no = (rule: string): Route => ({ channel: null, rule });
/** "No 'no solicitation' notice". A bare "no-solicitation notice" means the opposite. */
const NO_NOTICE = /\b(?:no|without an?) ["'“‘]?no[- ](?:solicitation|unsolicited)/i;

export function contactRoute(p: { country: string; publicEmail: string | null; phone: string | null; lawfulBasis: string | null }): Route {
  const basis = p.lawfulBasis;
  if (!basis) return no("No lawful basis is recorded.");

  if (/\bhuman phone call\b/i.test(basis) && p.phone && ["US", "CA", "GB"].includes(p.country)) {
    return { channel: "phone, by a person", rule: `A person may call, never the AI or a recording. Check the ${p.country === "GB" ? "TPS and CTPS registers" : "do-not-call rules"} first.` };
  }
  if (p.country === "US") {
    if (/\bCAN-SPAM\b/i.test(basis) && p.publicEmail) {
      return { channel: "email", rule: "CAN-SPAM: real sender and postal address, honest subject, working opt-out." };
    }
    if (/\bcontact form\b/i.test(basis) && NO_NOTICE.test(basis)) {
      return { channel: "contact form", rule: "By hand, and only while the site has no \"no solicitation\" notice." };
    }
  }
  if (p.country === "GB" && p.publicEmail) {
    if (/\b(?:sole trader|partnership)\b/i.test(basis)) return no("UK sole traders and partnerships need consent first.");
    if (/\b(?:ltd|limited|plc|llp)\b/i.test(basis)) {
      return { channel: "email", rule: "UK incorporated business: opt-out in every email, and a legitimate-interest assessment on file." };
    }
    return no("UK email needs proof that the business is a Ltd, PLC or LLP.");
  }
  if (p.country === "CA" && p.publicEmail) {
    return /\bpublished\b/i.test(basis) && NO_NOTICE.test(basis) && /\b(?:relevant|role)\b/i.test(basis)
      ? { channel: "email", rule: "CASL implied consent: keep the page that shows the address as evidence." }
      : no("Canada needs all three recorded: address published, no \"no unsolicited email\" notice, relevant to their role.");
  }
  return no("The recorded basis doesn't clearly allow a route.");
}

/** Approaches that go straight to the business need an open route. The rest never message it first. */
const NEEDS: Partial<Record<Play["channel"], Route["channel"][]>> = {
  email: ["email", "contact form"], video: ["email", "contact form"],
  human_call: ["phone, by a person"], in_person: ["email", "contact form", "phone, by a person"],
};

/** Plays this prospect's trade, country and recorded basis all allow. */
export function allowedPlays(p: Parameters<typeof contactRoute>[0] & { trade: string | null }, signals: string[]): Play[] {
  const { channel } = contactRoute(p);
  return playsFor({ trade: p.trade ?? "", country: p.country, signals }).filter((play) => NEEDS[play.channel]?.includes(channel) ?? true);
}
