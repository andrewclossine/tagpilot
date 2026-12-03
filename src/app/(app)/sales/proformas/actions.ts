"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getDb, schema, type Tx } from "@/db";
import { requireWrite } from "@/lib/auth";
import { fail, withParam } from "@/lib/actions";
import { computeTotals, saveDocDraft } from "@/lib/documents";
import { isIsoDate, isUuid, str, today } from "@/lib/format";
import { UserError } from "@/lib/ledger";
import { nextNumber } from "@/lib/numbering";
import { parseDocLines } from "@/lib/parse";
import { audit } from "@/lib/audit";
import { getI18n } from "@/lib/i18n";
import { readSignature, rememberSignature } from "@/lib/signature";
import { notifyTeam } from "@/lib/notify";

const BASE = "/sales/proformas";
const vatOf = (c: { vatRegistered: boolean; vatRate: number }) => (c.vatRegistered ? c.vatRate : 0);
/** A proforma can change until it is invoiced or cancelled. */
const LIVE = ["draft", "open", "sent"];
/** Any change takes the signature off: the person who signed agreed to what it said then, not to the new figures. */
const UNSIGNED = { signedBy: null, signedAt: null, signature: null, signerTitle: "" };
/** A proforma commits the organisation, so it goes to the customer only once someone has signed it. */
const mustBeSigned = (p: { signedAt: Date | null }) => { if (!p.signedAt) throw new UserError("err_pf_unsigned"); };

async function lockProforma(tx: Tx, companyId: string, id: string) {
  if (!isUuid(id)) throw new UserError("err_not_found");
  const [p] = await tx.select().from(schema.proformas).where(and(eq(schema.proformas.id, id), eq(schema.proformas.companyId, companyId))).for("update");
  if (!p) throw new UserError("err_not_found");
  return p;
}

/**
 * Saves a proforma. It books nothing, so it can change freely while it is a draft. Once sent to the customer, a
 * change is a revision: what was sent is kept with the reason (a negotiated price), the revision number goes up, and
 * the proforma waits to be sent again.
 */
export async function saveProforma(fd: FormData) {
  const ctx = await requireWrite("sales");
  const id = str(fd, "id"), back = id ? `${BASE}/${id}?edit=1` : `${BASE}/new`;
  let savedId = id;
  try {
    const partnerId = str(fd, "partnerId"), date = str(fd, "date"), validUntil = str(fd, "validUntil");
    if (!isUuid(partnerId) || !isIsoDate(date) || !isIsoDate(validUntil)) throw new UserError("err_required");
    const parsed = parseDocLines(fd);
    const totals = computeTotals(parsed, vatOf(ctx.company));
    const db = await getDb();
    const [partner] = await db.select({ id: schema.partners.id }).from(schema.partners).where(and(eq(schema.partners.id, partnerId), eq(schema.partners.companyId, ctx.company.id)));
    if (!partner) throw new UserError("err_not_found");
    const values = { partnerId, date, validUntil, notes: str(fd, "notes"), projectId: str(fd, "projectId") || null, subtotal: totals.subtotal, vat: totals.vat, total: totals.total };
    savedId = await db.transaction(async (tx) => {
      let pid = id;
      if (pid) {
        const old = await lockProforma(tx, ctx.company.id, pid);
        if (!LIVE.includes(old.status)) throw new UserError("err_voucher_state");
        if (old.status === "sent") {
          const reason = str(fd, "reason").slice(0, 500);
          if (!reason) throw new UserError("err_pf_reason");
          const oldLines = await tx.select().from(schema.proformaLines).where(eq(schema.proformaLines.proformaId, pid)).orderBy(schema.proformaLines.lineNo);
          await tx.insert(schema.proformaRevisions).values({
            proformaId: pid, revision: old.revision, reason, createdBy: ctx.user.id,
            snapshot: { date: old.date, validUntil: old.validUntil, subtotal: old.subtotal, vat: old.vat, total: old.total, sentAt: old.sentAt?.toISOString() ?? null, sentTo: old.sentTo,
              lines: oldLines.map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, vatApplies: l.vatApplies, amount: l.amount })) },
          });
          await tx.update(schema.proformas).set({ ...values, revision: old.revision + 1, status: "draft", sentAt: null, sentTo: "", ...UNSIGNED }).where(eq(schema.proformas.id, pid));
          await audit(tx, ctx.company.id, ctx.user.id, "revise", "proforma", old.number, { revision: old.revision + 1, reason, from: old.total, to: totals.total });
        } else {
          await tx.update(schema.proformas).set({ ...values, status: "draft", ...UNSIGNED }).where(eq(schema.proformas.id, pid));
        }
        await tx.delete(schema.proformaLines).where(eq(schema.proformaLines.proformaId, pid));
      } else {
        const number = await nextNumber(tx, schema.proformas, { number: schema.proformas.number, companyId: schema.proformas.companyId }, ctx.company.id, "PRO");
        const [row] = await tx.insert(schema.proformas).values({ ...values, companyId: ctx.company.id, number, status: "draft" }).returning({ id: schema.proformas.id });
        pid = row.id;
        await audit(tx, ctx.company.id, ctx.user.id, "create", "proforma", number, { total: totals.total });
      }
      await tx.insert(schema.proformaLines).values(totals.lines.map((l, i) => ({
        proformaId: pid, lineNo: i + 1, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, vatApplies: l.vatApplies,
        accountId: l.accountId, projectId: l.projectId || values.projectId, itemId: l.itemId || null, amount: l.amount,
      })));
      return pid;
    });
  } catch (e) { fail(e, back); }
  revalidatePath(BASE);
  redirect(`${BASE}/${savedId}?saved=1`);
}

