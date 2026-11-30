import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireView } from "@/lib/auth";
import { getI18n } from "@/lib/i18n";
import { sp, type SearchParams } from "@/lib/actions";
import { isUuid, today } from "@/lib/format";
import { myOrder } from "@/lib/supplier-orders";
import { deliveredByLine, deliveriesOf } from "@/lib/trade-links";
import { ErrorNote, PageHead, Pill } from "@/components/ui";
import { deliverAction } from "../actions";

export const metadata = { title: "Purchase order" };

const PILL = { issued: "open", closed: "paid", cancelled: "void" } as const;
const DN_PILL = { in_transit: "submitted", received: "approved", void: "void" } as const;

/**
 * One purchase order a buyer issued to this supplier organisation: what was ordered, by whom, and its PDF. With the
 * Accounting app, the supplier delivers against it from its stock and invoices each delivery.
 */
export default async function MyOrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const ctx = await requireView("bidding");
  const { t, err, money } = await getI18n();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const q = await sp(searchParams);
  const db = await getDb();
  const row = await myOrder(db, ctx.company.id, id);
  if (!row) notFound();
  const { o, buyer } = row;
  const lines = await db.select().from(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.orderId, id)).orderBy(asc(schema.purchaseOrderLines.lineNo));
  const canSell = ctx.can("sales", "write") && ctx.has("accounting");
  const [sent, deliveries, items] = await Promise.all([
    deliveredByLine(db, id),
    ctx.can("sales") ? deliveriesOf(db, ctx.company.id, id) : Promise.resolve([]),
    canSell ? db.select().from(schema.items).where(and(eq(schema.items.companyId, ctx.company.id), eq(schema.items.kind, "stock"), eq(schema.items.isActive, true))).orderBy(asc(schema.items.sku)) : Promise.resolve([]),
  ]);
  const left = (l: (typeof lines)[number]) => Math.max(0, Math.round((l.quantity - (sent.get(l.id) ?? 0)) * 1000) / 1000);
  const open = o.status === "issued" && lines.some((l) => left(l) > 0);
  return (
    <div className="stack">
      <PageHead title={`${t("po_title")} ${o.number}`}>
        <Link className="btn" href="/my-orders">{t("back")}</Link>
        <a className="btn primary" href={`/api/pdf/po/${o.id}`} target="_blank" rel="noreferrer">{t("rpo_pdf")}</a>
        <Pill kind={PILL[o.status as keyof typeof PILL] ?? "open"}>{t(`po_st_${o.status as "issued"}`)}</Pill>
      </PageHead>
      <ErrorNote message={err(q("error"))} />
      <div className="kpis">
        <div className="panel kpi"><div className="label">{t("adv_buyer")}</div><div>{buyer.name}</div></div>
        <div className="panel kpi"><div className="label">{t("date")}</div><div className="v">{o.date}</div></div>
        <div className="panel kpi"><div className="label">{t("po_expected")}</div><div className="v">{o.expectedDate ?? ""}</div></div>
        <div className="panel kpi"><div className="label">{t("total")} ({buyer.currency})</div><div className="v">{money(o.total, 2)}</div></div>
      </div>
      {o.notes ? <div className="panel" style={{ whiteSpace: "pre-wrap" }}>{o.notes}</div> : null}
      <div className="panel">
        <div className="tbl-wrap"><table>
          <thead><tr><th>{t("description")}</th><th className="num">{t("qty")}</th><th className="num">{t("unit_price")}</th><th className="num">{t("amount")}</th><th className="num">{t("dn_sent")}</th></tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}><td>{l.description}</td><td className="num">{l.quantity}</td><td className="num">{money(l.unitPrice, 2)}</td><td className="num">{money(l.amount, 2)}</td><td className="num">{sent.get(l.id) ?? 0}</td></tr>
            ))}
            {o.vat ? <tr><td></td><td></td><td className="num">{t("vat")}</td><td className="num">{money(o.vat, 2)}</td><td /></tr> : null}
            <tr><td></td><td></td><td className="num"><strong>{t("total")} {buyer.currency}</strong></td><td className="num"><strong>{money(o.total, 2)}</strong></td><td /></tr>
          </tbody>
        </table></div>
      </div>

      {deliveries.length ? (
        <div className="panel stack">
          <h2>{t("dn_list")}</h2>
          <div className="tbl-wrap"><table>
            <thead><tr><th>{t("number")}</th><th>{t("date")}</th><th className="num">{t("dn_cost")}</th><th>{t("status")}</th><th /></tr></thead>
            <tbody>{deliveries.map(({ d }) => (
              <tr key={d.id}>
                <td><Link className="rowlink" href={`/sales/deliveries/${d.id}`}><code className="k">{d.number}</code></Link></td>
                <td>{d.date}</td><td className="num">{money(d.value, 2)}</td>
                <td><Pill kind={DN_PILL[d.status]}>{t(`dn_st_${d.status}`)}</Pill></td>
                <td>{d.invoiceId ? <Link href={`/sales/invoices/${d.invoiceId}`}>{t("dn_open_invoice")} →</Link> : null}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </div>
      ) : null}

      {open && ctx.can("sales", "write") ? (
        <div className="panel stack" id="deliver">
          <h2>{t("dn_deliver")}</h2>
          {!ctx.has("accounting") ? <div className="small muted">{t("dn_needs_accounting")}</div>
            : !items.length ? <div className="small muted">{t("dn_no_items")} <Link href="/inventory/new">{t("item_new")} →</Link></div>
            : (
              <form action={deliverAction} className="stack">
                <input type="hidden" name="orderId" value={o.id} />
                <div className="small muted">{t("dn_help")}</div>
                <div className="tbl-wrap"><table>
                  <thead><tr><th>{t("description")}</th><th className="num">{t("dn_ordered")}</th><th className="num">{t("dn_sent")}</th><th>{t("dn_item")}</th><th className="num">{t("dn_qty")}</th></tr></thead>
                  <tbody>{lines.map((l, i) => (
                    <tr key={l.id}>
                      <td>{l.description}<input type="hidden" name="orderLineId" value={l.id} /></td>
                      <td className="num">{l.quantity}</td><td className="num">{sent.get(l.id) ?? 0}</td>
                      <td><select id={`dn-item-${i}`} name="itemId" aria-label={t("dn_item")} defaultValue={items.find((it) => it.name.toLowerCase() === l.description.toLowerCase())?.id ?? ""}>
                        <option value="">-</option>
                        {items.map((it) => <option key={it.id} value={it.id}>{it.sku} · {it.name} ({it.qtyOnHand} {it.unit})</option>)}
                      </select></td>
                      <td><input id={`dn-qty-${i}`} name="quantity" className="num" inputMode="decimal" aria-label={t("dn_qty")} defaultValue={left(l) || ""} style={{ width: 110 }} /></td>
                    </tr>
                  ))}</tbody>
                </table></div>
                <div className="fields">
                  <label className="f">{t("date")}<input id="dn-date" name="date" type="date" defaultValue={today()} required /></label>
                  <label className="f">{t("notes")}<input id="dn-notes" name="notes" /></label>
                </div>
                <div><button type="submit" className="btn primary">{t("dn_submit")}</button></div>
              </form>
            )}
        </div>
      ) : null}
    </div>
  );
}
