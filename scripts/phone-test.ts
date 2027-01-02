import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { and, asc, eq } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import twilio from "twilio";
import { WebSocket } from "ws";
import { db, appointments, calls, channelAccounts, contacts, conversations, locations, messages, tenants } from "@/server/db";
import { POST as browserTurn } from "@/app/api/voice/stream/route";
import { POST as voiceWebhook } from "@/app/api/webhooks/twilio/voice/route";
import { ScriptedProvider } from "@/server/agent/providers";
import { safetyReply } from "@/server/core/guardrails";
import { decodeUlaw, encodeUlaw, resample } from "@/server/voice/phone/audio";
import { AGENT_HUNG_UP, streamToken } from "@/server/voice/phone/link";
import { createPhoneServer } from "@/server/voice/phone/server";
import { Vad } from "@/server/voice/phone/vad";
import { testSlug } from "./test-tenant";

/**
 * The real-time phone line end to end: the webhook, the websocket server and a
 * simulated Twilio, against Postgres, with no model and fake speech services.
 *
 *   npm run phone:test
 */
process.env.LLM_PROVIDER = "scripted";
delete process.env.TWILIO_ACCOUNT_SID;
delete process.env.TWILIO_PHONE_NUMBER;
delete process.env.TWILIO_SKIP_VERIFY;
delete process.env.PHONE_STREAM_URL;
// Only signs this test's own webhooks and tokens; with no account SID nothing can be sent.
process.env.TWILIO_AUTH_TOKEN = "phone-test";

const TZ = "America/New_York";
const WEBHOOK = "https://app.example.com/api/webhooks/twilio/voice";
const STREAM = "wss://phone.test/";
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures++;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => unknown, ms = 6000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (await ok()) return true;
  return false;
}
const listen = (server: Server) => new Promise<number>((resolve) =>
  server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));

const tone = (hz: number, rate: number, ms: number, level = 8000) =>
  Int16Array.from({ length: (rate * ms) / 1000 }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / rate));
const rms = (pcm: Int16Array) => Math.sqrt(pcm.reduce((s, x) => s + x * x, 0) / pcm.length);

function wav(pcm: Int16Array, rate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length * 2, 4); h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length * 2, 40);
  return Buffer.concat([h, Buffer.from(pcm.buffer)]);
}

/** Parakeet and Kokoro, as far as the phone server can tell. */
const speech = {
  hears: [] as string[], heardBytes: [] as number[], spoken: [] as string[],
  finished: undefined as number | undefined, sttDelayMs: 0, sttFails: 0, clipMs: 200, clipMsFor: {} as Record<string, number>, ttsDelayMs: 0, ttsDown: false,
  /** Made as it is sent: 200 ms of sound every `pieceMs`. */
  pieceMs: 0, hungUp: 0, breaksAt: Infinity,
};
const engines = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c)).on("end", async () => {
    const body = Buffer.concat(chunks);
    if (req.url === "/health") { res.end(JSON.stringify({ ok: true, speed: 0.92 })); return; }
    if (req.url?.startsWith("/transcribe")) {
      speech.heardBytes.push(body.length);
      const ending = req.url.includes("ending=1"); // before the wait: a later test may change it
      await sleep(speech.sttDelayMs);
      if (speech.sttFails > 0) { speech.sttFails--; res.writeHead(500).end(); return; }
      res.end(JSON.stringify({ text: speech.hears.shift() ?? "", ...(ending && speech.finished !== undefined ? { finished: speech.finished } : {}) }));
      return;
    }
    if (speech.ttsDown) { res.writeHead(500).end(); return; }
    const { text } = JSON.parse(body.toString());
    speech.spoken.push(text);
    await sleep(speech.ttsDelayMs);
    const all = wav(tone(300, 24_000, speech.clipMsFor[text] ?? speech.clipMs), 24_000);
    if (!speech.pieceMs) { res.end(all); return; }
    all.writeUInt32LE(0xffffffff, 40);
    res.on("close", () => { if (!res.writableFinished) speech.hungUp++; });
    for (let at = 0, n = 0; at < all.length && !res.destroyed; at += 9601, n++) { // odd, so samples are split
      if (n === speech.breaksAt) { res.destroy(); return; }
      res.write(all.subarray(at, at + 9601));
      await sleep(speech.pieceMs);
    }
    res.end();
  });
});

