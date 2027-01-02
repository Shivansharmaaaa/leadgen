import f from "./front.module.css";

/** Ten finger holes, set round the dial the way a real one is, with a gap at the lower right for the stop. */
const HOLES = Array.from({ length: 10 }, (_, i) => {
  const a = ((-62 - i * 29) * Math.PI) / 180;
  return [Math.round(360 + 78 * Math.cos(a)), Math.round(292 + 78 * Math.sin(a))];
});

/** The curly cord, from the handset round to the back of the base. */
const CORD = "M" + Array.from({ length: 241 }, (_, i) => {
  const t = i / 240, u = 1 - t, turn = t * Math.PI * 2 * 13;
  const x = u * u * 92 + 2 * u * t * -48 + t * t * 104, y = u * u * 132 + 2 * u * t * 276 + t * t * 404;
  return `${(x + 15 * Math.cos(turn)).toFixed(1)} ${(y + 12 * Math.sin(turn)).toFixed(1)}`;
}).join("L");

/** The part you pick up. */
const Receiver = () => (
  <>
    <path fill="#dd2f1b" d="M58 92C56 36 104 14 172 24c96 14 280 14 376 0 68-10 116 12 114 68-1 34-18 50-50 50h-46c-32 0-38-26-62-38-62-14-226-14-288 0-24 12-30 38-62 38h-46c-32 0-49-16-50-50Z" />
    <path fill="#a81a0a" d="M548 24c68-10 116 12 114 68-1 34-18 50-50 50h-46c-32 0-38-26-62-38 50-10 64-40 44-80Z" />
    <path fill="#ff6a4d" d="M84 62c8-26 42-34 88-28 96 14 260 15 356 2-90 24-270 24-366 10-40-6-64-2-78 16Z" />
    <path fill="var(--trim, #17131c)" d="M78 132h110q-10 20-34 20h-44q-24 0-32-20ZM532 132h110q-8 20-32 20h-44q-24 0-34-20Z" />
  </>
);

/** A rotary desk phone in the same flat planes as the signs. */
export function Phone({ ringing }: { ringing: boolean }) {
  return (
    <svg className={`${f.phone} ${ringing ? f.ringing : ""}`} viewBox="0 0 720 440" aria-hidden="true">
      <path d={CORD} fill="none" stroke="var(--trim, #17131c)" strokeWidth="6" strokeLinejoin="round" />
      <g className={f.body}>
        <path fill="var(--trim, #17131c)" d="M222 118h48v60h-48zM450 118h48v60h-48z" />
        <path fill="#dd2f1b" d="M196 166q164-22 328 0 24 4 34 30l78 196q8 32-26 32H110q-34 0-26-32l78-196q10-26 34-30Z" />
        <path fill="#a81a0a" d="M524 166q24 4 34 30l78 196q8 32-26 32H520q20-130-52-262 30 1 56 4Z" />
        <path fill="#ff6a4d" d="M196 166q164-22 328 0l6 14q-170-20-340 0Z" />
        <path fill="var(--trim, #17131c)" d="M92 406h536q4 30-22 30H114q-26 0-22-30Z" />
        <circle cx="360" cy="292" r="116" fill="#17131c" /><circle cx="360" cy="292" r="107" fill="#fdfcf8" />
        <g className={f.dial}>{HOLES.map(([x, y]) => <circle key={`${x} ${y}`} cx={x} cy={y} r="16.5" fill="#17131c" />)}</g>
        <circle cx="360" cy="292" r="41" fill="#f7c414" /><path fill="#d9a800" d="M360 251a41 41 0 0 1 0 82Z" />
        <path stroke="#dd2f1b" strokeWidth="11" strokeLinecap="round" d="m414 352 30 32" />
      </g>
      <g className={f.receiver}><Receiver /></g>
    </svg>
  );
}
