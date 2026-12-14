import Link from "next/link";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireView } from "@/lib/auth";
import { getI18n, type Key } from "@/lib/i18n";
import { ACCOUNT_KINDS, isAccountKind, KIND_SPEC, kindOf } from "@/lib/account-kinds";
import { sp, type SearchParams } from "@/lib/actions";
import { balances } from "@/lib/ledger";
import { today } from "@/lib/format";
import { ConfirmButton } from "@/components/editors";
import { ErrorNote, PageHead } from "@/components/ui";
import { addSuggestedAccounts, deleteAccount, saveAccount } from "../settings/actions";
import { companyChart } from "@/lib/setup";
import { treeOrder, withDescendants } from "@/lib/account-tree";
import { CURRENCIES } from "@/lib/template";
import { CurrencyPicker } from "./CurrencyPicker";
import { SubAccountPicker } from "./SubAccountPicker";

export const metadata = { title: "Chart of accounts" };

const TYPES = ["asset", "liability", "equity", "income", "expense"] as const;

/** The chart of accounts, grouped by type, with each account's balance today. */
export default async function AccountsPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireView("accounts");
  const { t, err, money, lang, accName } = await getI18n();
  const q = await sp(searchParams);
  const db = await getDb();
  const [accounts, bal, chart] = await Promise.all([
    db.select().from(schema.accounts).where(eq(schema.accounts.companyId, ctx.company.id)).orderBy(schema.accounts.code),
    balances(db, ctx.company.id, { to: today() }),
    companyChart(db, ctx.company.id),
  ]);
  const have = new Set(accounts.map((a) => a.code));
  const missing = chart.filter((a) => !have.has(a.code));
  const editing = accounts.find((a) => a.id === q("edit"));
  const canEdit = ctx.can("accounts", "write");
  // "Add subaccount" beside an account opens the form with that account as the parent.
  const under = editing ? undefined : accounts.find((a) => a.id === q("parent"));
  // Adding or changing an account has a screen of its own, without the list. After an error it keeps what was typed.
  const kindQ = q("kind");
  const startKind = isAccountKind(kindQ) ? kindQ : editing ? kindOf(editing) : under ? kindOf(under) : "expense";
  const startParent = kindQ ? under?.id ?? q("parent") ?? "" : editing?.parentId ?? under?.id ?? "";
  const sign = (type: string) => (type === "asset" || type === "expense" ? 1 : -1);
  // A parent shows its own balance plus its sub-accounts', as the reports do.
  const own = (id: string) => bal.get(id)?.net ?? 0;
  const withSubs = (id: string) => [...withDescendants(id, accounts)].reduce((s, x) => s + own(x), 0);
  const hasSubs = new Set(accounts.flatMap((a) => (a.parentId ? [a.parentId] : [])));
  // Accounts it may sit under: same main type (the form narrows to it), never itself or one of its own sub-accounts.
  const blocked = editing ? withDescendants(editing.id, accounts) : new Set<string>();
  const parents = treeOrder(accounts.filter((a) => !blocked.has(a.id))).map(({ a, depth }) => ({ id: a.id, type: a.type, code: a.code, label: `${"  ".repeat(depth)}${a.code} ${accName(a)}` }));
  const home = ctx.company.currency;
  const [used] = editing ? await db.select({ id: schema.journalLines.id }).from(schema.journalLines).where(eq(schema.journalLines.accountId, editing.id)).limit(1) : [];
  if (canEdit && (editing || under || q("new"))) return (
    <div className="stack">
      <PageHead title={editing ? `${t("edit")}: ${editing.code} ${accName(editing)}` : t("add_account")}>
        <Link className="btn ghost" href="/accounts">{t("nav_coa")}</Link>
      </PageHead>
      <ErrorNote message={err(q("error"))} />
      <form action={saveAccount} className="panel stack" id="acc" key={`${editing?.id ?? "new"}-${startParent}`}>
        {editing ? <input type="hidden" name="id" value={editing.id} /> : null}
        <div className="fields">
          <label className="f">{t("acc_pick_kind")}<select id="a-kind" name="kind" defaultValue={startKind}>
            {TYPES.map((ty) => <optgroup key={ty} label={t(`t_${ty}`)}>{ACCOUNT_KINDS.filter((k) => KIND_SPEC[k].type === ty).map((k) => <option key={k} value={k}>{t(`acck_${k}` as Key)}</option>)}</optgroup>)}
          </select></label>
          <label className="f">{t("acc_number")}<input id="a-code" name="code" defaultValue={q("code") || editing?.code} maxLength={20} required /></label>
          <label className="f">{t("name")}<input id="a-name" name="name" defaultValue={q("name") || (editing ? accName(editing) : "")} maxLength={120} required /></label>
          <CurrencyPicker home={home} currencies={CURRENCIES} value={q("currency") || editing?.currency || home} kind={startKind} locked={!!used}
            words={{ label: t("currency"), bankOnly: t("acc_cur_bank_only").replace("{home}", home), locked: t("acc_cur_locked"), foreign: t("acc_cur_foreign") }} />
          <label className="f">{t("status")}<select id="a-act" name="isActive" defaultValue={(q("active") || (editing?.isActive === false ? "0" : "1"))}><option value="1">{t("active")}</option><option value="0">{t("inactive")}</option></select></label>
        </div>
        <SubAccountPicker label={t("acc_parent")} choose={t("acc_parent_choose")} parents={parents} used={editing ? null : accounts.map((a) => a.code)} value={startParent} kinds={Object.fromEntries(ACCOUNT_KINDS.map((k) => [k, KIND_SPEC[k].type]))} />
        <div className="small muted">{t("acc_parent_help")}</div>
        <div className="row"><button type="submit" className="btn primary">{t("save")}</button><Link className="btn ghost" href="/accounts">{t("cancel")}</Link></div>
      </form>
    </div>
  );
  return (
    <div className="stack">
      <PageHead title={t("nav_coa")}>
        {canEdit ? <Link className="btn primary" href="/accounts?new=1">{t("add_account")}</Link> : null}
      </PageHead>
      <ErrorNote message={err(q("error"))} />
      {q("saved") ? <div className="note ok small">{t("saved")}</div> : null}
      {canEdit && missing.length ? (
        <form action={addSuggestedAccounts} className="panel stack">
          <h2>{t("coa_suggest_title")}</h2>
          <div className="small muted">{t("coa_suggest_help").replace("{type}", t(`org_${ctx.company.orgType || "company"}` as never)).replace("{sector}", t(`sec_${ctx.company.sector || "other"}` as never)).replace("{vat}", t(ctx.company.vatRegistered ? "coa_vat_yes" : "coa_vat_no"))}</div>
          <div className="small">{missing.map((a) => <span key={a.code} style={{ display: "inline-block", marginRight: 14 }}><code className="k">{a.code}</code> {lang === "fr" ? a.fr : a.en}</span>)}</div>
          <div><button type="submit" className="btn">{t("coa_suggest_btn").replace("{n}", String(missing.length))}</button></div>
        </form>
      ) : null}
      <div className="panel tbl-wrap">
        <table>
          <thead><tr><th>{t("acc_number")}</th><th>{t("name")}</th><th>{t("acc_pick_kind")}</th><th>{t("currency")}</th><th className="num">{t("balance")} ({ctx.company.currency})</th><th /></tr></thead>
          <tbody>
            {TYPES.map((ty) => {
              const list = treeOrder(accounts.filter((a) => a.type === ty));
              const total = list.reduce((s, { a }) => s + own(a.id) * sign(ty), 0);
              return [
                <tr key={ty} className="sub"><td colSpan={4}>{t(`t_${ty}`)}</td><td className="num">{money(total)}</td><td /></tr>,
                ...list.map(({ a, depth }) => (
                  <tr key={a.id} style={{ opacity: a.isActive ? 1 : 0.5 }}>
                    <td><code className="k">{a.code}</code></td>
                    <td style={depth ? { paddingLeft: 12 + depth * 22 } : undefined}>{depth ? <span className="muted" aria-hidden="true">↳ </span> : null}<Link className="rowlink" href={`/reports/gl?account=${a.id}&from=${today().slice(0, 4)}-01-01&to=${today()}`}>{accName(a)}</Link></td>
                    <td className="small">{t(`acck_${kindOf(a)}` as Key)}{depth ? <span className="muted"> · {t("acc_sub")}</span> : null}</td>
                    <td className="small">{a.currency || home}</td>
                    <td className="num">{hasSubs.has(a.id) ? <b title={t("acc_with_subs")}>{money(withSubs(a.id) * sign(ty))}</b> : money(own(a.id) * sign(ty))}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{canEdit ? <>
                      <Link className="btn ghost sm" href={`/accounts?parent=${a.id}`}>{t("acc_add_sub")}</Link>
                      <Link className="btn ghost sm" href={`/accounts?edit=${a.id}`}>{t("edit")}</Link>
                      <form action={deleteAccount} style={{ display: "inline" }}><input type="hidden" name="id" value={a.id} />
                        <ConfirmButton className="btn ghost sm danger" confirmLabel={t("confirm")}>{t("delete")}</ConfirmButton></form>
                    </> : null}</td>
                  </tr>
                )),
              ];
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
