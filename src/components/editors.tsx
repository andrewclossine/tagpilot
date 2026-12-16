"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { quickAddPartner } from "@/app/(app)/partners/quick-add";
import { AccountPicker, type PickerLabels } from "./AccountPicker";

export type AccountOpt = { id: string; code: string; name: string; type: string; subtype?: string | null; kind?: string | null; parent?: string | null; currency?: string };
export type ProjectOpt = { id: string; code: string; name: string };

const num = (v: string | number) => { const n = Number(String(v).replace(/[\s,]/g, "")); return Number.isFinite(n) ? n : 0; };
const fmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });

/** An account on a line: the account type beside each one, and "+ Add new account" when the person may add accounts. */
export function AccountSelect({ accounts, value, onChange, picker, canAdd, id, disabled, only }: {
  accounts: AccountOpt[]; value: string; onChange: (v: string) => void; picker: PickerLabels; canAdd?: boolean;
  id: string; disabled?: boolean; only?: readonly string[];
}) {
  return <AccountPicker id={id} accounts={only ? accounts.filter((a) => only.includes(a.type)) : accounts} onlyTypes={only} value={value} onChange={onChange} labels={picker} canAdd={!!canAdd} disabled={disabled} style={{ minWidth: 270 }} />;
}

function ProjectSelect({ projects, value, onChange, id, disabled, noneLabel }: {
  projects: ProjectOpt[]; value: string; onChange: (v: string) => void; id: string; disabled?: boolean; noneLabel: string;
}) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      <option value="">{noneLabel}</option>
      {projects.map((p) => <option key={p.id} value={p.id}>{p.code}</option>)}
    </select>
  );
}

// ---------- journal lines ----------
export type JLine = { accountId: string; debit: string; credit: string; description: string; projectId: string; partnerId?: string };
export type PartnerOpt = { id: string; name: string; kind: "customer" | "supplier" | "both" };

const ADD_PARTNER = "__new__";

/**
 * The lines of a journal entry. As in QuickBooks, a line on accounts receivable must name a customer and one on
 * accounts payable a supplier (on the line, or at the top of the entry): saving stops with a warning until it does.
 */
