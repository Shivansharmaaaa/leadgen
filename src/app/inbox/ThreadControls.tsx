"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import a from "../_app/app.module.css";
import s from "./inbox.module.css";

async function post(body: unknown): Promise<{ error?: string }> {
  try {
    const res = await fetch("/api/inbox", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    // The names of the laws mean nothing to the person reading it.
    return res.ok ? data : { error: data.error?.replace(/ \([A-Z/]+\)/, "") ?? "That didn't work. Reload the page and try again." };
  } catch {
    return { error: "No connection. Nothing was sent." };
  }
}

const Problem = ({ text }: { text?: string }) => <p role="alert" className={text ? s.problem : undefined} style={text ? undefined : { margin: 0 }}>{text}</p>;

export function TakeoverButton({ conversationId, aiPaused }: {
  conversationId: string; aiPaused: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [problem, setProblem] = useState<string>();

  return (
    <>
      <button
        className={a.quiet}
        disabled={pending}
        onClick={() =>
          start(async () => {
            setProblem((await post({ action: aiPaused ? "release" : "takeover", conversationId })).error);
            router.refresh();
          })
        }
      >
        {pending ? "One moment…" : aiPaused ? "Hand back to the assistant" : "Take over"}
      </button>
      <Problem text={problem} />
    </>
  );
}

/** Erase on request (UK GDPR Art. 17): asks first, because it can't be undone. */
export function EraseButton({ contactId, name }: { contactId: string; name: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [problem, setProblem] = useState<string>();
  return (
    <>
      <button
        className={a.danger}
        disabled={pending}
        onClick={() => {
          if (!window.confirm(
            `Erase ${name}? Every message, call, lead and booking for them is deleted, and they ` +
            `are kept on a do-not-contact list (as a one-way hash) so they're never contacted again. ` +
            `This can't be undone.`)) return;
          start(async () => {
            const { error } = await post({ action: "erase_contact", contactId });
            setProblem(error);
            // The address names a conversation that no longer exists.
            if (error) router.refresh(); else router.replace("/inbox");
          });
        }}
      >
        {pending ? "Erasing…" : `Erase ${name}`}
      </button>
      <Problem text={problem} />
    </>
  );
}

export function ReplyBox({ conversationId, aiPaused }: { conversationId: string; aiPaused: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [pending, start] = useTransition();
  const [problem, setProblem] = useState<string>();

  return (
    <form
      className={s.reply}
      onSubmit={(e) => {
        e.preventDefault();
        if (!value.trim()) return;
        start(async () => {
          const { error } = await post({ action: "reply", conversationId, body: value });
          setProblem(error);
          if (!error) setValue("");
          router.refresh();
        });
      }}
    >
      <label className={a.field}>Your reply
        <textarea rows={3} value={value} onChange={(e) => setValue(e.target.value)} disabled={pending} />
      </label>
      {!aiPaused && <p className={a.hint} style={{ margin: 0 }}>Sending this takes the conversation over from the assistant.</p>}
      <Problem text={problem} />
      <div><button type="submit" className={a.button} disabled={pending || !value.trim()}>{pending ? "Sending…" : "Send"}</button></div>
    </form>
  );
}

/**
 * A reply the assistant wrote and did not send. The owner can send it, fix it,
 * or throw it away, and the reason stays in view while they decide. On a call
 * it has already been said, so there is nothing to send.
 */
export function HeldDraft({ messageId, body, why, detail, spoken }: {
  messageId: string; body: string; why: string; detail?: string; spoken: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(body);
  const [pending, start] = useTransition();
  const [problem, setProblem] = useState<string>();

  const act = (payload: Record<string, unknown>) =>
    start(async () => { setProblem((await post(payload)).error); router.refresh(); });

  return (
    <div>
      <h3>{spoken ? "Said on the call, and worth checking" : "Not sent yet. Check this reply"}</h3>
      <p className={s.why}>{why}{detail && <><br />Logged as: {detail}</>}</p>
      {editing
        ? <label className={a.field} style={{ margin: "12px 0" }}>The reply<textarea rows={4} value={draft} onChange={(e) => setDraft(e.target.value)} /></label>
        : <p>{draft}</p>}
      <div className={s.controls}>
        {!spoken && (
          <button className={a.button} disabled={pending || !draft.trim()}
            onClick={() => act({ action: "approve_draft", messageId, ...(editing && draft !== body ? { body: draft } : {}) })}>
            {editing ? "Send this version" : "Send it"}
          </button>
        )}
        {!spoken && !editing && <button className={a.quiet} disabled={pending} onClick={() => setEditing(true)}>Change it</button>}
        <button className={a.danger} disabled={pending} onClick={() => act({ action: "discard_draft", messageId })}>{spoken ? "Checked, clear it" : "Throw away"}</button>
      </div>
      <Problem text={problem} />
    </div>
  );
}
