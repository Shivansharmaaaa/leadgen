import { readAhead, resample, Resampler, wavPieces } from "@/server/voice/pcm";

/** Speech played as it is made: the same sound in pieces as whole. Run: npm run speech-stream:test */
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${ok || !detail ? "" : `  — ${detail}`}`);
  if (!ok) failures++;
}
const same = (a: Int16Array, b: Int16Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const cat = (parts: Int16Array[]) => Int16Array.from(parts.flatMap((p) => [...p]));
const sound = (rate: number, ms: number) => Int16Array.from({ length: Math.floor((rate * ms) / 1000) }, (_, i) =>
  9000 * Math.sin((2 * Math.PI * 440 * i) / rate) + 4000 * Math.sin((2 * Math.PI * 2100 * i) / rate));
function wav(pcm: Int16Array, rate: number, o: { size?: number; bits?: number; after?: Buffer } = {}): Uint8Array {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt16LE(2, 32); h.writeUInt16LE(o.bits ?? 16, 34); h.write("data", 36); h.writeUInt32LE(o.size ?? pcm.length * 2, 40);
  return new Uint8Array(Buffer.concat([h, Buffer.from(pcm.buffer), o.after ?? Buffer.alloc(0)]));
}
/** The bytes in pieces of `size`, and then `fail`, if given. */
function sent(bytes: Uint8Array, size: number, o: { fail?: boolean; stopped?: () => void } = {}) {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (at < bytes.length) { c.enqueue(bytes.slice(at, at += size)); return; }
      if (o.fail) c.error(new Error("cut short")); else c.close();
    },
    cancel: o.stopped,
  });
}
async function all(s: AsyncIterable<Int16Array>) { const out: Int16Array[] = []; for await (const p of s) out.push(p); return cat(out); }
const message = (p: Promise<unknown>) => p.then(() => "", (e: Error) => e.message);

async function main() {
  console.log("\nIn pieces, the same samples as whole");
  for (const [from, to] of [[44_100, 48_000], [44_100, 8000], [24_000, 8000], [24_000, 48_000], [8000, 16_000], [24_000, 24_000]]) {
    const whole = sound(from, 700), want = resample(whole, from, to);
    const r = new Resampler(from, to), got: Int16Array[] = [];
    for (let at = 0, n = 1; at < whole.length; n = (n * 7 + 3) % 2000 + 1) got.push(r.push(whole.subarray(at, at += n)));
    got.push(r.flush());
    check(`${from} to ${to}`, same(cat(got), want) && want.length === Math.floor((whole.length * to) / from), `${cat(got).length} of ${want.length}`);
  }

  console.log("\nReading what a speech service sends");
  const pcm = sound(24_000, 300), want = resample(pcm, 24_000, 8000);
  for (const size of [1, 7, 43, 45, 4097, 1e6]) check(`${size} byte(s) at a time`, same(await all(wavPieces(sent(wav(pcm, 24_000), size), 8000)), want));
  check("its length not known when it began", same(await all(wavPieces(sent(wav(pcm, 24_000, { size: 0xffffffff }), 999), 8000)), want));
  check("a note after the sound is not played", same(await all(wavPieces(sent(wav(pcm, 24_000, { after: Buffer.from("LIST\x08\0\0\0INFOabcd") }), 999), 8000)), want));
  check("cut short: says so", await message(all(wavPieces(sent(wav(pcm, 24_000, { size: 0xffffffff }), 999, { fail: true }), 8000))) === "cut short");
  check("not a WAV", (await message(all(wavPieces(sent(new TextEncoder().encode("<html>an error page</html>"), 999), 8000)))).includes("did not return"));
  check("nothing at all", (await message(all(wavPieces(sent(new Uint8Array(0), 9), 8000)))).includes("no audio"));
  check("8-bit sound is refused, not played as noise", (await message(all(wavPieces(sent(wav(pcm, 24_000, { bits: 8 }), 999), 8000)))).includes("16-bit"));
  let stopped = false;
  for await (const _ of wavPieces(sent(wav(pcm, 24_000), 999, { stopped: () => { stopped = true; } }), 8000)) break;
  await new Promise((r) => setTimeout(r, 5));
  check("stopped early: the service is told", stopped);

  console.log("\nReading ahead");
  const order: string[] = [];
  const ahead = readAhead((async function* () { for (const n of [1, 2, 3]) { order.push(`made ${n}`); yield n; } })());
  await new Promise((r) => setTimeout(r, 5));
  check("made before anyone listens", order.length === 3);
  const heard: number[] = []; for await (const n of ahead) heard.push(n);
  check("heard in order", heard.join() === "1,2,3");
  const broken = readAhead((async function* () { yield 1; throw new Error("engine died"); })());
  await broken.first;
  const before: number[] = [];
  check("what came before a failure is heard, and then it is reported", await message((async () => { for await (const n of broken) before.push(n); })()) === "engine died" && before.join() === "1");

  console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
  process.exit(failures ? 1 : 0);
}
main();
