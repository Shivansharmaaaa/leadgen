import { TRADES } from "@/server/features/demo-request";
import { DemoForm } from "./DemoForm";
import f from "./front.module.css";

/** The demo form, as a telephone message pad. */
export function Order({ title = "Hear it answer yours", trade, returned }: { title?: string; trade?: string; returned?: string }) {
  return (
    <section id="demo" className={f.order}>
      <div>
        <h2>{title}</h2>
        <p>
          Leadgen is new. So far we&rsquo;ve tested its phone calls in simulation, and we&rsquo;re looking for the first businesses to try it live with.
          Tell us a little about yours and we&rsquo;ll set up a demo.
        </p>
      </div>
      <div className={f.pad}>
        <p className={f.padHead} aria-hidden="true"><span>Telephone message</span><small>To: Leadgen</small></p>
        <p className={f.ticks} aria-hidden="true"><span>Telephoned</span><span>Will call again</span><span data-on>Wants a demo</span></p>
        <DemoForm trades={TRADES} trade={trade} returned={returned} />
      </div>
    </section>
  );
}
