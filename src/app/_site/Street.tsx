"use client";

import { signs } from "./fonts";
import { Phone } from "./Phone";
import { usePicked } from "./Picked";
import { TRADES } from "./trades";
import f from "./front.module.css";

/** The street of signs with one telephone on its rooftops. Choosing a sign shows how a call to that business starts. */
export function Street() {
  const { trade, rings, pick } = usePicked();
  return (
    <>
      <div className={f.street} role="group" aria-label="Choose a business to see an example call">
        <Phone key={rings} ringing={rings > 0} />
        {TRADES.map((t, i) => (
          <button
            key={t.id} type="button" aria-pressed={t === trade} className={`${f.tower} ${f[t.id]}`}
            style={{ "--top": t.top, "--size": t.size, "--i": i } as React.CSSProperties} onClick={() => pick(t.id)}
          >
            <span className={signs[t.id]}>{t.sign}</span>
          </button>
        ))}
      </div>
      <div className={f.exchange} aria-live="polite">
        <p className={`${f.picked} ${signs[trade.id]}`}>{trade.sign}</p>
        <p><b>Caller</b>{trade.call[0]}</p>
        <p><b>Leadgen</b>{trade.call[1]}</p>
        <small>Pick a sign to change the call. These are examples we wrote, not real calls. <a href="#call">See the whole call</a></small>
      </div>
    </>
  );
}
