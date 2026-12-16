"use client";
import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { saveBatchAction, type BatchState } from "./actions";
import { nameKey, NewNames, type Known, type Missing, type NewNamesLabels } from "./NewNames";

type Kind = "invoice" | "bill" | "bank";
type Row = { date: string; dueDate: string; direction: string; partner: string; reference: string; account: string; description: string; amount: string; vat: boolean; project: string; wht: string };
type Col = keyof Row;
/** A row with a number of its own, so inserting and deleting rows never moves an error or the chosen row to another one. */
type Line = Row & { k: number };

const blankRow: Row = { date: "", dueDate: "", direction: "out", partner: "", reference: "", account: "", description: "", amount: "", vat: false, project: "", wht: "" };
let lastKey = 0;
const blank = (over: Partial<Row> = {}): Line => ({ ...blankRow, ...over, k: ++lastKey });
const today = () => new Date().toISOString().slice(0, 10);
const tenRows = () => Array.from({ length: 10 }, (_, i) => blank(i === 0 ? { date: today() } : {}));

/** Columns in the order they are pasted from Excel, per kind of transaction. */
function columnsOf(kind: Kind, vat: boolean): Col[] {
  const tail: Col[] = vat ? ["amount", "vat", "project"] : ["amount", "project"];
  if (kind === "bill") return ["date", "dueDate", "partner", "reference", "account", "description", ...tail, "wht"];
  if (kind === "invoice") return ["date", "dueDate", "partner", "reference", "account", "description", ...tail];
  return ["date", "direction", "partner", "reference", "account", "description", ...tail];
}
/** Columns a person may put away when they do not use them. */
const OPTIONAL: Col[] = ["dueDate", "reference", "description", "vat", "project", "wht"];
const WIDTH: Record<Col, number> = { date: 108, dueDate: 108, direction: 112, partner: 160, reference: 105, account: 160, description: 160, amount: 112, vat: 100, project: 88, wht: 76 };
const SIZES = ["s", "m", "l"] as const;
type View = { widths: Partial<Record<Col, number>>; hidden: Col[]; size: (typeof SIZES)[number] };

const num = (s: string) => { const v = Number(String(s).replace(/[^\d.-]/g, "")); return Number.isFinite(v) ? v : 0; };
const isFilled = (r: Row) => !!(r.partner || r.account || r.amount || r.description || r.reference);

export type BatchLabels = { errors: Record<string, string>; newNames: NewNamesLabels } & Record<"date" | "dueDate" | "direction" | "out" | "in" | "partner" | "reference" | "account" | "description" | "amount" | "vatCol" | "noVat" | "wht" | "vatLocked" | "project" | "total" | "rows" | "addRows" | "clear" | "save" | "saving" | "post" | "draft" | "bank" | "pasteHint" | "saved" | "fix" | "remove" | "postNow"
  | "row" | "insertAbove" | "insertBelow" | "copyRow" | "clearRow" | "deleteRow" | "vatAll" | "vatNone" | "columns" | "columnUsed" | "rowSize" | "small" | "medium" | "large" | "resetView" | "resizeHint" | "resize", string>;

