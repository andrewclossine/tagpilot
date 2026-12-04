import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { getCtx } from "@/lib/auth";
import { isUuid, localDateTime, money as fmtMoney, timeZoneOf } from "@/lib/format";
import { poSignatures } from "@/lib/purchase-orders";
import { getI18n } from "@/lib/i18n";
import { letterPdf } from "@/lib/pdf";
import { printedCompany } from "@/lib/pdf-data";
import { myOrder } from "@/lib/supplier-orders";

/**
 * The purchase order to send to the supplier. Procurement and Accounting of the buyer can both print it, and the
 * supplier organisation it was issued to can open it from its own "Purchase orders received" page and My Files > Sales.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getCtx();
  const { id } = await params;
  if (!isUuid(id)) return new Response("Not found", { status: 404 });
  const { t, lang } = await getI18n();
  const db = await getDb();
  // A received order is also a sales document, so it is kept in My Files > Sales.
  const row = await ownOrder(db, ctx, id) ?? (ctx.can("bidding") || ctx.can("sales") ? await myOrder(db, ctx.company.id, id) : undefined);
  if (!row) return new Response("Not found", { status: 404 });
  const { o, vendor, buyer } = row;
  const [project] = await db.select().from(schema.projects).where(eq(schema.projects.id, o.projectId));
  const lines = await db.select().from(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.orderId, id)).orderBy(asc(schema.purchaseOrderLines.lineNo));
  const tz = timeZoneOf(buyer.country);
  const signatures = (await poSignatures(db, o)).map((s) => ({ label: t(`po_sig_${s.step}`), name: s.name, at: s.at ? localDateTime(s.at, tz) : "", note: s.note }));
  const amount = (n: number) => fmtMoney(n, lang, 2).replace(/[  ]/g, " ");
  const pdf = await letterPdf({
    company: await printedCompany({ company: buyer }), title: t("po_title"), footer: t("pdf_footer"), subject: `${t("supplier")}: ${vendor.name}`,
    addressee: [vendor.address, vendor.tin ? `${t("tin")}: ${vendor.tin}` : ""].filter(Boolean).join("\n") || undefined,
    lines: [[t("number"), o.number], ...(project ? [[t("po_project_short"), project.code] as [string, string]] : []), [t("date"), o.date], ...(o.expectedDate ? [[t("po_expected"), o.expectedDate] as [string, string]] : [])],
    body: [project ? `${t("po_project")}: ${project.code} - ${project.name}` : "", o.notes].filter(Boolean).join("\n\n"),
    columns: [{ label: t("description"), width: 225 }, { label: t("qty"), width: 60, align: "right" }, { label: t("unit_price"), width: 105, align: "right" }, { label: t("amount"), width: 105, align: "right" }],
    rows: [
      ...lines.map((l) => [l.description, String(l.quantity), amount(l.unitPrice), amount(l.amount)]),
      ...(o.vat ? [["", "", t("vat"), amount(o.vat)]] : []),
      ["", "", `${t("total")} ${buyer.currency}`, amount(o.total)],
    ],
    signatures, signLabel: t("po_sign_here"),
  });
  return new Response(new Uint8Array(pdf), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${o.number}.pdf"`, "Cache-Control": "private, no-store" },
  });
}

/** An order of the organisation signed in, as before: Procurement sees every one, Accounting the issued and closed ones. */
async function ownOrder(db: Awaited<ReturnType<typeof getDb>>, ctx: Awaited<ReturnType<typeof getCtx>>, id: string) {
  const full = ctx.can("procurement");
  if (!full && !ctx.can("purchases")) return undefined;
  const [row] = await db.select({ o: schema.purchaseOrders, vendor: schema.partners }).from(schema.purchaseOrders)
    .innerJoin(schema.partners, eq(schema.partners.id, schema.purchaseOrders.partnerId))
    .where(and(eq(schema.purchaseOrders.id, id), eq(schema.purchaseOrders.companyId, ctx.company.id), ...(full ? [] : [inArray(schema.purchaseOrders.status, ["issued", "closed"] as ("issued" | "closed")[])])));
  return row ? { ...row, buyer: ctx.company } : undefined;
}
