"use client";

import { useState } from "react";
import { signs } from "./fonts";
import { Phone } from "./Phone";
import f from "./front.module.css";

/** top: how far the roof sits below the top, as a share of the street's width. size: the lettering, same unit. */
const TRADES: { id: keyof typeof signs; sign: string; top: number; size: number; caller: string; reply: string }[] = [
  { id: "pets", sign: "Pets", top: 27, size: 6.2, caller: "Do you do cockapoos? Mine’s in a right state.", reply: "We do. I have Thursday at 9 or 1. What’s your dog’s name?" },
  { id: "salon", sign: "Salon", top: 42, size: 6.6, caller: "Any chance of a colour on Friday?", reply: "I have Friday at 11 or 3. Which suits you?" },
  { id: "garage", sign: "Garage", top: 40, size: 7.4, caller: "There’s a grinding noise every time I brake.", reply: "Best to have that looked at soon. Could you bring it in on Thursday at 8:30?" },
  { id: "plumber", sign: "Plumber", top: 40, size: 6, caller: "My water heater’s leaking on the garage floor.", reply: "Okay. Is it a slow drip or a steady flow?" },
  { id: "florist", sign: "Florist", top: 40, size: 7.2, caller: "I’m getting married in June and I need flowers.", reply: "Congratulations! Shall I find you a time to talk it through?" },
  { id: "heating", sign: "Heating", top: 40, size: 5.4, caller: "It’s freezing in here. The heating won’t come on.", reply: "Let’s get that sorted. Is anyone at home very young, elderly or unwell?" },
  { id: "tutor", sign: "Tutor", top: 42, size: 6.4, caller: "My son’s falling behind in maths. Do you have space?", reply: "Let me look. What year is he in, and which days work best?" },
  { id: "homes", sign: "Homes", top: 24, size: 4, caller: "Is the two-bed on Mill Road still free to view?", reply: "Let me check that. Which day would suit you for a viewing?" },
];

/** The street of signs with one telephone on its rooftops. Choosing a sign shows a call to that business. */
export function Street() {
  const [id, setId] = useState<string>("plumber");
  const [rings, setRings] = useState(0);
  const now = TRADES.find((t) => t.id === id)!;
  return (
    <>
      <div className={f.street} role="group" aria-label="Choose a business to see an example call">
        <Phone key={rings} ringing={rings > 0} />
        {TRADES.map((t, i) => (
          <button
            key={t.id} type="button" aria-pressed={t.id === id} className={`${f.tower} ${f[t.id]}`}
            style={{ "--top": t.top, "--size": t.size, "--i": i } as React.CSSProperties}
            onClick={() => { setId(t.id); setRings((n) => n + 1); }}
          >
            <span className={signs[t.id]}>{t.sign}</span>
          </button>
        ))}
      </div>
      <div className={f.exchange} aria-live="polite">
        <p className={`${f.picked} ${signs[now.id]}`}>{now.sign}</p>
        <p><b>Caller</b>{now.caller}</p>
        <p><b>Leadgen</b>{now.reply}</p>
        <small>Pick a sign to change the call. These are examples we wrote, not real calls.</small>
      </div>
    </>
  );
}
