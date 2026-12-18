"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { and, eq, gt, count } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { isUuid, str } from "@/lib/format";
import { tellOwners } from "@/lib/subscriptions";

/** Anyone may report an email sent through TAGPILOT. A few reports an hour per connection; the platform owners are told at once. */
export async function reportAbuse(fd: FormData) {
  const c = str(fd, "c"), back = `/abuse${isUuid(c) ? `?c=${c}&` : "?"}`;
  if (str(fd, "website")) redirect(`${back}sent=1`); // a field people never see: only robots fill it
  const message = str(fd, "message").slice(0, 3000), email = str(fd, "email").toLowerCase().slice(0, 200);
  if (message.length < 10) redirect(`${back}error=err_abuse_short`);
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "local";
  const db = await getDb();
  const key = `abuse:${ip}`;
  const [{ n }] = await db.select({ n: count() }).from(schema.loginFailures).where(and(eq(schema.loginFailures.key, key), gt(schema.loginFailures.at, new Date(Date.now() - 3600000))));
  if (n >= 5) redirect(`${back}error=err_abuse_many`);
  await db.insert(schema.loginFailures).values({ key });
  const [company] = isUuid(c) ? await db.select({ id: schema.companies.id, name: schema.companies.name }).from(schema.companies).where(eq(schema.companies.id, c)) : [];
  await db.insert(schema.abuseReports).values({ companyId: company?.id ?? null, email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "", message, ip });
  await tellOwners(`report of misuse${company ? `: ${company.name}` : ""}`, [
    `Someone reported misuse of TAGPILOT${company ? ` by ${company.name}` : ""}.`, `From: ${email || "(no email given)"}`, "", message,
  ]);
  redirect(`${back}sent=1`);
}
