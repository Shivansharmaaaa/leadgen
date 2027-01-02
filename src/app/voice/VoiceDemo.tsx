"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  classifyInterruption, continuesTurn, endpointDelayMs, holdReply, isLasting, joinTurn, keepsOpening, newVoice, trackVoice, turnEndWaitMs, maybeEcho, stripEcho,
} from "./turn-taking";
import { OwnRecogniser } from "./own-recogniser";
import { readAhead, wavPieces } from "@/server/voice/pcm";

/** Kept in step with WARM_PHRASES in tts/server.py so these are pre-rendered. */
const FILLERS = [
  "One second.", "Let me check.", "Let me see.", "Bear with me.",
  "Just a sec.", "Let me just have a look.", "Okay, one moment.", "Hmm, let me check that.",
];

/** Sound put by before going on, when the voice is made slower than it plays. */
const REFILL_S = 0.15;

const SIGNAL_COLOUR: Record<string, string> = {
  "mic": "var(--muted)",
  "parakeet": "var(--accent)",
  "low confidence": "var(--danger)",
  "backchannel": "var(--accent)",
  "barge-in": "var(--warn)",
  "endpointing": "var(--muted)",
  "continued": "var(--accent)",
  "filler": "var(--warn)",
};

type Turn = {
  who: "you" | "agent" | "system";
  text: string;
  tools?: { name: string; ok: boolean; ms: number }[];
  latencyMs?: number;
  held?: string | null;
};

const MIC_ERRORS: Record<string, string> = {
  "not-allowed": "Microphone permission is blocked. Click the lock icon in the address bar, allow the microphone, then reload.",
  "service-not-allowed": "Chrome's speech service is not allowed here. Check the site's microphone permission and reload.",
  "audio-capture": "No microphone could be opened. Check it is connected and not in use by another app, then reload.",
  "network": "Chrome's speech recogniser could not reach its service. Check your connection.",
};

