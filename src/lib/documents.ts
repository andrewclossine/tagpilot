import "server-only";
import { and, count, eq, ne } from "drizzle-orm";
import type { Tx } from "@/db";
import { schema } from "@/db";
import { round2 } from "./format";
import { accountIdByCode, reverseEntry, saveEntry, UserError, type LineInput } from "./ledger";
import { audit } from "./audit";
import { nextNumber as nextPrefixed } from "./numbering";
import { linkMoves, loadItem, moveStock, reverseDocumentStock } from "./inventory";

/** Invoices (sales) and bills (purchases) share one engine; `kind` picks the tables and the accounting. */
export type DocKind = "invoice" | "bill";

export type DocLineInput = { description: string; quantity: number; unitPrice: number; vatApplies: boolean; accountId: string; projectId: string | null; itemId?: string | null; /** Bills: withholding tax on this line, in percent. */ whtRate?: number };
export type DocHeader = {
  partnerId: string; date: string; dueDate: string; notes: string; projectId: string | null;
  supplierRef?: string; /** For lines that have no withholding rate of their own. */ whtRate?: number; attachmentId?: string | null;
};

const tables = (kind: DocKind) => kind === "invoice"
  ? { doc: schema.invoices, lines: schema.invoiceLines, fk: "invoiceId" as const, fkCol: schema.invoiceLines.invoiceId, prefix: "INV-" }
  : { doc: schema.bills, lines: schema.billLines, fk: "billId" as const, fkCol: schema.billLines.billId, prefix: "BILL-" };

const isRate = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100;

/** The withholding tax a bill bears when paid in full: each line's rate on its amount before VAT. */
export const billWht = (lines: { amount: number; whtRate: number }[]) => lines.reduce((s, l) => s + (l.amount * l.whtRate) / 100, 0);

export function computeTotals(lines: DocLineInput[], vatRate: number) {
  const out = lines.map((l) => ({ ...l, amount: round2(l.quantity * l.unitPrice) }));
  const subtotal = round2(out.reduce((s, l) => s + l.amount, 0));
  const vat = round2(out.reduce((s, l) => s + (l.vatApplies ? round2((l.amount * vatRate) / 100) : 0), 0));
  return { lines: out, subtotal, vat, total: round2(subtotal + vat) };
}

async function nextNumber(tx: Tx, kind: DocKind, companyId: string) {
  const t = tables(kind);
  const [{ n }] = await tx.select({ n: count() }).from(t.doc)
    .where(kind === "invoice" ? and(eq(schema.invoices.companyId, companyId), ne(schema.invoices.docType, "receipt")) : eq(t.doc.companyId, companyId));
  return `${t.prefix}${String(n + 1).padStart(4, "0")}`;
}

export async function getDoc(tx: Tx, kind: DocKind, companyId: string, id: string) {
  const t = tables(kind);
  const [d] = await tx.select().from(t.doc).where(and(eq(t.doc.id, id), eq(t.doc.companyId, companyId)));
  if (!d) throw new UserError("err_not_found");
  return d as typeof schema.bills.$inferSelect & typeof schema.invoices.$inferSelect;
}

