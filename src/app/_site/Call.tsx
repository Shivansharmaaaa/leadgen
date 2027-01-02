"use client";

import { signs } from "./fonts";
import { Lines } from "./Lines";
import { Phone } from "./Phone";
import { usePicked } from "./Picked";
import { TRADES } from "./trades";
import f from "./front.module.css";

/** The picked business's whole call. Leadgen's lines are the street's towers laid on their side. */
export function Call() {
  const { trade, rings, pick } = usePicked();
  return (
    <>
      <div className={f.desk}>
        <h2>The call</h2>
        <Phone key={rings} ringing={rings > 0} />
        <div className={f.switch} role="group" aria-label="Change the business in the example call">
          {TRADES.map((t) => (
            <button key={t.id} type="button" aria-pressed={t === trade} className={`${f[t.id]} ${signs[t.id]}`} onClick={() => pick(t.id)}>{t.sign}</button>
          ))}
        </div>
        <p role="status" className={f.unseen}>{rings > 0 ? `Showing a call to Example ${trade.sign}.` : ""}</p>
        <p>We wrote these examples. The businesses and callers aren’t real. Real calls vary, and there’s a short pause before each reply.</p>
      </div>
      <Lines key={trade.id} id={trade.id} sign={trade.sign} call={trade.call} />
    </>
  );
}
