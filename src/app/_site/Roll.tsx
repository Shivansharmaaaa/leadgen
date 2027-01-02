import { Receiver } from "./Phone";
import f from "./front.module.css";

const INK = "#17131c", PAPER = "#fdfcf8", RED = "#dd2f1b", DARK_RED = "#9c1a0c", BLUE = "#1c3fc4", DARK_BLUE = "#0f2683",
  YOLK = "#f7c414", PINK = "#ff93bd", DARK_PINK = "#d65e8d", GREEN = "#0d6f63", DARK_GREEN = "#064a41", ORANGE = "#f0701a", DARK_ORANGE = "#b54a06";

/** What everyone had their hands full of when the phone rang. Eight small posters, drawn in the hero's flat planes. */
const POSTERS: { time: string; hands: string; ground: string; art: React.ReactNode }[] = [
  {
    time: "9.05", hands: "Mid-haircut", ground: PINK, art: <>
      {[0, 1, 2, 3, 4, 5, 6].map((i) => <path key={i} d={`M${150 + i * 40} -10C${120 + i * 40} 90 ${190 + i * 38} 150 ${150 + i * 36} ${250 + (i % 3) * 26}`} stroke={INK} strokeWidth="25" fill="none" />)}
      <path fill={PAPER} d="M-20 168 262 262 242 292Z" /><path fill="#bdb9c2" d="M-20 168 242 292 226 300Z" />
      <path fill={PAPER} d="M-20 420 262 290 240 262Z" /><path fill="#bdb9c2" d="M-20 420 262 290 272 300Z" />
      <circle cx="318" cy="222" r="52" fill="none" stroke={RED} strokeWidth="27" /><circle cx="318" cy="346" r="52" fill="none" stroke={RED} strokeWidth="27" />
      <path stroke={RED} strokeWidth="29" d="M232 268 276 246M232 292 276 322" /><circle cx="226" cy="279" r="12" fill={INK} />
    </>,
  },
  {
    time: "9.40", hands: "Under a car", ground: RED, art: <>
      <path fill={INK} d="M-10 110 70 96 118 10H430V300H-10Z" /><path fill="#3a3342" d="M132 24H430V104H88Z" />
      <circle cx="62" cy="186" r="42" fill={YOLK} /><path fill={PAPER} d="M62 144a42 42 0 0 1 0 84Z" />
      <path fill={PAPER} d="M140 168H400v14H140zM140 194H400v14H140zM140 220H400v14H140z" />
      <path fill={BLUE} d="M150 300h62l-12 128h-62zM252 300h62l20 128h-62z" /><path fill={DARK_BLUE} d="M190 300h22l-12 128h-22zM294 300h20l20 128h-20z" />
      <path fill={PAPER} d="M78 428h122v34H78q0-28 0-34ZM272 428h124q4 34-2 34H272Z" /><path fill={YOLK} d="M76 462h124v12H76zM272 462h124v12H272z" />
    </>,
  },
  {
    time: "10.15", hands: "Both hands in a wall", ground: GREEN, art: <>
      <path fill={DARK_GREEN} d="M0 120h400M0 120v6h400v-6zM0 262h400v6H0zM130 0h6v120h-6zM300 0h6v120h-6zM34 126h6v136h-6zM360 126h6v136h-6z" />
      <path fill={INK} d="m74 96 76-18 58 16 70-22 52 42 8 92-34 52-96 14-92-12-58-44Z" />
      <path fill={ORANGE} d="M96 60h46v250H96z" /><path fill={DARK_ORANGE} d="M126 60h16v250h-16z" /><path fill={YOLK} d="M86 120h66v26H86z" />
      <path fill={PAPER} d="M262 250 250 132c-26-14-34-44-20-70l24 32 26-6 6-32c26 14 34 46 14 70l12 124Z" /><path fill="#bdb9c2" d="M286 56c26 14 34 46 14 70l12 124h-24l-12-120Z" />
      <path fill={RED} d="M70 510 84 318h74l22 192zM222 510l26-192h74l14 192z" /><path fill={DARK_RED} d="M134 318h24l22 192h-34zM300 318h22l14 192h-30z" />
      <path fill={PAPER} d="M78 306h86v22H78zM242 306h86v22h-86z" />
      <rect x="74" y="200" width="92" height="106" rx="20" fill="#c98258" /><rect x="238" y="200" width="92" height="106" rx="20" fill="#c98258" />
      <path stroke="#8d5a3a" strokeWidth="5" strokeLinecap="round" d="M82 226h70M82 252h70M82 278h70M252 226h70M252 252h70M252 278h70" />
    </>,
  },
  {
    time: "11.30", hands: "Washing the dog", ground: BLUE, art: <>
      <path fill={INK} d="M150 510V250c0-76 54-112 112-112 30 0 48 14 66 36l72 26c16 6 14 44-6 50l-76 20c-14 22-18 46-18 76v164Z" />
      <path fill={ORANGE} d="M206 168c-56-4-92 40-86 124 2 30 46 34 58 6 12-30 8-92 28-130Z" /><path fill={DARK_ORANGE} d="M206 168c-34 20-40 92-58 152 14 0 24-8 30-22 12-30 8-92 28-130Z" />
      <circle cx="282" cy="196" r="13" fill={PAPER} /><circle cx="286" cy="198" r="6" fill={INK} /><circle cx="398" cy="210" r="15" fill={RED} />
      <g fill={PAPER}><circle cx="228" cy="130" r="36" /><circle cx="268" cy="112" r="28" /><circle cx="190" cy="140" r="24" /><circle cx="110" cy="430" r="66" /><circle cx="196" cy="452" r="74" /><circle cx="290" cy="440" r="62" /><circle cx="366" cy="462" r="58" /><circle cx="30" cy="468" r="62" /><path d="M0 460h400v60H0z" /></g>
      <g fill="#c6d0f4"><circle cx="216" cy="122" r="9" /><circle cx="84" cy="404" r="14" /><circle cx="172" cy="420" r="17" /><circle cx="276" cy="412" r="12" /></g>
      <g fill="none" stroke={PAPER} strokeWidth="6"><circle cx="66" cy="238" r="20" /><circle cx="352" cy="96" r="14" /><circle cx="96" cy="180" r="10" /></g>
    </>,
  },
  {
    time: "1.20", hands: "Forty stems to wire", ground: YOLK, art: <>
      {[-150, -100, -50, 0, 50, 100, 150].map((x, i) => <path key={x} stroke={i % 2 ? DARK_GREEN : GREEN} strokeWidth="13" d={`M${200 + x} ${190 + Math.abs(x) / 3}L${200 - x / 4} 520`} />)}
      {[[-150, 172, 1], [150, 172, 0], [-100, 120, 0], [100, 120, 1], [-50, 176, 1], [50, 176, 0], [0, 108, 1]].map(([x, y, red]) => (
        <g key={x} transform={`translate(${200 + x} ${y}) rotate(${x / 6})`}>
          <path fill={red ? RED : PINK} d="M-38-42-16-16 0-54 16-16 38-42V14C38 48 20 58 0 58S-38 48-38 14Z" /><path fill={red ? DARK_RED : DARK_PINK} d="M0-54 16-16 38-42V14C38 48 20 58 0 58Z" />
        </g>))}
      <path fill={PAPER} d="M124 352h152l-14 46H138z" /><path fill={BLUE} d="M130 366h140l-6 18H136z" />
    </>,
  },
  {
    time: "2.10", hands: "In front of a class", ground: INK, art: <>
      {([[28, 250, GREEN, "#8d5a3a"], [104, 130, RED, "#f0c3a0"], [182, 220, YOLK, "#5d3a26"], [258, 96, BLUE, "#c98258"], [336, 190, PINK, "#8d5a3a"]] as const).map(([x, y, sleeve, skin]) => (
        <g key={x} transform={`translate(${x} ${y})`}>
          <path fill={skin} d="M-24 62V22c0-8 11-8 11 0V-22c0-9 12-9 12 0v-12c0-9 12-9 12 0v12c0-9 12-9 12 0V62l-6 40h-34zM-24 50l-16-22c-5-8 5-15 11-8l9 10Z" />
          <path fill={sleeve} d="M-29 96h58v420h-58z" /><path fill={INK} opacity=".28" d="M10 96h19v420H10z" /><path fill={PAPER} d="M-32 92h64v16h-64z" />
        </g>))}
    </>,
  },
  {
    time: "3.45", hands: "Showing a flat", ground: ORANGE, art: <>
      <path fill={DARK_ORANGE} d="M0 404h400v110H0z" /><path fill={INK} d="M112 66h196v338H112z" /><path fill={YOLK} d="M128 82h164v322H128z" />
      <path fill="#ffe58a" d="M128 404h164l92 110H40Z" />
      <path fill={BLUE} d="M164 130h92v98h-92z" /><path fill={PAPER} d="M206 130h8v98h-8zM164 175h92v8h-92z" />
      <path fill={PAPER} d="M292 82l96-40v420l-96-58z" /><path fill="#cfcabb" d="M310 112l56-22v130l-56 8zM310 256l56-4v142l-56-26z" /><circle cx="306" cy="242" r="9" fill={RED} />
      <path fill={INK} d="M176 288a22 22 0 1 1 30 0l12 20v110h-54V308ZM232 312a17 17 0 1 1 24 0l10 14v92h-44v-92Z" />
    </>,
  },
  {
    time: "4.30", hands: "The one you caught", ground: PAPER, art: <>
      <g transform="translate(330 30) rotate(104) scale(.62)"><Receiver /></g>
      <path fill={BLUE} d="M176 510 190 378h92l34 132z" /><path fill={DARK_BLUE} d="M246 378h36l34 132h-42z" /><path fill={PAPER} d="M180 360h108v24H180z" />
      <path fill="#c98258" d="M194 362V214c0-16 12-26 28-26h40c16 0 26 10 26 26v84c0 30-8 44-16 64Z" />
      <path stroke="#8d5a3a" strokeWidth="5" strokeLinecap="round" fill="none" d="M214 214h66M214 244h68M214 274h66" />
    </>,
  },
];

export function Roll() {
  return (
    <ol className={f.roll}>
      {POSTERS.map((p, i) => (
        <li key={p.time}>
          <figure style={{ background: p.ground }}>
          <svg viewBox="0 0 400 500" preserveAspectRatio="xMidYMid slice" aria-hidden="true">{p.art}</svg>
          <svg className={f.pencil} viewBox="0 0 400 500" preserveAspectRatio="none" aria-hidden="true">
            {i === 7
              ? <path pathLength="1" d="M252 42C96 26 20 120 24 246s86 212 186 206 172-104 166-214S286 24 136 58" />
              : <><path pathLength="1" d={`M${32 + (i % 3) * 14} 34Q186 236 ${366 - (i % 2) * 20} 462`} /><path pathLength="1" d={`M${362 - (i % 2) * 12} ${30 + (i % 3) * 12}Q218 232 34 ${466 - (i % 2) * 16}`} /></>}
          </svg>
          </figure>
          <p><time>{p.time}</time><span>{p.hands}</span></p>
        </li>
      ))}
    </ol>
  );
}