export default function VoicePage() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [listening, setListening] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [interim, setInterim] = useState("");
  const [supported, setSupported] = useState(true);
  const [meta, setMeta] = useState<{ provider?: string; model?: string; productionGrade?: boolean }>({});
  const [ttsReady, setTtsReady] = useState<boolean | null>(null);
  const [sttReady, setSttReady] = useState<boolean | null>(null);
  /**
   * A live trace of the turn-taking layer.
   *
   * Backchannel detection, semantic endpointing and thinking fillers are all
   * invisible when they work — you notice them only by NOT being interrupted,
   * or by not hearing silence. Showing the decisions makes them checkable
   * rather than something to take on faith.
   */
  const [signals, setSignals] = useState<{ at: number; kind: string; detail: string }[]>([]);
  // Every signal is also sent to the server (data/voice-logs/<session>.jsonl):
  // "it ignores me sometimes" happens here, before a turn reaches the server,
  // and the panel only ever shows the last six.
  const logQueue = useRef<{ at: number; kind: string; detail: string }[]>([]);
  const note = useCallback((kind: string, detail: string) => {
    const ev = { at: Date.now(), kind, detail };
    logQueue.current.push(ev);
    setSignals((s) => [...s.slice(-5), ev]);
  }, []);

  const recognitionRef = useRef<any>(null);
  /** Our own recogniser, while it is the one in use. Null: the browser's is. */
  const own = useRef<OwnRecogniser | null>(null);
  /** Resolves to whether Parakeet is running, so the first press of the mic can wait for it. */
  const sttUp = useRef<Promise<boolean>>(Promise.resolve(false));
  const sessionIdRef = useRef<string>("");
  const businessRef = useRef("northside-hvac");
  const logRef = useRef<HTMLDivElement>(null);

  /** Keeps the mic alive across Chrome's automatic restarts. */
  const wantListening = useRef(false);
  /**
   * In-flight requests, kept apart by kind.
   *
   * There used to be one, and every send cancelled it — including speculative
   * guesses. So while the agent was writing a real reply, the caller's next
   * words started a background guess that cancelled the reply: the opener had
   * already played, and then nothing. A guess may now only cancel another
   * guess. Only a real committed turn supersedes a real reply.
   */
  const inflightReal = useRef<AbortController | null>(null);
  const inflightSpec = useRef<AbortController | null>(null);
  /** The utterance a speculative request was started for. */
  const speculatedFor = useRef<string | null>(null);
  /**
   * Sentences produced by a speculative turn, held back until the transcript
   * confirms the guess.
   *
   * Speculation is meant to hide latency by having the answer READY, not by
   * answering early. Speaking on a guess meant the agent talked over the
   * caller mid-sentence and then stopped and restarted when the real
   * transcript landed — worse than the delay it was avoiding.
   */
  /**
   * Each speculative request owns its own state. A single shared "confirmed"
   * flag meant that a new guess reset it while an earlier confirmed guess was
   * still speaking, and the rest of that reply went back into hiding.
   */
  /** `declined`: the server would not act on this guess (an opt-out). */
  type TurnState = {
    confirmed: boolean; held: { text: string; plan?: SpeechPlan; opener?: boolean }[]; declined: boolean; inboundId?: string;
    text: string;
    /** When the caller's turn was taken; absent if typed or an outbound call, which no speech continues. */
    at?: number;
    /** Where its audio starts in the ring. */
    start: number | null;
    /** When the first sentence of substance is heard. */
    answeredAt?: number;
    /** A tool with a lasting effect ran (a booking). */
    acted: boolean;
    /** The caller took the floor: the rest of this reply is not spoken. */
    muted: boolean;
    /** Its bubble, or that of the turn it continues, is on screen. */
    shown: boolean;
    /** Started as a guess, so the server withheld booking from it. */
    guessed: boolean;
    /** An earlier inbound message this turn replaces. */
    replaces?: string;
  };
  const newTurn = (text: string, over: Partial<TurnState> = {}): TurnState =>
    ({ confirmed: true, held: [], declined: false, text, start: null, acted: false, muted: false, shown: false, guessed: false, ...over });
  const currentSpec = useRef<TurnState | null>(null);
  /** The latest confirmed turn. */
  const live = useRef<TurnState | null>(null);
  /** A turn the caller is still adding to: the next commit sends both parts as one. */
  const reopened = useRef<TurnState | null>(null);
  const fillerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Bumped by stopSpeaking; speech queued under an older value is dropped. */
  const speechEpoch = useRef(0);
  const lastFiller = useRef<string | null>(null);

  /**
   * The turn being spoken, across Chrome's segments.
   *
   * Chrome marks a result "final" after its own short pause — often a breath
   * mid-sentence. Treating that as the end of the turn is what cut callers
   * off before they had finished. Finals are now only segments: they are
   * accumulated here, and the turn is committed by our own endpointing once
   * the caller has actually stopped.
   */
  const utterance = useRef("");
  const liveInterim = useRef("");
  /**
   * Chrome keeps refining a result after we commit on its interim text, then
   * sends the final as if new: "yes I am free right now" was answered twice,
   * and the second turn cut off the first reply at "Got it.". Per result
   * index: the transcript as committed, and the latest seen since.
   */
  const committedByIndex = useRef(new Map<number, string>());
  const latestByIndex = useRef(new Map<number, string>());
  const lastPending = useRef("");
  const lastSpeechAt = useRef(0);
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** A final heard over the agent and not acted on, in case it opens a real interruption. */
  const passedOver = useRef<{ text: string; at: number } | null>(null);
  /** The latest words the agent talked on through. Closing them later, in its silence, doesn't make them a turn. */
  const talkedThrough = useRef<{ index: number; text: string } | null>(null);
  /** This utterance began while the agent was audible. */
  const beganOverAgent = useRef(false);

  /**
   * Raw microphone audio for Parakeet, kept in a 60s ring at 16 kHz.
   * `written` counts every sample ever captured, so an utterance can be cut
   * out of the ring by absolute position however many times it has wrapped.
   */
  const RING = 16000 * 60;
  // Lazily allocated: `useRef(new Float32Array(...))` would build and throw
  // away a 3.8 MB buffer on every render.
  const ring = useRef<Float32Array | null>(null);
  const written = useRef(0);
  const utteranceStart = useRef<number | null>(null);
  const capture = useRef<{ ctx: AudioContext; stream: MediaStream } | null>(null);

  /**
   * Echo control. With our own recogniser the microphone has echo
   * cancellation, and the agent's own words are dropped from what is left.
   * With Chrome's, the Parakeet capture is raw, because cancellation starved
   * Chrome's recogniser, so it also hears the agent through the speakers. Two
   * defences there: the utterance is cut only from after the agent was last
   * audible, and a transcript that matches something the agent just said is
   * rejected. "AC" was replaced by the agent's own "Let's see." before this.
   */
  const agentAudibleUntil = useRef(0);
  const voice = useRef(newVoice());
  /** On the page clock: the last frame captured, and the last with the agent audible. */
  const lastFrameAt = useRef(-Infinity);
  const agentHeardAt = useRef(-Infinity);
  /** Kokoro's default speed (its TTS_SPEED); a sentence's planned rate multiplies it. */
  const engineSpeed = useRef(0.85);
  const spokenLog = useRef<{ text: string; at: number }[]>([]);
  /** The agent's own words already dropped from the transcript, while they are still arriving. */
  const echoHeard = useRef("");
  /**
   * Results that began while the agent was audible. Chrome can deliver the
   * final words of one seconds later, so the time they arrive proves nothing.
   */
  const overAgentIndex = useRef(new Set<number>());

  /**
   * Wake the voice, the recogniser and the LLM before the first word: idle,
   * they get paged out, and the first turn took 2.5 s + 7 s to recover. Again
   * when a call starts, because a page left open had gone cold: 11 s of silence.
   */
  const warm = useCallback(() => {
    void fetch("/api/voice/warm", { method: "POST" })
      .then((r) => r.json())
      .then((j: { results: { name: string; ok: boolean; ms: number }[] }) =>
        note("warm-up", j.results.map((r) => `${r.name} ${r.ok ? `${r.ms}ms` : "failed"}`).join(" · ")))
      .catch(() => note("warm-up", "failed"));
  }, [note]);

  useEffect(() => {
    sessionIdRef.current = `browser_${Math.random().toString(36).slice(2, 10)}`;

    const flushLog = () => {
      if (logQueue.current.length === 0) return;
      const events = logQueue.current.splice(0);
      void fetch("/api/voice/log", {
        method: "POST", headers: { "content-type": "application/json" }, keepalive: true,
        body: JSON.stringify({ sessionId: sessionIdRef.current, events }),
      }).catch(() => {});
    };
    const flushTimer = setInterval(flushLog, 2000);
    window.addEventListener("pagehide", flushLog);
    const stopLogging = () => {
      clearInterval(flushTimer);
      window.removeEventListener("pagehide", flushLog);
      flushLog();
    };

    warm();
    const SR =
      (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    // Our own recogniser works without it: the check below puts this back.
    if (!SR) { setSupported(false); return stopLogging; }

    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = "en-US";
    // Ask for alternatives so a low-confidence first guess can be replaced by
    // a better-scoring one, rather than being taken as what was said.
    rec.maxAlternatives = 3;
    recognitionRef.current = rec;
    return stopLogging;
  }, [warm]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: "smooth" });
  }, [turns, interim]);

  // A silent fallback to the browser voice is indistinguishable from "it just
  // sounds bad", so say which voice is actually in use.
  const checkVoice = useCallback(() => {
    fetch(`/api/voice/tts?tenant=${encodeURIComponent(businessRef.current)}`)
      .then((r) => r.json())
      .then((d) => {
        setTtsReady(Boolean(d?.ok));
        if (typeof d?.speed === "number") engineSpeed.current = d.speed;
      })
      .catch(() => setTtsReady(false));
  }, []);
  useEffect(() => {
    checkVoice();
    sttUp.current = fetch("/api/voice/stt").then((r) => r.json()).then((d) => Boolean(d?.ok)).catch(() => false);
    void sttUp.current.then((up) => { setSttReady(up); if (up) setSupported(true); });
  }, [checkVoice]);


  /**
   * Speak sentences in order as they stream in. Queued rather than fired
   * immediately, because speechSynthesis will talk over itself otherwise.
   */
  /**
   * Speak each sentence as it arrives, in order.
   *
   * Kokoro renders a sentence in well under the time the model takes to
   * generate the next one, so only the FIRST sentence pays the synthesis
   * cost — everything after it is already queued by the time the previous
   * clip finishes. Falls back to the browser's own voice if the local TTS
   * service is not running.
   */
  /**
   * Gapless playback.
   *
   * A reply is spoken as several clips — one per sentence — so that the first
   * sentence starts while the rest is still being generated. Playing them as
   * sequential <audio> elements leaves a pause at every comma and full stop,
   * which is what made the agent sound hesitant.
   *
   * Web Audio schedules each clip to begin exactly where the previous one
   * ends, on the audio clock rather than a JavaScript timer, so the seams are
   * inaudible. Synthesis for every sentence starts the moment its text
   * arrives, so only the first one ever waits — and the common openers are
   * pre-rendered server-side, so usually not even that.
   */
  /**
   * Prosodic pauses.
   *
   * Butting clips straight together removed the natural breaks in speech and
   * made the agent sound rushed. Human speech pauses roughly 100-300ms at a
   * comma or clause boundary and longer at a full stop, so the gap before the
   * next clip is set by the punctuation the previous one ended on. These are
   * deliberate and consistent, unlike the arbitrary padding the model emits,
   * which is still trimmed.
   */
  const PAUSE_AFTER = (sentence: string): number => {
    const end = sentence.trim().slice(-1);
    if (end === "." || end === "!") return 0.30;
    if (end === "?") return 0.34;   // a question hands over; leave a beat longer
    if (end === "," || end === ";" || end === ":") return 0.14;
    if (end === "—" || end === "-") return 0.18;
    return 0.22;
  };

  const audioCtx = useRef<AudioContext | null>(null);
  const nextStartAt = useRef(0);
  const scheduled = useRef<AudioBufferSourceNode[]>([]);
  const chain = useRef<Promise<void>>(Promise.resolve());
  /** Sentences queued but not yet on the timeline. */
  const pendingClips = useRef(0);
  const lastClip = useRef<{ text: string; endAt: number } | null>(null);

  const ctx = useCallback(() => {
    audioCtx.current ??= new (window.AudioContext ?? (window as any).webkitAudioContext)();
    if (audioCtx.current.state === "suspended") void audioCtx.current.resume();
    return audioCtx.current;
  }, []);

  /** Ends what is still being made for a reply that was stopped, so the next one doesn't wait for it. */
  const making = useRef(new AbortController());

  /** A sentence's sound as it arrives, at the page's own rate. Reading starts at once, whatever is playing. */
  const fetchSpeech = useCallback((text: string, speed?: number, exaggeration?: number) => {
    const rate = ctx().sampleRate, { signal } = making.current;
    return readAhead((async function* () {
      const res = await fetch("/api/voice/tts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, tenant: businessRef.current, ...(speed ? { speed } : {}), ...(exaggeration ? { exaggeration } : {}) }),
        signal,
      });
      if (!res.ok || !res.body) throw new Error(`speech answered ${res.status}`);
      yield* wavPieces(res.body, rate);
    })());
  }, [ctx]);

  const fallbackSpeak = useCallback((text: string) => {
    if (!("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    const voices = window.speechSynthesis.getVoices();
    const preferred =
      voices.find((v) => /Samantha|Ava|Allison|Serena|Daniel/i.test(v.name)) ??
      voices.find((v) => v.lang.startsWith("en"));
    if (preferred) u.voice = preferred;
    u.rate = 1.04;
    window.speechSynthesis.speak(u);
  }, []);

  /**
   * Queue a sentence. Synthesis begins immediately; scheduling is chained so
   * clips are appended to the timeline in the order they were spoken, however
   * the network returns them.
   */
  const enqueueSpeech = useCallback((text: string, plan?: SpeechPlan, opener = false, turn?: TurnState) => {
    // Audio still being synthesised when the caller cut in belongs to a reply
    // that was stopped; it must not play over the next one when it arrives.
    const epoch = speechEpoch.current;
    spokenLog.current = [...spokenLog.current.slice(-12), { text, at: Date.now() }];
    const queuedAt = performance.now();
    // The planned pace (voice/delivery.ts). Not on a fast-path opener: those
    // are pre-rendered at the default speed, and another speed would miss
    // that cache and cost the first word. Every other sentence follows its
    // plan, a safety warning first of all. A rate within 3% isn't worth a miss.
    const speed = plan && !opener && Math.abs(plan.rate - 1) >= 0.03
      ? Math.round(engineSpeed.current * plan.rate * 100) / 100 : undefined;
    // Same for emotion: Chatterbox pre-renders the openers at the user's own
    // setting (0.7), and a planned 0.75 would miss that cache too.
    const pending = fetchSpeech(text, speed, opener ? undefined : plan?.exaggeration);
    const answers = (inMs: number) => {
      if (turn && !opener) turn.answeredAt ??= performance.now() + inMs;
    };
    pendingClips.current += 1;
    let synthMs = 0;
    void pending.first.then(() => { synthMs = Math.round(performance.now() - queuedAt); });
    chain.current = chain.current.then(async () => {
      await pending.first;
      // The caller carried on after the turn was taken: don't start over them.
      const heldFrom = performance.now();
      while (epoch === speechEpoch.current && holdReply({
        resumed: voice.current.lastAt > (live.current?.at ?? -Infinity),
        quietMs: performance.now() - voice.current.lastAt,
        heldMs: performance.now() - heldFrom,
      })) await new Promise((r) => setTimeout(r, 50));
      if (epoch !== speechEpoch.current) return;
      // Where the next piece goes, in samples on the audio clock: a whole number, so no seam is heard.
      let at = 0;
      try {
        const ac = ctx();
        for await (const pcm of pending) {
          if (epoch !== speechEpoch.current) return;
          const buffer = ac.createBuffer(1, pcm.length, ac.sampleRate);
          buffer.getChannelData(0).set(Float32Array.from(pcm, (x) => x / 32768));
          const src = ac.createBufferSource();
          src.buffer = buffer;
          src.connect(ac.destination);
          const now = ac.currentTime;
          if (!at) {
            // Start where the last clip ends, or now if the queue has drained.
            const startAt = Math.max(now + 0.02, nextStartAt.current + (plan?.pauseBeforeMs ?? 0) / 1000);
            at = Math.ceil(startAt * ac.sampleRate);
            // How long after the text arrived this sentence is actually heard.
            const audibleIn = Math.round(performance.now() - queuedAt + (startAt - now) * 1000);
            note("voice", `"${text.slice(0, 22)}" heard after ${audibleIn}ms (first sound ${synthMs}ms${speed ? `, speed ${speed}` : ""}${plan ? `, ${plan.style}` : ""})`);
            answers((startAt - now) * 1000);
          } else if (at < (now + 0.005) * ac.sampleRate) {
            // It is made slower than it plays. One clear pause, rather than a stutter at every piece.
            note("voice", `"${text.slice(0, 22)}" ran dry for ${Math.round((now - at / ac.sampleRate) * 1000)}ms`);
            at = Math.ceil((now + REFILL_S) * ac.sampleRate);
          }
          src.start(at / ac.sampleRate);
          at += pcm.length;
          lastClip.current = { text, endAt: at / ac.sampleRate };
          nextStartAt.current = at / ac.sampleRate;
          scheduled.current.push(src);
          src.onended = () => {
            scheduled.current = scheduled.current.filter((x) => x !== src);
          };
        }
        if (!at) throw new Error("no sound came");
        nextStartAt.current += plan ? plan.pauseAfterMs / 1000 : PAUSE_AFTER(text);
      } catch {
        // Broken off halfway: saying it all again in another voice would be worse.
        if (at || epoch !== speechEpoch.current) return;
        answers(0);
        fallbackSpeak(text);
      }
    }).finally(() => {
      if (epoch === speechEpoch.current) pendingClips.current -= 1;
    });
  }, [ctx, fetchSpeech, fallbackSpeak, note]);

  /** True while agent audio is playing or scheduled to play. */
  const agentSpeaking = useCallback(() => {
    const ac = audioCtx.current;
    if (window.speechSynthesis?.speaking) return true;
    if (!ac) return false;
    return scheduled.current.length > 0 && nextStartAt.current > ac.currentTime;
  }, []);

  /** Stop whatever the agent is saying — the caller has started talking. */
  const stopSpeaking = useCallback(() => {
    speechEpoch.current += 1;
    making.current.abort();
    making.current = new AbortController();
    window.speechSynthesis?.cancel();
    for (const src of scheduled.current) { try { src.stop(); } catch { /* already ended */ } }
    scheduled.current = [];
    nextStartAt.current = 0;
    chain.current = Promise.resolve();
    pendingClips.current = 0;
    lastClip.current = null;
  }, []);

  /** Stop the agent and keep the rest of its reply unspoken. */
  const yieldFloor = useCallback(() => {
    stopSpeaking();
    if (fillerTimer.current) { clearTimeout(fillerTimer.current); fillerTimer.current = null; }
    // Muted, not aborted: a booking already under way must still be seen.
    if (live.current) live.current.muted = true;
    setThinking(false);
  }, [stopSpeaking]);

  /** Put the caller's words on screen, in place of the part they continue. */
  const showCaller = useCallback((turn: TurnState, text: string) => {
    const replace = turn.shown;
    turn.shown = true;
    setTurns((t) => {
      const i = replace ? t.map((x) => x.who).lastIndexOf("you") : -1;
      const kept = i < 0 ? t : [...t.slice(0, i), ...t.slice(i + 1).filter((x) => x.who === "system")];
      return [...kept, { who: "you", text }];
    });
  }, []);

  const send = useCallback(async (
    text: string,
    // `rerun`: the caller's bubble is already on screen (a released guess the
    // server then declined), so only the reply is still owed.
    opts: {
      speculative?: boolean; alternatives?: string[]; rerun?: boolean; discard?: string;
      /** The agent places the call and speaks first; `text` is unused. */
      outbound?: { name: string; interest: string };
      turn?: TurnState;
    } = {},
  ) => {
    const controller = new AbortController();
    if (opts.speculative) {
      inflightSpec.current?.abort();
      inflightSpec.current = controller;
    } else {
      inflightSpec.current?.abort();
      inflightSpec.current = null;
      inflightReal.current?.abort();
      inflightReal.current = controller;
    }

    // A guess that was answered but never confirmed must not stay in the
    // history: the model then sees itself replying twice to one turn.
    const prior = currentSpec.current;
    const discard = (opts.speculative && prior && !prior.confirmed ? prior.inboundId : undefined) ?? opts.discard;
    const turn = opts.turn ?? newTurn(text, { confirmed: !opts.speculative, guessed: Boolean(opts.speculative) });
    const spec = opts.speculative ? turn : null;
    if (spec) currentSpec.current = spec;

    if (!opts.speculative) {
      live.current = turn;
      reopened.current = null;
      if (!opts.rerun && !opts.outbound) showCaller(turn, text);
      setThinking(true);
    }

    /**
     * Thinking filler.
     *
     * When no canned opener matched, the line is silent until the model
     * produces its first sentence. People do not do that — they say "let me
     * see" and keep the floor. These are pre-rendered, so the filler itself
     * costs nothing, and it is cancelled the moment real speech is ready.
     */
    if (fillerTimer.current) clearTimeout(fillerTimer.current);
    let spokeFiller = false;
    if (!opts.speculative && !opts.outbound) {
      fillerTimer.current = setTimeout(() => {
        spokeFiller = true;
        const choices = FILLERS.filter((x) => x !== lastFiller.current);
        const f = choices[Math.floor(Math.random() * choices.length)];
        lastFiller.current = f;
        note("filler", `nothing ready at 700ms — said "${f}"`);
        enqueueSpeech(f);
      }, 700);
    }
    const cancelFiller = () => {
      if (fillerTimer.current) { clearTimeout(fillerTimer.current); fillerTimer.current = null; }
    };
    // A guess is silent, so it has no reason to cut the agent's last word.
    if (!opts.speculative) stopSpeaking();

    const tools: { name: string; ok: boolean; ms: number }[] = [];
    let spoken = "";
    let firstWordMs: number | null = null;
    let agentIndex = -1;

    try {
      const res = await fetch("/api/voice/stream", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId: sessionIdRef.current, text, tenant: businessRef.current,
          speculative: opts.speculative,
          alternatives: opts.alternatives?.length ? opts.alternatives : undefined,
          discard,
          outbound: opts.outbound,
        }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const message = await res.text();
        setTurns((t) => [...t, { who: "system", text: message }]);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });

        let nl: number;
        while ((nl = buf.indexOf("\n\n")) >= 0) {
          const raw = buf.slice(0, nl).replace(/^data: /, "").trim();
          buf = buf.slice(nl + 2);
          if (!raw) continue;

          let ev: Record<string, unknown>;
          try { ev = JSON.parse(raw); } catch { continue; }

          if (ev.type === "inbound") {
            turn.inboundId = String(ev.id);
          } else if (ev.type === "sentence") {
            if (turn.muted) continue;
            cancelFiller();
            const sentence = String(ev.text);
            const plan = ev.delivery as SpeechPlan | undefined;
            const opener = ev.opener === true;
            if (spec && !spec.confirmed) {
              // Ready, not spoken. Released only once the caller is confirmed
              // to have said what we guessed.
              spec.held.push({ text: sentence, plan, opener });
              continue;
            }
            firstWordMs ??= Number(ev.msSinceStart);
            spoken = spoken ? `${spoken} ${sentence}` : sentence;
            enqueueSpeech(sentence, plan, opener, turn);
            setThinking(false);

            setThinking(false);
            // Grow one agent bubble rather than adding one per sentence.
            setTurns((t) => {
              const copy = [...t];
              if (agentIndex === -1) {
                agentIndex = copy.length;
                copy.push({ who: "agent", text: sentence, tools, latencyMs: firstWordMs ?? undefined });
              } else {
                copy[agentIndex] = { ...copy[agentIndex], text: spoken };
              }
              return copy;
            });
          } else if (ev.type === "tool") {
            tools.push({ name: String(ev.name), ok: Boolean(ev.ok), ms: Number(ev.ms) });
            if (isLasting(String(ev.name), Boolean(ev.ok))) {
              turn.acted = true;
              if (reopened.current === turn) {
                // Done before the caller's second half arrived. It stands, so
                // it is spoken, and their new words are a turn of their own.
                reopened.current = null;
                turn.muted = false;
              }
            }
          } else if (ev.type === "escalated") {
            turn.acted = true;
            setTurns((t) => [...t, { who: "system", text: `Handed to a human — ${ev.reason}. The AI stops here.` }]);
          } else if (ev.type === "held") {
            setTurns((t) => {
              const copy = [...t];
              if (agentIndex >= 0) copy[agentIndex] = { ...copy[agentIndex], held: String(ev.reason) };
              return copy;
            });
          } else if (ev.type === "done") {
            setMeta({ provider: String(ev.provider), model: String(ev.model), productionGrade: false });
            setTurns((t) => {
              const copy = [...t];
              if (agentIndex >= 0) {
                copy[agentIndex] = {
                  ...copy[agentIndex],
                  tools,
                  latencyMs: Number(ev.firstWordMs ?? ev.latencyMs),
                };
              }
              return copy;
            });
          } else if (ev.type === "declined") {
            note("speculate", `declined — ${String(ev.reason)}`);
            // Already released: the caller has finished, so run it for real
            // now. Otherwise commitTurn sees the flag and does.
            if (spec?.confirmed) {
              if (!spec.muted) void send(turn.text, { rerun: true, turn });
            }
            else if (spec) spec.declined = true;
          } else if (ev.type === "error") {
            setTurns((t) => [...t, { who: "system", text: String(ev.message) }]);
          }
        }
      }
    } catch (err) {
      // An aborted speculative turn is the normal case, not an error.
      if ((err as Error)?.name !== "AbortError") {
        setTurns((t) => [...t, { who: "system", text: String(err) }]);
      }
    } finally {
      cancelFiller();
      void spokeFiller;
      if (inflightReal.current === controller) inflightReal.current = null;
      if (inflightSpec.current === controller) inflightSpec.current = null;
      setThinking(false);
    }
  }, [enqueueSpeech, stopSpeaking, showCaller, note]);

  /** Open a 16 kHz capture stream feeding the ring buffer, and our own recogniser when that is in use. */
  const startCapture = useCallback(async () => {
    if (capture.current) return;
    try {
      /**
       * Echo cancellation only when nothing else has the microphone. On macOS
       * it can switch the input into Apple's voice-processing mode, which
       * starved Chrome's own recogniser of audio: the mic appeared on, no
       * events fired, no error was raised, and the agent never heard anything.
       * No other processing: Parakeet copes with unprocessed audio.
       */
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: own.current !== null, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
      });
      // Stopped while the browser was asking for permission.
      if (!wantListening.current) { stream.getTracks().forEach((t) => t.stop()); return; }
      const ac = new AudioContext({ sampleRate: 16000 });
      await ac.audioWorklet.addModule("/pcm-capture.js");
      const node = new AudioWorkletNode(ac, "pcm-capture");
      node.port.onmessage = (ev: MessageEvent<Float32Array>) => {
        const frame = ev.data;
        ring.current ??= new Float32Array(RING);
        const buf = ring.current;
        let pos = written.current % RING;
        for (let i = 0; i < frame.length; i++) {
          buf[pos] = frame[i];
          pos = pos + 1 === RING ? 0 : pos + 1;
        }
        written.current += frame.length;
        const now = performance.now();
        lastFrameAt.current = now;
        if (agentSpeaking()) {
          agentAudibleUntil.current = written.current;
          agentHeardAt.current = now;
        }
        // A little past the end as well: the room still carries the agent.
        trackVoice(voice.current, frame, now, now - agentHeardAt.current < 250);
        own.current?.push(frame, agentSpeaking());
      };
      ac.createMediaStreamSource(stream).connect(node);
      capture.current = { ctx: ac, stream };
      note("mic", own.current ? `listening, echo cancellation ${stream.getAudioTracks()[0]?.getSettings().echoCancellation ? "on" : "not available"}` : "parakeet capture running");
      // agentSpeaking is read on every frame; keep it out of the deps loop.
    } catch (err) {
      if (own.current) {
        // Nothing else is listening, so this is the whole call.
        own.current = null;
        wantListening.current = false;
        setListening(false);
        const name = (err as Error)?.name;
        setTurns((t) => [...t, { who: "system", text: name === "NotAllowedError" ? MIC_ERRORS["not-allowed"] : MIC_ERRORS["audio-capture"] }]);
        return;
      }
      note("mic", `parakeet capture unavailable — ${(err as Error)?.message ?? "error"}; using browser transcript`);
      // No capture means Parakeet is skipped and the browser transcript is
      // used — accuracy degrades, the call does not.
      capture.current = null;
    }
  }, [note, agentSpeaking]);

  const stopCapture = useCallback(() => {
    capture.current?.stream.getTracks().forEach((t) => t.stop());
    void capture.current?.ctx.close();
    capture.current = null;
  }, []);

  /** Cut [start, now) out of the ring as 16-bit PCM. */
  const cutUtterance = useCallback((start: number): ArrayBuffer | null => {
    const end = written.current;
    const from = Math.max(start, end - RING);
    const n = end - from;
    if (n < 1600) return null; // under 0.1s: nothing worth sending
    const out = new Int16Array(n);
    const buf = ring.current;
    if (!buf) return null;
    for (let i = 0; i < n; i++) {
      const v = buf[(from + i) % RING];
      out[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
    }
    return out.buffer;
  }, []);

  /**
   * Ask Parakeet what was actually said. Bounded: if it is slow or down, the
   * browser's transcript is used, because a correct word late is worse than a
   * near-correct word on time.
   */
  const transcribe = useCallback(async (pcm: ArrayBuffer): Promise<{ text: string | null; why?: string }> => {
    try {
      const res = await fetch("/api/voice/stt", {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: pcm,
        signal: AbortSignal.timeout(1200),
      });
      if (!res.ok) return { text: null, why: `service returned ${res.status}` };
      const d = await res.json();
      if (typeof d.text === "string" && d.text.trim()) return { text: d.text.trim() };
      return { text: null, why: "no speech in the captured audio" };
    } catch (err) {
      return { text: null, why: (err as Error)?.name === "TimeoutError" ? "timed out" : "unreachable" };
    }
  }, []);

  /** Share of `a`'s words that also appear in `b`. */
  const coverage = (a: string, b: string) => {
    const aw = normalise(a).split(" ").filter(Boolean);
    const bw = new Set(normalise(b).split(" ").filter(Boolean));
    if (aw.length === 0) return 0;
    return aw.filter((w) => bw.has(w)).length / aw.length;
  };

  /** Does this transcript repeat something the agent said in the last 20s? */
  const isEcho = (heard: string) => {
    const cutoff = Date.now() - 20_000;
    return spokenLog.current.some(
      (s) => s.at >= cutoff && coverage(heard, s.text) >= 0.6,
    );
  };

  const normalise = (t: string) => t.trim().toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ");

  /**
   * The caller said what we guessed. Show their turn, speak whatever the
   * speculative run already produced, and let the rest of that same stream
   * speak as it arrives — so the work done while they were still talking is
   * exactly the latency saved.
   */
  const releaseSpeculation = useCallback((text: string, taken: TurnState) => {
    const spec = currentSpec.current;
    // Confirmed, so it is history now; the next turn must not discard it.
    currentSpec.current = null;
    if (spec) {
      Object.assign(spec, { confirmed: true, text, at: taken.at, start: taken.start, shown: taken.shown });
      live.current = spec;
    }
    reopened.current = null;
    inflightReal.current?.abort();
    inflightReal.current = inflightSpec.current;
    inflightSpec.current = null;
    showCaller(spec ?? taken, text);
    const held = spec ? spec.held.splice(0) : [];
    held.forEach((h) => enqueueSpeech(h.text, h.plan, h.opener, spec ?? undefined));
    if (held.length > 0) setThinking(false);
  }, [enqueueSpeech, showCaller]);

  const startListening = useCallback(async () => {
    warm();
    wantListening.current = true;
    const useOwn = await sttUp.current;
    if (!wantListening.current || own.current) return;
    const rec = recognitionRef.current;
    if (!useOwn && !rec) { wantListening.current = false; setSupported(false); return; }

    /** What the caller has said so far, with the earlier part if they are continuing a turn. */
    const pendingText = () => {
      const fresh = `${utterance.current} ${liveInterim.current}`.trim();
      return fresh && reopened.current ? joinTurn(reopened.current.text, fresh) : fresh;
    };

    /** The message a continued turn has to remove. */
    const owed = (t: TurnState | null) => t?.inboundId ?? t?.replaces;

    /** How long the caller has been silent, or null when the microphone cannot tell. */
    const quietMs = () => {
      const now = performance.now();
      if (now - lastFrameAt.current > 500 || agentSpeaking()) return null;
      return now - Math.max(voice.current.lastAt, agentHeardAt.current);
    };

    /** Commit what the caller has said as one turn. */
    const commitTurn = async () => {
      if (commitTimer.current) { clearTimeout(commitTimer.current); commitTimer.current = null; }

      const continued = reopened.current;
      const browserText = pendingText();
      for (const [i, full] of latestByIndex.current) committedByIndex.current.set(i, full);
      latestByIndex.current.clear();
      // Never reaches back into audio where the agent was talking.
      const from = continued ? continued.start : utteranceStart.current;
      const start = from === null ? null : Math.max(from, agentAudibleUntil.current);
      const overAgent = beganOverAgent.current || (continued !== null && start !== from);
      beganOverAgent.current = false;
      utterance.current = "";
      liveInterim.current = "";
      lastPending.current = "";
      utteranceStart.current = null;
      setInterim("");
      if (!browserText) return;

      // Live from here, so words that arrive during transcription continue it.
      const turn = newTurn(browserText, {
        at: performance.now(), start: from, shown: continued?.shown ?? false, replaces: owed(continued),
      });
      if (live.current) live.current.muted = true;
      live.current = turn;
      reopened.current = null;

      /**
       * Two recognisers, reconciled rather than one overriding the other.
       *
       *  - Parakeet repeating the agent's own words is echo: discarded.
       *  - Parakeet covering most of what Chrome heard is a correction or an
       *    extension (Chrome often drops the end of a sentence): Parakeet wins.
       *  - A genuine disagreement is not settled here at all. The model gets
       *    one as the transcript and the other as an alternative hearing, and
       *    decides from the conversation which the caller meant — it knows an
       *    HVAC call is far likelier to contain "AC" than "answer".
       */
      let text = browserText;
      const alternatives: string[] = [];
      // Our own recogniser is Parakeet already: a second look would only add a wait.
      const pcm = start !== null && !own.current ? cutUtterance(start) : null;
      if (pcm) {
        const t0 = performance.now();
        const result = await transcribe(pcm);
        if (live.current !== turn || turn.muted) return; // overtaken, or the caller carried on
        const heard = result.text;
        const ms = Math.round(performance.now() - t0);

        if (!heard) {
          note("parakeet", `${result.why ?? "unavailable"} — used browser transcript`);
        } else if (normalise(heard) === normalise(browserText)) {
          note("parakeet", `${ms}ms — confirmed`);
        } else if (isEcho(heard)) {
          note("parakeet", `${ms}ms — ignored "${heard.slice(0, 26)}": that was the agent's own voice`);
        // Parakeet overrules Chrome only when it contains essentially
        // everything Chrome heard — a corrected word, or the end of a sentence
        // Chrome dropped. At 0.5 it overruled "send me all options of basis"
        // with "all the options of research is like to have"; on real
        // microphone audio Parakeet is not reliably better, so anything short
        // of near-agreement goes to the model as two hearings instead.
        } else if (coverage(browserText, heard) >= 0.8 && (!overAgent || keepsOpening(browserText, heard))) {
          note("parakeet", `${ms}ms — corrected "${browserText.slice(0, 20)}" → "${heard.slice(0, 22)}"`);
          text = heard;
        } else {
          note("parakeet", `${ms}ms — unsure: "${browserText.slice(0, 18)}" or "${heard.slice(0, 18)}" — model decides`);
          alternatives.push(heard);
        }
      }

      // The speculative run already started on exactly this — release it.
      if (
        speculatedFor.current && normalise(speculatedFor.current) === normalise(text) &&
        !currentSpec.current?.declined
      ) {
        speculatedFor.current = null;
        releaseSpeculation(text, turn);
        return;
      }
      // Guess was wrong, or there was none: drop the guess and run the real turn.
      const abandoned = currentSpec.current?.inboundId;
      inflightSpec.current?.abort();
      inflightSpec.current = null;
      currentSpec.current = null;
      speculatedFor.current = null;
      turn.text = text;
      void send(text, { alternatives, discard: abandoned ?? turn.replaces, turn });
    };

    /** Take the turn once the caller has really stopped; until then, look again. */
    const watchForEnd = () => {
      if (commitTimer.current) { clearTimeout(commitTimer.current); commitTimer.current = null; }
      const text = pendingText();
      if (!text) return;
      const quiet = quietMs();
      const lastAgent = [...spokenLog.current].reverse().find((s) => s.text.includes("?"))?.text;
      const wait = turnEndWaitMs({ text, sinceTextMs: performance.now() - lastSpeechAt.current, quietMs: quiet, lastAgent, settled: own.current ? own.current.settled : undefined });
      if (wait <= 0) { void commitTurn(); return; }

      /**
       * Speculative start — silent pre-computation, released only on commit.
       * Started at roughly half the commit delay on sentences that sound
       * finished, never on ones trailing off mid-thought.
       */
      const continued = reopened.current;
      if (
        wait <= (quiet === null ? 450 : 250) && text.split(/\s+/).length >= 3 && endpointDelayMs(text, lastAgent) <= 900 &&
        normalise(speculatedFor.current ?? "") !== normalise(text) &&
        // The first half's id has to be known, or the guess would answer on
        // top of it. And it must not be a run that may be booking right now.
        (!continued || (owed(continued) && (continued.guessed || !inflightReal.current)))
      ) {
        speculatedFor.current = text;
        if (continued) inflightReal.current?.abort();
        void send(text, { speculative: true, discard: owed(continued) });
      }
      commitTimer.current = setTimeout(watchForEnd, Math.min(wait, 50));
    };

    /** A new recogniser numbers its results from zero again. */
    const clearResults = () => {
      committedByIndex.current.clear();
      latestByIndex.current.clear();
      overAgentIndex.current.clear();
      talkedThrough.current = null;
    };

    const onresult = (e: any) => {
      let finalText = "";
      let interimText = "";
      let lowestConfidence = 1;

      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i];
        // Prefer the highest-confidence alternative, not simply the first.
        let best = result[0];
        for (let k = 1; k < result.length; k++) {
          if ((result[k]?.confidence ?? 0) > (best?.confidence ?? 0)) best = result[k];
        }
        const full: string = best?.transcript ?? result[0].transcript;
        latestByIndex.current.set(i, full);
        // Already committed from this result: only words beyond it are new.
        const prior = committedByIndex.current.get(i);
        const chunk = prior === undefined ? full : wordsBeyond(prior, full);
        if (!chunk.trim()) continue;
        if (result.isFinal) {
          finalText += chunk;
          const c = best?.confidence ?? 1;
          if (c > 0) lowestConfidence = Math.min(lowestConfidence, c);
        } else {
          interimText += chunk;
        }
      }

      // Words that began over the agent may be its own, whenever they arrive.
      if (!own.current && agentSpeaking()) agentHeardAt.current = performance.now();
      const over = own.current ? Boolean(e.overAgent) : performance.now() - agentHeardAt.current < 1500;
      if (over) for (let i = e.resultIndex; i < e.results.length; i++) overAgentIndex.current.add(i);
      if (over || overAgentIndex.current.has(e.resultIndex)) {
        const said = spokenLog.current.filter((s) => s.at >= Date.now() - 30_000).map((s) => s.text);
        const raw = `${finalText} ${interimText}`.trim();
        const final = finalText.trim();
        finalText = stripEcho(final, said, echoHeard.current);
        if (final && !finalText) echoHeard.current = `${echoHeard.current} ${final}`.trim();
        if (!finalText) interimText = stripEcho(interimText, said, echoHeard.current);
        if (raw && !finalText && !interimText) {
          note("ignored", `"${raw.slice(0, 24)}": that was the agent's own voice`);
          // Its first words may have passed for the caller's before the rest came.
          liveInterim.current = "";
          setInterim(utterance.current);
          return;
        }
        if (!finalText && maybeEcho(interimText, said)) return;
      } else echoHeard.current = "";

      if (finalText.trim() && lowestConfidence < 0.65) {
        note("low confidence", `${(lowestConfidence * 100).toFixed(0)}% — "${finalText.trim().slice(0, 30)}"`);
      }

      const heard = `${finalText.trim()} ${interimText.trim()}`.trim();
      const last = live.current;

      /**
       * The caller carried on after we took the turn, before the agent said
       * anything of substance: it is one turn. Answering the halves apart is
       * what made the agent reply to half a sentence.
       */
      if (
        heard && last && last.at !== undefined && !last.muted && !reopened.current && !utterance.current && !liveInterim.current &&
        continuesTurn({
          sinceCommitMs: performance.now() - last.at, acted: last.acted,
          answered: last.answeredAt !== undefined && last.answeredAt <= performance.now(),
        })
      ) {
        if (joinTurn(last.text, heard) === last.text) return; // the same words again, late
        // Over an opener or a filler, "mm-hmm" is still only that, and the
        // agent's own words may be coming back through the microphone.
        if (!agentSpeaking() || (!isEcho(heard) && classifyInterruption(heard) !== "backchannel")) {
          note("continued", `"${heard.slice(0, 28)}" — joined to the turn before it`);
          yieldFloor();
          last.muted = true;
          reopened.current = last;
        }
      }

      /**
       * Backchannel vs barge-in only applies WHILE the agent is talking.
       * "mm-hmm" over the agent means carry on; "yes" after the agent has
       * asked "shall I book Thursday?" is the answer. The old check did not
       * know the difference and could throw a "yes" away.
       *
       * The gap between two sentences of one reply counts as talking too.
       */
      const midReply = Boolean(last && !last.muted && last.answeredAt !== undefined &&
        (pendingClips.current > 0 || inflightReal.current));
      if (heard && !agentSpeaking() && !midReply && talkedThrough.current?.index === e.resultIndex &&
        normalise(heard) === talkedThrough.current?.text) return;
      if (heard && (agentSpeaking() || midReply)) {
        const clip = lastClip.current;
        const asking = clip && pendingClips.current === 0 && /\?\s*$/.test(clip.text)
          ? { question: clip.text, leftMs: (clip.endAt - (audioCtx.current?.currentTime ?? 0)) * 1000 } : null;
        const before = passedOver.current && performance.now() - passedOver.current.at < 2500 ? passedOver.current.text : "";
        const action = classifyInterruption(`${before} ${heard}`, asking);
        // With nothing playing, a lone word cannot be the agent's own voice.
        if (action === "barge_in" || (action === "ignore" && !agentSpeaking())) {
          note("barge-in", `"${heard.slice(0, 28)}" — stopped the agent`);
          yieldFloor();
        } else if (action === "answer") {
          note("answer", `"${heard.slice(0, 28)}" over the end of the question`);
        } else {
          note(action === "backchannel" ? "backchannel" : "ignored",
            `"${heard.slice(0, 24)}" while the agent was talking — kept going`);
          if (finalText.trim() && !isEcho(finalText)) {
            passedOver.current = { text: `${before} ${finalText.trim()}`.trim(), at: performance.now() };
          }
          talkedThrough.current = { index: e.resultIndex, text: normalise(heard) };
          return; // not a turn of its own
        }
        beganOverAgent.current = true;
      } else if (heard && last && !last.muted && inflightReal.current) {
        // A reply still being written gives way to these words too.
        yieldFloor();
      }

      // Chrome never repeats a final, so the first words of an interruption
      // would be lost if it finalised them before the rest arrived.
      if (heard && passedOver.current) {
        if (performance.now() - passedOver.current.at < 2500) {
          utterance.current = `${utterance.current} ${passedOver.current.text}`.trim();
        }
        passedOver.current = null;
      }

      if (utteranceStart.current === null && (finalText.trim() || interimText.trim())) {
        // Pre-roll catches the opening word Chrome reports late, but never
        // reaches back into audio where the agent was talking.
        utteranceStart.current = Math.max(0, written.current - 16000 * 0.8, agentAudibleUntil.current);
      }
      if (finalText.trim()) {
        utterance.current = `${utterance.current} ${finalText.trim()}`.trim();
      }
      liveInterim.current = interimText.trim();

      const pending = `${utterance.current} ${liveInterim.current}`.trim();
      if (!pending) return;

      // Only a change in WHAT was said counts as speech. Chrome's final event
      // usually repeats the last interim word for word, and counting that as
      // fresh speech would double the wait.
      if (normalise(pending) !== lastPending.current) {
        lastPending.current = normalise(pending);
        lastSpeechAt.current = performance.now();
        note("endpointing", `${quietMs() === null ? "timing the text" : "listening for silence"} — "${pending.slice(-26)}"`);
      }

      setInterim(pending);
      watchForEnd();
    };

    if (useOwn) {
      const mine = new OwnRecogniser(async (pcm, ending) => {
        const res = await fetch(`/api/voice/stt${ending ? "?ending=1" : ""}`, {
          method: "POST", headers: { "content-type": "application/octet-stream" },
          body: pcm.buffer as ArrayBuffer, signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) throw new Error(`service returned ${res.status}`);
        const { text, finished } = await res.json();
        if (typeof finished === "number") note("smart turn", `${Math.round(finished * 100)}% finished: "${String(text).slice(-26)}"`);
        return { text: String(text ?? ""), ...(typeof finished === "number" ? { finished } : {}) };
      });
      mine.onresult = onresult;
      mine.onspeechstart = () => note("mic", "speech detected");
      mine.onfail = (why) => {
        if (own.current !== mine) return;
        note("mic", `parakeet stopped answering (${why}): using the browser's recogniser`);
        sttUp.current = Promise.resolve(false);
        setSttReady(false);
        own.current = null;
        stopCapture();
        void startListening();
      };
      clearResults();
      own.current = mine;
      setListening(true);
      void startCapture();
      return;
    }

    rec.onresult = onresult;
    rec.onerror = (e: any) => {
      if (e.error === "no-speech" || e.error === "aborted") return; // normal in continuous mode
      note("mic", `recogniser error: ${e.error}`);

      /**
       * Fatal errors must stop the auto-restart. Otherwise onend restarts
       * the recogniser, it fails again at once, and it spins in a tight loop
       * without ever telling the caller what is wrong.
       */
      if (MIC_ERRORS[e.error]) {
        wantListening.current = false;
        setListening(false);
        setTurns((t) => [...t, { who: "system", text: MIC_ERRORS[e.error] }]);
      }
    };

    /**
     * Chrome ends a recognition session every few seconds even with
     * `continuous` set, and audio spoken during the gap is simply lost —
     * which is why a sentence sometimes arrives with its middle missing.
     * Restarting on the same tick keeps that window as small as the API
     * allows; a failed immediate restart is retried once on the next frame
     * rather than waiting for a timer.
     */
    rec.onend = () => {
      if (!wantListening.current) { setListening(false); return; }
      try {
        rec.start();
      } catch {
        requestAnimationFrame(() => {
          if (!wantListening.current) return;
          try { rec.start(); } catch { /* already running */ }
        });
      }
    };

    // Visible lifecycle: a recogniser that starts but never receives audio
    // fails silently otherwise, which is exactly the failure being fixed.
    rec.onstart = () => {
      clearResults();
      note("mic", "recogniser started");
    };
    rec.onaudiostart = () => {
      note("mic", "recogniser hearing audio");
      // Attach the Parakeet capture only once Chrome's recogniser already has
      // the device, so it is never the one left without audio.
      void startCapture();
    };
    rec.onspeechstart = () => note("mic", "speech detected");

    try {
      rec.start();
      setListening(true);
    } catch (err) {
      // Previously swallowed, which left the button looking idle with no
      // explanation.
      note("mic", `could not start recogniser — ${(err as Error)?.message ?? "error"}`);
    }
  }, [send, yieldFloor, note, agentSpeaking, releaseSpeculation, startCapture, stopCapture, cutUtterance, transcribe, warm]);

  const stopListening = useCallback(() => {
    wantListening.current = false;
    if (commitTimer.current) clearTimeout(commitTimer.current);
    utterance.current = "";
    liveInterim.current = "";
    lastPending.current = "";
    reopened.current = null;
    passedOver.current = null;
    beganOverAgent.current = false;
    utteranceStart.current = null;
    own.current?.stop();
    own.current = null;
    stopCapture();
    recognitionRef.current?.stop();
    setListening(false);
  }, [stopCapture]);

  // Which business you are calling (or being called by). Not only HVAC: the
  // pipeline is the same, the facts and vocabulary are the tenant's.
  type Business = { slug: string; name: string; agentName: string; reasons: Record<string, string> };
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [business, setBusiness] = useState("northside-hvac");
  const current = businesses.find((b) => b.slug === business);
  useEffect(() => {
    fetch("/api/voice/businesses").then((r) => r.json())
      .then((j: { businesses: Business[] }) => setBusinesses(j.businesses)).catch(() => {});
  }, []);

  // The agent calls you: a sales follow-up to a website enquiry.
  const [callName, setCallName] = useState("");
  const [callInterest, setCallInterest] = useState("");
  const reasonKeys = Object.keys(current?.reasons ?? {});
  const interestKey = reasonKeys.includes(callInterest) ? callInterest : reasonKeys[0] ?? "";
  const startSalesCall = useCallback(() => {
    if (!listening) startListening();
    note("call", `${current?.agentName ?? "the agent"} is calling about ${current?.reasons[interestKey] ?? "your enquiry"}`);
    void send("", { outbound: { name: callName.trim(), interest: interestKey } });
  }, [listening, startListening, note, send, callName, interestKey, current]);

  /** A different business is a different call: start clean. */
  const switchBusiness = useCallback((slug: string) => {
    stopSpeaking();
    inflightReal.current?.abort();
    inflightSpec.current?.abort();
    // A turn from the last call must not be continued, or discarded, in this one.
    live.current = null;
    reopened.current = null;
    currentSpec.current = null;
    speculatedFor.current = null;
    sessionIdRef.current = `browser_${Math.random().toString(36).slice(2, 10)}`;
    businessRef.current = slug;
    checkVoice(); // each business has its own voice
    setBusiness(slug);
    setTurns([]);
    setCallInterest("");
    note("business", `now ${slug}`);
  }, [stopSpeaking, note]);

  const toggleMic = useCallback(() => {
    if (listening) stopListening();
    else startListening();
  }, [listening, startListening, stopListening]);

  useEffect(() => () => { wantListening.current = false; recognitionRef.current?.stop(); }, []);

  return (
    <main style={{ maxWidth: 780, margin: "0 auto", padding: "40px 24px 120px" }}>
      <h1 style={{ fontSize: 24, marginBottom: 4 }}>Talk to the agent</h1>
      <p style={{ color: "var(--muted)", marginTop: 0, fontSize: 14 }}>
        You are calling{" "}
        <select
          value={business}
          onChange={(e) => switchBusiness(e.target.value)}
          aria-label="Business"
          style={{ background: "var(--panel-2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 7, padding: "3px 6px", fontWeight: 600 }}
        >
          {(businesses.length ? businesses : [{ slug: "northside-hvac", name: "Northside Heating & Air" }]).map((b) => (
            <option key={b.slug} value={b.slug}>{b.name}</option>
          ))}
        </select>
        . Same pipeline a real phone call uses — your browser just replaces the phone line.
      </p>

      {!supported && (
        <Banner tone="danger">
          This browser has no speech recogniser. Start ours with <code>npm run stt</code> and reload, use Chrome, or type below.
        </Banner>
      )}
      {ttsReady === false && (
        <Banner tone="warn">
          The voice service is not running — falling back to the browser&apos;s robotic
          voice. Start it with <code>npm run tts</code>, then reload.
        </Banner>
      )}
      {sttReady === true && (
        <div style={{
          marginTop: 8, padding: "8px 14px", fontSize: 12, borderRadius: 10,
          border: "1px solid var(--accent)", background: "var(--accent-dim)", color: "var(--accent)",
        }}>
          🎙 Parakeet transcription active (Apple GPU)
        </div>
      )}
      {sttReady === false && (
        <Banner tone="warn">
          Parakeet is not running — using the browser&apos;s recogniser, which drops words.
          Start it with <code>npm run stt</code>, then reload.
        </Banner>
      )}
      {ttsReady === true && (
        <div style={{
          marginTop: 16, padding: "8px 14px", fontSize: 12, borderRadius: 10,
          border: "1px solid var(--accent)", background: "var(--accent-dim)", color: "var(--accent)",
        }}>
          ♪ Speaking in this business&apos;s chosen voice
        </div>
      )}
      {meta.provider && !meta.productionGrade && (
        <Banner tone="warn">
          Running on <code>{meta.provider}:{meta.model}</code> — free and local, but slow and
          loose with tools. Set <code>ANTHROPIC_API_KEY</code> for production-speed replies.
        </Banner>
      )}

      <div ref={logRef} style={{
        marginTop: 20, height: 420, overflowY: "auto", padding: 16,
        background: "var(--panel)", border: "1px solid var(--border)",
        borderRadius: "var(--radius)", display: "flex", flexDirection: "column", gap: 14,
      }}>
        {turns.length === 0 && (
          <>
            <p style={{ color: "var(--muted)", fontSize: 14, margin: 0 }}>
              Press the mic once — it keeps listening, so just talk the way you would on a
              call. Try: <em>“{EXAMPLES[business] ?? "Hi, I'd like to know what you offer and what it costs."}”</em>
            </p>
            <div style={{
              display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center",
              paddingTop: 12, borderTop: "1px solid var(--border)", fontSize: 14,
            }}>
              <span style={{ color: "var(--muted)" }}>Or let the agent call you, as a lead who asked about</span>
              <select
                value={interestKey}
                onChange={(e) => setCallInterest(e.target.value)}
                style={{ background: "var(--panel-2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 7, padding: "5px 8px", maxWidth: 320 }}
              >
                {reasonKeys.map((k) => <option key={k} value={k}>{current?.reasons[k]}</option>)}
              </select>
              <input
                value={callName}
                onChange={(e) => setCallName(e.target.value)}
                placeholder="your first name"
                maxLength={40}
                style={{ background: "var(--panel-2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 7, padding: "5px 8px", width: 140 }}
              />
              <button
                onClick={startSalesCall}
                disabled={!supported || thinking}
                style={{ background: "var(--accent-dim)", color: "var(--text)", border: "1px solid var(--accent)", borderRadius: 7, padding: "6px 12px" }}
              >
                📞 Agent calls me
              </button>
            </div>
          </>
        )}

        {turns.map((t, i) => <TurnRow key={i} turn={t} />)}

        {interim && (
          <div style={{ alignSelf: "flex-end", color: "var(--muted)", fontStyle: "italic", fontSize: 14 }}>
            {interim}…
          </div>
        )}
        {thinking && <div style={{ color: "var(--muted)", fontSize: 14 }}>agent is thinking…</div>}
        {listening && !thinking && !interim && (
          <div style={{ color: "var(--accent)", fontSize: 13, display: "flex", alignItems: "center", gap: 7 }}>
            <span style={{
              width: 8, height: 8, borderRadius: "50%", background: "var(--accent)",
              animation: "pulse 1.4s ease-in-out infinite",
            }} />
            listening — speak any time, you can interrupt
          </div>
        )}
      </div>

      {signals.length > 0 && (
        <div style={{
          marginTop: 10, padding: "8px 12px", borderRadius: 9,
          border: "1px solid var(--border)", background: "var(--panel)",
          fontFamily: "ui-monospace, monospace", fontSize: 11, color: "var(--muted)",
          display: "flex", flexDirection: "column", gap: 3,
        }}>
          <div style={{ color: "var(--muted)", opacity: 0.6, marginBottom: 2 }}>turn-taking</div>
          {signals.map((sig, i) => (
            <div key={sig.at + "-" + i}>
              <span style={{ color: SIGNAL_COLOUR[sig.kind] ?? "var(--muted)" }}>
                {sig.kind.padEnd(12)}
              </span>
              {sig.detail}
            </div>
          ))}
        </div>
      )}

      <div style={{ display: "flex", gap: 12, marginTop: 16, alignItems: "center" }}>
        <button
          onClick={toggleMic}
          disabled={!supported || thinking}
          style={{
            width: 64, height: 64, borderRadius: "50%",
            border: `2px solid ${listening ? "var(--accent)" : "var(--border)"}`,
            background: listening ? "var(--accent-dim)" : "var(--panel-2)",
            color: "var(--text)", fontSize: 24,
            opacity: !supported || thinking ? 0.4 : 1,
          }}
          aria-label={listening ? "Stop listening" : "Start listening"}
          title={listening ? "Stop listening" : "Start continuous listening"}
        >
          {listening ? "■" : "🎙"}
        </button>
        <TypeFallback onSend={send} disabled={thinking} />
      </div>
    </main>
  );
}

/** The part of a sentence's delivery plan (voice/delivery.ts) Kokoro can carry. */
type SpeechPlan = { rate: number; pauseBeforeMs: number; pauseAfterMs: number; style: string; exaggeration?: number };

/** Something to say first, per business. */
const EXAMPLES: Record<string, string> = {
  "northside-hvac": "Hi, my AC is blowing warm air and the house is 84 degrees. Can someone come out tomorrow?",
  "maple-immigration": "Hi, I'm in Toronto on a study permit and I graduate in May. What are my options for PR?",
  "brightpath-admissions": "Hi, my daughter wants to study computer science at a UK university. How can you help?",
  "kingfisher-garage": "Hi, my engine light's come on. Can you have a look at it this week?",
  "rowan-pike-lettings": "Hi, I saw the two-bed on Mill Road. Is it still available?",
  "muddy-paws-grooming": "Hi, I've got a goldendoodle who's a bit matted. How much is a full groom?",
  "willow-salon": "Hi, I'd love a cut and blow-dry on Friday. Do you have anything after work?",
};

/**
 * The words of `now` beyond what was already committed as `prior`: "" for a
 * repeat (recased or re-punctuated), the tail for a continuation ("no I'm not
 * having" -> "no I'm not having any issues" gives "any issues").
 */
function wordsBeyond(prior: string, now: string): string {
  const norm = (w: string) => w.toLowerCase().replace(/[^a-z0-9']/g, "");
  const pw = prior.trim().split(/\s+/).filter(Boolean);
  const nw = now.trim().split(/\s+/).filter(Boolean);
  const prev = new Set(pw.map(norm));
  const overlap = nw.slice(0, pw.length).filter((w) => prev.has(norm(w))).length;
  // Chrome rewrote the result into something else entirely: treat it as new.
  if (pw.length > 0 && overlap / Math.min(pw.length, nw.length || 1) < 0.6) return now;
  return nw.slice(pw.length).join(" ");
}

function TurnRow({ turn }: { turn: Turn }) {
  const isYou = turn.who === "you";
  const isSystem = turn.who === "system";
  return (
    <div style={{ alignSelf: isYou ? "flex-end" : "flex-start", maxWidth: "80%" }}>
      <div style={{
        padding: "10px 14px", borderRadius: 14, fontSize: 15, lineHeight: 1.45,
        background: isYou ? "var(--panel-2)" : isSystem ? "transparent" : "var(--accent-dim)",
        border: isSystem ? "1px dashed var(--border)" : "1px solid var(--border)",
        color: isSystem ? "var(--warn)" : "var(--text)",
      }}>
        {turn.text}
      </div>
      {turn.held && (
        <div style={{ fontSize: 12, color: "var(--danger)", marginTop: 4 }}>
          ⛔ held from sending — {turn.held}
        </div>
      )}
      {(Boolean(turn.tools?.length) || Boolean(turn.latencyMs)) && (
        <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 4, fontFamily: "ui-monospace, monospace" }}>
          {turn.tools?.map((t) => `${t.ok ? "✓" : "✗"} ${t.name} ${t.ms}ms`).join("  ")}
          {turn.latencyMs ? `   ·   first word ${turn.latencyMs}ms` : ""}
        </div>
      )}
    </div>
  );
}

function TypeFallback({ onSend, disabled }: { onSend: (t: string) => void; disabled: boolean }) {
  const [value, setValue] = useState("");
  return (
    <form
      onSubmit={(e) => { e.preventDefault(); if (value.trim()) { onSend(value.trim()); setValue(""); } }}
      style={{ flex: 1, display: "flex", gap: 8 }}
    >
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="…or type it instead"
        disabled={disabled}
        style={{
          flex: 1, padding: "14px 16px", borderRadius: 10,
          border: "1px solid var(--border)", background: "var(--panel)",
          color: "var(--text)", fontSize: 15,
        }}
      />
    </form>
  );
}

function Banner({ tone, children }: { tone: "warn" | "danger"; children: React.ReactNode }) {
  return (
    <div style={{
      marginTop: 16, padding: "10px 14px", fontSize: 13, borderRadius: 10,
      border: `1px solid ${tone === "warn" ? "var(--warn)" : "var(--danger)"}`,
      background: tone === "warn" ? "#fff4d6" : "#fde9e5",
      color: tone === "warn" ? "var(--warn)" : "var(--danger)",
    }}>
      {children}
    </div>
  );
}
