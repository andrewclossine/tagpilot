import "server-only";
import { and, asc, eq, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db";
import { schema } from "@/db";
import type { Ctx } from "./auth";
import { audit } from "./audit";
import { saveDocDraft } from "./documents";
import { addDays, round2, today } from "./format";
import { ensureInventoryAccounts, loadItem, linkMoves, moveStock, reverseDocumentStock } from "./inventory";
import { accountIdByCode, reverseEntry, saveEntry, UserError } from "./ledger";
import { nextNumber } from "./numbering";
import { billFromOrder } from "./purchase-orders";
import { ensureStarterAccounts } from "./setup";

/**
 * Organisations that trade with each other on TAGPILOT. Each keeps its own books; a partner record (customer or
 * supplier) points to the other organisation with `linked_company_id`. Then:
 *  - the customer sees the seller's invoices and proformas, and records an invoice as its own bill in one step;
 *  - the seller delivers against the customer's purchase order: the goods leave its inventory into goods in transit,
 *    and move to cost of sales when the customer's goods received note accepts them;
 *  - the seller's invoice for that delivery books only the receivable and the revenue.
 */
export const TRANSIT_ACCOUNT = "1350";
const EPS = 0.0005;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

// ---------- linking a partner to its organisation ----------

/** Links a customer or supplier to the one organisation on TAGPILOT with the same TIN. */
export async function linkPartnerByTin(db: Db | Tx, ctx: Ctx, partnerId: string) {
  const [p] = await db.select().from(schema.partners).where(and(eq(schema.partners.id, partnerId), eq(schema.partners.companyId, ctx.company.id)));
  if (!p) throw new UserError("err_not_found");
  const tin = p.tin.replace(/\s+/g, "").toUpperCase();
  if (!tin) throw new UserError("err_link_no_tin");
  const matches = await db.select({ id: schema.companies.id, name: schema.companies.name }).from(schema.companies)
    .where(and(sql`upper(replace(${schema.companies.tin}, ' ', '')) = ${tin}`, ne(schema.companies.id, ctx.company.id))).limit(2);
  if (!matches.length) throw new UserError("err_link_none");
  if (matches.length > 1) throw new UserError("err_link_many");
  const [taken] = await db.select({ id: schema.partners.id }).from(schema.partners)
    .where(and(eq(schema.partners.companyId, ctx.company.id), eq(schema.partners.linkedCompanyId, matches[0].id), ne(schema.partners.id, partnerId)));
  if (taken) throw new UserError("err_link_taken");
  await db.update(schema.partners).set({ linkedCompanyId: matches[0].id }).where(and(eq(schema.partners.id, partnerId), isNull(schema.partners.linkedCompanyId)));
  await audit(db, ctx.company.id, ctx.user.id, "link", "partner", p.name, { company: matches[0].name });
  return matches[0];
}

export async function unlinkPartner(db: Db | Tx, ctx: Ctx, partnerId: string) {
  const [p] = await db.select().from(schema.partners).where(and(eq(schema.partners.id, partnerId), eq(schema.partners.companyId, ctx.company.id)));
  if (!p) throw new UserError("err_not_found");
  await db.update(schema.partners).set({ linkedCompanyId: null }).where(eq(schema.partners.id, partnerId));
  await audit(db, ctx.company.id, ctx.user.id, "unlink", "partner", p.name);
}

/**
 * The partner in `companyId`'s books that stands for `other`, created when there is none. An existing one becomes
 * "both" when it is needed in the other role (a supplier that also buys, or a customer that also supplies).
 */
async function partnerFor(tx: Tx, companyId: string, other: typeof schema.companies.$inferSelect, role: "customer" | "supplier") {
  const [p] = await tx.select().from(schema.partners).where(and(eq(schema.partners.companyId, companyId), eq(schema.partners.linkedCompanyId, other.id))).limit(1);
  if (p) {
    if (p.kind !== role && p.kind !== "both") await tx.update(schema.partners).set({ kind: "both" }).where(eq(schema.partners.id, p.id));
    return p.id;
  }
  const [row] = await tx.insert(schema.partners).values({ companyId, name: other.name, kind: role, tin: other.tin ?? "", linkedCompanyId: other.id })
    .returning({ id: schema.partners.id });
  return row.id;
}

// ---------- the customer: invoices and proformas from its suppliers ----------

/** Posted invoices and sent proformas that suppliers on TAGPILOT addressed to this organisation. */
export async function incomingDocuments(db: Db, companyId: string) {
  const p = schema.partners, inv = schema.invoices, pf = schema.proformas, seller = schema.companies;
  const [invoices, proformas, recorded] = await Promise.all([
    db.select({ d: inv, seller: seller.name, currency: seller.currency }).from(inv)
      .innerJoin(p, eq(p.id, inv.partnerId)).innerJoin(seller, eq(seller.id, inv.companyId))
      .where(and(eq(p.linkedCompanyId, companyId), notInArray(inv.status, ["draft", "void"]), eq(inv.docType, "invoice")))
      .orderBy(sql`${inv.date} desc`).limit(300),
    db.select({ d: pf, seller: seller.name, currency: seller.currency }).from(pf)
      .innerJoin(p, eq(p.id, pf.partnerId)).innerJoin(seller, eq(seller.id, pf.companyId))
      .where(and(eq(p.linkedCompanyId, companyId), inArray(pf.status, ["sent", "converted"])))
      .orderBy(sql`${pf.date} desc`).limit(300),
    db.select({ from: schema.bills.fromInvoiceId, id: schema.bills.id, number: schema.bills.number }).from(schema.bills)
      .where(and(eq(schema.bills.companyId, companyId), sql`${schema.bills.fromInvoiceId} is not null`)),
  ]);
  const billOf = new Map(recorded.map((r) => [r.from!, r]));
  return { invoices: invoices.map((x) => ({ ...x, bill: billOf.get(x.d.id) ?? null })), proformas };
}

/** One invoice or proforma addressed to this organisation, with its seller, or undefined when it is not theirs. */
export async function incomingDocument(db: Db | Tx, companyId: string, kind: "invoice" | "proforma", id: string) {
  const doc = kind === "invoice" ? schema.invoices : schema.proformas;
  const [row] = await db.select({ d: doc, seller: schema.companies }).from(doc)
    .innerJoin(schema.partners, eq(schema.partners.id, doc.partnerId)).innerJoin(schema.companies, eq(schema.companies.id, doc.companyId))
    .where(and(eq(doc.id, id), eq(schema.partners.linkedCompanyId, companyId)));
  if (!row) return undefined;
  const ok = kind === "invoice" ? !["draft", "void"].includes(row.d.status) : ["sent", "converted"].includes(row.d.status);
  return ok ? row : undefined;
}

/**
 * Records a supplier's invoice as a draft bill in the customer's books, owed to that supplier. An invoice for goods
 * delivered against the customer's own purchase order is billed through that order, so the order shows it as billed
 * and the three-way match applies; any other invoice becomes a bill on the expense account chosen.
 */
export async function recordInvoiceAsBill(tx: Tx, ctx: Ctx, invoiceId: string, accountId: string) {
  const row = await incomingDocument(tx, ctx.company.id, "invoice", invoiceId);
  if (!row) throw new UserError("err_not_found");
  const inv = row.d as typeof schema.invoices.$inferSelect;
  const [already] = await tx.select({ id: schema.bills.id }).from(schema.bills).where(and(eq(schema.bills.companyId, ctx.company.id), eq(schema.bills.fromInvoiceId, invoiceId)));
  if (already) throw new UserError("err_invoice_recorded");
  const lines = await tx.select().from(schema.invoiceLines).where(eq(schema.invoiceLines.invoiceId, invoiceId)).orderBy(asc(schema.invoiceLines.lineNo));
  const vatRate = ctx.company.vatRegistered ? ctx.company.vatRate : 0;
  const [account] = accountId ? await tx.select().from(schema.accounts).where(and(eq(schema.accounts.id, accountId), eq(schema.accounts.companyId, ctx.company.id))) : [];

  let billId: string | null = null;
  const [delivery] = inv.deliveryId ? await tx.select().from(schema.salesDeliveries).where(eq(schema.salesDeliveries.id, inv.deliveryId)) : [];
  const [order] = delivery?.purchaseOrderId ? await tx.select().from(schema.purchaseOrders)
    .where(and(eq(schema.purchaseOrders.id, delivery.purchaseOrderId), eq(schema.purchaseOrders.companyId, ctx.company.id))) : [];
  if (order && order.status === "issued") {
    const dl = await tx.select().from(schema.salesDeliveryLines).where(eq(schema.salesDeliveryLines.deliveryId, delivery.id)).orderBy(asc(schema.salesDeliveryLines.id));
    // The invoice was made from the delivery line for line, so each of its lines goes back to the order line it
    // delivered. An invoice whose lines were changed afterwards no longer matches and is recorded as a plain bill.
    const byLine = new Map<string, { quantity: number; amount: number }>();
    if (dl.length === lines.length && dl.every((d, i) => d.orderLineId && d.description === lines[i].description)) {
      dl.forEach((d, i) => {
        const s = byLine.get(d.orderLineId!) ?? { quantity: 0, amount: 0 };
        byLine.set(d.orderLineId!, { quantity: r3(s.quantity + lines[i].quantity), amount: round2(s.amount + lines[i].amount) });
      });
    }
    if (byLine.size) {
      const target = account?.id ?? (await accountIdByCode(tx, ctx.company.id, "6900"));
      billId = await billFromOrder(tx, ctx.company.id, ctx.user.id, order.id, {
        supplierRef: inv.number, date: inv.date, dueDate: inv.dueDate, vatRate,
        lines: [...byLine.entries()].map(([lineId, s]) => ({ lineId, quantity: s.quantity, unitPrice: s.quantity ? round2(s.amount / s.quantity) : 0, accountId: target })),
      });
    }
  }
  if (!billId) {
    if (!account || (account.type !== "expense" && account.type !== "asset") || ["bank", "cash", "momo", "ar", "ap"].includes(account.subtype ?? "")) throw new UserError("err_account");
    const supplier = await partnerFor(tx, ctx.company.id, row.seller, "supplier");
    billId = await saveDocDraft(tx, "bill", ctx.company.id, ctx.user.id, undefined, {
      partnerId: supplier, date: inv.date, dueDate: inv.dueDate, notes: inv.notes, projectId: null, supplierRef: inv.number,
    }, lines.map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, vatApplies: l.vatApplies && vatRate > 0, accountId: account.id, projectId: null, itemId: null })), vatRate);
  }
  await tx.update(schema.bills).set({ fromInvoiceId: invoiceId }).where(eq(schema.bills.id, billId));
  await audit(tx, ctx.company.id, ctx.user.id, "record_invoice", "bill", billId, { invoice: inv.number, supplier: row.seller.name });
  return billId;
}