/** Creates or updates a draft document. Returns its id. */
export async function saveDocDraft(tx: Tx, kind: DocKind, companyId: string, userId: string, id: string | undefined, h: DocHeader, lines: DocLineInput[], vatRate: number) {
  const t = tables(kind);
  const whtOf = (l: DocLineInput) => l.whtRate ?? h.whtRate ?? 0;
  if (lines.some((l) => !isRate(whtOf(l)))) throw new UserError("err_tax_rate");
  const totals = computeTotals(lines, vatRate);
  const values = {
    partnerId: h.partnerId, date: h.date, dueDate: h.dueDate, notes: h.notes, projectId: h.projectId,
    subtotal: totals.subtotal, vat: totals.vat, total: totals.total,
    ...(kind === "bill" ? { supplierRef: h.supplierRef ?? "", whtRate: lines.length && lines.every((l) => whtOf(l) === whtOf(lines[0])) ? whtOf(lines[0]) : 0, attachmentId: h.attachmentId ?? null } : {}),
  };
  if (id) {
    const d = await getDoc(tx, kind, companyId, id);
    if (d.status !== "draft") throw new UserError("err_posted_locked");
    await tx.update(t.doc).set(values).where(eq(t.doc.id, id));
    await tx.delete(t.lines).where(eq(t.fkCol, id));
  } else {
    const [row] = await tx.insert(t.doc).values({ ...values, companyId, number: await nextNumber(tx, kind, companyId), status: "draft" })
      .returning({ id: t.doc.id });
    id = row.id;
  }
  await tx.insert(t.lines).values(totals.lines.map((l, i) => ({
    [t.fk]: id!, lineNo: i + 1, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice,
    vatApplies: l.vatApplies, accountId: l.accountId, projectId: l.projectId || h.projectId || null, itemId: l.itemId || null, amount: l.amount, ...(kind === "bill" ? { whtRate: whtOf(l) } : {}),
  })) as never);
  await audit(tx, companyId, userId, "save_draft", kind, id);
  return id;
}

