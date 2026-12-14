"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requireWrite } from "@/lib/auth";
import { fail } from "@/lib/actions";
import { parseAmount, str } from "@/lib/format";
import { UserError } from "@/lib/ledger";
import { companyProfile, CURRENCIES } from "@/lib/template";
import { audit } from "@/lib/audit";
import { ensureStarterAccounts } from "@/lib/setup";
import { saveAttachment } from "@/lib/storage";
import type { AccountSubtype, AccountType } from "@/db/schema";
import { assertProjectSlot } from "@/lib/limits";
import { isAccountKind, KIND_SPEC, type AccountKind } from "@/lib/account-kinds";
import { withDescendants } from "@/lib/account-tree";
import { getI18n } from "@/lib/i18n";


export async function saveCompanySettings(fd: FormData) {
  const ctx = await requireWrite("company");
  const vatRegistered = str(fd, "vat") === "1";
  const db = await getDb();
  await db.update(schema.companies).set({
    name: str(fd, "name") || ctx.company.name, ...companyProfile(fd),
    currency: CURRENCIES.includes(str(fd, "currency")) ? str(fd, "currency") : ctx.company.currency,
    vatRegistered, vatRate: vatRegistered ? parseAmount(fd.get("vatRate")) : 0,
    // The accounts and policy are only on the form with the accounting module.
    ...(ctx.has("accounting") ? {
      policies: String(fd.get("policies") ?? ""),
      settings: { ...ctx.company.settings, arAccount: str(fd, "arAccount"), apAccount: str(fd, "apAccount"), vatIn: str(fd, "vatIn"), vatOut: str(fd, "vatOut"), whtAccount: str(fd, "whtAccount"),
        fiscalYearStart: Math.min(12, Math.max(1, Math.trunc(Number(str(fd, "fiscalYearStart")) || 1))) },
    } : {}),
  }).where(eq(schema.companies.id, ctx.company.id));
  // Registering for VAT needs the input and output VAT accounts.
  if (vatRegistered && ctx.has("accounting")) await ensureStarterAccounts(db, ctx.company.id, ["1450", "2200"]);
  await audit(db, ctx.company.id, ctx.user.id, "update", "company", ctx.company.id);
  revalidatePath("/settings");
  redirect("/settings?saved=1");
}

/** Adds the accounts the starter chart suggests for the organisation's type, sector and VAT status that it does not have yet. */
export async function addSuggestedAccounts() {
  const ctx = await requireWrite("accounts");
  const db = await getDb();
  await ensureStarterAccounts(db, ctx.company.id);
  await audit(db, ctx.company.id, ctx.user.id, "create", "account", "suggested");
  revalidatePath("/accounts");
  redirect("/accounts?saved=1");
}

/** Stores the organisation's logo (PNG or JPEG, the formats PDFs can embed). */
export async function uploadLogo(fd: FormData) {
  const ctx = await requireWrite("company");
  try {
    const file = fd.get("logo");
    if (!(file instanceof File) || !file.size) throw new UserError("err_required");
    if (!["image/png", "image/jpeg"].includes(file.type)) throw new UserError("err_logo_type");
    if (file.size > 2 * 1024 * 1024) throw new UserError("err_logo_size");
    const { id } = await saveAttachment(ctx.company.id, ctx.user.id, file);
    const db = await getDb();
    await db.update(schema.companies).set({ logoAttachmentId: id }).where(eq(schema.companies.id, ctx.company.id));
    await audit(db, ctx.company.id, ctx.user.id, "update", "logo", id);
  } catch (e) { fail(e, "/settings"); }
  revalidatePath("/", "layout");
  redirect("/settings?saved=1");
}

export async function removeLogo() {
  const ctx = await requireWrite("company");
  const db = await getDb();
  await db.update(schema.companies).set({ logoAttachmentId: null }).where(eq(schema.companies.id, ctx.company.id));
  revalidatePath("/", "layout");
  redirect("/settings?saved=1");
}