// ---------- the seller: delivering against the customer's purchase order ----------

/** What the seller already sent of each line of the customer's order, on deliveries that were not voided. */
export async function deliveredByLine(db: Db | Tx, orderId: string) {
  const rows = await db.select({ lineId: schema.salesDeliveryLines.orderLineId, quantity: schema.salesDeliveryLines.quantity })
    .from(schema.salesDeliveryLines).innerJoin(schema.salesDeliveries, eq(schema.salesDeliveries.id, schema.salesDeliveryLines.deliveryId))
    .where(and(eq(schema.salesDeliveries.purchaseOrderId, orderId), ne(schema.salesDeliveries.status, "void")));
  const out = new Map<string, number>();
  for (const r of rows) if (r.lineId) out.set(r.lineId, r3((out.get(r.lineId) ?? 0) + r.quantity));
  return out;
}

/**
 * Sends goods against a purchase order the customer issued to this organisation. Each line takes a stock item out at
 * its average cost (IAS 2) into goods in transit: they are no longer in the store, and not yet the customer's.
 */
export async function deliverOrder(tx: Tx, ctx: Ctx, orderId: string, input: { date: string; notes: string; lines: { orderLineId: string; itemId: string; quantity: number }[] }) {
  const { myOrder } = await import("./supplier-orders");
  const row = await myOrder(tx as unknown as Db, ctx.company.id, orderId);
  if (!row) throw new UserError("err_not_found");
  if (row.o.status !== "issued") throw new UserError("err_po_state");
  const orderLines = await tx.select().from(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.orderId, orderId));
  const sent = await deliveredByLine(tx, orderId);
  const wanted = input.lines.filter((l) => l.quantity > 0);
  if (!wanted.length) throw new UserError("err_grn_nothing");
  await ensureInventoryAccounts(tx, ctx.company.id);
  await ensureStarterAccounts(tx, ctx.company.id, [TRANSIT_ACCOUNT]);
  const transit = await accountIdByCode(tx, ctx.company.id, TRANSIT_ACCOUNT);
  const customer = await partnerFor(tx, ctx.company.id, row.buyer, "customer");
  const number = await nextNumber(tx, schema.salesDeliveries, { number: schema.salesDeliveries.number, companyId: schema.salesDeliveries.companyId }, ctx.company.id, "DN");
  const [d] = await tx.insert(schema.salesDeliveries).values({ companyId: ctx.company.id, number, partnerId: customer, purchaseOrderId: orderId, date: input.date, notes: input.notes.slice(0, 1000), createdBy: ctx.user.id })
    .returning({ id: schema.salesDeliveries.id });
  const moveIds: (string | null)[] = [];
  const entry: { accountId: string; debit: number; credit: number; description: string; partnerId?: string }[] = [];
  let total = 0;
  for (const w of wanted) {
    const line = orderLines.find((l) => l.id === w.orderLineId);
    if (!line) throw new UserError("err_not_found");
    if (w.quantity > r3(line.quantity - (sent.get(line.id) ?? 0)) + EPS) throw new UserError("err_dn_over");
    const it = await loadItem(tx, ctx.company.id, w.itemId);
    if (it.kind !== "stock") throw new UserError("err_dn_stock_item");
    const m = await moveStock(tx, ctx.company.id, { itemId: it.id, date: input.date, kind: "sale", quantity: -w.quantity, sourceType: "delivery", sourceId: d.id, notes: number });
    moveIds.push(m.moveId);
    const value = round2(-m.value);
    total = round2(total + value);
    await tx.insert(schema.salesDeliveryLines).values({ deliveryId: d.id, orderLineId: line.id, itemId: it.id, description: line.description, quantity: w.quantity, unitCost: m.unitCost, value });
    if (value) entry.push(
      { accountId: transit, debit: value, credit: 0, description: `${it.sku} x ${w.quantity}`, partnerId: customer },
      { accountId: await accountIdByCode(tx, ctx.company.id, it.inventoryAccount), debit: 0, credit: value, description: `${it.sku} x ${w.quantity}` },
    );
  }
  let entryId: string | null = null;
  if (entry.length) {
    entryId = await saveEntry(tx, ctx.company.id, ctx.user.id, {
      date: input.date, reference: number, memo: `${number} - ${row.buyer.name} (${row.o.number})`, partnerId: customer,
      source: "delivery", sourceId: d.id, lines: entry,
    }, true);
    await linkMoves(tx, moveIds, entryId);
  }
  await tx.update(schema.salesDeliveries).set({ value: total, entryId }).where(eq(schema.salesDeliveries.id, d.id));
  await audit(tx, ctx.company.id, ctx.user.id, "deliver", "purchase_order", row.o.number, { delivery: number, value: total });
  return d.id;
}

