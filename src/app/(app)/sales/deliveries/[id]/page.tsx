import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireView } from "@/lib/auth";
import { getI18n } from "@/lib/i18n";
import { sp, type SearchParams } from "@/lib/actions";
import { isUuid } from "@/lib/format";
import { ConfirmButton } from "@/components/editors";
import { ErrorNote, PageHead, Pill } from "@/components/ui";
import { invoiceDeliveryAction, voidDeliveryAction } from "@/app/(app)/my-orders/actions";

export const metadata = { title: "Delivery note" };

const DN_PILL = { in_transit: "submitted", received: "approved", void: "void" } as const;

/** Goods sent to a customer against its purchase order: in transit until the customer receives them, then invoiced. */
export default async function DeliveryPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const ctx = await requireView("sales");
  const { t, err, money } = await getI18n();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const q = await sp(searchParams);
  const db = await getDb();
  const [d] = await db.select({ d: schema.salesDeliveries, customer: schema.partners.name }).from(schema.salesDeliveries)
    .innerJoin(schema.partners, eq(schema.partners.id, schema.salesDeliveries.partnerId))
    .where(and(eq(schema.salesDeliveries.id, id), eq(schema.salesDeliveries.companyId, ctx.company.id)));
  if (!d) notFound();
  const { d: dn, customer } = d;
  const [lines, [order], [invoice]] = await Promise.all([
    db.select({ l: schema.salesDeliveryLines, sku: schema.items.sku }).from(schema.salesDeliveryLines).innerJoin(schema.items, eq(schema.items.id, schema.salesDeliveryLines.itemId))
      .where(eq(schema.salesDeliveryLines.deliveryId, id)).orderBy(asc(schema.salesDeliveryLines.id)),
    dn.purchaseOrderId ? db.select({ id: schema.purchaseOrders.id, number: schema.purchaseOrders.number }).from(schema.purchaseOrders).where(eq(schema.purchaseOrders.id, dn.purchaseOrderId)) : Promise.resolve([]),
    dn.invoiceId ? db.select({ id: schema.invoices.id, number: schema.invoices.number, status: schema.invoices.status }).from(schema.invoices).where(eq(schema.invoices.id, dn.invoiceId)) : Promise.resolve([]),
  ]);
  const write = ctx.can("sales", "write");
  const anyReceived = lines.some(({ l }) => l.received > 0);
  return (
    <div className="stack">
      <PageHead title={`${t("dn_title")} ${dn.number}`}>
        {order ? <Link className="btn" href={`/my-orders/${order.id}`}>{t("back")}</Link> : null}
        <Pill kind={DN_PILL[dn.status]}>{t(`dn_st_${dn.status}`)}</Pill>
      </PageHead>
      <ErrorNote message={err(q("error"))} />
      <div className="panel stack">
        <div className="fields">
          <div><div className="label">{t("customer")}</div>{customer}</div>
          {order ? <div><div className="label">{t("po_title")}</div><Link href={`/my-orders/${order.id}`}>{order.number}</Link></div> : null}
          <div><div className="label">{t("date")}</div>{dn.date}</div>
          <div><div className="label">{t("dn_cost")}</div><b>{money(dn.value, 2)}</b></div>
          {dn.entryId ? <div><div className="label">{t("jr_entry")}</div><Link href={`/journal/${dn.entryId}`}>→</Link></div> : null}
        </div>
        {dn.notes ? <div style={{ whiteSpace: "pre-wrap" }}>{dn.notes}</div> : null}
        <div className="tbl-wrap"><table>
          <thead><tr><th>{t("description")}</th><th>{t("dn_item")}</th><th className="num">{t("qty")}</th><th className="num">{t("dn_cost")}</th><th className="num">{t("dn_customer_received")}</th></tr></thead>
          <tbody>{lines.map(({ l, sku }) => (
            <tr key={l.id}><td>{l.description}</td><td><code className="k">{sku}</code></td><td className="num">{l.quantity}</td><td className="num">{money(l.value, 2)}</td><td className="num">{l.received}</td></tr>
          ))}</tbody>
        </table></div>
        <div className="small muted">{t("dn_help")}</div>
      </div>
      {dn.status !== "void" && write ? (
        <div className="panel row">
          {invoice && invoice.status !== "void"
            ? <Link className="btn primary" href={`/sales/invoices/${invoice.id}`}>{t("dn_open_invoice")} {invoice.number}</Link>
            : <form action={invoiceDeliveryAction}><input type="hidden" name="id" value={dn.id} /><button type="submit" className="btn primary">{t("dn_invoice")}</button></form>}
          {!anyReceived && !(invoice && invoice.status !== "void") ? (
            <form action={voidDeliveryAction}><input type="hidden" name="id" value={dn.id} /><ConfirmButton className="btn ghost danger" confirmLabel={t("confirm")}>{t("dn_void_btn")}</ConfirmButton></form>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
