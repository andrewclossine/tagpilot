"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireWrite } from "@/lib/auth";
import { fail } from "@/lib/actions";
import { isIsoDate, isUuid, str, today } from "@/lib/format";
import { audit } from "@/lib/audit";
import { deleteDraft, postDraft, reverseEntry, saveEntry, UserError } from "@/lib/ledger";
import { getI18n } from "@/lib/i18n";
import { parseJournalLines } from "@/lib/parse";

export async function saveJournal(fd: FormData) {
  const ctx = await requireWrite("journal");
  const id = str(fd, "id") || undefined;
  const back = id ? `/journal/${id}` : "/journal/new";
  const post = str(fd, "intent") === "post";
  let savedId: string;
  try {
    const date = str(fd, "date");
    if (!isIsoDate(date)) throw new UserError("err_required");
    const lines = parseJournalLines(fd);
    const db = await getDb();
    // Source, attachment and AI notes stay as they were when the draft was created.
    const [old] = id ? await db.select().from(schema.journalEntries)
      .where(and(eq(schema.journalEntries.id, id), eq(schema.journalEntries.companyId, ctx.company.id))) : [];
    savedId = await db.transaction((tx) => saveEntry(tx, ctx.company.id, ctx.user.id, {
      id, date, reference: str(fd, "reference"), memo: str(fd, "memo"),
      partnerId: str(fd, "partnerId") || null, projectId: str(fd, "projectId") || null,
      source: old?.source ?? "manual", sourceId: old?.sourceId, attachmentId: old?.attachmentId, ai: old?.ai,
      isAdjusting: fd.get("isAdjusting") === "on",
      lines, checkNames: true,
    }, post));
  } catch (e) { fail(e, back); }
  revalidatePath("/journal");
  redirect(`/journal/${savedId}?saved=1`);
}

/** Marks an entry as adjusting or not. It changes no amounts, so a posted entry can be marked too. */
export async function setAdjusting(fd: FormData) {
  const ctx = await requireWrite("journal");
  const id = str(fd, "id");
  const value = str(fd, "value") === "1";
  if (!isUuid(id)) redirect("/journal");
  const db = await getDb();
  await db.transaction(async (tx) => {
    await tx.update(schema.journalEntries).set({ isAdjusting: value }).where(and(eq(schema.journalEntries.id, id), eq(schema.journalEntries.companyId, ctx.company.id)));
    await audit(tx, ctx.company.id, ctx.user.id, value ? "mark_adjusting" : "unmark_adjusting", "journal_entry", id);
  });
  revalidatePath(`/journal/${id}`);
  redirect(`/journal/${id}?saved=1`);
}

export async function postJournal(fd: FormData) {
  const ctx = await requireWrite("journal");
  const id = str(fd, "id");
  try {
    const db = await getDb();
    await db.transaction((tx) => postDraft(tx, ctx.company.id, ctx.user.id, id));
  } catch (e) { fail(e, `/journal/${id}`); }
  revalidatePath("/journal");
  redirect(`/journal/${id}?saved=1`);
}

export async function reverseJournal(fd: FormData) {
  const ctx = await requireWrite("journal");
  const id = str(fd, "id");
  const { t } = await getI18n();
  let newId: string;
  try {
    const db = await getDb();
    newId = await db.transaction(async (tx) => {
      // These entries have a document and stock behind them: voiding the document undoes all of it together.
      const [entry] = await tx.select({ source: schema.journalEntries.source }).from(schema.journalEntries)
        .where(and(eq(schema.journalEntries.id, id), eq(schema.journalEntries.companyId, ctx.company.id)));
      if (entry && ["invoice", "bill", "receipt"].includes(entry.source)) throw new UserError("err_use_void");
      const reversal = await reverseEntry(tx, ctx.company.id, ctx.user.id, id, str(fd, "date") || today(), t("reverse_of"));
      // Reversing a voucher's payment puts the voucher back to authorized, so it can be paid again.
      await tx.update(schema.paymentVouchers).set({ status: "authorized", entryId: null, paidBy: null, paidAt: null })
        .where(and(eq(schema.paymentVouchers.entryId, id), eq(schema.paymentVouchers.companyId, ctx.company.id)));
      return reversal;
    });
  } catch (e) { fail(e, `/journal/${id}`); }
  revalidatePath("/journal");
  redirect(`/journal/${newId}`);
}