/** Twilio's side of one stream: plays what it is sent in real time and returns marks. */
class FakeTwilio {
  events: string[] = [];
  closed = false;
  private playhead = 0;
  private pending: { name: string; timer: NodeJS.Timeout }[] = [];
  readonly ws: WebSocket;

  constructor(port: number, readonly callSid: string, params: Record<string, string>) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/`);
    this.ws.on("open", () => {
      this.send({ event: "connected", protocol: "Call", version: "1.0.0" });
      this.send({ event: "start", start: { callSid, streamSid: "MZtest", customParameters: params } });
    });
    this.ws.on("close", () => { this.closed = true; });
    this.ws.on("error", () => {});
    this.ws.on("message", (data) => {
      const m = JSON.parse(String(data));
      this.events.push(m.event);
      if (m.event === "media") this.playhead = Math.max(this.playhead, Date.now()) + 20;
      if (m.event === "mark") {
        const name = m.mark.name;
        this.pending.push({ name, timer: setTimeout(() => this.mark(name), Math.max(0, this.playhead - Date.now())) });
      }
      if (m.event === "clear") {
        this.playhead = 0;
        for (const p of this.pending.splice(0)) { clearTimeout(p.timer); this.mark(p.name); }
      }
    });
  }
  private mark(name: string) {
    this.pending = this.pending.filter((p) => p.name !== name);
    this.send({ event: "mark", mark: { name } });
  }
  send(m: unknown) { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m)); }
  audio(pcm: Int16Array) {
    const ulaw = encodeUlaw(pcm);
    for (let i = 0; i + 160 <= ulaw.length; i += 160) {
      this.send({ event: "media", media: { payload: ulaw.subarray(i, i + 160).toString("base64") } });
    }
  }
  talk(ms = 600) { this.audio(tone(220, 8000, ms)); }
  quiet(ms = 600) { this.audio(new Int16Array(ms * 8)); }
  /** One finished utterance, which the fake recogniser hears as `text`. */
  say(text: string) { speech.hears.push(text); this.talk(); this.quiet(); }
  count(event: string) { return this.events.filter((e) => e === event).length; }
  get silent() { return this.pending.length === 0; }
}

// Nobody is signed in here, and a password in .env would close the pages and routes these call.
delete process.env.ADMIN_PASSWORD;

async function main() {
  console.log("\nAudio");
  const loud = tone(440, 8000, 200, 20_000);
  const back = decodeUlaw(encodeUlaw(loud));
  check("mu-law round trip stays within its own step size", loud.every((s, i) => Math.abs(s - back[i]) <= Math.abs(s) / 16 + 8));
  check("every mu-law byte survives decode and encode", Array.from({ length: 256 }, (_, b) => b)
    .every((b) => b === 0x7f || encodeUlaw(decodeUlaw(Uint8Array.of(b)))[0] === b)); // 0x7f is a second zero
  check("known values: 0 is 0xFF, full scale is 0x80 and 0x00",
    encodeUlaw(Int16Array.of(0, 32767, -32768)).equals(Buffer.from([0xff, 0x80, 0x00])));
  const voice = resample(tone(1000, 24_000, 200), 24_000, 8000);
  check("24 kHz to 8 kHz keeps a 1 kHz tone", voice.length === 1600 && Math.abs(rms(voice) / rms(tone(1000, 8000, 200)) - 1) < 0.05);
  check("… and removes a 6 kHz one instead of folding it into the call", rms(resample(tone(6000, 24_000, 200), 24_000, 8000).subarray(50, 1550)) < 100);
  check("8 kHz to 16 kHz doubles the samples", resample(loud, 8000, 16_000).length === loud.length * 2);

  console.log("\nKnowing when the caller is speaking");
  const noise = (ms: number, level: number) => Int16Array.from({ length: ms * 8 }, () => (Math.random() * 2 - 1) * level);
  const run = (vad: Vad, pcm: Int16Array) => {
    const out: string[] = [];
    for (let i = 0; i + 160 <= pcm.length; i += 160) { const e = vad.push(pcm.subarray(i, i + 160), 140); if (e) out.push(e.type); }
    return out.join();
  };
  const vad = new Vad();
  check("steady line noise is not speech", run(vad, noise(3000, 900)) === "");
  check("a voice over that noise is, and ends", run(vad, Int16Array.from([...tone(220, 8000, 600), ...noise(800, 900)])) === "start,pause,end");
  check("a click is not speech", run(vad, Int16Array.from([...tone(220, 8000, 60), ...noise(600, 900)])) === "");
  check("a noise that starts mid-call stops counting", (() => { const v = new Vad(); run(v, noise(2000, 50)); run(v, noise(9000, 2500)); return !v.speaking; })());

  const slug = await testSlug("phone-test");
  await db.delete(tenants).where(eq(tenants.slug, slug));
  const [tenant] = await db.insert(tenants).values({
    name: "Phone Test", slug, country: "CA", timezone: TZ, settings: { businessName: "Phone Test Heating", recordCalls: true },
  }).returning();
  await db.insert(locations).values({
    tenantId: tenant.id, name: "Main", timezone: TZ,
    hours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: "08:00", close: "18:00" })),
  });
  const line = `+1555${String(process.pid).padStart(7, "0")}`;
  await db.insert(channelAccounts).values({ tenantId: tenant.id, channel: "voice", externalAccountId: line });

  const enginePort = await listen(engines);
  process.env.STT_URL = process.env.TTS_URL = `http://127.0.0.1:${enginePort}`;
  const phone = createPhoneServer();
  const port = await listen(phone);
  // The public address of the phone server, which the webhook asks for its health.
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    realFetch(String(input).replace("https://phone.test", `http://127.0.0.1:${port}`), init)) as typeof fetch;

  let n = 0;
  const newCall = () => ({ callSid: `CA${process.pid}_${++n}`, from: `+1617555${String(1000 + n)}` });
  const webhook = async (c: { callSid: string; from: string }, extra: Record<string, string> = {}, signature?: string) => {
    const params = { CallSid: c.callSid, From: c.from, To: line, ...extra };
    const res = await voiceWebhook(new Request(WEBHOOK, {
      method: "POST", body: new URLSearchParams(params).toString(),
      headers: { "x-twilio-signature": signature ?? twilio.getExpectedTwilioSignature("phone-test", WEBHOOK, params) },
    }));
    return { status: res.status, xml: await res.text() };
  };
  const paramsIn = (xml: string) => Object.fromEntries([...xml.matchAll(/<Parameter name="(\w+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  /** A call taken the whole way: webhook, token, stream, greeting heard. */
  const dial = async () => {
    const c = newCall();
    const { xml } = await webhook(c);
    speech.spoken = [];
    const t = new FakeTwilio(port, c.callSid, paramsIn(xml));
    await until(() => speech.spoken.length >= 3 && t.count("mark") >= 3 && t.silent);
    t.quiet(1000); // A real line is never without audio, so the noise floor is known by now.
    return Object.assign(t, { from: c.from });
  };
  const history = async (callSid: string) => {
    const convo = await db.query.conversations.findFirst({
      where: and(eq(conversations.tenantId, tenant.id), eq(conversations.externalThreadId, callSid)),
    });
    return convo ? db.query.messages.findMany({ where: eq(messages.conversationId, convo.id), orderBy: asc(messages.createdAt) }) : [];
  };
  const inbound = async (callSid: string) => (await history(callSid)).filter((m) => m.direction === "inbound").map((m) => m.body);
  const QUESTION = "My furnace is making a grinding noise when it starts up.";

  try {
    // Left open from here to see it closed at the end.
    const mute = new WebSocket(`ws://127.0.0.1:${port}/`);
    let muteClosed = false;
    mute.on("close", () => { muteClosed = true; }).on("error", () => {});

    console.log("\nThe webhook chooses the stream or <Gather>");
    check("a bad signature is refused", (await webhook(newCall(), {}, "nope")).status === 403);
    const unset = await webhook(newCall());
    check("no PHONE_STREAM_URL → <Gather>", unset.xml.includes("<Gather") && !unset.xml.includes("<Stream"));
    process.env.PHONE_STREAM_URL = STREAM;
    const first = newCall();
    const up = await webhook(first);
    check("phone server up → <Connect><Stream>", up.xml.includes(`<Connect><Stream url="${STREAM}">`) && !up.xml.includes("<Gather"));
    check("the calls row is recorded", (await db.query.calls.findFirst({ where: eq(calls.providerCallId, first.callSid) }))?.fromNumber === first.from);
    process.env.STT_URL = "http://127.0.0.1:1";
    check("speech recognition down → <Gather>", (await webhook(newCall())).xml.includes("<Gather"));
    process.env.STT_URL = process.env.TTS_URL;
    process.env.PHONE_STREAM_URL = "wss://127.0.0.1:1/";
    const down = await webhook(newCall());
    check("phone server down → <Gather>, with the same greeting", down.xml.includes("<Gather") && down.xml.includes("through to an AI assistant"));
    process.env.PHONE_STREAM_URL = STREAM;

    console.log("\nOnly a call the webhook vouched for is accepted");
    const claim = { callSid: first.callSid, tenantId: tenant.id, from: first.from };
    const good = paramsIn(up.xml);
    const refused = async (callSid: string, params: Record<string, string>) => {
      const t = new FakeTwilio(port, callSid, params);
      const closed = await until(() => t.closed, 1500);
      const spoke = t.count("media") > 0;
      t.ws.terminate();
      return closed && !spoke;
    };
    check("no token", await refused(first.callSid, { tenantId: tenant.id, from: first.from }));
    check("a made-up token", await refused(first.callSid, { ...good, token: `${Date.now() + 9999}.${"0".repeat(64)}` }));
    check("an expired token", await refused(first.callSid, { ...good, token: streamToken(claim, Date.now() - 61_000) }));
    check("another call's token", await refused("CAother", good));
    check("another caller's number", await refused(first.callSid, { ...good, from: "+16175559999" }));
    check("another tenant", await refused(first.callSid, { ...good, tenantId: crypto.randomUUID() }));
    const early = new FakeTwilio(port, "CAearly", {});
    early.ws.removeAllListeners("open");
    early.ws.on("open", () => early.send({ event: "media", media: { payload: "" } }));
    check("audio before a token", await until(() => early.closed, 1500));
    const big = new WebSocket(`ws://127.0.0.1:${port}/`);
    let bigClosed = false;
    big.on("error", () => {}).on("close", () => { bigClosed = true; }).on("open", () => big.send("x".repeat(20_000)));
    check("an oversized message", await until(() => bigClosed, 1500));

    console.log("\nA call");
    speech.spoken = [];
    // Sentences are synthesised in parallel, so requests can arrive in any order.
    // A clip length per sentence shows the order the caller hears them in.
    const opening = ["Hi, thanks for calling Phone Test Heating.", "You're through to an AI assistant.", "What can I help you with?"];
    speech.clipMsFor = Object.fromEntries(opening.map((text, i) => [text, 200 * (i + 1)]));
    const call = new FakeTwilio(port, first.callSid, good);
    await until(() => call.count("mark") >= 3 && call.silent);
    const heard = call.events.join(" ").split("mark").slice(0, -1).map((s) => s.split("media").length - 1);
    check("the greeting discloses the AI, and claims no recording",
      [...speech.spoken].sort().join("|") === [...opening].sort().join("|") && heard.join() === "10,20,30",
      `${speech.spoken.join(" ")} (frames heard: ${heard.join()})`);
    speech.clipMsFor = {};
    check("audio goes out as 20 ms frames, a mark after each sentence", call.count("media") >= 30 && call.events.at(-1) === "mark");
    check("the same token twice is refused", await refused(first.callSid, good));
    call.quiet(1000);
    speech.heardBytes = [];
    ScriptedProvider.enqueue("We can take a look at that. Is it an older unit?");
    call.say(QUESTION);
    check("the reply is spoken", await until(() => speech.spoken.includes("Is it an older unit?") && call.silent), speech.spoken.slice(3).join(" | "));
    check("recognition gets 16 kHz audio of the whole utterance", speech.heardBytes[0] > 600 * 32 && speech.heardBytes[0] < 1600 * 32, `${speech.heardBytes[0]} bytes`);
    await until(async () => (await history(call.callSid)).length === 2);
    const h1 = await history(call.callSid);
    check("both sides are stored, under the real caller", h1.length === 2 && h1[0].body === QUESTION && h1[1].body.includes("Is it an older unit?"));
    check("the caller's number is on the contact", Boolean(await db.query.contacts.findFirst({
      where: and(eq(contacts.tenantId, tenant.id), eq(contacts.primaryPhone, first.from)) })));
    call.ws.close();

    console.log("\nSpeaking over the agent");
    const b = await dial();
    speech.clipMs = 1500;
    ScriptedProvider.enqueue("We look after furnaces of every make across the city. The visit takes about an hour in most homes. Would mornings suit you?");
    b.say(QUESTION);
    await until(() => speech.spoken.includes("Would mornings suit you?") && !b.silent);
    await sleep(300);
    const before = b.count("clear");
    b.talk(400);
    check("sends clear", await until(() => b.count("clear") === before + 1, 1000));
    const sentAtClear = b.count("media");
    await sleep(200);
    check("and no more audio", b.count("media") === sentAtClear);
    speech.clipMs = 200;
    ScriptedProvider.enqueue("An older unit is fine.");
    speech.hears.push("Wait, it is about twenty years old.");
    b.quiet();
    check("the interruption is answered", await until(() => speech.spoken.includes("An older unit is fine.") && b.silent));
    const cut = (await history(b.callSid)).find((m) => m.direction === "outbound");
    check("history keeps what was heard, not the whole reply",
      Boolean(cut?.meta?.interrupted) && cut!.body.length > 0 && !cut!.body.includes("mornings suit you"), cut?.body);
    b.ws.close();

    console.log("\nA voice that is sent as it is made");
    const w = await dial();
    const LONG = "We can send someone out tomorrow morning to take a proper look at it for you.";
    speech.pieceMs = 150; speech.clipMsFor[LONG] = 2000; speech.spoken = [];
    ScriptedProvider.enqueue(LONG);
    const [m0, k0] = [w.count("media"), w.count("mark")];
    w.say(QUESTION);
    // A ready-made opener goes first: 200 ms, 10 frames.
    await until(() => w.count("media") > m0 + 10);
    check("the caller hears it before it is finished", w.count("media") - m0 < 60 && w.count("mark") === k0 + 1, `${w.count("media") - m0} frames`);
    await until(() => w.count("mark") > k0 + 1 && w.silent);
    check("then all of it, once", Math.abs(w.count("media") - m0 - 110) <= 45 && w.count("mark") === k0 + 2, `${w.count("media") - m0} frames`);

    speech.spoken = [];
    ScriptedProvider.enqueue(LONG);
    ScriptedProvider.enqueue("Sure, take your time.");
    const hungUp = speech.hungUp, clears2 = w.count("clear"), m1 = w.count("media");
    w.say("When could they come?");
    await until(() => w.count("media") > m1 + 50);
    w.talk(400);
    await until(() => w.count("clear") > clears2);
    const atCut = w.count("media");
    await sleep(500);
    check("spoken over halfway: the rest is neither sent nor made", w.count("media") === atCut && speech.hungUp === hungUp + 1, `${w.count("media") - atCut} frames, ${speech.hungUp - hungUp} stopped`);
    speech.hears.push("Hold on a second.");
    w.quiet();
    check("and the caller is answered", await until(() => speech.spoken.includes("Sure, take your time.") && w.silent));
    const half = (await history(w.callSid)).filter((x) => x.direction === "outbound" && x.meta?.interrupted).at(-1);
    check("history keeps the half they heard", Boolean(half) && half!.body.endsWith("…") && !half!.body.includes("for you"), half?.body);

    speech.breaksAt = 3; speech.spoken = [];
    ScriptedProvider.enqueue(LONG);
    w.say("Okay, go on.");
    check("the voice dies halfway: the webhook takes the call over", await until(() => w.closed));
    speech.breaksAt = Infinity; speech.pieceMs = 0;
    await sleep(300);

    console.log("\nPausing, then carrying on");
    const m = await dial();
    speech.ttsDelayMs = 400;
    speech.spoken = [];
    m.say("My furnace is making a grinding noise");
    await until(async () => (await inbound(m.callSid)).length === 1);
    const mediaBefore = m.count("media");
    m.talk(400);
    speech.hears.push("and it smells of burning dust.");
    await sleep(600);
    check("nothing is said over them", m.count("media") === mediaBefore);
    m.quiet();
    await until(() => m.count("media") > mediaBefore && m.silent);
    await until(async () => (await history(m.callSid)).some((x) => x.direction === "outbound"));
    const merged = await inbound(m.callSid);
    check("both parts are one turn", merged.length === 1 && merged[0] === "My furnace is making a grinding noise and it smells of burning dust.", JSON.stringify(merged));
    check("with one reply", (await history(m.callSid)).filter((x) => x.direction === "outbound").length === 1);
    speech.ttsDelayMs = 0;
    m.ws.close();

    console.log("\n… unless the first part already booked");
    const k = await dial();
    speech.ttsDelayMs = 400;
    const day = formatInTimeZone(new Date(Date.now() + 2 * 86_400_000), TZ, "yyyy-MM-dd");
    ScriptedProvider.enqueue(
      { toolCalls: [{ name: "book_appointment", input: { service: "furnace repair", starts_at: `${day}T10:00:00` } }] },
      "You're booked for 10 AM.",
    );
    k.say("My name is Sam Carter, please book the 10 AM for my furnace.");
    await until(async () => (await db.query.appointments.findMany({ where: eq(appointments.tenantId, tenant.id) })).length === 1);
    k.say("And bring a filter for the furnace please.");
    await until(async () => (await inbound(k.callSid)).length === 2);
    const parts = await inbound(k.callSid);
    check("the booking's turn is kept and the rest is a second one", parts.length === 2 && parts[0].includes("10 AM"), JSON.stringify(parts));
    await until(() => k.silent && speech.spoken.includes("You're booked for 10 AM."));
    check("the caller is told it is booked", speech.spoken.includes("You're booked for 10 AM."));
    check("there is one booking", (await db.query.appointments.findMany({ where: eq(appointments.tenantId, tenant.id) })).length === 1);
    speech.ttsDelayMs = 0;
    k.ws.close();

    console.log("\nKnowing when they have finished");
    /** Talks, then lets silence arrive in real time. The silence and the recogniser's wait, as the call logs them. */
    const pause = async (text: string, o: { finished?: number; delay?: number; fails?: number; asked?: string } = {}) => {
      const c = await dial();
      if (o.asked) {
        ScriptedProvider.enqueue(o.asked);
        c.say("I need someone to look at my furnace.");
        await until(() => speech.spoken.some((x) => o.asked!.includes(x)));
        await sleep(100);
        await until(() => c.silent);
      }
      Object.assign(speech, { finished: o.finished, sttDelayMs: o.delay ?? 0, sttFails: o.fails ?? 0 });
      const log = console.log, before = speech.heardBytes.length;
      let line = "";
      console.log = (...a: unknown[]) => { const s = a.join(" "); if (s.includes(c.callSid) && s.includes("first audio")) line = s; log(...a); };
      speech.hears.push(text);
      c.talk();
      for (let i = 0; i < 200 && !line; i++) { c.quiet(20); await sleep(20); }
      console.log = log;
      Object.assign(speech, { finished: undefined, sttDelayMs: 0, sttFails: 0 });
      c.ws.close();
      const [, endpoint, stt] = /endpoint (\d+), stt (\d+)/.exec(line) ?? [];
      return { ms: Number(endpoint), stt: Number(stt), requests: speech.heardBytes.length - before };
    };
    const around = (ms: number, want: number) => ms >= want - 20 && ms <= want + 100;
    const plain = await pause("My furnace is making a loud noise");
    check("the words set the wait", around(plain.ms, 550), `${plain.ms} ms`);
    check("… and are already read when it ends, in one request", plain.stt < 60 && plain.requests === 1, `${plain.stt} ms, ${plain.requests} request(s)`);
    const question = await pause("Can you come out tomorrow");
    check("a question is answered sooner", around(question.ms, 450), `${question.ms} ms`);
    const done = await pause("My furnace is making a loud noise", { finished: 0.95 });
    check("sounding finished is sooner still", around(done.ms, 300), `${done.ms} ms`);
    const more = await pause("My furnace is making a loud noise", { finished: 0.1 });
    check("sounding unfinished gets 1.2 s", around(more.ms, 1200), `${more.ms} ms`);
    const number = await pause("416 555", { asked: "What's the best number to reach you?", finished: 0.99 });
    check("half a phone number gets two seconds, as the agent asked for it", around(number.ms, 2000), `${number.ms} ms`);
    const late = await pause("My furnace is making a loud noise", { delay: 800 });
    check("a slow recogniser is waited for, and asked once", late.ms > 800 && late.ms < 1200 && late.requests === 1, `${late.ms} ms, ${late.requests} request(s)`);
    const failed = await pause("My furnace is making a loud noise", { fails: 1 });
    check("a failed look costs nothing: the usual silence, then another try", around(failed.ms, 500) && failed.requests === 2, `${failed.ms} ms, ${failed.requests} request(s)`);

    console.log("\nA gas leak");
    const g = await dial();
    speech.spoken = [];
    g.say("I can smell gas in my basement.");
    await until(() => speech.spoken.length > 0 && !g.silent);
    const clears = g.count("clear");
    g.talk(400); g.quiet();
    check("the agent hangs up once it has spoken", await until(() => g.closed));
    check("the safety line goes out exactly as written", speech.spoken.join(" ") === safetyReply("Phone Test Heating", tenant.country), speech.spoken.join(" "));
    check("and is never cut off", g.count("clear") === clears);
    check("the team has the conversation", Boolean((await db.query.conversations.findFirst({
      where: and(eq(conversations.tenantId, tenant.id), eq(conversations.externalThreadId, g.callSid)) }))?.aiPaused));
    const after = await webhook(g);
    check("the webhook then hangs up", after.xml.includes("<Hangup/>") && !after.xml.includes("<Say"), after.xml.slice(-40));

    console.log("\nTalk of suicide");
    const s = await dial();
    speech.spoken = [];
    s.say("I want to kill myself.");
    await until(() => speech.spoken.some((x) => x.includes("988")) && s.silent);
    await sleep(300);
    check("gets the number, and the agent stays on the line", speech.spoken.join(" ").includes("988") && !s.closed);
    speech.spoken = [];
    s.say("I don't know what to do.");
    check("and is still there for what they say next", await until(() => speech.spoken.join(" ").startsWith("I'm still here")) && !s.closed, speech.spoken.join(" "));
    s.ws.close();
    const s2 = newCall();
    speech.ttsDown = true;
    await webhook(s2);
    const told = await webhook(s2, { SpeechResult: "I want to kill myself.", SequenceNumber: "1" }), still = await webhook(s2, { SpeechResult: "I don't know what to do.", SequenceNumber: "2" });
    check("the webhook keeps listening too", /988[\s\S]*<Gather/.test(told.xml) && /still here[\s\S]*<Gather/.test(still.xml), still.xml.slice(0, 200));
    speech.ttsDown = false;

    console.log("\nOpting out");
    const o = await dial();
    speech.spoken = [];
    o.say("Please don't call me again.");
    await until(() => speech.spoken.length > 0 && o.silent);
    check("is confirmed by rule", speech.spoken.join(" ").startsWith("Understood."), speech.spoken.join(" "));
    check("and recorded", Boolean((await db.query.contacts.findFirst({
      where: and(eq(contacts.tenantId, tenant.id), eq(contacts.primaryPhone, o.from)) }))?.doNotContact));
    o.ws.close();

    console.log("\nA silent line");
    const q = await dial();
    speech.spoken = [];
    q.quiet(8200);
    check("is asked once", await until(() => speech.spoken.length === 1 && q.count("mark") >= 4 && q.silent), speech.spoken[0]);
    q.quiet(8200);
    check("then hung up on, politely", await until(() => q.closed) && speech.spoken.at(-1)!.endsWith("Take care."), speech.spoken.join(" | "));
    check("as the agent's own hang-up", (await db.query.calls.findFirst({ where: eq(calls.providerCallId, q.callSid) }))?.outcome === AGENT_HUNG_UP);

    console.log("\nThe voice fails mid-call");
    const f = await dial();
    speech.ttsDown = true;
    f.say("I can smell gas in my basement.");
    check("the stream closes", await until(() => f.closed));
    const rescued = await webhook(f);
    check("the webhook speaks the safety line itself", /<Say[\s\S]*leave the house now/.test(rescued.xml) && rescued.xml.includes("<Hangup/>"));
    const e = newCall();
    await webhook(e);
    check("a stream that never started falls back to the greeting and <Gather>", /AI assistant[\s\S]*<Gather/.test((await webhook(e)).xml));
    speech.ttsDown = false;

    console.log("\nThe browser route is unchanged");
    const browser = async (body: Record<string, unknown>) => {
      const res = await browserTurn(new Request("http://localhost/api/voice/stream", {
        method: "POST", body: JSON.stringify({ tenant: slug, sessionId: "phone-test-browser", ...body }) }));
      return (await res.text()).split("\n\n").filter(Boolean).map((l) => JSON.parse(l.replace("data: ", "")));
    };
    ScriptedProvider.enqueue("We can look at it.");
    const evs = await browser({ text: QUESTION, alternatives: ["My furnace is making a grinding noise"] });
    check("inbound first, sentences with a delivery, done last",
      evs[0].type === "inbound" && evs.some((x) => x.type === "sentence" && x.delivery?.rate > 0 && x.delivery.exaggeration > 0) && evs.at(-1).type === "done",
      evs.map((x) => x.type).join());
    const again = await browser({ text: "What do you charge?", discard: evs[0].id });
    check("discard removes the earlier guess and its reply", (await inbound("phone-test-browser")).join() === "What do you charge?" && again[0].type === "inbound");
    check("an opt-out is declined on a guess", (await browser({ text: "Don't call me again.", speculative: true })).map((x) => x.type).join() === "declined");
    check("so is an escalation", (await browser({ text: "I smell gas.", speculative: true })).some((x) => x.type === "declined"));
    const placed = await browser({ outbound: { name: "Sam" } });
    check("an outbound call opens with its fixed line", placed.at(-1).model === "outbound-opener" && placed[0].type === "sentence");

    console.log("\nA connection that says nothing");
    check("is closed if it never proves itself", await until(() => muteClosed, 6000));
  } finally {
    await sleep(300); // Bookkeeping that runs after a reply.
    await db.delete(tenants).where(eq(tenants.id, tenant.id));
  }

  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