/** Issues an invoice or approves a bill: posts it to the ledger and opens it for payment. */
export async function postDoc(tx: Tx, kind: DocKind, companyId: string, userId: string, id: string, settings: typeof schema.companies.$inferSelect["settings"]) {
  const t = tables(kind);
  const d = await getDoc(tx, kind, companyId, id);
  if (d.status !== "draft") throw new UserError("err_posted_locked");
  const docLines = await tx.select().from(t.lines).where(eq(t.fkCol, id)).orderBy(t.lines.lineNo);
  if (!docLines.length || d.total <= 0) throw new UserError("err_no_lines");
  if (kind === "bill") {
    const { matchBill } = await import("./receipts");
    const m = await matchBill(tx, id);
    if (m.applies && m.issues.length) throw new UserError(`err_match_${m.issues[0]}`);
  }

  // Stock items: a bill puts them into inventory at its price; an invoice takes them out at average cost (IAS 2)
  // and books that cost of sales next to the revenue.
  const moveIds: (string | null)[] = [];
  const cogs: LineInput[] = [];
  const stockItems = new Map<string, Awaited<ReturnType<typeof loadItem>>>();
  // A bill for a delivery already received moves no stock: it clears what the delivery booked as goods received.
  const [receipt] = kind === "bill" && d.goodsReceiptId
    ? await tx.select().from(schema.goodsReceipts).where(and(eq(schema.goodsReceipts.id, d.goodsReceiptId), eq(schema.goodsReceipts.companyId, companyId))).for("update")
    : [];
  if (receipt && receipt.status !== "received") throw new UserError("err_receipt_billed");
  const grni = receipt ? await accountIdByCode(tx, companyId, "2150") : "";
  let received = 0;
  for (const l of docLines) {
    if (!l.itemId) continue;
    const it = stockItems.get(l.itemId) ?? await loadItem(tx, companyId, l.itemId);
    stockItems.set(l.itemId, it);
    if (it.kind !== "stock" || !l.quantity) continue;
    if (receipt) {
      l.accountId = grni;
      received = round2(received + l.amount);
    } else if (kind === "bill") {
      l.accountId = await accountIdByCode(tx, companyId, it.inventoryAccount);
      const m = await moveStock(tx, companyId, { itemId: it.id, date: d.date, kind: "purchase", quantity: l.quantity, unitCost: l.amount / l.quantity, sourceType: "bill", sourceId: d.id, notes: d.number });
      moveIds.push(m.moveId);
    } else {
      const m = await moveStock(tx, companyId, { itemId: it.id, date: d.date, kind: "sale", quantity: -l.quantity, sourceType: "invoice", sourceId: d.id, notes: d.number });
      moveIds.push(m.moveId);
      const cost = -m.value;
      if (cost) cogs.push(
        { accountId: await accountIdByCode(tx, companyId, it.cogsAccount), debit: cost, credit: 0, projectId: l.projectId, description: `${it.sku} x ${l.quantity}` },
        { accountId: await accountIdByCode(tx, companyId, it.inventoryAccount), debit: 0, credit: cost, projectId: l.projectId, description: `${it.sku} x ${l.quantity}` },
      );
    }
  }

  // A different total would leave an amount in goods received with no stock or bill behind it.
  if (receipt && received !== receipt.value) throw new UserError("err_bill_receipt_mismatch");

  // One ledger line per account and project, plus VAT and the partner's balance.
  const grouped = new Map<string, LineInput>();
  for (const l of docLines) {
    const key = `${l.accountId}|${l.projectId ?? ""}`;
    const g = grouped.get(key) ?? { accountId: l.accountId, debit: 0, credit: 0, projectId: l.projectId, partnerId: d.partnerId, description: l.description };
    if (kind === "invoice") g.credit = round2(g.credit + l.amount); else g.debit = round2(g.debit + l.amount);
    grouped.set(key, g);
  }
  const lines = [...grouped.values(), ...cogs];
  const partnerAcc = await accountIdByCode(tx, companyId, kind === "invoice" ? settings.arAccount : settings.apAccount);
  if (d.vat) {
    const vatAcc = await accountIdByCode(tx, companyId, kind === "invoice" ? settings.vatOut : settings.vatIn);
    lines.push(kind === "invoice"
      ? { accountId: vatAcc, debit: 0, credit: d.vat, description: "VAT" }
      : { accountId: vatAcc, debit: d.vat, credit: 0, description: "VAT" });
  }
  lines.unshift(kind === "invoice"
    ? { accountId: partnerAcc, debit: d.total, credit: 0, partnerId: d.partnerId, description: d.number }
    : { accountId: partnerAcc, debit: 0, credit: d.total, partnerId: d.partnerId, description: d.number });

  const [partner] = await tx.select({ name: schema.partners.name }).from(schema.partners).where(eq(schema.partners.id, d.partnerId));
  const entryId = await saveEntry(tx, companyId, userId, {
    date: d.date, reference: kind === "bill" && d.supplierRef ? d.supplierRef : d.number,
    memo: `${d.number} - ${partner?.name ?? ""}`, partnerId: d.partnerId, projectId: d.projectId,
    source: kind, sourceId: d.id, attachmentId: kind === "bill" ? d.attachmentId : null, lines,
  }, true);
  await linkMoves(tx, moveIds, entryId);
  await tx.update(t.doc).set({ status: "open", entryId }).where(eq(t.doc.id, id));
  if (receipt) await tx.update(schema.goodsReceipts).set({ status: "billed", billId: id }).where(eq(schema.goodsReceipts.id, receipt.id));
  await audit(tx, companyId, userId, kind === "invoice" ? "issue" : "approve", kind, id, { total: d.total });
}

