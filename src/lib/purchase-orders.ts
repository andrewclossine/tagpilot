import "server-only";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db";
import { schema } from "@/db";
import { audit } from "./audit";
import { computeTotals, saveDocDraft } from "./documents";
import { round2 } from "./format";
import { UserError } from "./ledger";

export type PoLineInput = { description: string; quantity: number; unitPrice: number; vatApplies: boolean };
export type PoHeader = { partnerId: string; projectId: string; date: string; expectedDate: string | null; notes: string; requireReceipt: boolean };
export type PoStatus = "draft" | "issued" | "partly_billed" | "billed" | "closed" | "cancelled";

async function lockOrder(tx: Tx, companyId: string, id: string) {
  const [o] = await tx.select().from(schema.purchaseOrders).where(and(eq(schema.purchaseOrders.id, id), eq(schema.purchaseOrders.companyId, companyId))).for("update");
  if (!o) throw new UserError("err_not_found");
  return o;
}

async function nextNumber(tx: Tx, companyId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${companyId}:PO`}))`);
  const [row] = await tx.select({ n: sql<string>`coalesce(max(substring(${schema.purchaseOrders.number} from 4)::int), 0)` }).from(schema.purchaseOrders).where(eq(schema.purchaseOrders.companyId, companyId));
  return `PO-${String(Number(row?.n ?? 0) + 1).padStart(4, "0")}`;
}

/** Creates or changes a draft purchase order. It must say which project or cost center it is for, and who supplies it. */
export async function savePurchaseOrder(tx: Tx, companyId: string, userId: string, id: string | undefined, h: PoHeader, lines: PoLineInput[], vatRate: number) {
  if (!lines.length) throw new UserError("err_required");
  if (lines.some((l) => !l.description || !(l.quantity > 0) || !(l.unitPrice > 0))) throw new UserError("err_amount");
  const [partner] = await tx.select({ id: schema.partners.id }).from(schema.partners).where(and(eq(schema.partners.id, h.partnerId), eq(schema.partners.companyId, companyId)));
  if (!partner) throw new UserError("err_required");
  const [project] = await tx.select({ id: schema.projects.id }).from(schema.projects).where(and(eq(schema.projects.id, h.projectId), eq(schema.projects.companyId, companyId)));
  if (!project) throw new UserError("err_po_project");
  const totals = computeTotals(lines.map((l) => ({ ...l, accountId: "", projectId: h.projectId })), vatRate);
  const values = { ...h, subtotal: totals.subtotal, vat: totals.vat, total: totals.total };
  let orderId = id;
  if (orderId) {
    const o = await lockOrder(tx, companyId, orderId);
    if (signStage(o) !== "preparing") throw new UserError("err_po_state");
    await tx.update(schema.purchaseOrders).set(values).where(eq(schema.purchaseOrders.id, orderId));
    await tx.delete(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.orderId, orderId));
  } else {
    const number = await nextNumber(tx, companyId);
    const [row] = await tx.insert(schema.purchaseOrders).values({ ...values, companyId, number, createdBy: userId }).returning({ id: schema.purchaseOrders.id });
    orderId = row.id;
    await audit(tx, companyId, userId, "create", "purchase_order", number, { total: totals.total });
  }
  await tx.insert(schema.purchaseOrderLines).values(totals.lines.map((l, i) => ({
    orderId: orderId!, lineNo: i + 1, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, vatApplies: l.vatApplies, amount: l.amount,
  })));
  return orderId;
}

/**
 * Where a draft order stands in its three signatures: being prepared, waiting to be checked, waiting for approval.
 * Approval issues it.
 */
export function signStage(o: { status: string; submittedAt: Date | null; checkedAt: Date | null }): "preparing" | "to_check" | "to_approve" | "signed" {
  if (o.status !== "draft") return "signed";
  if (!o.submittedAt) return "preparing";
  return o.checkedAt ? "to_approve" : "to_check";
}

/** Whether the organisation has more than one person, so that one person may not sign two steps of the same order. */
async function severalPeople(tx: Tx, companyId: string) {
  const [row] = await tx.select({ n: sql<number>`count(*)` }).from(schema.memberships)
    .where(and(eq(schema.memberships.companyId, companyId), sql`${schema.memberships.partnerId} is null`));
  return Number(row?.n ?? 0) > 1;
}

/** The three signatures of an order, for its page and its PDF: who prepared, checked and approved it, and when. */
export async function poSignatures(db: Db | Tx, o: typeof schema.purchaseOrders.$inferSelect) {
  const ids = [o.createdBy, o.checkedBy, o.issuedBy].filter((x): x is string => !!x);
  const people = ids.length ? await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, ids)) : [];
  const name = (id: string | null) => people.find((p) => p.id === id)?.name ?? "";
  return [
    { step: "prepared" as const, name: o.submittedAt || o.status !== "draft" ? name(o.createdBy) : "", at: o.submittedAt ?? (o.status !== "draft" ? o.createdAt : null), note: "" },
    { step: "checked" as const, name: name(o.checkedBy), at: o.checkedAt, note: o.checkNote },
    { step: "approved" as const, name: o.status !== "draft" ? name(o.issuedBy) : "", at: o.status !== "draft" ? o.issuedAt : null, note: o.approveNote },
  ];
}