/** Adds the supplier or customer the AI found on a document, and links it to the draft. */
export async function addPartnerFromAi(fd: FormData) {
  const ctx = await requireWrite("journal");
  const id = str(fd, "id");
  const db = await getDb();
  const [e] = await db.select().from(schema.journalEntries)
    .where(and(eq(schema.journalEntries.id, id), eq(schema.journalEntries.companyId, ctx.company.id)));
  const np = e?.ai?.newPartner;
  if (e && np && e.status === "draft") {
    await db.transaction(async (tx) => {
      const [p] = await tx.insert(schema.partners).values({ companyId: ctx.company.id, name: np.name, tin: np.tin, kind: np.kind })
        .returning({ id: schema.partners.id });
      await tx.update(schema.journalEntries).set({ partnerId: p.id, ai: { ...e.ai!, newPartner: null } }).where(eq(schema.journalEntries.id, id));
      await tx.update(schema.journalLines).set({ partnerId: p.id }).where(eq(schema.journalLines.entryId, id));
    });
  }
  revalidatePath(`/journal/${id}`);
  redirect(`/journal/${id}`);
}

export async function deleteJournal(fd: FormData) {
  const ctx = await requireWrite("journal");
  const id = str(fd, "id");
  try {
    const db = await getDb();
    await db.transaction((tx) => deleteDraft(tx, ctx.company.id, ctx.user.id, id));
  } catch (e) { fail(e, `/journal/${id}`); }
  revalidatePath("/journal");
  redirect("/journal");
}

/**
 * Corrects a posted entry the way an auditor accepts: the entry is reversed on its own date and an editable copy is
 * opened as a draft, to change and post. Documents with stock or a customer behind them (invoices, bills, goods
 * received) are corrected on the document instead, by a credit note or by voiding it.
 */
export async function correctJournal(fd: FormData) {
  const ctx = await requireWrite("journal");
  const id = str(fd, "id");
  const { t } = await getI18n();
  let copyId = "";
  try {
    if (!isUuid(id)) throw new UserError("err_not_found");
    const db = await getDb();
    copyId = await db.transaction(async (tx) => {
      const [e] = await tx.select().from(schema.journalEntries).where(and(eq(schema.journalEntries.id, id), eq(schema.journalEntries.companyId, ctx.company.id)));
      if (!e || e.status !== "posted") throw new UserError("err_not_found");
      if (["invoice", "bill", "receipt", "invoice_payment", "bill_payment", "voucher", "production", "payroll", "reversal"].includes(e.source)) throw new UserError("err_use_void");
      const lines = await tx.select().from(schema.journalLines).where(eq(schema.journalLines.entryId, id)).orderBy(schema.journalLines.lineNo);
      await reverseEntry(tx, ctx.company.id, ctx.user.id, id, e.date, t("reverse_of"));
      const copy = await saveEntry(tx, ctx.company.id, ctx.user.id, {
        date: e.date, reference: e.reference, memo: e.memo, partnerId: e.partnerId, projectId: e.projectId, attachmentId: e.attachmentId, isAdjusting: e.isAdjusting,
        lines: lines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit, description: l.description, projectId: l.projectId, partnerId: l.partnerId })),
      }, false);
      await audit(tx, ctx.company.id, ctx.user.id, "correct", "journal", String(e.number ?? e.id), { copy });
      return copy;
    });
  } catch (e) { fail(e, `/journal/${id}`); }
  revalidatePath("/journal");
  redirect(`/journal/${copyId}?correcting=1`);
}
