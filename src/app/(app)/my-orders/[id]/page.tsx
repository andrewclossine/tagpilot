import Link from "next/link";
import { notFound } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireView } from "@/lib/auth";
import { getI18n } from "@/lib/i18n";
import { isUuid } from "@/lib/format";
import { myOrder } from "@/lib/supplier-orders";
import { PageHead, Pill } from "@/components/ui";

export const metadata = { title: "Purchase order" };

const PILL = { issued: "open", closed: "paid", cancelled: "void" } as const;

/** One purchase order a buyer issued to this supplier organisation: what was ordered, by whom, and its PDF. */
export default async function MyOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireView("bidding");
  const { t, money } = await getI18n();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const db = await getDb();
  const row = await myOrder(db, ctx.company.id, id);
  if (!row) notFound();
  const { o, buyer } = row;
  const lines = await db.select().from(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.orderId, id)).orderBy(asc(schema.purchaseOrderLines.lineNo));
  return (
    <div className="stack">
      <PageHead title={`${t("po_title")} ${o.number}`}>
        <Link className="btn" href="/my-orders">{t("back")}</Link>
        <a className="btn primary" href={`/api/pdf/po/${o.id}`} target="_blank" rel="noreferrer">{t("rpo_pdf")}</a>
        <Pill kind={PILL[o.status as keyof typeof PILL] ?? "open"}>{t(`po_st_${o.status as "issued"}`)}</Pill>
      </PageHead>
      <div className="kpis">
        <div className="panel kpi"><div className="label">{t("adv_buyer")}</div><div>{buyer.name}</div></div>
        <div className="panel kpi"><div className="label">{t("date")}</div><div className="v">{o.date}</div></div>
        <div className="panel kpi"><div className="label">{t("po_expected")}</div><div className="v">{o.expectedDate ?? ""}</div></div>
        <div className="panel kpi"><div className="label">{t("total")} ({buyer.currency})</div><div className="v">{money(o.total, 2)}</div></div>
      </div>
      {o.notes ? <div className="panel" style={{ whiteSpace: "pre-wrap" }}>{o.notes}</div> : null}
      <div className="panel">
        <div className="tbl-wrap"><table>
          <thead><tr><th>{t("description")}</th><th className="num">{t("qty")}</th><th className="num">{t("unit_price")}</th><th className="num">{t("amount")}</th></tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}><td>{l.description}</td><td className="num">{l.quantity}</td><td className="num">{money(l.unitPrice, 2)}</td><td className="num">{money(l.amount, 2)}</td></tr>
            ))}
            {o.vat ? <tr><td></td><td></td><td className="num">{t("vat")}</td><td className="num">{money(o.vat, 2)}</td></tr> : null}
            <tr><td></td><td></td><td className="num"><strong>{t("total")} {buyer.currency}</strong></td><td className="num"><strong>{money(o.total, 2)}</strong></td></tr>
          </tbody>
        </table></div>
      </div>
    </div>
  );
}