/** Prepared by: the order goes for checking and can no longer be changed unless it is sent back. */
export async function submitPurchaseOrder(tx: Tx, companyId: string, userId: string, id: string) {
  const o = await lockOrder(tx, companyId, id);
  if (signStage(o) !== "preparing") throw new UserError("err_po_state");
  await tx.update(schema.purchaseOrders).set({ submittedAt: new Date(), createdBy: o.createdBy ?? userId, returnNote: "" }).where(eq(schema.purchaseOrders.id, id));
  await audit(tx, companyId, userId, "submit", "purchase_order", o.number, { total: o.total });
}

/** Checked by: someone other than the person who prepared it, when the organisation has more than one person. */
export async function checkPurchaseOrder(tx: Tx, companyId: string, userId: string, id: string, note: string) {
  const o = await lockOrder(tx, companyId, id);
  if (signStage(o) !== "to_check") throw new UserError("err_po_state");
  if (o.createdBy === userId && await severalPeople(tx, companyId)) throw new UserError("err_po_sign_twice");
  await tx.update(schema.purchaseOrders).set({ checkedBy: userId, checkedAt: new Date(), checkNote: note.slice(0, 1000) }).where(eq(schema.purchaseOrders.id, id));
  await audit(tx, companyId, userId, "check", "purchase_order", o.number, { note });
}

/** Approved by: a third person (when there are several) approves, which issues the order to the supplier. */
export async function issuePurchaseOrder(tx: Tx, companyId: string, userId: string, id: string, note = "") {
  const o = await lockOrder(tx, companyId, id);
  if (signStage(o) !== "to_approve") throw new UserError(o.status === "draft" ? "err_po_not_checked" : "err_po_state");
  if (o.checkedBy === userId && await severalPeople(tx, companyId)) throw new UserError("err_po_sign_twice");
  await tx.update(schema.purchaseOrders).set({ status: "issued", issuedBy: userId, issuedAt: new Date(), approveNote: note.slice(0, 1000) }).where(eq(schema.purchaseOrders.id, id));
  await audit(tx, companyId, userId, "issue", "purchase_order", o.number, { total: o.total, note });
}

/** The checker or approver sends the order back to be corrected; its signatures start again. A reason is required. */
export async function returnPurchaseOrder(tx: Tx, companyId: string, userId: string, id: string, note: string) {
  const o = await lockOrder(tx, companyId, id);
  const stage = signStage(o);
  if (stage !== "to_check" && stage !== "to_approve") throw new UserError("err_po_state");
  if (!note) throw new UserError("err_reason_required");
  await tx.update(schema.purchaseOrders).set({ submittedAt: null, checkedBy: null, checkedAt: null, checkNote: "", returnNote: note.slice(0, 1000) }).where(eq(schema.purchaseOrders.id, id));
  await audit(tx, companyId, userId, "return", "purchase_order", o.number, { note });
}

export async function deletePurchaseOrder(tx: Tx, companyId: string, userId: string, id: string) {
  const o = await lockOrder(tx, companyId, id);
  if (o.status !== "draft") throw new UserError("err_po_state");
  await tx.delete(schema.purchaseOrders).where(eq(schema.purchaseOrders.id, id));
  await audit(tx, companyId, userId, "delete", "purchase_order", o.number, { amount: o.total });
}

/** Ends an order: cancelled when nothing was billed on it, closed with what was billed when part of it was. */
export async function closePurchaseOrder(tx: Tx, companyId: string, userId: string, id: string, note: string) {
  const o = await lockOrder(tx, companyId, id);
  if (o.status !== "issued") throw new UserError("err_po_state");
  const billed = (await orderProgress(tx, [id])).get(id)?.billed ?? 0;
  const status = billed > 0 ? "closed" : "cancelled";
  await tx.update(schema.purchaseOrders).set({ status, closeNote: note }).where(eq(schema.purchaseOrders.id, id));
  await audit(tx, companyId, userId, status === "closed" ? "close" : "cancel", "purchase_order", o.number, { note, amount: o.total });
}

/** How much of each line, and of each order, has been billed. A voided bill no longer counts. */
export async function orderProgress(db: Db | Tx, orderIds: string[]) {
  const out = new Map<string, { billed: number; byLine: Map<string, number> }>();
  if (!orderIds.length) return out;
  const rows = await db.select({ orderId: schema.purchaseOrderLines.orderId, lineId: schema.purchaseOrderBillings.lineId, quantity: schema.purchaseOrderBillings.quantity, amount: schema.purchaseOrderBillings.amount })
    .from(schema.purchaseOrderBillings)
    .innerJoin(schema.purchaseOrderLines, eq(schema.purchaseOrderLines.id, schema.purchaseOrderBillings.lineId))
    .innerJoin(schema.bills, eq(schema.bills.id, schema.purchaseOrderBillings.billId))
    .where(and(inArray(schema.purchaseOrderLines.orderId, orderIds), ne(schema.bills.status, "void")));
  for (const r of rows) {
    const p = out.get(r.orderId) ?? { billed: 0, byLine: new Map<string, number>() };
    p.billed = round2(p.billed + r.amount);
    p.byLine.set(r.lineId, (p.byLine.get(r.lineId) ?? 0) + r.quantity);
    out.set(r.orderId, p);
  }
  return out;
}

