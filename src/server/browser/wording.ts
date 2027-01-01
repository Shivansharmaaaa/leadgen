/** How pages are judged and shown to the owner. Everything here treats page text as hostile. */

/** Kept the same as siteOf in browser/extension/background.js. */
export function siteOf(url: string): string | null {
  const u = URL.canParse(url) ? new URL(url) : null;
  return u && /^https?:$/.test(u.protocol) ? u.host.replace(/^www\./, "") : null;
}

/** Control, direction, unassigned and blank-looking characters. */
const UNSEEN = /[\p{C}\p{Zl}\p{Zp}\u034F\u115F\u1160\u2800\u3164\uFFA0]/u;
const UNSEEN_RUN = new RegExp(`${UNSEEN.source}+`, "gu");

/** Page text must not be able to move the cursor or hide words in the owner's terminal. */
export const printable = (s: string) => s.replace(UNSEEN_RUN, " ");

/** Words from a page, for a question: one line, short, and unable to close their own quotes. */
export function quoted(s: string, max = 120): string {
  // Accents piled on one letter would draw over the lines around it.
  const clean = printable(s.normalize("NFKC")).replace(/(\p{M}{2})\p{M}+/gu, "$1").replace(/\s+/g, " ").replace(/["“”„‟«»＂]/g, "'").trim();
  const letters = [...clean];
  return `"${letters.length > max ? `${letters.slice(0, max).join("")}…` : clean || "(no name)"}"`;
}

/** An address for a question. */
export const shownUrl = (url: string) => {
  const clean = printable(url);
  return clean.length > 1500 ? `${clean.slice(0, 1500)}… (and ${clean.length - 1500} more characters)` : clean;
};

/** Text about to be typed, with everything that would not show made visible. */
export const shownText = (s: string) =>
  JSON.stringify(s).replace(new RegExp(UNSEEN.source, "gu"), (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

/** Lower case, without accents, look-alike forms or hidden characters. */
const flat = (s: string) => s.normalize("NFKD").replace(/[\p{M}\p{Cf}\u034F]/gu, "").toLowerCase();

const words = (list: string) => list.trim().split(/\s*\n\s*|\s*,\s*/).join("|").replaceAll(" ", "[\\s_-]*");
const RISKY_WORDS = words(`
  send, submit, buy, pay, order, check out, purchase, delete, remove, unsubscribe, subscribe, cancel, confirm, log out, log off, sign out, sign off
  publish, post, accept, approve, transfer, deactivate, disable, revoke, erase, reject, decline, opt out
  enviar, comprar, pagar, pedir, eliminar, borrar, suprimir, cancelar, confirmar, cerrar sesion, publicar, aceptar, aprobar, transferir, suscribirse
  envoyer, acheter, payer, commander, supprimer, effacer, annuler, confirmer, deconnexion, se deconnecter, publier, accepter, approuver, virement, s'abonner, se desabonner, desabonner
  senden, absenden, kaufen, bezahlen, bestellen, loschen, loeschen, entfernen, abbrechen, stornieren, kundigen, kuendigen, bestatigen, bestaetigen, abmelden, veroffentlichen, akzeptieren, zustimmen, uberweisen, ueberweisen, abonnieren
  excluir, apagar, remover, encomendar, sair, encerrar sessao, aceitar, aprovar, assinar
  invia, inviare, acquista, paga, pagare, ordina, elimina, eliminare, cancella, rimuovi, annulla, conferma, esci, pubblica, accetta, approva, trasferisci, iscriviti
  verzenden, versturen, kopen, betalen, verwijderen, wissen, annuleren, bevestigen, uitloggen, afmelden, publiceren, accepteren, goedkeuren, overmaken
`);
const RISKY_NAME = new RegExp(`(?<!\\p{L})(${RISKY_WORDS})(?!\\p{L})`, "u");
/** In an address these mean something wherever they stand... */
const RISKY_IN_URL = new RegExp(`(?<![a-z])(${words(`
  delete, remove, unsubscribe, log out, log off, sign out, sign off, check out, purchase, confirm, cancel, opt out, deactivate, revoke
  eliminar, borrar, cerrar sesion, supprimer, desabonner, deconnexion, loschen, loeschen, abmelden, kuendigen, excluir, elimina, verwijderen, uitloggen
`)})(?![a-z])`);
/** ...and these only on their own: /pay, but not /how-to-pay-less. Not /blog/post or ?order=asc. */
const RISKY_PART = new RegExp(`(^|[/?&=;])(${RISKY_WORDS.split("|").filter((w) => w !== "post" && w !== "order").join("|")}|verify|activate|add[_-]?to[_-]?cart)([/?&=;.]|$)`, "u");
const ACTION_PARAM = /[?&;](action|cmd|do|op)=./;

/** A link that by its name may do more than show a page. One that cannot be judged counts as one. */
export function riskyName(name: string): boolean {
  const plain = flat(name);
  return RISKY_NAME.test(plain) || /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(plain);
}

export function riskyUrl(url: string): boolean {
  const u = new URL(url);
  let path = u.pathname + u.search + u.hash;
  // Escapes can be nested to hide a word.
  for (let i = 0; i < 4; i++) {
    try {
      const next = decodeURIComponent(path);
      if (next === path) break;
      path = next;
    } catch { break; /* malformed escapes: judge it as written */ }
  }
  path = flat(path);
  return RISKY_IN_URL.test(path) || RISKY_PART.test(path) || ACTION_PARAM.test(path);
}

/** A payment card number, whatever the field it is meant for is called. */
export function hasCardNumber(text: string): boolean {
  return [...text.normalize("NFKC").matchAll(/(?<!\d)[2-6](?:[\s\p{Pd}.]?\d){12,18}(?!\d)/gu)].some(([match]) => {
    const digits = match.replace(/\D/g, "").split("").reverse().map(Number);
    return digits.reduce((sum, d, i) => sum + (i % 2 ? (d * 2 > 9 ? d * 2 - 9 : d * 2) : d), 0) % 10 === 0;
  });
}