/** Takes back a delivery sent by mistake: the stock returns at the cost it left at. Not once the customer received any of it, or it was invoiced. */
export async function voidDelivery(tx: Tx, ctx: Ctx, id: string, memoPrefix: string) {
  const [d] = await tx.select().from(schema.salesDeliveries).where(and(eq(schema.salesDeliveries.id, id), eq(schema.salesDeliveries.companyId, ctx.company.id))).for("update");
  if (!d || d.status === "void") throw new UserError("err_not_found");
  if (d.invoiceId) throw new UserError("err_dn_invoiced");
  const lines = await tx.select().from(schema.salesDeliveryLines).where(eq(schema.salesDeliveryLines.deliveryId, id));
  if (lines.some((l) => l.received > EPS)) throw new UserError("err_dn_received");
  const date = today();
  await reverseDocumentStock(tx, ctx.company.id, "delivery", id, date < d.date ? d.date : date);
  if (d.entryId) await reverseEntry(tx, ctx.company.id, ctx.user.id, d.entryId, date < d.date ? d.date : date, memoPrefix);
  await tx.update(schema.salesDeliveries).set({ status: "void" }).where(eq(schema.salesDeliveries.id, id));
  await audit(tx, ctx.company.id, ctx.user.id, "void", "delivery", d.number);
}