/**
 * Signs the proforma for the organisation: a drawn (or kept) signature, the signer's name and position, and the time.
 * Signing again replaces the signature; saving a change removes it until someone signs again.
 */
export async function signProforma(fd: FormData) {
  const ctx = await requireWrite("sales");
  const id = str(fd, "id"), back = `${BASE}/${id}`;
  try {
    const signature = readSignature(str(fd, "signature"));
    const title = str(fd, "signerTitle").trim().slice(0, 120);
    const db = await getDb();
    await db.transaction(async (tx) => {
      const p = await lockProforma(tx, ctx.company.id, id);
      if (!LIVE.includes(p.status)) throw new UserError("err_voucher_state");
      await tx.update(schema.proformas).set({ signedBy: ctx.user.id, signedAt: new Date(), signature, signerTitle: title }).where(eq(schema.proformas.id, id));
      await rememberSignature(tx, ctx.user.id, signature, fd.get("rememberSignature") === "on");
      await audit(tx, ctx.company.id, ctx.user.id, "sign", "proforma", p.revision ? `${p.number} Rev. ${p.revision}` : p.number, { title });
    });
  } catch (e) { fail(e, `${back}#sign`); }
  revalidatePath(BASE);
  redirect(`${back}?signed=1`);
}

/**
 * Submits the signed proforma to the customer. A customer on TAGPILOT sees it at once with its suppliers' documents,
 * and the people who handle its purchases get an email saying a proforma arrived, with a link to open it there; the
 * PDF itself stays in TAGPILOT. A customer not on TAGPILOT is recorded as given the proforma another way.
 */
