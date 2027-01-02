"use client";

import { useRef, useState } from "react";
import type { VoiceOption } from "@/server/voice/voices";
import { chooseVoice, forgetVoice, hearVoice, makeVoice, type ActionState } from "./actions";
import { button, quiet, tick } from "../_app/styles";

const READ = "Hi, thanks for calling! Yeah, no problem at all, I can sort that out for you. Oh no, since last night? That sounds miserable. Okay, let me have a look at what we've got. I can do Tuesday at ten, or Wednesday afternoon if that's easier. Does that work? Brilliant. Can I grab your name? Lovely, you're all booked in. Give us a ring if anything changes, and have a great day!";

/** Every voice, each with a button to hear it, and a way to make one from a recording. */
export function VoicePicker({ options, unclear, current, own, standard }: { options: VoiceOption[]; unclear: string[]; current: string; own: boolean; standard: string }) {
  const [picked, setPicked] = useState(current), [state, setState] = useState<ActionState>(), [busy, setBusy] = useState("");
  const [agreed, setAgreed] = useState(false), [seconds, setSeconds] = useState<number | null>(null);
  const player = useRef<HTMLAudioElement | null>(null), recorder = useRef<MediaRecorder | null>(null);

  const hear = async (id: string) => {
    setBusy(id); setState(undefined); player.current?.pause();
    const wav = await hearVoice(id).catch(() => null);
    setBusy("");
    if (!wav) return setState({ error: "That voice isn't available right now." });
    player.current = new Audio(`data:audio/wav;base64,${wav}`);
    void player.current.play().catch(() => {});
  };
  const run = async (name: string, work: () => Promise<ActionState>) => {
    setBusy(name);
    setState(await work().catch(() => ({ error: "That didn't work. Try again." })));
    setBusy("");
  };
  const make = (audio: Blob) => run("make", async () => {
    const form = new FormData();
    form.set("recording", audio); form.set("agreed", agreed ? "yes" : "");
    const r = await makeVoice(form);
    if (r?.saved) { setPicked("own"); void hear("own"); }
    return r;
  });
  const record = async () => {
    if (recorder.current?.state === "recording") return recorder.current.stop();
    let mic: MediaStream;
    try { mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
    catch { return setState({ error: "The microphone is blocked. Allow it in the address bar, then try again." }); }
    const parts: Blob[] = [], r = new MediaRecorder(mic), from = Date.now();
    const clock = setInterval(() => { const s = Math.round((Date.now() - from) / 1000); setSeconds(s); if (s >= 60) r.stop(); }, 250);
    r.ondataavailable = (e) => parts.push(e.data);
    r.onstop = () => { clearInterval(clock); mic.getTracks().forEach((t) => t.stop()); setSeconds(null); void make(new Blob(parts)); };
    recorder.current = r; setState(undefined); r.start();
  };

  const all = own ? [{ id: "own", label: "Your own voice", group: "Yours" }, ...options] : options;
  return (
    <div style={{ display: "grid", gap: 18 }}>
      {[...new Set(all.map((v) => v.group))].map((group) => (
        <fieldset key={group} style={{ border: 0, margin: 0, padding: 0 }}>
          <legend style={{ fontWeight: 700, padding: 0, marginBottom: 6 }}>{group}</legend>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))", gap: 6 }}>
            {all.filter((v) => v.group === group).map((v) => (
              <div key={v.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "2px 10px", background: picked === v.id ? "var(--yolk)" : "var(--panel)", border: "1px solid var(--border)" }}>
                <label style={tick}>
                  <input type="radio" name="voice" checked={picked === v.id} onChange={() => setPicked(v.id)} />
                  <span>{v.label}{unclear.includes(v.id) && <small style={{ display: "block" }}>Less clear in English</small>}</span>
                </label>
                <button type="button" style={quiet} disabled={Boolean(busy)} onClick={() => hear(v.id)} aria-label={`Hear ${v.label}`}>{busy === v.id ? "…" : "Hear"}</button>
              </div>
            ))}
          </div>
        </fieldset>
      ))}
      <div><button type="button" style={button} disabled={Boolean(busy)} onClick={() => run("save", () => chooseVoice(picked))}>{busy === "save" ? "Saving…" : "Use this voice"}</button></div>

      <details>
        <summary style={{ cursor: "pointer", fontWeight: 700, minHeight: 44 }}>{own ? "Record your own voice again" : "Use your own voice"}</summary>
        <p style={{ margin: "0 0 10px" }}>Read this aloud, the way you&apos;d talk to a customer, somewhere quiet. It takes about 30 seconds.</p>
        <blockquote style={{ margin: "0 0 12px", padding: 16, background: "var(--panel)", borderLeft: "6px solid var(--yolk)", lineHeight: 1.6 }}>{READ}</blockquote>
        <label style={tick}><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>This is my own voice, or the person speaking has agreed to it answering calls for this business.</span></label>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", marginTop: 10 }}>
          <button type="button" style={button} disabled={!agreed || (Boolean(busy) && seconds === null)} onClick={record}>{busy === "make" ? "Making the voice…" : seconds === null ? "Record" : `Stop (${seconds} seconds)`}</button>
          <label>or a recording you have <input type="file" accept="audio/*" disabled={!agreed || Boolean(busy)} onChange={(e) => { const f = e.target.files?.[0]; if (f) void make(f); }} /></label>
          {own && <button type="button" style={quiet} disabled={Boolean(busy)} onClick={() => run("forget", async () => { const r = await forgetVoice(); if (r?.saved) setPicked(standard); return r; })}>Delete my voice</button>}
        </div>
        <p style={{ color: "var(--muted)", fontSize: 15 }}>The recording isn&apos;t kept, only the voice made from it. Callers are still told they&apos;re talking to an AI assistant when they ask.</p>
      </details>
      <div role="status">{state?.error && <span style={{ color: "var(--danger)" }}>{state.error}</span>}{state?.saved && <span style={{ color: "var(--accent)" }}>{state.saved}</span>}</div>
    </div>
  );
}
