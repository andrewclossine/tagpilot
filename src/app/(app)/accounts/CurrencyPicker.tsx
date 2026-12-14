"use client";
import { useEffect, useState } from "react";

/**
 * The currency an account is kept in. Only a bank account can be in another currency, so the choice opens when the
 * account type beside it (the form's #a-kind) is Bank; every other account is in the organisation's own currency.
 * An account with entries keeps the currency it has (locked).
 */
export function CurrencyPicker({ home, currencies, value, kind: startKind, locked, words }: {
  home: string; currencies: string[]; value: string; kind: string; locked: boolean; words: { label: string; bankOnly: string; locked: string; foreign: string };
}) {
  const [kind, setKind] = useState(startKind);
  const [chosen, setChosen] = useState(value || home);
  useEffect(() => {
    const box = document.getElementById("a-kind") as HTMLSelectElement | null;
    if (!box) return;
    const read = () => setKind(box.value);
    read();
    box.addEventListener("change", read);
    return () => box.removeEventListener("change", read);
  }, []);
  const bank = kind === "bank";
  const current = bank || locked ? chosen : home;
  return (
    <label className="f">{words.label}
      <select id="a-currency" name="currency" value={current} disabled={locked || !bank} onChange={(e) => setChosen(e.target.value)}>
        {[...new Set([home, current, ...currencies])].map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
      <span className="small muted">{locked ? words.locked : !bank ? words.bankOnly : current !== home ? words.foreign : null}</span>
    </label>
  );
}
