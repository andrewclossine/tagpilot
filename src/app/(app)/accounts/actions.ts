"use server";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { getCtx } from "@/lib/auth";
import { isAccountKind, KIND_SPEC, nextCode } from "@/lib/account-kinds";
import { treeOrder } from "@/lib/account-tree";
import { getI18n } from "@/lib/i18n";
import { isUuid } from "@/lib/format";

export type NewAccount = { id: string; code: string; name: string; type: string; subtype: string | null; kind: string | null };

export type ParentChoice = { id: string; type: string; code: string; label: string };

/** For the new account form: every account it could be a subaccount of, in chart order, and every code in use. */
export async function accountParents(): Promise<{ parents: ParentChoice[]; used: string[] }> {
  const ctx = await getCtx();
  if (!ctx.can("accounts", "write")) return { parents: [], used: [] };
  const { accName } = await getI18n();
  const db = await getDb();
  const rows = await db.select().from(schema.accounts).where(eq(schema.accounts.companyId, ctx.company.id));
  return {
    parents: treeOrder(rows).filter(({ a }) => a.isActive).map(({ a, depth }) => ({ id: a.id, type: a.type, code: a.code, label: `${"\u00a0\u00a0\u00a0".repeat(depth)}${a.code} · ${accName(a)}` })),
    used: rows.map((a) => a.code),
  };
}

/**
 * Adds an account from any account list, without leaving the page: the person picks the account type, the code is
 * suggested in that type's range, and the new account comes back to be chosen at once.
 */
export async function quickAddAccount(input: { kind: string; code: string; name: string; parentId?: string | null }): Promise<{ ok: true; account: NewAccount } | { ok: false; error: string }> {
  const ctx = await getCtx();
  if (!ctx.can("accounts", "write")) return { ok: false, error: "err_forbidden" };
  const name = String(input.name ?? "").trim().slice(0, 120);
  if (!isAccountKind(input.kind)) return { ok: false, error: "err_acc_kind" };
  if (!name) return { ok: false, error: "err_acc_name" };
  const spec = KIND_SPEC[input.kind];
  const db = await getDb();
  const used = (await db.select({ code: schema.accounts.code }).from(schema.accounts).where(eq(schema.accounts.companyId, ctx.company.id))).map((a) => a.code);
  const code = String(input.code ?? "").trim() || nextCode(input.kind, used);
  if (!/^[A-Za-z0-9._-]{1,20}$/.test(code)) return { ok: false, error: "err_acc_code" };
  if (used.includes(code)) return { ok: false, error: "err_acc_code_used" };
  const [same] = await db.select({ id: schema.accounts.id }).from(schema.accounts).where(and(eq(schema.accounts.companyId, ctx.company.id), eq(schema.accounts.nameEn, name)));
  if (same) return { ok: false, error: "err_acc_name_used" };
  // A subaccount sits under an account of this organisation, of the same main type.
  const parentId = input.parentId || null;
  if (parentId) {
    const [parent] = isUuid(parentId) ? await db.select({ type: schema.accounts.type }).from(schema.accounts).where(and(eq(schema.accounts.id, parentId), eq(schema.accounts.companyId, ctx.company.id))) : [];
    if (!parent) return { ok: false, error: "err_acc_parent_pick" };
    if (parent.type !== spec.type) return { ok: false, error: "err_acc_parent_type" };
  }
  const [row] = await db.insert(schema.accounts).values({ companyId: ctx.company.id, code, nameEn: name, nameFr: name, type: spec.type, subtype: spec.subtype, kind: input.kind, parentId }).returning();
  await audit(db, ctx.company.id, ctx.user.id, "create", "account", code, { from: "picker" });
  revalidatePath("/accounts");
  return { ok: true, account: { id: row.id, code: row.code, name: row.nameEn, type: row.type, subtype: row.subtype, kind: row.kind } };
}
