"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { accountParents, quickAddAccount, type NewAccount, type ParentChoice } from "@/app/(app)/accounts/actions";
import { ACCOUNT_KINDS, KIND_SPEC, kindOf, kindsForTypes, nextCode, nextSubCode, type AccountKind } from "@/lib/account-kinds";
import { treeOrder } from "@/lib/account-tree";

export type PickAccount = { id: string; code: string; name: string; type: string; subtype?: string | null; kind?: string | null; /** The number of the account it sits under. */ parent?: string | null; currency?: string; note?: string };
export type PickerLabels = {
  kinds: Record<string, string>; add: string; search: string; noMatch: string; account: string; type: string; currency: string; curBankOnly: string; curForeign: string; curAdded: string; close: string; title: string; kind: string; code: string; codeHelp: string; name: string; subOf: string; subChoose: string;
  save: string; cancel: string; choose: string; errors: Record<string, string>;
};

const EVENT = "tagpilot:account-added";

/**
 * Every account list in the books: each account shows its type (Bank, Accounts receivable, Fixed asset, Cost of
 * sales...). Typing letters or digits finds the account at once, and "+ Add new account" opens a small form that creates one without leaving the page. A new account
 * appears in every list on the page, and is chosen in the one it was added from.
 */
export function AccountPicker({ accounts, name, id, value, defaultValue, onChange, required, disabled, placeholder, canAdd, onlyTypes, kinds: onlyKinds, by = "id", labels, style, className, form, foreign }: {
  accounts: PickAccount[]; /** This list can use accounts in other currencies (the foreign currency page): a new one is chosen here. Elsewhere it is only created. */ foreign?: boolean; name?: string; id: string; value?: string; defaultValue?: string; onChange?: (v: string) => void;
  required?: boolean; disabled?: boolean; placeholder?: string; canAdd: boolean; onlyTypes?: readonly string[]; /** The account types this list may create, when it holds only some (a bank list: Bank). */ kinds?: readonly AccountKind[]; /** What the field sends: the account id, or its code where the setting keeps codes. */ by?: "id" | "code"; labels: PickerLabels;
  style?: React.CSSProperties; className?: string; form?: string;
}) {
  const [added, setAdded] = useState<PickAccount[]>([]);
  const [own, setOwn] = useState(value ?? defaultValue ?? "");
  const current = value ?? own;
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState(""); // what was typed in the search becomes the new account's name
  const types = useMemo(() => onlyTypes ?? [...new Set([...accounts.map((a) => a.type), ...(accounts.length ? [] : ["asset", "liability", "equity", "income", "expense"])])], [onlyTypes, accounts]);
  const kinds = onlyKinds ?? kindsForTypes(types);
  const list = useMemo(() => {
    const all = [...accounts, ...added.filter((a) => !accounts.some((b) => b.id === a.id) && kinds.includes(kindOf(a)))];
    const typed = all.map((a) => ({ ...a, kind: kindOf(a) }));
    // Type by type, each account followed by its subaccounts, as in the chart of accounts.
    return ACCOUNT_KINDS.flatMap((k) => treeOrder(typed.filter((a) => a.kind === k).map((a) => ({ id: a.code, parentId: a.parent, code: a.code, a }))).map(({ a, depth }) => ({ ...a.a, depth })));
  }, [accounts, added, kinds]);

  // An account added from another list on this page shows here too.
  useEffect(() => {
    const on = (e: Event) => { const a = (e as CustomEvent<NewAccount>).detail; if (a.foreign && !foreign) return; setAdded((xs) => (xs.some((x) => x.id === a.id) ? xs : [...xs, a])); };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, [foreign]);

  const choose = (v: string) => {
    setOwn(v);
    onChange?.(v);
  };
  return (
    <>
      <Combo id={id} name={name} list={list} by={by} value={current} onChoose={choose} onAdd={canAdd && !disabled ? (typed) => { setStart(typed); setOpen(true); } : undefined}
        required={required} disabled={disabled} placeholder={placeholder} labels={labels} style={style} className={className} form={form} />
      {open ? (
        <NewAccountDialog
          kinds={kinds.length ? kinds : [...ACCOUNT_KINDS]} used={list.map((a) => a.code)} labels={labels} startName={start} foreign={foreign}
          onClose={() => setOpen(false)}
          onAdded={(a) => {
            window.dispatchEvent(new CustomEvent(EVENT, { detail: a })); // this list hears it too
            if (a.foreign && !foreign) return; // the dialog says where to use it
            setOpen(false);
            setOwn(a[by]);
            onChange?.(a[by]);
          }}
        />
      ) : null}
    </>
  );
}

const plain = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** The accounts that hold every word typed, in the number or name, or starting a word of the type: numbers and names starting with it come first. */
function search<T extends { code: string; name: string; kind: AccountKind }>(list: T[], typed: string, kinds: Record<string, string>): T[] {
  const q = plain(typed).trim(), words = q.split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  const rank = (a: T) => {
    const name = plain(a.name);
    if (a.code.toLowerCase() === q) return 0;
    if (a.code.toLowerCase().startsWith(q) || name.startsWith(q)) return 1;
    if (name.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(words[0]))) return 2;
    return words.every((w) => name.includes(w) || a.code.toLowerCase().includes(w)) ? 3 : 4; // 4: found by its type
  };
  return list.map((a, i) => ({ a, i, r: rank(a) }))
    .filter(({ a }) => { const text = plain(`${a.code} ${a.name}`), type = plain(kinds[a.kind] ?? "").split(/\s+/); return words.every((w) => text.includes(w) || type.some((x) => x.startsWith(w))); })
    .sort((x, y) => x.r - y.r || x.i - y.i).map(({ a }) => a);
}

