"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

async function post(body: unknown): Promise<{ error?: string }> {
  try {
    const res = await fetch("/api/inbox", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return res.ok ? data : { error: data.error ?? "That didn't work. Reload the page and try again." };
  } catch {
    return { error: "No connection. Nothing was sent." };
  }
}

const Problem = ({ text }: { text?: string }) =>
  <p role="alert" style={{ color: "var(--danger)", fontSize: 13, margin: text ? "8px 0 0" : 0, width: "100%" }}>{text}</p>;

export function TakeoverButton({ conversationId, aiPaused }: {
  conversationId: string; aiPaused: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();

  return (
    <button
      disabled={pending}
      onClick={() =>
        start(async () => {
          await post({ action: aiPaused ? "release" : "takeover", conversationId });
          router.refresh();
        })
      }
      style={{
        fontSize: 11, padding: "3px 10px", borderRadius: 20,
        background: "transparent", color: aiPaused ? "var(--accent)" : "var(--warn)",
        border: `1px solid ${aiPaused ? "var(--accent)" : "var(--warn)"}`,
        opacity: pending ? 0.5 : 1,
      }}
    >
      {pending ? "…" : aiPaused ? "hand back to AI" : "take over"}
    </button>
  );
}

/** Erase on request (UK GDPR Art. 17): asks first, because it can't be undone. */
export function EraseButton({ contactId, name }: { contactId: string; name: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      disabled={pending}
      onClick={() => {
        if (!window.confirm(
          `Erase ${name}? Every message, call, lead and booking for them is deleted, and they ` +
          `are kept on a do-not-contact list (as a one-way hash) so they're never contacted again. ` +
          `This can't be undone.`)) return;
        start(async () => {
          await post({ action: "erase_contact", contactId });
          router.refresh();
        });
      }}
      style={{
        fontSize: 11, padding: "3px 10px", borderRadius: 20, background: "transparent",
        color: "var(--danger)", border: "1px solid var(--danger)", opacity: pending ? 0.5 : 1,
      }}
    >
      {pending ? "…" : "erase"}
    </button>
  );
}

export function ReplyBox({ conversationId }: { conversationId: string }) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [pending, start] = useTransition();
  const [problem, setProblem] = useState<string>();

  return (
    <form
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
      style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}
    >
      <input
        aria-label="Your reply"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Reply as a human — this pauses the AI on this thread"
        disabled={pending}
        style={{
          flex: 1, padding: "10px 13px", borderRadius: 9, fontSize: 14,
          border: "1px solid var(--border)", background: "var(--bg)", color: "var(--text)",
        }}
      />
      <button
        type="submit"
        disabled={pending || !value.trim()}
        style={{
          padding: "10px 18px", borderRadius: 9, fontSize: 14,
          border: "1px solid var(--accent)", background: "var(--accent-dim)",
          color: "var(--accent)", opacity: pending || !value.trim() ? 0.4 : 1,
        }}
      >
        {pending ? "sending…" : "Send"}
      </button>
      <Problem text={problem} />
    </form>
  );
}

/**
 * A draft the guardrails stopped. The reviewer can send it, fix it, or bin it —
 * and the reason it was held stays visible while they decide.
 */
export function HeldDraft({ messageId, body, reason }: {
  messageId: string; body: string; reason?: string;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(body);
  const [pending, start] = useTransition();
  const [problem, setProblem] = useState<string>();

  const act = (payload: Record<string, unknown>) =>
    start(async () => { setProblem((await post(payload)).error); router.refresh(); });

  return (
    <div style={{
      border: "1px dashed var(--danger)", borderRadius: 11,
      padding: 12, background: "#1c1314",
    }}>
      <div style={{ fontSize: 11, color: "var(--danger)", marginBottom: 8 }}>
        ⛔ held by guardrail{reason ? ` — ${reason}` : ""}
      </div>

      {editing ? (
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={3}
          style={{
            width: "100%", padding: 10, borderRadius: 8, fontSize: 14,
            fontFamily: "inherit", resize: "vertical",
            border: "1px solid var(--border)", background: "var(--bg)", color: "var(--text)",
          }}
        />
      ) : (
        <div style={{ fontSize: 14, lineHeight: 1.45, whiteSpace: "pre-wrap" }}>{draft}</div>
      )}

      <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
        <Action
          label={editing ? "Send edited" : "Approve & send"}
          tone="accent"
          disabled={pending}
          onClick={() => act({
            action: "approve_draft", messageId,
            ...(editing && draft !== body ? { body: draft } : {}),
          })}
        />
        {!editing && (
          <Action label="Edit" tone="muted" disabled={pending} onClick={() => setEditing(true)} />
        )}
        <Action label="Discard" tone="danger" disabled={pending}
                onClick={() => act({ action: "discard_draft", messageId })} />
      </div>
      <Problem text={problem} />
    </div>
  );
}

function Action({ label, tone, disabled, onClick }: {
  label: string; tone: "accent" | "muted" | "danger"; disabled: boolean; onClick: () => void;
}) {
  const colour = tone === "accent" ? "var(--accent)" : tone === "danger" ? "var(--danger)" : "var(--muted)";
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        fontSize: 12, padding: "5px 12px", borderRadius: 7,
        background: "transparent", color: colour,
        border: `1px solid ${colour}`, opacity: disabled ? 0.4 : 1,
      }}
    >{label}</button>
  );
}
