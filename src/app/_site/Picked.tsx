"use client";

import { createContext, useContext, useState } from "react";
import { TRADES, type Trade } from "./trades";

type Picked = { trade: Trade; rings: number; pick: (id: string) => void };
const Context = createContext<Picked | null>(null);

/** Which sign is picked. The street at the top and the call further down both show it, and either can change it. */
export function PickedTrade({ children }: { children: React.ReactNode }) {
  const [id, setId] = useState<string>("plumber");
  const [rings, setRings] = useState(0);
  const pick = (next: string) => { setId(next); setRings((n) => n + 1); };
  return <Context.Provider value={{ trade: TRADES.find((t) => t.id === id)!, rings, pick }}>{children}</Context.Provider>;
}

export const usePicked = () => useContext(Context)!;