/** A list to search in: type a few letters or the number, then Enter, Tab or a click. The value goes with the form as a hidden field. */
function Combo({ id, name, list, by, value, onChoose, onAdd, required, disabled, placeholder, labels, style, className, form }: {
  id: string; name?: string; list: (PickAccount & { kind: AccountKind; depth: number })[]; by: "id" | "code"; value: string; onChoose: (v: string) => void; onAdd?: (typed: string) => void;
  required?: boolean; disabled?: boolean; placeholder?: string; labels: PickerLabels; style?: React.CSSProperties; className?: string; form?: string;
}) {
  const input = useRef<HTMLInputElement>(null), pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState<string | null>(null); // null while the chosen account shows
  const [at, setAt] = useState(0);
  const chosen = list.find((a) => a[by] === value);
  const shown = chosen ? `${chosen.code} · ${chosen.name}` : value;
  const found = useMemo(() => search(list, typed ?? "", labels.kinds), [list, typed, labels.kinds]);
  const searching = !!typed?.trim();
  // The rows of the list: "+ Add new account", "nothing chosen" when that is allowed, then the accounts.
  type Item = { key: string; text: string; add?: boolean; value?: string; kind?: AccountKind; note?: string; currency?: string; depth?: number };
  const accounts: Item[] = found.map((a) => ({ key: a.id, text: `${a.code} · ${a.name}`, value: a[by], kind: a.kind, note: a.note, currency: a.currency, depth: searching ? 0 : a.depth }));
  const add: Item[] = onAdd ? [{ key: "+", text: labels.add, add: true }] : [];
  const items: Item[] = searching ? [...accounts, ...add] : [...add, ...(required ? [] : [{ key: "0", text: placeholder ?? "—", value: "" }]), ...accounts];

  const place = () => {
    const el = input.current, p = pop.current;
    if (!el || !p) return;
    const r = el.getBoundingClientRect(), below = window.innerHeight - r.bottom - 8, above = r.top - 8;
    const up = below < 220 && above > below, width = Math.min(Math.max(r.width, 580), window.innerWidth - 16);
    p.style.width = `${width}px`;
    p.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - width - 8))}px`;
    p.style.maxHeight = `${Math.min(340, up ? above : below)}px`;
    p.style.top = up ? "auto" : `${r.bottom + 2}px`;
    p.style.bottom = up ? `${window.innerHeight - r.top + 2}px` : "auto";
  };
  // The list is drawn over everything (a scrolling table would cut it), and follows its field.
  useEffect(() => {
    const p = pop.current;
    if (!open || !p) return;
    p.showPopover(); place();
    window.addEventListener("scroll", place, true); window.addEventListener("resize", place);
    return () => { window.removeEventListener("scroll", place, true); window.removeEventListener("resize", place); if (p.isConnected) p.hidePopover(); };
  }, [open]);
  useEffect(() => { if (open) pop.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [open, at, typed]);
  // "Required" speaks for the choice, not for the letters in the box.
  useEffect(() => { input.current?.setCustomValidity(required && !disabled && !value ? labels.choose : ""); }, [required, disabled, value, labels.choose]);

  const show = () => { if (open || disabled) return; setAt(Math.max(0, items.findIndex((x) => !x.add && x.value === value))); setOpen(true); };
  const close = () => { setOpen(false); setTyped(null); };
  const take = (x: Item | undefined) => {
    if (!x) return;
    const words = typed?.trim() ?? "";
    close();
    if (x.add) onAdd?.(words); else onChoose(x.value ?? "");
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) show(); else setAt((i) => Math.max(0, Math.min(items.length - 1, i + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); if (open) take(items[at]); else show(); } // never sends the form from here
    else if (e.key === "Escape" && open) { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === "Tab" && open) { if (searching && items[at] && !items[at].add) take(items[at]); else close(); }
  };
  const onBlur = () => {
    // Clearing the box clears the choice; an exact number or the only match is taken; anything else goes back.
    if (typed !== null) {
      if (!typed.trim()) { if (!required && value) onChoose(""); }
      else { const hit = found.length === 1 ? found[0] : list.find((a) => a.code === typed.trim()); if (hit) onChoose(hit[by]); }
    }
    close();
  };
  return (
    <span className={`acc-combo ${className ?? ""}`} style={style}>
      {name ? <input type="hidden" name={name} value={value} disabled={disabled} form={form} /> : null}
      <input ref={input} id={id} form={form} type="text" role="combobox" aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list" aria-activedescendant={open ? `${id}-o${at}` : undefined}
        autoComplete="off" spellCheck={false} disabled={disabled} placeholder={open ? labels.search : placeholder ?? labels.search} title={shown || undefined}
        value={typed ?? shown} onChange={(e) => { setTyped(e.target.value); setAt(0); setOpen(true); }}
        onClick={show} onFocus={(e) => e.target.select()} onKeyDown={onKey} onBlur={onBlur} />
      <div ref={pop} id={`${id}-list`} popover="manual" role="listbox" className="acc-pop" onMouseDown={(e) => e.preventDefault()} onClick={(e) => e.preventDefault()}>
        {open ? <div className="acc-opt acc-cols" role="presentation"><span>{labels.account}</span><span>{labels.type}</span><span>{labels.currency}</span></div> : null}
        {open ? items.map((x, i) => (
            <div key={x.key} id={`${id}-o${i}`} role="option" aria-selected={i === at} className={x.add ? "acc-opt add" : "acc-opt"} onMouseMove={() => { if (i !== at) setAt(i); }} onClick={() => take(x)}>
              <span style={x.depth ? { paddingLeft: x.depth * 18 } : undefined}>{x.text}{x.note ? ` (${x.note})` : ""}</span>
              {x.kind ? <><span className="muted">{labels.kinds[x.kind]}</span><span className="muted">{x.currency}</span></> : null}
            </div>
        )) : null}
        {open && searching && !found.length ? <div className="acc-pop-head">{labels.noMatch}</div> : null}
      </div>
    </span>
  );
}

function NewAccountDialog({ kinds, used, labels, startName, foreign, onClose, onAdded }: {
  foreign?: boolean; kinds: readonly AccountKind[]; used: string[]; startName: string; labels: PickerLabels; onClose: () => void; onAdded: (a: NewAccount) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const uid = useId();
  const [kind, setKind] = useState<AccountKind>(kinds.includes("expense") ? "expense" : kinds[0]);
  const [code, setCode] = useState(() => nextCode(kinds.includes("expense") ? "expense" : kinds[0], used));
  const [name, setName] = useState(startName);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // "Subaccount of", as in QuickBooks: tick it, then choose the account it goes under.
  const [isSub, setIsSub] = useState(false);
  const [parentId, setParentId] = useState("");
  const [chart, setChart] = useState<{ parents: ParentChoice[]; used: string[]; currencies: string[] } | null>(null);
  const [currency, setCurrency] = useState(""); // empty is the organisation's own
  const [made, setMade] = useState("");
  const typed = useRef(false); // a code the person typed is never replaced by a suggestion
  useEffect(() => {
    ref.current?.showModal();
    let on = true;
    accountParents().then((c) => { if (on) setChart(c); }).catch(() => { if (on) setChart({ parents: [], used: [], currencies: [] }); });
    return () => { on = false; };
  }, []);
  const taken = [...used, ...(chart?.used ?? [])];
  const home = chart?.currencies[0] ?? "", inOther = kind === "bank" && !!currency && currency !== home;
  const parents = (chart?.parents ?? []).filter((p) => p.type === KIND_SPEC[kind].type);
  const suggest = (k: AccountKind, parent: string) => {
    if (typed.current) return;
    const p = chart?.parents.find((x) => x.id === parent);
    setCode((p && nextSubCode(p.code, taken)) || nextCode(k, taken));
  };
  const save = async () => {
    if (!name.trim()) { setError(labels.errors.err_acc_name); return; }
    if (isSub && !parentId) { setError(labels.errors.err_acc_parent_pick); return; }
    setBusy(true); setError("");
    const r = await quickAddAccount({ kind, code, name, parentId: isSub ? parentId : null, currency: inOther ? currency : "" }).catch(() => ({ ok: false as const, error: "err_generic" }));
    setBusy(false);
    if (r.ok) { if (r.account.foreign && !foreign) setMade(`${r.account.code} · ${r.account.name} (${r.account.currency})`); onAdded(r.account); } else setError(labels.errors[r.error] ?? labels.errors.err_generic);
  };
  if (made) return (
    <dialog ref={ref} className="acc-dialog" onClose={onClose} onCancel={onClose} aria-labelledby={`${uid}-t`}>
      <div className="stack">
        <h2 id={`${uid}-t`}>{made}</h2>
        <div className="note ok small" role="status">{labels.curAdded}</div>
        <div className="row"><button type="button" className="btn primary" autoFocus onClick={() => { ref.current?.close(); onClose(); }}>{labels.close}</button></div>
      </div>
    </dialog>
  );
  // A dialog, not a form: it sits inside the page's own form, which must not be submitted by it.
  return (
    <dialog ref={ref} className="acc-dialog" onClose={onClose} onCancel={onClose} aria-labelledby={`${uid}-t`}>
      <div className="stack" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } }}>
        <h2 id={`${uid}-t`}>{labels.title}</h2>
        <label className="f">{labels.kind}
          <select id={`${uid}-k`} value={kind} onChange={(e) => { const k = e.target.value as AccountKind; const keep = KIND_SPEC[k].type === KIND_SPEC[kind].type ? parentId : ""; setKind(k); setParentId(keep); suggest(k, isSub ? keep : ""); }}>
            {kinds.map((k) => <option key={k} value={k}>{labels.kinds[k]}</option>)}
          </select>
        </label>
        <label className="f">{labels.name}<input id={`${uid}-n`} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus /></label>
        <div className="stack" style={{ gap: 6 }}>
          <label className="row small" style={{ gap: 8 }}><input id={`${uid}-s`} type="checkbox" checked={isSub} onChange={(e) => { setIsSub(e.target.checked); suggest(kind, e.target.checked ? parentId : ""); }} style={{ width: "auto" }} /> {labels.subOf}</label>
          {isSub ? (
            <select id={`${uid}-p`} aria-label={labels.subOf} value={parentId} disabled={!chart} onChange={(e) => { setParentId(e.target.value); suggest(kind, e.target.value); }}>
              <option value="">{labels.subChoose}</option>
              {parents.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          ) : null}
        </div>
        <label className="f">{labels.code}<input id={`${uid}-c`} value={code} onChange={(e) => { typed.current = e.target.value !== ""; setCode(e.target.value); }} maxLength={20} />
          <span className="small muted">{labels.codeHelp.replace("{from}", String(KIND_SPEC[kind].from)).replace("{to}", String(KIND_SPEC[kind].to))}</span></label>
        <label className="f">{labels.currency}
          <select id={`${uid}-u`} value={inOther ? currency : home} disabled={!chart || kind !== "bank"} onChange={(e) => setCurrency(e.target.value)}>
            {(chart?.currencies ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          {chart && (kind !== "bank" || inOther) ? <span className="small muted">{kind !== "bank" ? labels.curBankOnly.replace("{home}", home) : labels.curForeign}</span> : null}</label>
        {error ? <div className="note bad small" role="alert">{error}</div> : null}
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="btn primary" onClick={() => void save()} disabled={busy}>{labels.save}</button>
          <button type="button" className="btn ghost" onClick={() => { ref.current?.close(); onClose(); }}>{labels.cancel}</button>
        </div>
      </div>
    </dialog>
  );
}
