import Link from "next/link";
import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireView } from "@/lib/auth";
import { getI18n } from "@/lib/i18n";
import { sp, type SearchParams } from "@/lib/actions";
import { Empty, ErrorNote, PageHead, Pill } from "@/components/ui";
import { acceptBill, recordInvoiceAction, rejectBill } from "./actions";
import { incomingDocuments } from "@/lib/trade-links";
import { AccountField } from "@/components/AccountField";

export const metadata = { title: "Receive bills" };

/** Bills suppliers sent through TAGPILOT against their contracts. */
export default async function ReceivedBillsPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await requireView("purchases");
  const { t, err, money, accName } = await getI18n();
  const q = await sp(searchParams);
  const db = await getDb();
  const [rows, accounts] = await Promise.all([
    db.select({ s: schema.supplierBills, supplier: schema.partners.name, contract: schema.contracts.number }).from(schema.supplierBills)
      .innerJoin(schema.partners, eq(schema.partners.id, schema.supplierBills.partnerId))
      .innerJoin(schema.contracts, eq(schema.contracts.id, schema.supplierBills.contractId))
      .where(eq(schema.supplierBills.companyId, ctx.company.id)).orderBy(desc(schema.supplierBills.createdAt)).limit(300),
    db.select().from(schema.accounts).where(and(eq(schema.accounts.companyId, ctx.company.id), eq(schema.accounts.isActive, true), inArray(schema.accounts.type, ["expense", "asset"]))).orderBy(schema.accounts.code),
  ]);
  const write = ctx.can("purchases", "write");
  const incoming = await incomingDocuments(db, ctx.company.id);
  const expenseAccounts = accounts.filter((a) => a.type === "expense");
  const pill = { received: "open", accepted: "paid", rejected: "void" } as const;
  return (
    <div className="stack">
      <PageHead title={t("nav_receive_bill")} />
      <p className="muted" style={{ margin: 0, maxWidth: "70ch" }}>{t("rb_help")}</p>
      <ErrorNote message={err(q("error"))} />
      <div className="panel stack" id="tagpilot">
        <h2>{t("in_title")}</h2>
        <p className="small muted" style={{ margin: 0 }}>{t("in_help")}</p>
        {incoming.invoices.length ? (
          <div className="tbl-wrap"><table>
            <thead><tr><th>{t("supplier")}</th><th>{t("number")}</th><th>{t("date")}</th><th>{t("due_date")}</th><th className="num">{t("total")}</th><th /><th /></tr></thead>
            <tbody>{incoming.invoices.map(({ d, seller, currency, bill }) => (
              <tr key={d.id}>
                <td><b>{seller}</b></td><td><code className="k">{d.number}</code></td><td>{d.date}</td><td>{d.dueDate}</td>
                <td className="num">{money(d.total, 2)} {currency}</td>
                <td><a href={`/api/pdf/incoming/invoice/${d.id}`} target="_blank" rel="noreferrer">{t("in_pdf")}</a></td>
                <td>{bill ? <Link href={`/purchases/bills/${bill.id}`}>{t("in_recorded")} {bill.number} →</Link> : write ? (
                  <form action={recordInvoiceAction} className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                    <input type="hidden" name="invoiceId" value={d.id} />
                    {d.deliveryId ? null : <AccountField id={`in-acc-${d.id}`} name="accountId" accounts={expenseAccounts} placeholder={t("in_account")} style={{ minWidth: 200 }} />}
                    <button type="submit" className="btn sm primary">{t("in_record")}</button>
                  </form>
                ) : null}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <div className="small muted">{t("in_none")}</div>}
        <h3 className="small muted" style={{ marginTop: 8 }}>{t("in_proformas")}</h3>
        {incoming.proformas.length ? (
          <div className="tbl-wrap"><table>
            <thead><tr><th>{t("supplier")}</th><th>{t("number")}</th><th>{t("date")}</th><th>{t("pf_valid_until")}</th><th className="num">{t("total")}</th><th /></tr></thead>
            <tbody>{incoming.proformas.map(({ d, seller, currency }) => (
              <tr key={d.id}>
                <td><b>{seller}</b></td><td><code className="k">{d.revision ? `${d.number} Rev. ${d.revision}` : d.number}</code></td><td>{d.date}</td><td>{d.validUntil}</td>
                <td className="num">{money(d.total, 2)} {currency}</td>
                <td><a href={`/api/pdf/incoming/proforma/${d.id}`} target="_blank" rel="noreferrer">{t("in_pdf")}</a></td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <div className="small muted">{t("in_proformas_none")}</div>}
      </div>
      {rows.length ? rows.map(({ s, supplier, contract }) => (
        <div key={s.id} className="panel stack">
          <div className="row">
            <h2 style={{ flex: 1 }}>{supplier} · {s.reference}</h2>
            <Pill kind={pill[s.status]}>{t(`rb_${s.status}`)}</Pill>
          </div>
          <div className="fields">
            <div><div className="label">{t("nav_contracts")}</div><Link href={`/contracts/${s.contractId}`}>{contract}</Link></div>
            <div><div className="label">{t("date")}</div>{s.date}</div>
            <div><div className="label">{t("due_date")}</div>{s.dueDate}</div>
            <div><div className="label">{t("rb_amount")}</div><b className="num">{money(s.amount, 2)}</b></div>
          </div>
          <div style={{ whiteSpace: "pre-wrap" }}>{s.description}</div>
          <div className="row small">
            {s.attachmentId ? <a href={`/api/files/${s.attachmentId}`} target="_blank" rel="noreferrer">{t("attachment")} →</a> : null}
            {s.billId ? <Link href={`/purchases/bills/${s.billId}`}>{t("bill_bill")} →</Link> : null}
            {s.decisionNote ? <span className="muted">{s.decisionNote}</span> : null}
          </div>
          {write && s.status === "received" ? (
            <div className="grid2">
              <form action={acceptBill} className="stack">
                <input type="hidden" name="id" value={s.id} />
                <label className="f">{t("expense_account")}
                  <AccountField id={`rb-acc-${s.id}`} name="accountId" required accounts={accounts} /></label>
                {ctx.company.vatRegistered ? <label className="row small" style={{ gap: 8 }}><input id={`rb-vat-${s.id}`} name="vatApplies" type="checkbox" style={{ width: "auto" }} defaultChecked /> {t("rb_vat")}</label> : null}
                <div><button type="submit" className="btn primary">{t("rb_accept")}</button></div>
              </form>
              <form action={rejectBill} className="stack">
                <input type="hidden" name="id" value={s.id} />
                <label className="f">{t("pv_decision_note")}<input id={`rb-note-${s.id}`} name="note" /></label>
                <div><button type="submit" className="btn danger">{t("pv_reject")}</button></div>
              </form>
            </div>
          ) : null}
        </div>
      )) : <div className="panel"><Empty>{t("nothing_yet")}</Empty></div>}
    </div>
  );
}
