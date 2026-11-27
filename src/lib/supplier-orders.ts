import "server-only";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import type { Db } from "@/db";
import { schema } from "@/db";
import { myPartners } from "./bidding";

/**
 * The purchase orders other organisations on TAGPILOT have issued to this supplier organisation: every order
 * past draft whose supplier is one of its records in their books (linked by `linked_company_id`).
 */
export async function myOrders(db: Db, companyId: string) {
  const partners = await myPartners(db, companyId);
  if (!partners.length) return [];
  const po = schema.purchaseOrders;
  return db.select({ o: po, buyer: schema.companies.name, currency: schema.companies.currency }).from(po)
    .innerJoin(schema.companies, eq(schema.companies.id, po.companyId))
    .where(and(inArray(po.partnerId, partners.map((p) => p.id)), ne(po.status, "draft")))
    .orderBy(desc(po.date), desc(po.number)).limit(500);
}

/** One purchase order issued to this supplier organisation, with the buyer, or undefined when it is not theirs. */
export async function myOrder(db: Db, companyId: string, id: string) {
  const partners = await myPartners(db, companyId);
  if (!partners.length) return undefined;
  const po = schema.purchaseOrders;
  const [row] = await db.select({ o: po, buyer: schema.companies, vendor: schema.partners }).from(po)
    .innerJoin(schema.companies, eq(schema.companies.id, po.companyId))
    .innerJoin(schema.partners, eq(schema.partners.id, po.partnerId))
    .where(and(eq(po.id, id), inArray(po.partnerId, partners.map((p) => p.id)), ne(po.status, "draft")));
  return row;
}