/** How much of each order line was received and accepted, on notes that were not voided. */
export async function receivedByLine(db: Db | Tx, orderIds: string[]) {
  const out = new Map<string, { received: number; accepted: number }>();
  if (!orderIds.length) return out;
  const rows = await db.select({ lineId: schema.orderReceiptLines.lineId, received: schema.orderReceiptLines.received, accepted: schema.orderReceiptLines.accepted })
    .from(schema.orderReceiptLines).innerJoin(schema.orderReceipts, eq(schema.orderReceipts.id, schema.orderReceiptLines.receiptId))
    .where(and(inArray(schema.orderReceipts.orderId, orderIds), eq(schema.orderReceipts.status, "received")));
  for (const r of rows) {
    const p = out.get(r.lineId) ?? { received: 0, accepted: 0 };
    out.set(r.lineId, { received: round2(p.received + r.received), accepted: round2(p.accepted + r.accepted) });
  }
  return out;
}

export function statusOf(o: { status: string; subtotal: number }, billed: number): PoStatus {
  if (o.status !== "issued") return o.status as PoStatus;
  if (billed <= 0) return "issued";
  return billed >= o.subtotal - 0.005 ? "billed" : "partly_billed";
}

/** Turns what the supplier billed into a draft bill, carrying the project or cost center. It cannot go beyond what was ordered. */
export async function billFromOrder(tx: Tx, companyId: string, userId: string, id: string, input: {
  supplierRef: string; date: string; dueDate: string; vatRate: number;
  lines: { lineId: string; quantity: number; unitPrice: number; accountId: string }[];
}) {
  const o = await lockOrder(tx, companyId, id);
  if (o.status !== "issued") throw new UserError("err_po_state");
  const lines = await tx.select().from(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.orderId, id)).orderBy(asc(schema.purchaseOrderLines.lineNo));
  const done = (await orderProgress(tx, [id])).get(id)?.byLine ?? new Map<string, number>();
  const accepted = o.requireReceipt ? await receivedByLine(tx, [id]) : null;
  const wanted = input.lines.filter((l) => l.quantity > 0);
  if (!wanted.length) throw new UserError("err_required");
  const accounts = await tx.select({ id: schema.accounts.id, type: schema.accounts.type, subtype: schema.accounts.subtype }).from(schema.accounts)
    .where(and(eq(schema.accounts.companyId, companyId), inArray(schema.accounts.id, wanted.map((l) => l.accountId).filter(Boolean))));
  const docLines = wanted.map((w) => {
    const line = lines.find((l) => l.id === w.lineId);
    if (!line) throw new UserError("err_not_found");
    if (w.quantity > round2(line.quantity - (done.get(line.id) ?? 0)) + 0.0005) throw new UserError("err_po_over");
    if (!(w.unitPrice > 0)) throw new UserError("err_amount");
    if (accepted) {
      if (w.quantity > round2((accepted.get(line.id)?.accepted ?? 0) - (done.get(line.id) ?? 0)) + 0.0005) throw new UserError("err_match_qty");
      if (w.unitPrice > line.unitPrice + 0.005) throw new UserError("err_match_price");
    }
    const a = accounts.find((x) => x.id === w.accountId);
    if (!a || (a.type !== "expense" && a.type !== "asset") || ["bank", "cash", "momo", "ar", "ap"].includes(a.subtype ?? "")) throw new UserError("err_account");
    return { line, description: line.description, quantity: w.quantity, unitPrice: w.unitPrice, vatApplies: line.vatApplies && input.vatRate > 0, accountId: w.accountId, projectId: o.projectId };
  });
  const billId = await saveDocDraft(tx, "bill", companyId, userId, undefined, {
    partnerId: o.partnerId, date: input.date, dueDate: input.dueDate, notes: o.number, projectId: o.projectId, supplierRef: input.supplierRef,
  }, docLines.map(({ line: _line, ...l }) => l), input.vatRate);
  await tx.update(schema.bills).set({ purchaseOrderId: id }).where(eq(schema.bills.id, billId));
  await tx.insert(schema.purchaseOrderBillings).values(docLines.map((l) => ({ billId, lineId: l.line.id, quantity: l.quantity, amount: round2(l.quantity * l.unitPrice) })));
  await audit(tx, companyId, userId, "bill_from_order", "purchase_order", o.number, { billId });
  return billId;
}