export async function submitProforma(fd: FormData) {
  const ctx = await requireWrite("sales");
  const id = str(fd, "id"), back = `${BASE}/${id}`;
  const how = str(fd, "how").trim().slice(0, 120);
  let notify: { companyId: string; ref: string; total: number; validUntil: string } | null = null;
  try {
    const db = await getDb();
    await db.transaction(async (tx) => {
      const p = await lockProforma(tx, ctx.company.id, id);
      if (!LIVE.includes(p.status)) throw new UserError("err_voucher_state");
      mustBeSigned(p);
      const [customer] = await tx.select().from(schema.partners).where(eq(schema.partners.id, p.partnerId));
      const ref = p.revision ? `${p.number} Rev. ${p.revision}` : p.number;
      const sentTo = [customer.linkedCompanyId ? "TAGPILOT" : "", how].filter(Boolean).join(" · ");
      await tx.update(schema.proformas).set({ status: "sent", sentAt: new Date(), sentTo }).where(eq(schema.proformas.id, id));
      await audit(tx, ctx.company.id, ctx.user.id, "submit", "proforma", ref, { how, tagpilot: !!customer.linkedCompanyId });
      if (customer.linkedCompanyId) notify = { companyId: customer.linkedCompanyId, ref, total: p.total, validUntil: p.validUntil };
    });
  } catch (e) { fail(e, back); }
  const n = notify as { companyId: string; ref: string; total: number; validUntil: string } | null;
  if (n) {
    const { t, money } = await getI18n();
    const subject = `${t("pf_note_subject")} ${n.ref} - ${ctx.company.name}`;
    await notifyTeam(n.companyId, "purchases", [], subject,
      `${ctx.company.name} ${t("pf_note_body")} ${n.ref} (${money(n.total, 2)} ${ctx.company.currency}, ${t("pf_valid_until").toLowerCase()} ${n.validUntil}).`,
      "/purchases/received-bills");
  }
  revalidatePath(BASE);
  redirect(withParam(back, "submitted", "1"));
}

/** The goods were delivered or the service rendered: the proforma becomes a draft invoice, to check and issue. */
export async function convertProforma(fd: FormData) {
  const ctx = await requireWrite("sales");
  const id = str(fd, "id");
  let invoiceId = "";
  try {
    const db = await getDb();
    invoiceId = await db.transaction(async (tx) => {
      const p = await lockProforma(tx, ctx.company.id, id);
      if (!LIVE.includes(p.status)) throw new UserError("err_voucher_state");
      const lines = await tx.select().from(schema.proformaLines).where(eq(schema.proformaLines.proformaId, id)).orderBy(schema.proformaLines.lineNo);
      const date = today();
      const ref = p.revision ? `${p.number} Rev. ${p.revision}` : p.number;
      const inv = await saveDocDraft(tx, "invoice", ctx.company.id, ctx.user.id, undefined, {
        partnerId: p.partnerId, date, dueDate: p.validUntil > date ? p.validUntil : date, notes: [ref, p.notes].filter(Boolean).join(" · "), projectId: p.projectId,
      }, lines.map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, vatApplies: l.vatApplies, accountId: l.accountId, projectId: l.projectId, itemId: l.itemId })), vatOf(ctx.company));
      await tx.update(schema.proformas).set({ status: "converted", invoiceId: inv }).where(eq(schema.proformas.id, id));
      await audit(tx, ctx.company.id, ctx.user.id, "convert", "proforma", ref, { invoice: inv });
      return inv;
    });
  } catch (e) { fail(e, `${BASE}/${id}`); }
  revalidatePath(BASE);
  revalidatePath("/sales/invoices");
  redirect(`/sales/invoices/${invoiceId}`);
}

export async function cancelProforma(fd: FormData) {
  const ctx = await requireWrite("sales");
  const id = str(fd, "id");
  try {
    const db = await getDb();
    await db.transaction(async (tx) => {
      const p = await lockProforma(tx, ctx.company.id, id);
      if (!LIVE.includes(p.status)) throw new UserError("err_voucher_state");
      await tx.update(schema.proformas).set({ status: "cancelled" }).where(eq(schema.proformas.id, id));
      await audit(tx, ctx.company.id, ctx.user.id, "cancel", "proforma", p.number);
    });
  } catch (e) { fail(e, `${BASE}/${id}`); }
  revalidatePath(BASE);
  redirect(`${BASE}/${id}`);
}
