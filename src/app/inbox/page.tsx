import Link from "next/link";
import { getInbox, type InboxView } from "@/server/queries/dashboard";
import { SOURCE_LABEL } from "@/server/queries/source-roi";
import { pageBusiness } from "@/server/auth/viewer";
import { NoBusiness, Shell } from "../_app/Shell";
import a from "../_app/app.module.css";
import { TakeoverButton, ReplyBox, HeldDraft, EraseButton } from "./ThreadControls";
import { whyHandedOver, whyHeld } from "./words";
import s from "./inbox.module.css";

export const dynamic = "force-dynamic";

const HOW: Record<string, string> = { ...SOURCE_LABEL, voice: "Phone call", sms: "Text", webchat: "Website chat", gbp_review: "Google review" };

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ c?: string; view?: string }> }) {
  const { c, view: wanted } = await searchParams;
  const view: InboxView = wanted === "attention" || wanted === "waiting" ? wanted : "all";
  const b = await pageBusiness(c ? `/inbox?c=${encodeURIComponent(c)}` : "/inbox");
  const data = b && await getInbox(b.tenant.slug, c, view);
  if (!data) return <NoBusiness />;

  const operator = b.viewer.kind === "operator";
  const when = (d: Date) => d.toLocaleString("en-US", { timeZone: data.tenant.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const name = (x: { displayName: string | null; primaryPhone: string | null; primaryEmail: string | null }) => x.displayName ?? x.primaryPhone ?? x.primaryEmail ?? "Someone new";
  const inView = (v: InboxView, id?: string) => `/inbox?${new URLSearchParams({ ...(id ? { c: id } : {}), ...(v === "all" ? {} : { view: v }) })}`;
  const tab = (v: InboxView, label: string) => <Link href={inView(v)} aria-current={view === v ? "true" : undefined}>{label}</Link>;
  const { open } = data;

  return (
    <Shell b={b} at="/inbox" title="Inbox" sub="Every call, text, email and chat, one conversation per person.">
      <nav aria-label="Which conversations" className={s.views}>
        {tab("all", "All")}{tab("waiting", `Waiting for you (${data.waitingCount})`)}{tab("attention", `Worth a look (${data.attentionCount})`)}
      </nav>
      {data.list.length === 0 && !open ? (
        <p className={a.clear}>{view === "all" ? "No conversations yet. The first call, text or chat will show up here."
          : view === "waiting" ? "Nobody is waiting for you." : "Nothing looks missed in the last 30 days."}</p>
      ) : (
        <div className={s.both} data-chosen={data.chosen}>
          <ul className={`${s.list} ${s.side}`} aria-label="Conversations">
            {data.list.map(({ conversation, contact, waiting, holding, last }) => (
              <li key={conversation.id}>
                <Link href={inView(view, conversation.id)} aria-current={open?.conversation.id === conversation.id ? "true" : undefined}
                  data-needs={waiting ? "" : undefined} data-held={holding ? "" : undefined}>
                  <span className={s.top}><strong>{name(contact)}</strong><small>{when(conversation.lastMessageAt)}</small></span>
                  <span className={s.last}>{last?.direction !== "outbound" ? "" : last.status === "held_for_review" || last.status === "failed" ? "Not sent: " : "Replied: "}{last?.body || "No messages"}</span>
                  {(waiting || holding) && <span className={s.tag}>{holding ? "A reply to check" : "Waiting for you"}</span>}
                </Link>
              </li>
            ))}
          </ul>

          {open && (
            <section className={s.thread} aria-label={`Conversation with ${name(open.contact)}`}>
              <Link href={inView(view)} className={s.back}>Back to all conversations</Link>
              <header className={s.who}>
                <h2 className={/^\+/.test(name(open.contact)) ? a.digits : undefined}>{name(open.contact)}</h2>
                <p>
                  {HOW[open.conversation.channel] ?? open.conversation.channel}.{" "}
                  {open.conversation.aiPaused ? "You have this conversation, so the assistant is staying quiet." : "The assistant is answering."}
                  {open.contact.smsConsent && " Agreed to get texts."}
                </p>
                <div className={s.controls}>
                  {open.contact.primaryPhone && !open.contact.doNotContact && (
                    // A lead that couldn't be texted (no written consent) can still be phoned by a person.
                    <a className={a.button} href={`tel:${open.contact.primaryPhone}`}>Call {open.contact.primaryPhone}</a>
                  )}
                  <TakeoverButton conversationId={open.conversation.id} aiPaused={open.conversation.aiPaused} />
                </div>
              </header>
              {open.contact.doNotContact && <p className={`${a.notice} ${a.bad}`}><strong>They asked not to be contacted.</strong> You can only answer if they write to you again.</p>}
              {open.waiting && (
                <p className={`${a.notice} ${a.bad}`}>
                  <strong>Waiting for you.</strong> {open.waiting.handedOver ? whyHandedOver(open.waiting.reason ?? undefined) : "They wrote after you took over."} Answer them, or hand them back to the assistant, to clear this.
                </p>
              )}
              {open.missed.length > 0 && <p className={a.notice}><strong>Worth a look.</strong> {open.missed.join(" ")}</p>}

              <ul className={s.messages}>
                {open.messages.map((m) => {
                  const reason = typeof m.meta?.holdReason === "string" ? m.meta.holdReason : undefined;
                  if (m.status === "held_for_review") {
                    return (
                      <li key={m.id} className={`${s.ours} ${s.held}`}>
                        <HeldDraft messageId={m.id} body={m.body} why={whyHeld(reason)} detail={operator ? reason : undefined} spoken={m.meta?.alreadySpoken === true} />
                      </li>
                    );
                  }
                  const ours = m.direction === "outbound";
                  return (
                    <li key={m.id} className={ours ? `${s.ours} ${m.authorType === "human" ? s.person : ""}` : undefined}>
                      <small>
                        {ours ? (m.authorType === "human" ? "Your team" : "Assistant") : name(open.contact)}, {when(m.createdAt)}
                        {m.status === "failed" && !m.meta?.alreadySpoken && <strong style={{ color: "var(--danger)" }}> Not sent</strong>}
                      </small>
                      <p>{m.body || "(empty)"}</p>
                    </li>
                  );
                })}
              </ul>
              <ReplyBox key={open.conversation.id} conversationId={open.conversation.id} aiPaused={open.conversation.aiPaused} />
              {b.role === "owner" && (
                <details className={`${a.fold} ${s.erase}`}>
                  <summary><h3>Erase this person</h3></summary>
                  <div><p>If they ask you to delete what you hold on them. Every message, call, lead and booking goes, and it can&apos;t be undone.</p>
                    <EraseButton contactId={open.contact.id} name={name(open.contact)} /></div>
                </details>
              )}
            </section>
          )}
        </div>
      )}
    </Shell>
  );
}