export async function saveAccount(fd: FormData) {
  const ctx = await requireWrite("accounts");
  const id = str(fd, "id");
  // One account type (Bank, Accounts receivable, Fixed asset...) gives the main type and the account's role in the
  // books. A role the type does not set (cash or mobile money for a bank, input VAT, withholding tax) is kept.
  const kindRaw = str(fd, "kind");
  const kind: AccountKind = isAccountKind(kindRaw) ? kindRaw : "expense";
  const spec = KIND_SPEC[kind];
  const type = spec.type;
  const db0 = await getDb();
  const [old] = id ? await db0.select({ subtype: schema.accounts.subtype, type: schema.accounts.type, currency: schema.accounts.currency }).from(schema.accounts).where(and(eq(schema.accounts.id, id), eq(schema.accounts.companyId, ctx.company.id))) : [];
  const keep = old?.subtype && old.type === type && (kind === "bank" ? ["bank", "cash", "momo"].includes(old.subtype) : !spec.subtype && ["vat_in", "vat_out", "wht"].includes(old.subtype));
  const sub = (keep ? old!.subtype : spec.subtype) ?? null;
  // One name, in the language the person works in. The other language keeps its own name, or takes this one when it has none.
  const { lang } = await getI18n();
  const name = str(fd, "name") || str(fd, lang === "fr" ? "nameFr" : "nameEn");
  const [prev] = id ? await db0.select({ nameEn: schema.accounts.nameEn, nameFr: schema.accounts.nameFr }).from(schema.accounts).where(and(eq(schema.accounts.id, id), eq(schema.accounts.companyId, ctx.company.id))) : [];
  const nameEn = lang === "fr" ? (prev?.nameEn || name) : name;
  const nameFr = lang === "fr" ? name : (prev?.nameFr && prev.nameFr !== prev.nameEn ? prev.nameFr : name);
  const parentId = str(fd, "parentId") || null;
  // Only a bank account can be kept in another currency. The field is not sent while it is locked: the account keeps its own.
  const asked = str(fd, "currency");
  const currency = kind !== "bank" ? null : !asked ? old?.currency ?? null : asked === ctx.company.currency ? null : asked;
  const values = { currency, code: str(fd, "code"), nameEn, nameFr, type, subtype: sub as AccountSubtype, kind, isActive: str(fd, "isActive") !== "0", parentId };
  // After an error the account form opens again with what was typed.
  const back = `/accounts?${new URLSearchParams({ ...(id ? { edit: id } : { new: "1" }), kind, code: values.code, name, active: values.isActive ? "1" : "0", ...(asked ? { currency: asked } : {}), ...(parentId ? { parent: parentId } : {}) })}`;
  try {
    if (!values.code || !values.nameEn) throw new UserError("err_required");
    if (!/^[A-Za-z0-9._-]{1,20}$/.test(values.code)) throw new UserError("err_acc_code");
    const db = await getDb();
    if (currency !== (old?.currency ?? null)) {
      if (currency && !CURRENCIES.includes(currency)) throw new UserError("err_acc_currency");
      // Its entries are already in the currency it has.
      const [line] = id ? await db.select({ id: schema.journalLines.id }).from(schema.journalLines).innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
        .where(and(eq(schema.journalLines.accountId, id), eq(schema.accounts.companyId, ctx.company.id))).limit(1) : [];
      if (line) throw new UserError("err_acc_currency_used");
    }
    // A sub-account sits under an account of the same main type, never under itself or one of its own sub-accounts.
    const all = await db.select({ id: schema.accounts.id, parentId: schema.accounts.parentId, code: schema.accounts.code, type: schema.accounts.type })
      .from(schema.accounts).where(eq(schema.accounts.companyId, ctx.company.id));
    if (all.some((a) => a.code === values.code && a.id !== id)) throw new UserError("err_acc_code_used");
    if (parentId) {
      const parent = all.find((a) => a.id === parentId);
      if (!parent) throw new UserError("err_not_found");
      if (parent.type !== type) throw new UserError("err_acc_parent_type");
      if (id && withDescendants(id, all).has(parentId)) throw new UserError("err_acc_parent_loop");
    }
    // Its own sub-accounts must keep the same main type.
    if (id && all.some((a) => a.parentId === id && a.type !== type)) throw new UserError("err_acc_subs_type");
    if (id) await db.update(schema.accounts).set(values).where(and(eq(schema.accounts.id, id), eq(schema.accounts.companyId, ctx.company.id)));
    else await db.insert(schema.accounts).values({ ...values, companyId: ctx.company.id });
    await audit(db, ctx.company.id, ctx.user.id, id ? "update" : "create", "account", values.code);
  } catch (e) { fail(e, back); }
  revalidatePath("/accounts");
  redirect("/accounts?saved=1");
}

