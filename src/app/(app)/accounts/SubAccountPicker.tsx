"use client";
import { useEffect, useState } from "react";

type Parent = { id: string; type: string; label: string };

/**
 * "Sub-account of": the accounts this one may sit under. Only accounts of the same main type as the account type
 * chosen beside it (read from the form's #a-kind) are offered, so the list follows that choice as it changes.
 */
export function SubAccountPicker({ label, none, parents, value, kinds }: { label: string; none: string; parents: Parent[]; value: string; kinds: Record<string, string> }) {
  const [type, setType] = useState<string | null>(null);
  const [chosen, setChosen] = useState(value);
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
  const current = list.some((p) => p.id === chosen) ? chosen : "";
  return (
    <label className="f">{label}
      <select id="a-parent" name="parentId" value={current} onChange={(e) => setChosen(e.target.value)}>
        <option value="">{none}</option>
        {list.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
      </select>
    </label>
  );
}