/** Records money received for an invoice or paid for a bill (withholding tax is kept back on bills). */
export async function payDoc(tx: Tx, kind: DocKind, companyId: string, userId: string, id: string,
  p: { date: string; amount: number; moneyAccountId: string; reference: string }, settings: typeof schema.companies.$inferSelect["settings"]) {
  const t = tables(kind);
  const d = await getDoc(tx, kind, companyId, id);
  if (d.status !== "open" && d.status !== "partial") throw new UserError("err_not_found");
  const amount = round2(p.amount);
  if (amount <= 0) throw new UserError("err_amount");
  if (amount > round2(d.total - d.amountPaid) + 0.005) throw new UserError("err_overpay");
  const [money] = await tx.select().from(schema.accounts).where(and(eq(schema.accounts.id, p.moneyAccountId), eq(schema.accounts.companyId, companyId)));
  if (!money || !["bank", "cash", "momo"].includes(money.subtype ?? "")) throw new UserError("err_account");
  const partnerAcc = await accountIdByCode(tx, companyId, kind === "invoice" ? settings.arAccount : settings.apAccount);

  let wht = 0;
  const lines: LineInput[] = [];
  if (kind === "invoice") {
    lines.push({ accountId: money.id, debit: amount, credit: 0 }, { accountId: partnerAcc, debit: 0, credit: amount, partnerId: d.partnerId });
  } else {
    // Withholding tax applies to each line's amount before VAT at that line's rate, in proportion to what is being settled.
    const billLines = await tx.select({ amount: schema.billLines.amount, whtRate: schema.billLines.whtRate }).from(schema.billLines).where(eq(schema.billLines.billId, id));
    wht = round2((amount * billWht(billLines)) / d.total);
    lines.push({ accountId: partnerAcc, debit: amount, credit: 0, partnerId: d.partnerId }, { accountId: money.id, debit: 0, credit: round2(amount - wht) });
    if (wht) lines.push({ accountId: await accountIdByCode(tx, companyId, settings.whtAccount), debit: 0, credit: wht, partnerId: d.partnerId, description: "WHT" });
  }
  const [partner] = await tx.select({ name: schema.partners.name }).from(schema.partners).where(eq(schema.partners.id, d.partnerId));
  const entryId = await saveEntry(tx, companyId, userId, {
    date: p.date, reference: p.reference || d.number, memo: `${kind === "invoice" ? "Receipt" : "Payment"} ${d.number} - ${partner?.name ?? ""}`,
    partnerId: d.partnerId, projectId: d.projectId, source: kind === "invoice" ? "invoice_payment" : "bill_payment", sourceId: d.id, lines,
  }, true);
  await tx.insert(schema.payments).values({
    companyId, kind: kind === "invoice" ? "receipt" : "payment", invoiceId: kind === "invoice" ? id : null, billId: kind === "bill" ? id : null,
    date: p.date, amount, wht, moneyAccountId: money.id, reference: p.reference, entryId,
  });
  const paid = round2(d.amountPaid + amount);
  await tx.update(t.doc).set({ amountPaid: paid, status: paid >= d.total - 0.005 ? "paid" : "partial" }).where(eq(t.doc.id, id));
  await audit(tx, companyId, userId, "payment", kind, id, { amount, wht });
}

/**
 * Takes back a payment recorded by mistake, so it can be recorded again or its invoice or bill edited: the payment's
 * entry is reversed on the payment's own date and the document owes that amount again. A payment already ticked off
 * in a bank reconciliation is refused, so the reconciled balance never changes behind the accountant's back.
 */
export async function undoPayment(tx: Tx, companyId: string, userId: string, paymentId: string, memoPrefix: string) {
  const [p] = await tx.select().from(schema.payments).where(and(eq(schema.payments.id, paymentId), eq(schema.payments.companyId, companyId)));
  if (!p) throw new UserError("err_not_found");
  const kind: DocKind = p.invoiceId ? "invoice" : "bill";
  const t = tables(kind);
  const d = await getDoc(tx, kind, companyId, (p.invoiceId ?? p.billId)!);
  if (kind === "invoice" && (d as { docType?: string }).docType === "receipt") throw new UserError("err_undo_receipt");
  const [ticked] = await tx.select({ id: schema.journalLines.id }).from(schema.journalLines)
    .where(and(eq(schema.journalLines.entryId, p.entryId), eq(schema.journalLines.reconciled, true))).limit(1);
  if (ticked) throw new UserError("err_payment_reconciled");
  await reverseEntry(tx, companyId, userId, p.entryId, p.date, memoPrefix);
  await tx.delete(schema.payments).where(eq(schema.payments.id, p.id));
  const paid = round2(Math.max(0, d.amountPaid - p.amount));
  await tx.update(t.doc).set({ amountPaid: paid, status: paid > 0.004 ? "partial" : "open" }).where(eq(t.doc.id, d.id));
  await audit(tx, companyId, userId, "undo_payment", kind, d.id, { amount: p.amount, date: p.date });
  return { kind, docId: d.id };
}