export async function deleteAccount(fd: FormData) {
  const ctx = await requireWrite("accounts");
  const id = str(fd, "id");
  try {
    const db = await getDb();
    const [{ n }] = await db.select({ n: sql<number>`(select count(*) from journal_lines where account_id = ${id}) + (select count(*) from invoice_lines where account_id = ${id}) + (select count(*) from bill_lines where account_id = ${id}) + (select count(*) from bank_lines where account_id = ${id}) + (select count(*) from budgets where account_id = ${id})` })
      .from(schema.accounts).where(and(eq(schema.accounts.id, id), eq(schema.accounts.companyId, ctx.company.id)));
    if (Number(n)) throw new UserError("err_in_use");
    const [sub] = await db.select({ id: schema.accounts.id }).from(schema.accounts).where(and(eq(schema.accounts.parentId, id), eq(schema.accounts.companyId, ctx.company.id))).limit(1);
    if (sub) throw new UserError("err_acc_has_subs");
    await db.delete(schema.accounts).where(and(eq(schema.accounts.id, id), eq(schema.accounts.companyId, ctx.company.id)));
  } catch (e) { fail(e, "/accounts"); }
  revalidatePath("/accounts");
  redirect("/accounts");
}

export async function saveProject(fd: FormData) {
  const ctx = await requireWrite("accounts");
  const id = str(fd, "id");
  const values = { code: str(fd, "code").toUpperCase(), name: str(fd, "name"), donor: str(fd, "donor"), isActive: str(fd, "isActive") !== "0" };
  try {
    if (!values.code || !values.name) throw new UserError("err_required");
    const db = await getDb();
    if (id) await db.update(schema.projects).set(values).where(and(eq(schema.projects.id, id), eq(schema.projects.companyId, ctx.company.id)));
    else { await assertProjectSlot(db, ctx); await db.insert(schema.projects).values({ ...values, companyId: ctx.company.id }); }
    await audit(db, ctx.company.id, ctx.user.id, id ? "update" : "create", "project", values.code);
  } catch (e) { fail(e, "/settings?tab=projects"); }
  revalidatePath("/settings");
  redirect("/settings?tab=projects&saved=1");
}

export async function deleteProject(fd: FormData) {
  const ctx = await requireWrite("accounts");
  const id = str(fd, "id");
  try {
    const db = await getDb();
    const [{ n }] = await db.select({ n: sql<number>`count(*)` }).from(schema.journalLines).where(eq(schema.journalLines.projectId, id));
    // A project with a results framework keeps its budget: deleting it would silently delete every row of the framework.
    const [{ m }] = await db.select({ m: sql<number>`count(*)` }).from(schema.logframeItems).where(eq(schema.logframeItems.projectId, id));
    if (Number(n) || Number(m)) throw new UserError("err_in_use");
    await db.delete(schema.projects).where(and(eq(schema.projects.id, id), eq(schema.projects.companyId, ctx.company.id)));
  } catch (e) { fail(e, "/settings?tab=projects"); }
  revalidatePath("/settings");
  redirect("/settings?tab=projects");
}
