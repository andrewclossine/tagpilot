import Link from "next/link";
import { getDb } from "@/db";
import { requireView } from "@/lib/auth";
import { getI18n } from "@/lib/i18n";
import { myOrders } from "@/lib/supplier-orders";
import { Empty, PageHead, Pill } from "@/components/ui";

export const metadata = { title: "Purchase orders received" };

const PILL = { issued: "open", closed: "paid", cancelled: "void" } as const;

/** The purchase orders buyers on TAGPILOT have issued to this supplier organisation. */
export default async function MyOrdersPage() {
  const ctx = await requireView("bidding");
  const { t, money } = await getI18n();
  const db = await getDb();
  const rows = await myOrders(db, ctx.company.id);
  return (
    <div className="stack">
      <PageHead title={t("nav_my_orders")} />
      <p className="muted" style={{ margin: 0, maxWidth: "70ch" }}>{t("rpo_sub")}</p>
      <div className="panel">
        {rows.length ? (
          <div className="tbl-wrap"><table>
            <thead><tr><th>{t("number")}</th><th>{t("date")}</th><th>{t("adv_buyer")}</th><th>{t("po_expected")}</th><th className="num">{t("total")}</th><th>{t("status")}</th><th></th></tr></thead>
            <tbody>{rows.map(({ o, buyer, currency }) => (
              <tr key={o.id}>
                <td><Link className="rowlink" href={`/my-orders/${o.id}`}><code className="k">{o.number}</code></Link></td>
                <td style={{ whiteSpace: "nowrap" }}>{o.date}</td>
                <td>{buyer}</td>
                <td style={{ whiteSpace: "nowrap" }}>{o.expectedDate ?? ""}</td>
                <td className="num">{money(o.total, 2)} {currency}</td>
                <td><Pill kind={PILL[o.status as keyof typeof PILL] ?? "open"}>{t(`po_st_${o.status as "issued"}`)}</Pill></td>
                <td><a href={`/api/pdf/po/${o.id}`} target="_blank" rel="noreferrer">{t("rpo_pdf")}</a></td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <Empty>{t("rpo_none")}</Empty>}
      </div>
    </div>
  );
}
