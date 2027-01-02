"use client";

import { signs } from "./fonts";
import { Phone } from "./Phone";
import { usePicked } from "./Picked";
import { TRADES } from "./trades";
import f from "./front.module.css";

/** The picked business's whole call. Leadgen's lines are the street's towers laid on their side. */
export function Call() {
  const { trade, rings, pick } = usePicked();
  const opening = `Hi, thanks for calling Example ${trade.sign}. You’re through to an AI assistant. What can I help you with?`;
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
      <ol key={trade.id} className={f.talk}>
        {[opening, ...trade.call].map((said, i) => (
          <li key={i} className={i % 2 ? undefined : `${f.slab} ${f[trade.id]}`}><b>{i % 2 ? "Caller" : "Leadgen"}</b><span>{said}</span></li>
        ))}
      </ol>
    </>
  );
}
