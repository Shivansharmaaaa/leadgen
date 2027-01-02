"use client";

import s from "../_app/app.module.css";

export function PrintButton() {
  return (
    <button onClick={() => window.print()} className={`${s.quiet} no-print`}>
      Print or save as PDF
    </button>
  );
}
