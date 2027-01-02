import f from "./front.module.css";

/** What was in everyone's hands when the phone rang: eight objects, same angle, same light. */
const FRAMES: [time: string, hands: string, art: React.ReactNode][] = [
  ["9.05", "Mid-haircut", <><circle cx="34" cy="76" r="11" /><circle cx="66" cy="76" r="11" /><path d="M41 67 64 14M59 67 36 14" /></>],
  ["9.40", "Under a car", <><circle cx="50" cy="50" r="34" strokeWidth="13" /><circle cx="50" cy="50" r="9" /><path d="M50 41V22M58 54l16 9M42 54l-16 9" /></>],
  ["10.15", "Both hands in a wall", <path key="a" d="M26 82 58 48M54 18a19 19 0 1 0 27 27L68 47 55 33Z" strokeWidth="11" strokeLinejoin="round" />],
  ["11.30", "Washing the dog", <><ellipse cx="50" cy="66" rx="19" ry="16" fill="currentColor" /><ellipse cx="24" cy="44" rx="6" ry="9" fill="currentColor" /><ellipse cx="41" cy="27" rx="6" ry="10" fill="currentColor" /><ellipse cx="60" cy="27" rx="6" ry="10" fill="currentColor" /><ellipse cx="77" cy="44" rx="6" ry="9" fill="currentColor" /></>],
  ["1.20", "Forty stems to wire", <><path d="M50 92V48M50 76C36 74 30 66 28 54M50 82c14-2 20-10 22-22" /><path fill="currentColor" d="M32 14c0 26 6 36 18 36s18-10 18-36L58 26 50 10 42 26Z" /></>],
  ["2.10", "In front of a class", <><path d="M22 84 30 60 70 16 84 30 42 74Z" strokeLinejoin="round" /><path d="M60 27 73 40M30 60l12 14" /></>],
  ["3.45", "Showing a flat", <><circle cx="32" cy="50" r="17" strokeWidth="10" /><path d="M50 50h42M76 50v16M89 50v13" strokeWidth="9" /></>],
  ["4.30", "The one you caught", <path key="b" fill="currentColor" d="M12 56C12 22 88 22 88 56v8H66V52c-8-5-24-5-32 0v12H12Z" />],
];

export function Roll() {
  return (
    <ol className={f.roll}>
      {FRAMES.map(([time, hands, art], i) => (
        <li key={time}>
          <div className={f.frame}>
            <svg viewBox="0 0 100 100" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="6">{art}</svg>
            <svg className={f.pencil} viewBox="0 0 150 100" aria-hidden="true">
              {i === 7
                ? <path pathLength="1" d="M90 6C33 0 6 24 8 52s36 43 78 41 61-25 55-51S105 4 57 11" />
                : <><path pathLength="1" d={`M${12 + (i % 3) * 5} 9Q72 46 ${139 - (i % 2) * 7} 92`} /><path pathLength="1" d={`M137 ${7 + (i % 3) * 3}Q81 48 14 ${93 - (i % 2) * 5}`} /></>}
            </svg>
          </div>
          <p><time>{time}</time> {hands}</p>
        </li>
      ))}
    </ol>
  );
}