/**
 * The customer's goods received note accepted goods on its order: in the seller's books, that cost leaves goods in
 * transit for cost of sales, oldest delivery first. Rejected goods stay in transit until the seller takes them back.
 */
export async function clearTransitOnReceipt(tx: Tx, receiptId: string) {
  const [r] = await tx.select().from(schema.orderReceipts).where(eq(schema.orderReceipts.id, receiptId));
  if (!r) return;
  const got = await tx.select().from(schema.orderReceiptLines).where(eq(schema.orderReceiptLines.receiptId, receiptId));
  for (const g of got) {
    let left = g.accepted;
    if (left <= EPS) continue;
    const open = await tx.select({ l: schema.salesDeliveryLines, d: schema.salesDeliveries }).from(schema.salesDeliveryLines)
      .innerJoin(schema.salesDeliveries, eq(schema.salesDeliveries.id, schema.salesDeliveryLines.deliveryId))
      .where(and(eq(schema.salesDeliveryLines.orderLineId, g.lineId), eq(schema.salesDeliveries.status, "in_transit")))
      .orderBy(asc(schema.salesDeliveries.createdAt)).for("update");
    for (const { l, d } of open) {
      const room = r3(l.quantity - l.received);
      if (room <= EPS || left <= EPS) continue;
      const q = Math.min(room, left);
      left = r3(left - q);
      const value = round2(q * l.unitCost);
      let entryId: string | null = null;
      if (value) {
        const it = await loadItem(tx, d.companyId, l.itemId);
        entryId = await saveEntry(tx, d.companyId, d.createdBy ?? r.receivedBy!, {
          date: await sellerDate(tx, d.companyId, r.date < d.date ? d.date : r.date), reference: d.number, memo: `${d.number} - ${r.number}`, partnerId: d.partnerId,
          source: "delivery", sourceId: d.id,
          lines: [
            { accountId: await accountIdByCode(tx, d.companyId, it.cogsAccount), debit: value, credit: 0, description: `${it.sku} x ${q}` },
            { accountId: await accountIdByCode(tx, d.companyId, TRANSIT_ACCOUNT), debit: 0, credit: value, description: `${it.sku} x ${q}`, partnerId: d.partnerId },
          ],
        }, true);
      }
      await tx.insert(schema.transitClearings).values({ deliveryLineId: l.id, orderReceiptId: receiptId, quantity: q, value, entryId });
      await tx.update(schema.salesDeliveryLines).set({ received: r3(l.received + q) }).where(eq(schema.salesDeliveryLines.id, l.id));
      await settleDelivery(tx, d.id);
    }
  }
}