/**
 * A sales receipt: a sale paid on the spot. The draft becomes a receipt with its own number, is issued, and its whole
 * amount is received into the money account, all at once.
 */
export async function postSalesReceipt(tx: Tx, companyId: string, userId: string, id: string, p: { moneyAccountId: string; reference: string }, settings: typeof schema.companies.$inferSelect["settings"]) {
  const d = await getDoc(tx, "invoice", companyId, id);
  if (d.status !== "draft") throw new UserError("err_posted_locked");
  const number = await nextPrefixed(tx, schema.invoices, { number: schema.invoices.number, companyId: schema.invoices.companyId }, companyId, "SR");
  await tx.update(schema.invoices).set({ docType: "receipt", number, dueDate: d.date }).where(eq(schema.invoices.id, id));
  await postDoc(tx, "invoice", companyId, userId, id, settings);
  await payDoc(tx, "invoice", companyId, userId, id, { date: d.date, amount: d.total, moneyAccountId: p.moneyAccountId, reference: p.reference }, settings);
}

/**
 * Opens a posted, unpaid invoice or bill for editing, as QuickBooks lets you edit a transaction: its ledger entry and
 * any stock it moved are reversed on the document's own date (so every report of that period stays right), and it
 * goes back to draft with its number, to be changed and posted again. Both steps stay in the audit trail.
 */
export async function reopenDoc(tx: Tx, kind: DocKind, companyId: string, userId: string, id: string, memoPrefix: string) {
  const t = tables(kind);
  const d = await getDoc(tx, kind, companyId, id);
  if (d.status === "draft") return;
  if (d.status === "void") throw new UserError("err_posted_locked");
  if (d.amountPaid > 0) throw new UserError("err_edit_paid");
  const [cn] = await tx.select({ id: schema.creditNotes.id }).from(schema.creditNotes)
    .where(and(eq(schema.creditNotes.companyId, companyId), kind === "invoice" ? eq(schema.creditNotes.invoiceId, id) : eq(schema.creditNotes.billId, id), eq(schema.creditNotes.status, "posted"))).limit(1);
  if (cn) throw new UserError("err_edit_credited");
  if (d.entryId) {
    await reverseEntry(tx, companyId, userId, d.entryId, d.date, memoPrefix);
    await reverseDocumentStock(tx, companyId, kind, id, d.date);
  }
  await tx.update(t.doc).set({ status: "draft", entryId: null }).where(eq(t.doc.id, id));
  if (kind === "bill") {
    await tx.update(schema.goodsReceipts).set({ status: "received", billId: null }).where(eq(schema.goodsReceipts.billId, id));
    await tx.update(schema.supplierBills).set({ status: "received", billId: null }).where(eq(schema.supplierBills.billId, id));
  }
  await audit(tx, companyId, userId, "reopen", kind, id);
}

/** Voids an unpaid document: drafts are simply marked void, posted ones are reversed in the ledger. */
export async function voidDoc(tx: Tx, kind: DocKind, companyId: string, userId: string, id: string, date: string, memoPrefix: string) {
  const t = tables(kind);
  const d = await getDoc(tx, kind, companyId, id);
  if (d.amountPaid > 0 || d.status === "void") throw new UserError("err_posted_locked");
  if (d.entryId) {
    await reverseEntry(tx, companyId, userId, d.entryId, date, memoPrefix);
    await reverseDocumentStock(tx, companyId, kind, id, date);
  }
  await tx.update(t.doc).set({ status: "void" }).where(eq(t.doc.id, id));
  if (kind === "bill") {
    await tx.update(schema.goodsReceipts).set({ status: "received", billId: null }).where(eq(schema.goodsReceipts.billId, id));
    await tx.update(schema.supplierBills).set({ status: "received", billId: null }).where(eq(schema.supplierBills.billId, id));
  }
  await audit(tx, companyId, userId, "void", kind, id);
}
