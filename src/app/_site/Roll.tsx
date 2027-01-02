import { signs } from "./fonts";
import f from "./front.module.css";

/**
 * What everyone was in the middle of when the phone rang, each in the lettering of its own shop.
 * size: what makes that line fill the width, as a share of it.
 */
const LINES: { time: string; busy: string; sign: keyof typeof signs; colour: string; size: number }[] = [
  { time: "9.05", busy: "Mid-haircut", sign: "salon", colour: "#ff93bd", size: 12.6 },
  { time: "9.40", busy: "Under a car", sign: "garage", colour: "#7f98ff", size: 15.1 },
  { time: "10.15", busy: "Both hands in a wall", sign: "plumber", colour: "#f7c414", size: 7.15 },
  { time: "11.30", busy: "Washing the dog", sign: "pets", colour: "#35bda9", size: 6.75 },
  { time: "1.20", busy: "Forty stems to wire", sign: "florist", colour: "#fdfcf8", size: 9.25 },
  { time: "2.10", busy: "In front of a class", sign: "tutor", colour: "#f58a3d", size: 7.85 },
  { time: "3.45", busy: "Showing a flat", sign: "homes", colour: "#ff93bd", size: 5.08 },
];

/** Three strokes of the same hand, so the lines don't match. */
const STROKES = ["M4 58C180 40 330 66 520 46S840 56 996 38", "M8 44C210 62 380 36 560 54S860 40 992 58", "M3 52C140 60 300 40 480 50S800 62 997 44"];

export function Roll() {
  return (
    <ol className={f.roll}>
      {LINES.map((l, i) => (
        <li key={l.time}>
          <time>{l.time}</time>
          <p style={{ color: l.colour, "--size": l.size } as React.CSSProperties}>
            <span className={signs[l.sign]}>{l.busy}</span>
            <svg className={f.pencil} viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d={STROKES[i % 3]} /></svg>
          </p>
        </li>
      ))}
      <li className={f.caught}>
        <time>4.30</time>
        <p style={{ "--size": 12.2 } as React.CSSProperties}>
          <span>You got one</span>
          <svg className={f.pencil} viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="M620 12C300-8 14 30 10 104s250 92 520 86 462-40 460-98S760 4 420 22" /></svg>
        </p>
      </li>
    </ol>
  );
}
