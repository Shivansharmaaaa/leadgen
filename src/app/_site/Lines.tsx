import type { Trade } from "./trades";
import f from "./front.module.css";

/** A whole example call. `call` starts with the caller; Leadgen's greeting comes first. */
export function Lines({ id, sign, call }: { id: Trade["id"]; sign: string; call: string[] }) {
  const opening = `Hi, thanks for calling Example ${sign}. You’re through to an AI assistant. What can I help you with?`;
  return (
    <ol className={f.talk}>
      {[opening, ...call].map((said, i) => (
        <li key={i} className={i % 2 ? undefined : `${f.slab} ${f[id]}`}><b>{i % 2 ? "Caller" : "Leadgen"}</b><span>{said}</span></li>
      ))}
    </ol>
  );
}
