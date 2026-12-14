import "server-only";
import { and, eq, inArray, lte, or } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { EntrySource } from "@/db/schema";
import { round2 } from "./format";

/** Entries made by an invoice, a bill, their payments and credit notes: those count through the document itself. */
const DOC_SOURCES: EntrySource[] = ["invoice", "invoice_payment", "bill", "bill_payment", "credit_note"];

export type PartnerJournal = {
  entryId: string; number: string; date: string; memo: string; partnerId: string; partner: string;
  /** What it adds to what the customer owes, or to what is owed to the supplier; below zero when it takes away. */
  amount: number;
  /** Reversed by the date asked for (or the reversal itself): the two cancel out, so neither is open. */
  offset: boolean;
};

/**
 * What journal entries put on customers' receivable ("ar") or suppliers' payable ("ap") up to a date, as QuickBooks
 * counts them: every posted line on such an account with a name, unless it came from a document.
 */
export async function partnerJournal(companyId: string, side: "ar" | "ap", on: string, partnerId?: string): Promise<PartnerJournal[]> {
  const db = await getDb();
  const [company] = await db.select({ settings: schema.companies.settings }).from(schema.companies).where(eq(schema.companies.id, companyId));
  const code = side === "ar" ? company?.settings.arAccount : company?.settings.apAccount;
  const e = schema.journalEntries, l = schema.journalLines;
  const rows = await db.select({
    entryId: e.id, n: e.number, date: e.date, memo: e.memo, source: e.source, reversesId: e.reversesId, reversedById: e.reversedById,
    description: l.description, debit: l.debit, credit: l.credit, partnerId: schema.partners.id, partner: schema.partners.name,
  }).from(l).innerJoin(e, eq(e.id, l.entryId)).innerJoin(schema.accounts, eq(schema.accounts.id, l.accountId)).innerJoin(schema.partners, eq(schema.partners.id, l.partnerId))
    .where(and(eq(l.companyId, companyId), eq(e.status, "posted"), lte(e.date, on),
      or(eq(schema.accounts.subtype, side), eq(schema.accounts.code, code ?? "")), ...(partnerId ? [eq(l.partnerId, partnerId)] : [])))
    .orderBy(e.date, e.number, l.lineNo);

  // A reversal belongs with what it reverses: undoing an invoice or a payment is the document's business too.
  const origin = new Map<string, { source: EntrySource; reversesId: string | null }>(rows.map((r) => [r.entryId, r]));
  let missing = [...new Set(rows.flatMap((r) => (r.reversesId && !origin.has(r.reversesId) ? [r.reversesId] : [])))];
  while (missing.length) {
    const more = await db.select({ id: e.id, source: e.source, reversesId: e.reversesId }).from(e).where(and(eq(e.companyId, companyId), inArray(e.id, missing)));
    for (const m of more) origin.set(m.id, m);
    missing = more.flatMap((m) => (m.reversesId && !origin.has(m.reversesId) ? [m.reversesId] : []));
  }
  const fromDoc = (id: string): boolean => {
    const o = origin.get(id);
    return !!o && (o.source === "reversal" && o.reversesId ? fromDoc(o.reversesId) : DOC_SOURCES.includes(o.source));
  };

  const here = new Set(rows.map((r) => r.entryId));
  const sign = side === "ar" ? 1 : -1;
  return rows.filter((r) => !fromDoc(r.entryId)).map((r) => ({
    entryId: r.entryId, number: `#${r.n ?? ""}`, date: r.date, memo: r.description || r.memo, partnerId: r.partnerId, partner: r.partner,
    amount: round2(sign * (r.debit - r.credit)),
    offset: (!!r.reversedById && here.has(r.reversedById)) || (!!r.reversesId && here.has(r.reversesId)),
  }));
}
