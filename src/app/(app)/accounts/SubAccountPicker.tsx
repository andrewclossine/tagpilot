"use client";
import { useEffect, useRef, useState } from "react";
import { nextSubCode } from "@/lib/account-kinds";

type Parent = { id: string; type: string; code: string; label: string };

/**
 * "Subaccount of", as in QuickBooks: tick it, then choose the account this one goes under. Only accounts of the same
 * main type as the account type chosen beside it (the form's #a-kind) are offered. For a new account (used is given),
 * the code after the parent's is suggested in #a-code unless the person typed one.
 */
export function SubAccountPicker({ label, choose, parents, value, kinds, used }: { label: string; choose: string; parents: Parent[]; value: string; kinds: Record<string, string>; used: string[] | null }) {
  const [type, setType] = useState<string | null>(null);
  const [on, setOn] = useState(!!value);
  const [chosen, setChosen] = useState(value);
  const suggested = useRef("");
  useEffect(() => {
    const kind = document.getElementById("a-kind") as HTMLSelectElement | null;
    if (!kind) return;
    const read = () => setType(kinds[kind.value] ?? null);
    read();
    kind.addEventListener("change", read);
    return () => kind.removeEventListener("change", read);
  }, [kinds]);
  const list = type ? parents.filter((p) => p.type === type) : parents;
  // A parent of another type is dropped when the type changes.
  const current = on && list.some((p) => p.id === chosen) ? chosen : "";
  const code = used ? parents.find((p) => p.id === current)?.code ?? "" : "";
  useEffect(() => {
    if (!used) return;
    const box = document.getElementById("a-code") as HTMLInputElement | null;
    if (!box || (box.value && box.value !== suggested.current)) return;
    suggested.current = code ? nextSubCode(code, used) : "";
    box.value = suggested.current;
  }, [code, used]);
  return (
    <div className="stack" style={{ gap: 6 }}>
      <label className="row small" style={{ gap: 8 }}><input id="a-sub" type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} style={{ width: "auto" }} /> {label}</label>
      <input type="hidden" name="parentId" value={current} />
      {on ? (
        <select id="a-parent" aria-label={label} value={current} onChange={(e) => setChosen(e.target.value)} required>
          <option value="">{choose}</option>
          {list.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      ) : null}
    </div>
  );
}