/** The customer voided its goods received note: the cost goes back from cost of sales into goods in transit. */
export async function undoTransitOnReceipt(tx: Tx, receiptId: string, memoPrefix: string) {
  const done = await tx.select({ c: schema.transitClearings, l: schema.salesDeliveryLines, d: schema.salesDeliveries }).from(schema.transitClearings)
    .innerJoin(schema.salesDeliveryLines, eq(schema.salesDeliveryLines.id, schema.transitClearings.deliveryLineId))
    .innerJoin(schema.salesDeliveries, eq(schema.salesDeliveries.id, schema.salesDeliveryLines.deliveryId))
    .where(and(eq(schema.transitClearings.orderReceiptId, receiptId), eq(schema.transitClearings.status, "done")));
  for (const { c, l, d } of done) {
    if (c.entryId) await reverseEntry(tx, d.companyId, d.createdBy!, c.entryId, await sellerDate(tx, d.companyId, today() < d.date ? d.date : today()), memoPrefix);
    await tx.update(schema.transitClearings).set({ status: "void" }).where(eq(schema.transitClearings.id, c.id));
    await tx.update(schema.salesDeliveryLines).set({ received: Math.max(0, r3(l.received - c.quantity)) }).where(eq(schema.salesDeliveryLines.id, l.id));
    await settleDelivery(tx, d.id);
  }
}

/**
 * The date an entry in the seller's books takes when the customer's action causes it: the customer's date, but never
 * in a period the seller has already closed, which would refuse it and stop the customer's own work.
 */
