import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, tenants } from "@/server/db";
import { forgetOwnVoice, setOwnVoice, setVoice } from "@/server/settings";
import { speak, speaker, voiceFrom, VOICES } from "@/server/voice/voices";

/** Which voice a business answers with, against two stand-in speech engines. Run: npm run voices:test */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${ok || !detail ? "" : `  — ${detail}`}`);
  if (!ok) failures++;
}
const wav = () => { const b = Buffer.alloc(44 + 320); b.write("RIFF", 0); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(320, 40); return b; };
async function engine(speed: number, embed: () => [number, string] = () => [500, ""]) {
  const asked: { voice?: string; speaker?: number[]; stream?: boolean }[] = [];
  const pieces = { slow: false, stopped: 0 };
  const server = createServer(async (req, res) => {
    const parts: Buffer[] = []; for await (const c of req) parts.push(c as Buffer);
    if (req.url === "/health") return void res.end(JSON.stringify({ ok: true, speed }));
    if (req.url === "/embed") { const [code, body] = embed(); res.statusCode = code; return void res.end(body); }
    asked.push(JSON.parse(Buffer.concat(parts).toString()));
    if (!pieces.slow) return void res.end(wav());
    res.on("close", () => { if (!res.writableFinished) pieces.stopped++; });
    res.write(wav()); for (let i = 0; i < 20 && !res.destroyed; i++) { await new Promise((r) => setTimeout(r, 50)); res.write(Buffer.alloc(320)); }
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { asked, pieces, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

async function main() {
  const numbers = Array.from({ length: 192 }, (_, i) => i / 1000);
  let answer: [number, string] = [200, JSON.stringify({ speaker: numbers })];
  const kokoro = await engine(0.96), zonos = await engine(1, () => answer);
  // Nobody is signed in here, and a password in .env would close the route.
  delete process.env.ADMIN_PASSWORD;
  process.env.TTS_URL = kokoro.url; process.env.ZONOS_URL = zonos.url; process.env.STT_URL = kokoro.url;
  const { enginesUp } = await import("@/server/voice/phone/engines");
  const made = await db.insert(tenants).values(["a", "b"].map((n) => ({ name: `Voice ${n}`, slug: `voices-${n}-${randomUUID().slice(0, 8)}` }))).returning();
  const now = async (id: string) => (await db.query.tenants.findFirst({ where: eq(tenants.id, id) }))!.settings ?? {};
  const [a, b] = made.map((t) => t.id);
  try {
    console.log("\nChoosing");
    check("27 natural voices and our first three", VOICES.filter((v) => v.id.startsWith("zonos:")).length === 27 && VOICES.length === 30 && new Set(VOICES.map((v) => v.id)).size === 30);
    check("nothing chosen: the usual engine", speaker(await now(a)).engine === "kokoro");
    check("a voice is saved", (await setVoice(a, "zonos:imogen")).ok && (await now(a)).voice === "zonos:imogen");
    await speak(await now(a), "Hello.");
    check("and it speaks", zonos.asked.at(-1)?.voice === "imogen");
    check("one that doesn't exist is refused", !(await setVoice(a, "zonos:../../etc")).ok);
    check("so is 'own' before there is one", !(await setVoice(a, "own")).ok);

    console.log("\nPlayed as it is made");
    const { POST: page } = await import("@/app/api/voice/tts/route");
    zonos.pieces.slow = true;
    const began = Date.now(), stop = new AbortController();
    const res = await page(new Request("http://localhost/api/voice/tts", { method: "POST", body: JSON.stringify({ text: "Hello.", tenant: made[0].slug }), signal: stop.signal }));
    const reader = res.body!.getReader(), first = await reader.read();
    check("the page gets the first sound before the rest exists", res.ok && (first.value?.length ?? 0) > 44 && Date.now() - began < 600, `${Date.now() - began} ms`);
    check("the engine is asked for it that way", zonos.asked.at(-1)?.stream === true && zonos.asked.at(-1)?.voice === "imogen");
    stop.abort(); await reader.cancel().catch(() => {});
    for (let i = 0; i < 40 && !zonos.pieces.stopped; i++) await new Promise((r) => setTimeout(r, 25));
    check("spoken over: the engine stops making it", zonos.pieces.stopped === 1);
    zonos.pieces.slow = false;

    console.log("\nTheir own voice");
    const own = await voiceFrom(new Uint8Array([1, 2, 3]));
    check("is made from a recording", "speaker" in own && own.speaker.length === 192);
    await setOwnVoice(a, numbers, null);
    await speak(await now(a), "Hello.");
    check("speaks for them", zonos.asked.at(-1)?.speaker?.length === 192);
    check("with when it was agreed", Boolean((await now(a)).ownVoice?.agreedAt));
    check("and can't be chosen by another business", !(await setVoice(b, "own")).ok && !(await now(b)).ownVoice);
    await forgetOwnVoice(a);
    check("deleted, it is gone and the usual voice is back", !(await now(a)).ownVoice && !(await now(a)).voice);
    answer = [400, "That was too short or too quiet."];
    const short = await voiceFrom(new Uint8Array([1]));
    check("a bad recording says why", "error" in short && /too short/.test(short.error));
    answer = [200, JSON.stringify({ speaker: [1, 2] })];
    check("a broken answer is not saved as a voice", "error" in await voiceFrom(new Uint8Array([1])));

    console.log("\nOn a phone call");
    await setVoice(a, "zonos:imogen");
    const up = await enginesUp(await now(a));
    check("the chosen voice, at its own pace", up?.speed === 1 && up.voice?.voice === "zonos:imogen");
    await zonos.stop();
    const down = await enginesUp(await now(a));
    check("its engine down: the usual voice answers, not silence", down?.speed === 0.96 && down.voice === null);
    await kokoro.stop();
    check("everything down: no call is taken this way", await enginesUp(await now(a)) === null);
  } finally {
    for (const t of made) await db.delete(tenants).where(eq(tenants.id, t.id));
  }
  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main();
