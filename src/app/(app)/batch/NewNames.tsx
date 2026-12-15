"use client";
import { useState } from "react";
import { quickAddPartners } from "@/app/(app)/partners/quick-add";

export type Known = { name: string; kind: "customer" | "supplier" | "both" };
export type Missing = { key: string; name: string; rows: number[]; kind: "customer" | "supplier" };
export type NewNamesLabels = Record<"title" | "help" | "addAll" | "name" | "rowsCol" | "tin" | "phone" | "optional" | "quickAdd" | "adding" | "useOther" | "choose" | "looksLike" | "useIt" | "otherCustomer" | "otherSupplier" | "noRight" | "failed", string>;

export const nameKey = (s: string) => s.trim().toLowerCase();

/** How many letters differ between two names; stops counting past the limit. */
function distance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** A name already in the books that this one may be a misspelling or a longer or shorter form of. */
function similar(name: string, known: string[]): string | undefined {
  const plain = (s: string) => nameKey(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\b(ltd|limited|plc|inc|sarl|sa|co|company)\b/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const n = plain(name);
  if (n.length < 3) return undefined;
  let best: { k: string; d: number } | undefined;
  for (const k of known) {
    const p = plain(k);
    if (p.length < 3) continue;
    const limit = n.length < 6 ? 1 : 2;
    const d = p === n ? 0 : distance(n, p, limit);
    if (d <= limit && (!best || d < best.d)) best = { k, d };
  }
  return best?.k;
}

/**
 * The customers or suppliers named in the grid that are not in the books yet, as soon as rows are typed or pasted.
 * Each is added here with one click (Quick Add in QuickBooks), or all at once, or put right to a name that exists.
 */
export function NewNames({ missing, known, others, canAdd, labels, onAdded, onReplace }: {
  missing: Missing[]; known: string[]; /** Names known only as the other kind: adding one makes it both. */ others: Map<string, "customer" | "supplier">;
  canAdd: boolean; labels: NewNamesLabels; onAdded: (done: { key: string; name: string; kind: "customer" | "supplier" }[]) => void; onReplace: (key: string, name: string) => void;
}) {
  const [more, setMore] = useState<Record<string, { tin?: string; phone?: string }>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const add = async (list: Missing[], what: string) => {
    if (busy) return;
    setBusy(what); setError("");
    const res = await quickAddPartners(list.map((m) => ({ kind: m.kind, name: m.name, tin: more[m.key]?.tin ?? "", phone: more[m.key]?.phone ?? "" }))).catch(() => null);
    setBusy("");
    if (!res) { setError(labels.failed); return; }
    const bad = res.find((r) => !r.ok);
    if (bad && !bad.ok) setError(bad.error);
    onAdded(res.flatMap((r, i) => (r.ok ? [{ key: list[i].key, name: r.name, kind: list[i].kind }] : [])));
  };
  const put = (key: string, f: "tin" | "phone", v: string) => setMore((m) => ({ ...m, [key]: { ...m[key], [f]: v } }));
  return (
    <div className="panel stack new-names" id="new-names" role="region" aria-label={labels.title}>
      <div className="row" style={{ justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 240 }}><h2 role="status">{labels.title.replace("{n}", String(missing.length))}</h2><div className="small muted">{canAdd ? labels.help : labels.noRight}</div></div>
        {canAdd ? <button type="button" id="names-add-all" className="btn primary" disabled={!!busy} onClick={() => void add(missing, "*")}>{busy === "*" ? labels.adding : labels.addAll.replace("{n}", String(missing.length))}</button> : null}
      </div>
      {error ? <div className="note bad small" role="alert">{error}</div> : null}
      <div className="tbl-wrap names-list"><table>
        <thead><tr><th>{labels.name}</th><th>{labels.rowsCol}</th>{canAdd ? <><th>{labels.tin} <span className="muted">({labels.optional})</span></th><th>{labels.phone} <span className="muted">({labels.optional})</span></th></> : null}<th>{labels.useOther}</th>{canAdd ? <th /> : null}</tr></thead>
        <tbody>{missing.map((m) => {
          const like = similar(m.name, known), other = others.get(m.key);
          // Enter in these boxes adds the name; it never saves the batch.
          const onKey = (e: React.KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); void add([m], m.key); } };
          return (
            <tr key={m.key}>
              <td><b>{m.name}</b>{other ? <div className="small muted">{other === "supplier" ? labels.otherSupplier : labels.otherCustomer}</div> : null}</td>
              <td className="small muted">{m.rows.slice(0, 5).map((r) => r + 1).join(", ")}{m.rows.length > 5 ? "…" : ""}</td>
              {canAdd ? <>
                <td><input aria-label={`${labels.tin} ${m.name}`} value={more[m.key]?.tin ?? ""} maxLength={40} disabled={!!other} onChange={(e) => put(m.key, "tin", e.target.value)} onKeyDown={onKey} /></td>
                <td><input aria-label={`${labels.phone} ${m.name}`} value={more[m.key]?.phone ?? ""} maxLength={40} disabled={!!other} onChange={(e) => put(m.key, "phone", e.target.value)} onKeyDown={onKey} /></td>
              </> : null}
              <td>
                {like ? <div className="small" style={{ marginBottom: 4 }}>{labels.looksLike} <b>{like}</b> <button type="button" className="btn sm" onClick={() => onReplace(m.key, like)}>{labels.useIt}</button></div> : null}
                <select aria-label={`${labels.useOther} ${m.name}`} value="" onChange={(e) => { if (e.target.value) onReplace(m.key, e.target.value); }}>
                  <option value="">{labels.choose}</option>
                  {known.map((k) => <option key={k} value={k}>{k}</option>)}
                </select>
              </td>
              {canAdd ? <td><button type="button" className="btn sm" disabled={!!busy} onClick={() => void add([m], m.key)}>{busy === m.key ? labels.adding : labels.quickAdd}</button></td> : null}
            </tr>
          );
        })}</tbody>
      </table></div>
    </div>
  );
}