export function JournalLinesEditor({ accounts, projects, partners, initial, labels, readOnly, canAddAccount, canAddPartner }: {
  accounts: AccountOpt[]; projects: ProjectOpt[]; partners: PartnerOpt[]; canAddPartner?: boolean; initial: JLine[]; readOnly?: boolean; canAddAccount?: boolean;
  labels: Record<"account" | "debit" | "credit" | "description" | "project" | "add_line" | "balanced" | "not_balanced" | "none" | "delete" | "name" | "needCustomer" | "needVendor" | "warning" | "ok" | "chooseCustomer" | "chooseVendor" | "addCustomer" | "addVendor" | "save" | "cancel" | "tin" | "phone", string> & { types: Record<string, string>; picker: PickerLabels };
}) {
  const blank: JLine = { accountId: "", debit: "", credit: "", description: "", projectId: "", partnerId: "" };
  const [lines, setLines] = useState<JLine[]>(initial.length ? initial : [blank, { ...blank }]);
  const [names, setNames] = useState(partners);
  const [roles, setRoles] = useState(() => new Map(accounts.map((a) => [a.id, a.subtype ?? null])));
  const [warn, setWarn] = useState<{ line: number; text: string } | null>(null);
  const [adding, setAdding] = useState<{ line: number; kind: "customer" | "supplier" } | null>(null);
  const box = useRef<HTMLInputElement>(null);
  // An account added on this page has its role too.
  useEffect(() => {
    const on = (e: Event) => { const a = (e as CustomEvent<AccountOpt>).detail; setRoles((m) => new Map(m).set(a.id, a.subtype ?? null)); };
    window.addEventListener("tagpilot:account-added", on);
    return () => window.removeEventListener("tagpilot:account-added", on);
  }, []);
  /** Which kind of name a line must have, if any. */
  const needs = (l: JLine): "customer" | "supplier" | null => { const r = roles.get(l.accountId); return r === "ar" ? "customer" : r === "ap" ? "supplier" : null; };
  const fits = (id: string | undefined, kind: "customer" | "supplier") => names.some((p) => p.id === id && (p.kind === kind || p.kind === "both"));
  // Runs on every render so that it always checks the lines on screen.
  useEffect(() => {
    const form = box.current?.form;
    if (!form || readOnly) return;
    const stop = (e: SubmitEvent) => {
      if ((e.submitter as HTMLButtonElement | null)?.name !== "intent") return; // deleting the draft is not checked
      const top = (form.elements.namedItem("partnerId") as HTMLSelectElement | null)?.value;
      const line = lines.findIndex((l) => { const k = needs(l); return !!k && !!(num(l.debit) || num(l.credit)) && !fits(l.partnerId || top, k); });
      if (line < 0) return;
      e.preventDefault(); e.stopImmediatePropagation();
      setWarn({ line, text: needs(lines[line]) === "customer" ? labels.needCustomer : labels.needVendor });
    };
    form.addEventListener("submit", stop, true);
    return () => form.removeEventListener("submit", stop, true);
  });
  const set = (i: number, k: keyof JLine, v: string) => setLines((ls) => ls.map((l, j) => {
    if (j !== i) return l;
    const next = { ...l, [k]: v };
    // A name of the other kind is dropped when the line moves to receivable or payable.
    if (k === "accountId") { const n = needs(next); if (n && next.partnerId && !fits(next.partnerId, n)) next.partnerId = ""; }
    if (k === "debit" && num(v)) next.credit = "";
    if (k === "credit" && num(v)) next.debit = "";
    return next;
  }));
  const d = lines.reduce((s, l) => s + num(l.debit), 0), c = lines.reduce((s, l) => s + num(l.credit), 0);
  const diff = Math.round((d - c) * 100) / 100;
  const payload = useMemo(() => JSON.stringify(lines.map((l) => ({
    accountId: l.accountId, debit: num(l.debit), credit: num(l.credit), description: l.description, projectId: l.projectId || null, partnerId: l.partnerId || null,
  }))), [lines]);
  return (
    <div className="tbl-wrap">
      <input type="hidden" name="lines" value={payload} ref={box} />
      <table className="lines">
        <thead><tr><th>{labels.account}</th><th className="num">{labels.debit}</th><th className="num">{labels.credit}</th><th>{labels.description}</th><th>{labels.name}</th><th>{labels.project}</th><th /></tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td><AccountSelect id={`acc-${i}`} accounts={accounts} value={l.accountId} onChange={(v) => set(i, "accountId", v)} picker={labels.picker} canAdd={canAddAccount} disabled={readOnly} /></td>
              <td><input id={`dr-${i}`} className="num" inputMode="decimal" value={l.debit} onChange={(e) => set(i, "debit", e.target.value)} disabled={readOnly} aria-label={labels.debit} /></td>
              <td><input id={`cr-${i}`} className="num" inputMode="decimal" value={l.credit} onChange={(e) => set(i, "credit", e.target.value)} disabled={readOnly} aria-label={labels.credit} /></td>
              <td><input id={`ds-${i}`} value={l.description} onChange={(e) => set(i, "description", e.target.value)} disabled={readOnly} aria-label={labels.description} /></td>
              <td><select id={`nm-${i}`} value={l.partnerId ?? ""} aria-label={labels.name} disabled={readOnly} style={{ minWidth: 150 }}
                onChange={(e) => { const k = needs(l); if (e.target.value === ADD_PARTNER) { if (k) setAdding({ line: i, kind: k }); } else set(i, "partnerId", e.target.value); }}>
                <option value="">{needs(l) === "customer" ? labels.chooseCustomer : needs(l) === "supplier" ? labels.chooseVendor : "—"}</option>
                {needs(l) && canAddPartner ? <option value={ADD_PARTNER}>{needs(l) === "customer" ? labels.addCustomer : labels.addVendor}</option> : null}
                {names.filter((p) => { const k = needs(l); return !k || p.kind === k || p.kind === "both"; }).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select></td>
              <td><ProjectSelect id={`pj-${i}`} projects={projects} value={l.projectId} onChange={(v) => set(i, "projectId", v)} disabled={readOnly} noneLabel="—" /></td>
              <td>{readOnly ? null : <button type="button" className="x" aria-label={labels.delete} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>×</button>}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td>{readOnly ? null : <button type="button" className="btn ghost" onClick={() => setLines((ls) => [...ls, { ...blank }])}>+ {labels.add_line}</button>}</td>
            <td className="num">{fmt(d)}</td><td className="num">{fmt(c)}</td>
            <td colSpan={4}>{diff === 0 && d > 0 ? <span className="balance-ok">✓ {labels.balanced}</span> : <span className="balance-bad">{labels.not_balanced} {fmt(Math.abs(diff))}</span>}</td>
          </tr>
        </tfoot>
      </table>
      {warn ? <WarningDialog title={labels.warning} text={warn.text} ok={labels.ok} onClose={() => { const i = warn.line; setWarn(null); setTimeout(() => document.getElementById(`nm-${i}`)?.focus(), 0); }} /> : null}
      {adding ? <NewNameDialog kind={adding.kind} labels={labels} onClose={() => setAdding(null)}
        onAdded={(p) => { setNames((xs) => (xs.some((x) => x.id === p.id) ? xs : [...xs, p].sort((a, b) => a.name.localeCompare(b.name)))); set(adding.line, "partnerId", p.id); setAdding(null); }} /> : null}
    </div>
  );
}

function WarningDialog({ title, text, ok, onClose }: { title: string; text: string; ok: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="acc-dialog" role="alertdialog" aria-label={title} onClose={onClose}>
      <div className="stack">
        <h2>⚠ {title}</h2>
        <div>{text}</div>
        <div className="row"><button type="button" className="btn primary" autoFocus onClick={() => ref.current?.close()}>{ok}</button></div>
      </div>
    </dialog>
  );
}

/** Adds the missing customer or supplier without leaving the entry. */
function NewNameDialog({ kind, labels, onClose, onAdded }: {
  kind: "customer" | "supplier"; labels: Record<"addCustomer" | "addVendor" | "name" | "tin" | "phone" | "save" | "cancel", string>; onClose: () => void; onAdded: (p: PartnerOpt) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [v, setV] = useState({ name: "", tin: "", phone: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { ref.current?.showModal(); }, []);
  const save = async () => {
    setBusy(true); setError("");
    const r = await quickAddPartner(kind, { ...v, email: "" }).catch(() => null);
    setBusy(false);
    if (r?.ok) onAdded({ id: r.id, name: r.name, kind }); else setError(r?.error ?? "—");
  };
  const title = kind === "customer" ? labels.addCustomer : labels.addVendor;
  return (
    <dialog ref={ref} className="acc-dialog" aria-label={title} onClose={onClose}>
      <div className="stack" onKeyDown={(e) => { if (e.key === "Enter" && e.target instanceof HTMLInputElement) { e.preventDefault(); void save(); } }}>
        <h2>{title}</h2>
        <label className="f">{labels.name}<input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} autoFocus /></label>
        <label className="f">{labels.tin}<input value={v.tin} onChange={(e) => setV({ ...v, tin: e.target.value })} /></label>
        <label className="f">{labels.phone}<input value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} /></label>
        {error ? <div className="note bad small" role="alert">{error}</div> : null}
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="btn primary" onClick={() => void save()} disabled={busy}>{labels.save}</button>
          <button type="button" className="btn ghost" onClick={() => ref.current?.close()}>{labels.cancel}</button>
        </div>
      </div>
    </dialog>
  );
}

// ---------- invoice & bill lines ----------
export type DLine = { description: string; quantity: string; unitPrice: string; vatApplies: boolean; accountId: string; projectId: string; itemId?: string; /** Bills: withholding tax on the line, in percent. */ whtRate?: string };
/** The words of what a bill's lines add: VAT or not, and withholding tax, line by line. */
export type BillTax = Record<"noVat" | "wht" | "whtKept" | "net" | "vatLocked", string>;
/** A product or service offered on the line: picking it fills in the description, price and account. */
export type ItemOpt = { id: string; label: string; name: string; price: number; accountId: string; stock: number | null; unit: string };

export function DocLinesEditor({ accounts, projects, initial, vatRate, labels, accountTypes, defaultAccountId, readOnly, items = [], canAddAccount, bill }: {
  bill?: BillTax; accounts: AccountOpt[]; projects: ProjectOpt[]; initial: DLine[]; vatRate: number; readOnly?: boolean; canAddAccount?: boolean;
  accountTypes: readonly string[]; defaultAccountId: string; items?: ItemOpt[];
  labels: Record<"description" | "qty" | "unit_price" | "vat" | "account" | "project" | "add_line" | "subtotal" | "total" | "delete" | "item", string> & { types: Record<string, string>; picker: PickerLabels };
}) {
  const blank = (): DLine => ({ description: "", quantity: "1", unitPrice: "", vatApplies: vatRate > 0, accountId: defaultAccountId, projectId: "", itemId: "", whtRate: "0" });
  const [lines, setLines] = useState<DLine[]>(initial.length ? initial : [blank()]);
  const set = <K extends keyof DLine>(i: number, k: K, v: DLine[K]) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const pick = (i: number, itemId: string) => {
    const it = items.find((x) => x.id === itemId);
    setLines((ls) => ls.map((l, j) => (j !== i ? l : it
      ? { ...l, itemId, description: it.name, unitPrice: it.price ? String(it.price) : l.unitPrice, accountId: it.accountId || l.accountId }
      : { ...l, itemId: "" })));
  };
  const amounts = lines.map((l) => Math.round(num(l.quantity) * num(l.unitPrice) * 100) / 100);
  const subtotal = amounts.reduce((s, a) => s + a, 0);
  const vat = lines.reduce((s, l, i) => s + (l.vatApplies ? Math.round(amounts[i] * vatRate) / 100 : 0), 0);
  const wht = bill ? Math.round(lines.reduce((s, l, i) => s + amounts[i] * num(l.whtRate ?? "0"), 0)) / 100 : 0;
  // Another line starts with the taxes of the one before it: the lines of a bill mostly share them.
  const addLine = () => setLines((ls) => [...ls, { ...blank(), ...(bill && ls.length ? { vatApplies: ls[ls.length - 1].vatApplies, whtRate: ls[ls.length - 1].whtRate } : {}) }]);
  const payload = JSON.stringify(lines.map((l) => ({
    ...(bill ? { whtRate: num(l.whtRate ?? "0") } : {}),
    description: l.description, quantity: num(l.quantity), unitPrice: num(l.unitPrice), vatApplies: l.vatApplies, accountId: l.accountId, projectId: l.projectId || null, itemId: l.itemId || null,
  })));
  const withItems = items.length > 0;
  const span = (withItems ? 7 : 6) + (bill ? 1 : 0);
  return (
    <div className="tbl-wrap">
      <input type="hidden" name="lines" value={payload} />
      <table className="lines">
        <thead><tr>{withItems ? <th>{labels.item}</th> : null}<th>{labels.description}</th><th className="num">{labels.qty}</th><th className="num">{labels.unit_price}</th><th>{labels.vat}</th>{bill ? <th className="num">{bill.wht}</th> : null}<th>{labels.account}</th><th>{labels.project}</th><th className="num">{labels.total}</th><th /></tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              {withItems ? (
                <td><select id={`it-${i}`} value={l.itemId ?? ""} onChange={(e) => pick(i, e.target.value)} disabled={readOnly} aria-label={labels.item} style={{ minWidth: 150 }}>
                  <option value="">—</option>
                  {items.map((it) => <option key={it.id} value={it.id}>{it.label}{it.stock !== null ? ` (${it.stock} ${it.unit})` : ""}</option>)}
                </select></td>
              ) : null}
              <td style={{ minWidth: 200 }}><input id={`d-${i}`} value={l.description} onChange={(e) => set(i, "description", e.target.value)} disabled={readOnly} aria-label={labels.description} /></td>
              <td><input id={`q-${i}`} className="num" style={{ minWidth: 70 }} inputMode="decimal" value={l.quantity} onChange={(e) => set(i, "quantity", e.target.value)} disabled={readOnly} aria-label={labels.qty} /></td>
              <td><input id={`p-${i}`} className="num" inputMode="decimal" value={l.unitPrice} onChange={(e) => set(i, "unitPrice", e.target.value)} disabled={readOnly} aria-label={labels.unit_price} /></td>
              {bill ? <>
                <td><select id={`v-${i}`} value={l.vatApplies && vatRate > 0 ? "1" : "0"} onChange={(e) => set(i, "vatApplies", e.target.value === "1")} disabled={readOnly || vatRate === 0} aria-label={`${labels.vat} ${i + 1}`} style={{ minWidth: 112 }}>
                  {vatRate > 0 ? <option value="1">{labels.vat} {vatRate}%</option> : null}<option value="0">{bill.noVat}</option>
                </select></td>
                <td><input id={`w-${i}`} className="num" style={{ minWidth: 70 }} inputMode="decimal" list="wht-rates" value={l.whtRate ?? "0"} onFocus={(e) => e.target.select()} onChange={(e) => set(i, "whtRate", e.target.value)} disabled={readOnly} aria-label={`${bill.wht} ${i + 1}`} /></td>
              </> : <td style={{ textAlign: "center" }}><input id={`v-${i}`} type="checkbox" checked={l.vatApplies} onChange={(e) => set(i, "vatApplies", e.target.checked)} disabled={readOnly || vatRate === 0} aria-label={labels.vat} /></td>}
              <td><AccountSelect id={`a-${i}`} accounts={accounts} only={accountTypes} value={l.accountId} onChange={(v) => set(i, "accountId", v)} picker={labels.picker} canAdd={canAddAccount} disabled={readOnly} /></td>
              <td><ProjectSelect id={`j-${i}`} projects={projects} value={l.projectId} onChange={(v) => set(i, "projectId", v)} disabled={readOnly} noneLabel="—" /></td>
              <td className="num">{fmt(amounts[i])}</td>
              <td>{readOnly ? null : <button type="button" className="x" aria-label={labels.delete} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>×</button>}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><td colSpan={span}>{readOnly ? null : <button type="button" className="btn ghost" onClick={addLine}>+ {labels.add_line}</button>}</td><td /><td /></tr>
          <tr><td colSpan={span} className="num">{labels.subtotal}</td><td className="num">{fmt(subtotal)}</td><td /></tr>
          <tr><td colSpan={span} className="num">{labels.vat} {vatRate}%</td><td className="num">{fmt(vat)}</td><td /></tr>
          <tr className="total"><td colSpan={span} className="num">{labels.total}</td><td className="num">{fmt(subtotal + vat)}</td><td /></tr>
          {bill && wht ? <>
            <tr><td colSpan={span} className="num">{bill.whtKept}</td><td className="num">{fmt(-wht)}</td><td /></tr>
            <tr><td colSpan={span} className="num">{bill.net}</td><td className="num">{fmt(subtotal + vat - wht)}</td><td /></tr>
          </> : null}
        </tfoot>
      </table>
      {bill ? <datalist id="wht-rates"><option value="0" /><option value="3" /><option value="5" /><option value="15" /></datalist> : null}
      {bill && vatRate === 0 ? <div className="small muted">{bill.vatLocked}</div> : null}
    </div>
  );
}

/** A submit button that asks for a second click before it submits. */
export function ConfirmButton({ children, confirmLabel, className, formAction, name, value }: {
  children: React.ReactNode; confirmLabel: string; className?: string;
  formAction?: (fd: FormData) => void | Promise<void>; name?: string; value?: string;
}) {
  const [armed, setArmed] = useState(false);
  return (
    <button type="submit" className={className} formAction={formAction} name={name} value={value}
      onClick={(e) => { if (!armed) { e.preventDefault(); setArmed(true); } }}
      onBlur={() => setArmed(false)}>
      {armed ? confirmLabel : children}
    </button>
  );
}
