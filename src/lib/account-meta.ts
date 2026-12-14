import "server-only";
import { cache } from "react";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";

export type AccountMeta = { parent: string | null; currency: string; subtype: string | null; kind: string | null };

/** What the account lists show beside each account, by its number: the number of the account it sits under, its currency and its type. Read once per page. */
export const accountMeta = cache(async (companyId: string): Promise<Map<string, AccountMeta>> => {
  const db = await getDb();
  const [rows, [company]] = await Promise.all([
    db.select({ id: schema.accounts.id, code: schema.accounts.code, parentId: schema.accounts.parentId, currency: schema.accounts.currency, subtype: schema.accounts.subtype, kind: schema.accounts.kind })
      .from(schema.accounts).where(eq(schema.accounts.companyId, companyId)),
    db.select({ currency: schema.companies.currency }).from(schema.companies).where(eq(schema.companies.id, companyId)),
  ]);
  const codeOf = new Map(rows.map((a) => [a.id, a.code]));
  return new Map(rows.map((a) => [a.code, { parent: (a.parentId && codeOf.get(a.parentId)) || null, currency: a.currency || company?.currency || "", subtype: a.subtype, kind: a.kind }]));
});