export function BatchGrid({ kind, lang, vat, vatRate, currency, accounts, partners, canAddNames, projects, banks, labels }: {
  kind: Kind; lang: string; /** Registered for VAT: each row says whether it applies. */ vat: boolean; vatRate: number;
  currency: string; accounts: string[]; /** Every customer and supplier in the books. */ partners: Known[]; canAddNames: boolean; projects: string[];
  banks: { id: string; label: string }[]; labels: BatchLabels;
}) {
  const all = columnsOf(kind, vat);
  const [rows, setRows] = useState<Line[]>(() => tenRows().map((r, i) => ({ ...r, k: -1 - i }))); // the same numbers on the server and in the browser
  const [state, action, pending] = useActionState<BatchState, FormData>(saveBatchAction, { kind: null, saved: 0, errors: [] });
  const [sent, setSent] = useState<number[]>([]); // the rows as they were when saved, to place the errors that come back
  const [at, setAt] = useState<number | null>(null); // the row being worked on: its buttons are above the grid
  const grid = useRef<HTMLDivElement>(null);
  // Once a batch is saved the grid starts again empty.
  const [clearedFor, setClearedFor] = useState<BatchState | null>(null);
  if (state.saved && clearedFor !== state) {
    setClearedFor(state);
    setRows(tenRows());
  }

  // How this person likes the grid: kept in this browser, for each kind of transaction.
  const [view, setView] = useState<View>({ widths: {}, hidden: [], size: "m" });
  const store = `tagpilot:batch:${kind}`;
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(store) ?? "null");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once after the page is drawn, the server cannot know it
      if (v) setView({ widths: v.widths ?? {}, hidden: (v.hidden ?? []).filter((c: Col) => OPTIONAL.includes(c)), size: SIZES.includes(v.size) ? v.size : "m" });
    } catch { /* the grid starts as usual */ }
  }, [store]);
  const keep = (v: View) => { setView(v); try { localStorage.setItem(store, JSON.stringify(v)); } catch { /* not kept */ } };
  const usedCol = (c: Col) => rows.some((r) => (c === "vat" ? r.vat : !!r[c]));
  const cols = all.filter((c) => !view.hidden.includes(c) || usedCol(c)); // a column with something in it is never hidden
  const widthOf = (c: Col) => view.widths[c] ?? WIDTH[c];
  const setWidth = (c: Col, w: number, done: boolean) => { const v = { ...view, widths: { ...view.widths, [c]: Math.round(Math.min(700, Math.max(50, w))) } }; if (done) keep(v); else setView(v); };
  const drag = (c: Col) => (e: React.PointerEvent<HTMLElement>) => {
    e.preventDefault();
    const el = e.currentTarget, x = e.clientX, w = widthOf(c);
    el.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => setWidth(c, w + m.clientX - x, false);
    const up = (m: PointerEvent) => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); setWidth(c, w + m.clientX - x, true); };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };

  // Names in the grid that are not in the books: shown above it to add at once. The one being typed waits until it is left.
  const [added, setAdded] = useState<Known[]>([]);
  const [typing, setTyping] = useState<number | null>(null);
  const want = kind === "invoice" ? "customer" : "supplier";
  const { known, knownKeys, others } = useMemo(() => {
    const every = [...partners, ...added];
    const fits = every.filter((p) => kind === "bank" || p.kind === "both" || p.kind === want);
    const keys = new Set(fits.map((p) => nameKey(p.name)));
    const names = [...new Map(fits.map((p) => [nameKey(p.name), p.name])).values()].sort((a, b) => a.localeCompare(b));
    return { known: names, knownKeys: keys, others: new Map(every.filter((p) => !keys.has(nameKey(p.name)) && p.kind !== "both").map((p) => [nameKey(p.name), p.kind as "customer" | "supplier"])) };
  }, [partners, added, kind, want]);
  const isMissing = (name: string) => !!name.trim() && !knownKeys.has(nameKey(name));
  const missing = [...rows.reduce((m, r, i) => {
    if (!isMissing(r.partner) || r.k === typing) return m;
    const key = nameKey(r.partner), x = m.get(key);
    if (x) x.rows.push(i); else m.set(key, { key, name: r.partner.trim(), rows: [i], kind: kind === "bank" ? (r.direction === "in" ? "customer" : "supplier") : want });
    return m;
  }, new Map<string, Missing>()).values()];
  const rename = (changes: Map<string, string>) => setRows((rs) => rs.map((r) => { const to = changes.get(nameKey(r.partner)); return to && r.partner ? { ...r, partner: to } : r; }));

  const errorOf = new Map<number, string>();
  for (const e of state.errors) {
    const row = e.row >= 0 ? rows.find((r) => r.k === sent[e.row]) : undefined;
    if (row && !(/^err_batch_no_(customer|supplier)$/.test(e.message) && !isMissing(row.partner))) errorOf.set(row.k, e.message);
  }
  const general = state.errors.filter((e) => e.row < 0);
  const total = rows.reduce((s, r) => s + num(r.amount), 0);
  const vatTotal = all.includes("vat") ? rows.reduce((s, r) => s + (r.vat ? Math.round(num(r.amount) * vatRate) / 100 : 0), 0) : 0;
  const filled = rows.filter(isFilled).length;
  const fmt = (n: number) => n.toLocaleString(lang === "fr" ? "fr-FR" : "en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const set = (k: number, c: Col, v: string | boolean) => setRows((rs) => rs.map((r) => (r.k === k ? { ...r, [c]: v } : r)));

  // Rows, as on QuickBooks' grid: insert, copy, clear and delete the row one is on.
  const cur = rows.findIndex((r) => r.k === at);
  const focusRow = (k: number) => { setAt(k); requestAnimationFrame(() => grid.current?.querySelector<HTMLElement>(`[data-row="${k}"] input`)?.focus()); };
  const insert = (i: number, row = blank()) => { setRows((rs) => [...rs.slice(0, i), row, ...rs.slice(i)]); focusRow(row.k); };
  const remove = (k: number) => {
    const i = rows.findIndex((r) => r.k === k);
    const next = rows.filter((r) => r.k !== k);
    if (!next.length) next.push(blank());
    setRows(next);
    setTyping(null);
    focusRow(next[Math.min(i, next.length - 1)].k);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!e.ctrlKey || cur < 0) return;
    if (e.key === "Insert") { e.preventDefault(); insert(cur); }
    if (e.key === "Delete") { e.preventDefault(); remove(rows[cur].k); }
  };

  // Pasting a block copied from Excel fills the grid from the cell pasted into, adding rows as needed.
  const paste = (k: number, c: Col) => (e: React.ClipboardEvent<HTMLElement>) => {
    const text = e.clipboardData.getData("text/plain");
    if (!text.includes("\t") && !text.includes("\n")) return;
    e.preventDefault();
    const lines = text.replace(/\r/g, "").split("\n").filter((l, n, every) => l.trim() || n < every.length - 1);
    const start = cols.indexOf(c);
    setTyping(null);
    setRows((rs) => {
      const out = [...rs], i = rs.findIndex((r) => r.k === k);
      lines.forEach((line, n) => {
        const to = i + n;
        while (out.length <= to) out.push(blank());
        const r = { ...out[to] };
        line.split("\t").forEach((cell, m) => {
          const col = cols[start + m];
          if (!col) return;
          const v = cell.trim();
          if (col === "vat") r.vat = /^(y|yes|true|x|oui|vat|tva)$/i.test(v) || (/^[\d.,]+\s*%?$/.test(v) && num(v) > 0);
          else if (col === "direction") r.direction = /^(in|deposit|received|receipt|entr|dépôt|depot|\+)/i.test(v) ? "in" : "out";
          else r[col] = v as never;
        });
        out[to] = r;
      });
      return out;
    });
  };

  const head: Record<Col, string> = {
    date: labels.date, dueDate: labels.dueDate, direction: labels.direction, partner: labels.partner, reference: labels.reference,
    account: labels.account, description: labels.description, amount: `${labels.amount} (${currency})`, vat: labels.vatCol, project: labels.project, wht: labels.wht,
  };
  const before = cols.indexOf("amount"), after = cols.length - before;
  const tool = (id: string, text: string, on: () => void, needsRow = true) => <button key={id} type="button" id={id} className="btn sm" disabled={needsRow && cur < 0} onClick={on}>{text}</button>;

  return (
    <form action={action} className="stack" onSubmit={(e) => {
      // An invoice needs a customer in the books and a bill a supplier: the names to add come first.
      setTyping(null);
      if (kind === "bank" || !rows.some((r) => isMissing(r.partner))) { setSent(rows.map((r) => r.k)); return; }
      e.preventDefault();
      requestAnimationFrame(() => { const box = document.getElementById("new-names"); box?.scrollIntoView({ block: "center" }); (document.getElementById("names-add-all") ?? box?.querySelector("select"))?.focus(); });
    }}>
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="rows" value={JSON.stringify(rows)} />
      <div className="panel row" style={{ gap: 16, flexWrap: "wrap", alignItems: "flex-end" }}>
        {kind === "bank" ? (
          <label className="f" style={{ minWidth: 240 }}>{labels.bank}
            <select id="b-bank" name="bankId" defaultValue={banks[0]?.id ?? ""} required>{banks.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</select></label>
        ) : (
          <label className="f" style={{ minWidth: 200 }}>{labels.post}
            <select id="b-post" name="post" defaultValue="1"><option value="1">{labels.postNow}</option><option value="0">{labels.draft}</option></select></label>
        )}
        <span className="small muted" style={{ flex: 1, minWidth: 220 }}>{labels.pasteHint}</span>
      </div>

      {state.saved ? <div className="note ok">{labels.saved.replace("{n}", String(state.saved))}</div> : null}
      {general.length || errorOf.size ? <div className="note bad">{labels.fix.replace("{n}", String(errorOf.size || general.length))}{general.map((g) => <div key={g.message}>{labels.errors[g.message] ?? g.message}</div>)}</div> : null}

      {missing.length ? (
        <NewNames missing={missing} known={known} others={others} canAdd={canAddNames} labels={labels.newNames}
          onAdded={(done) => { setAdded((xs) => [...xs, ...done.map((d) => ({ name: d.name, kind: d.kind }))]); rename(new Map(done.map((d) => [d.key, d.name]))); }}
          onReplace={(key, name) => rename(new Map([[key, name]]))} />
      ) : null}

      <div className="panel stack" style={{ gap: 10 }}>
        <div className="row batch-tools" role="toolbar" aria-label={labels.rows} style={{ gap: 6, flexWrap: "wrap" }}>
          <b className="small" style={{ minWidth: 52 }}>{labels.row} {cur >= 0 ? cur + 1 : "—"}</b>
          {tool("t-above", labels.insertAbove, () => insert(cur))}
          {tool("t-below", labels.insertBelow, () => insert(cur + 1))}
          {tool("t-copy", labels.copyRow, () => { const { k: _k, ...r } = rows[cur]; insert(cur + 1, blank(r)); })}
          {tool("t-clear", labels.clearRow, () => { const k = rows[cur].k; setTyping(null); setRows((rs) => rs.map((r) => (r.k === k ? { ...blankRow, k } : r))); })}
          {tool("t-delete", labels.deleteRow, () => remove(rows[cur].k))}
          {cols.includes("vat") ? <>
            {tool("t-vat", labels.vatAll, () => setRows((rs) => rs.map((r) => (isFilled(r) ? { ...r, vat: true } : r))), false)}
            {tool("t-novat", labels.vatNone, () => setRows((rs) => rs.map((r) => ({ ...r, vat: false }))), false)}
          </> : null}
          <span className="spacer" />
          <label className="row small" style={{ gap: 6 }}>{labels.rowSize}
            <select id="t-size" value={view.size} onChange={(e) => keep({ ...view, size: e.target.value as View["size"] })} style={{ width: "auto", padding: "4px 8px" }}>
              <option value="s">{labels.small}</option><option value="m">{labels.medium}</option><option value="l">{labels.large}</option>
            </select></label>
          <details className="batch-cols">
            <summary className="btn sm">{labels.columns}</summary>
            <div className="batch-cols-menu stack" style={{ gap: 8 }}>
              {all.filter((c) => OPTIONAL.includes(c)).map((c) => (
                <label key={c} className="row small" style={{ gap: 8 }} title={usedCol(c) ? labels.columnUsed : undefined}>
                  <input type="checkbox" id={`c-${c}`} checked={cols.includes(c)} disabled={usedCol(c)} style={{ width: "auto" }}
                    onChange={(e) => keep({ ...view, hidden: e.target.checked ? view.hidden.filter((x) => x !== c) : [...view.hidden, c] })} /> {head[c]}</label>
              ))}
              <div className="small muted">{labels.resizeHint}</div>
              <button type="button" id="t-reset" className="btn sm ghost" onClick={() => keep({ widths: {}, hidden: [], size: "m" })}>{labels.resetView}</button>
            </div>
          </details>
        </div>
        <div ref={grid} className={`tbl-wrap batch-grid size-${view.size}`} onKeyDown={onKey}>
          <table style={{ width: 72 + cols.reduce((s, c) => s + widthOf(c), 0) }}>
            <thead><tr><th style={{ width: 36 }}>#</th>{cols.map((c) => (
              <th key={c} className={c === "amount" || c === "wht" ? "num" : undefined} style={{ width: widthOf(c) }}>{head[c]}
                <span className="col-size" role="separator" aria-orientation="vertical" tabIndex={0} aria-label={`${labels.resize} ${head[c]}`} aria-valuenow={widthOf(c)} title={labels.resizeHint}
                  onPointerDown={drag(c)} onDoubleClick={() => setWidth(c, WIDTH[c], true)}
                  onKeyDown={(e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); setWidth(c, widthOf(c) + (e.key === "ArrowRight" ? 10 : -10), true); } }} />
              </th>
            ))}<th style={{ width: 36 }} /></tr></thead>
            <tbody>
              {rows.map((r, i) => {
                const err = errorOf.get(r.k);
                return [
                  <tr key={r.k} data-row={r.k} className={[err ? "batch-bad" : "", r.k === at ? "batch-at" : ""].join(" ").trim() || undefined} onFocus={() => setAt(r.k)}>
                    <td className="small muted"><button type="button" className="row-no" aria-label={`${labels.row} ${i + 1}`} aria-pressed={r.k === at} onClick={() => setAt(r.k)}>{i + 1}</button></td>
                    {cols.map((c) => (
                      <td key={c} className={c === "amount" || c === "wht" ? "num" : undefined}>
                        {c === "vat" ? (
                          <select value={r.vat ? "1" : "0"} onChange={(e) => set(r.k, "vat", e.target.value === "1")} onPaste={paste(r.k, c)} aria-label={`${head.vat} ${i + 1}`}>
                            <option value="0">{labels.noVat}</option><option value="1">{head.vat} {vatRate}%</option>
                          </select>
                        ) : c === "direction" ? (
                          <select value={r.direction} onChange={(e) => set(r.k, "direction", e.target.value)} onPaste={paste(r.k, c)} aria-label={`${head.direction} ${i + 1}`}>
                            <option value="out">{labels.out}</option><option value="in">{labels.in}</option>
                          </select>
                        ) : (
                          <input value={r[c] as string} onChange={(e) => { if (c === "partner") setTyping(r.k); set(r.k, c, e.target.value); }} onBlur={c === "partner" ? () => setTyping(null) : undefined} onPaste={paste(r.k, c)} aria-label={`${head[c]} ${i + 1}`}
                            className={c === "amount" || c === "wht" ? "num" : c === "partner" && r.k !== typing && isMissing(r.partner) ? "batch-new" : undefined} inputMode={c === "amount" || c === "wht" ? "decimal" : undefined}
                            placeholder={c === "date" || c === "dueDate" ? "YYYY-MM-DD" : c === "wht" ? "0" : undefined}
                            list={c === "account" ? "batch-accounts" : c === "partner" ? "batch-partners" : c === "project" ? "batch-projects" : c === "wht" ? "batch-wht" : undefined} />
                        )}
                      </td>
                    ))}
                    <td><button type="button" className="btn ghost sm" aria-label={`${labels.remove} ${i + 1}`} onClick={() => remove(r.k)}>×</button></td>
                  </tr>,
                  err ? <tr key={`e${r.k}`} className="batch-err"><td /><td colSpan={cols.length + 1} className="small">{labels.errors[err] ?? err}</td></tr> : null,
                ];
              })}
              <tr className="total"><td /><td colSpan={before}>{labels.rows}: {filled}</td><td className="num">{fmt(total)}</td><td colSpan={after} className="small">{vatTotal ? `+ ${head.vat} ${fmt(vatTotal)} = ${fmt(total + vatTotal)}` : ""}</td></tr>
            </tbody>
          </table>
        </div>
        {kind === "bill" && !vat ? <div className="small muted">{labels.vatLocked}</div> : null}
      </div>
      <datalist id="batch-accounts">{accounts.map((a) => <option key={a} value={a} />)}</datalist>
      <datalist id="batch-partners">{known.map((p) => <option key={p} value={p} />)}</datalist>
      <datalist id="batch-projects">{projects.map((p) => <option key={p} value={p} />)}</datalist>
      <datalist id="batch-wht"><option value="0" /><option value="3" /><option value="5" /><option value="15" /></datalist>
      <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
        <button type="submit" className="btn primary" disabled={pending || !filled}>{pending ? labels.saving : labels.save.replace("{n}", String(filled))}</button>
        <button type="button" className="btn" onClick={() => setRows((rs) => [...rs, ...Array.from({ length: 10 }, () => blank())])}>{labels.addRows}</button>
        <button type="button" className="btn ghost" onClick={() => { setAt(null); setRows(Array.from({ length: 10 }, () => blank())); }}>{labels.clear}</button>
      </div>
    </form>
  );
}