async function sellerDate(tx: Tx, companyId: string, date: string) {
  const [c] = await tx.select({ settings: schema.companies.settings }).from(schema.companies).where(eq(schema.companies.id, companyId));
  const closed = c?.settings.closedThrough;
  return closed && date <= closed ? addDays(closed, 1) : date;
}

async function settleDelivery(tx: Tx, deliveryId: string) {
  const lines = await tx.select().from(schema.salesDeliveryLines).where(eq(schema.salesDeliveryLines.deliveryId, deliveryId));
  const all = lines.every((x) => x.received >= x.quantity - EPS);
  await tx.update(schema.salesDeliveries).set({ status: all ? "received" : "in_transit" }).where(and(eq(schema.salesDeliveries.id, deliveryId), ne(schema.salesDeliveries.status, "void")));
}

/**
 * A draft invoice for a delivery, at the prices of the customer's order. Its lines carry no stock item: the stock
 * already left with the delivery and its cost goes to cost of sales on receipt, so the invoice books only the
 * receivable and the revenue.
 */
export async function invoiceDelivery(tx: Tx, ctx: Ctx, deliveryId: string) {
  const [d] = await tx.select().from(schema.salesDeliveries).where(and(eq(schema.salesDeliveries.id, deliveryId), eq(schema.salesDeliveries.companyId, ctx.company.id))).for("update");
  if (!d || d.status === "void") throw new UserError("err_not_found");
  if (d.invoiceId) {
    const [inv] = await tx.select({ id: schema.invoices.id, status: schema.invoices.status }).from(schema.invoices).where(eq(schema.invoices.id, d.invoiceId));
    if (inv && inv.status !== "void") return inv.id;
  }
  const lines = await tx.select().from(schema.salesDeliveryLines).where(eq(schema.salesDeliveryLines.deliveryId, deliveryId)).orderBy(asc(schema.salesDeliveryLines.id));
  const orderLines = d.purchaseOrderId ? await tx.select().from(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.orderId, d.purchaseOrderId)) : [];
  const vatRate = ctx.company.vatRegistered ? ctx.company.vatRate : 0;
  const docLines = [];
  for (const l of lines) {
    const it = await loadItem(tx, ctx.company.id, l.itemId);
    const ol = orderLines.find((o) => o.id === l.orderLineId);
    docLines.push({
      description: l.description, quantity: l.quantity, unitPrice: ol?.unitPrice ?? it.salePrice, vatApplies: (ol?.vatApplies ?? true) && vatRate > 0,
      accountId: await accountIdByCode(tx, ctx.company.id, it.incomeAccount), projectId: null, itemId: null,
    });
  }
  const [order] = d.purchaseOrderId ? await tx.select({ number: schema.purchaseOrders.number }).from(schema.purchaseOrders).where(eq(schema.purchaseOrders.id, d.purchaseOrderId)) : [];
  const date = today();
  const invoiceId = await saveDocDraft(tx, "invoice", ctx.company.id, ctx.user.id, undefined, {
    partnerId: d.partnerId, date, dueDate: addDays(date, 30), notes: [order ? `PO ${order.number}` : "", d.number].filter(Boolean).join(" · "), projectId: null,
  }, docLines, vatRate);
  await tx.update(schema.invoices).set({ deliveryId }).where(eq(schema.invoices.id, invoiceId));
  await tx.update(schema.salesDeliveries).set({ invoiceId }).where(eq(schema.salesDeliveries.id, deliveryId));
  await audit(tx, ctx.company.id, ctx.user.id, "invoice_delivery", "delivery", d.number, { invoiceId });
  return invoiceId;
}

/** The seller's deliveries against one of its customer's orders, newest first, with their lines. */
export async function deliveriesOf(db: Db, companyId: string, orderId: string) {
  const ds = await db.select().from(schema.salesDeliveries)
    .where(and(eq(schema.salesDeliveries.companyId, companyId), eq(schema.salesDeliveries.purchaseOrderId, orderId))).orderBy(sql`${schema.salesDeliveries.createdAt} desc`);
  const lines = ds.length ? await db.select().from(schema.salesDeliveryLines).where(inArray(schema.salesDeliveryLines.deliveryId, ds.map((d) => d.id))) : [];
  return ds.map((d) => ({ d, lines: lines.filter((l) => l.deliveryId === d.id) }));
}
