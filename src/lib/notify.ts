import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { can, type Area } from "./roles";
import { mailHtml, sendMail, siteLink } from "./mail";

/**
 * Tells one person by email, when they have an address, with a link to the page where they act. The app always
 * shows the same thing too, so a failed email stops nothing.
 */
export async function notifyUser(userId: string | null | undefined, subject: string, text: string, path?: string) {
  if (!userId) return;
  const db = await getDb();
  const [u] = await db.select({ email: schema.users.email, name: schema.users.name }).from(schema.users).where(eq(schema.users.id, userId));
  if (!u?.email) return;
  const link = path ? siteLink(path) : "";
  const body = `${u.name},\n\n${text}${link ? `\n\n${link}` : ""}`;
  try { await sendMail(u.email, subject, body, mailHtml(body)); }
  catch (e) { console.error("Email failed", e); }
}

/** The people of an organisation (not its suppliers' accounts) whose role may change `area`, less those in `except`. */
export async function teamOf(companyId: string, area: Area, except: (string | null | undefined)[] = []) {
  const db = await getDb();
  const rows = await db.select({ userId: schema.memberships.userId, role: schema.memberships.role }).from(schema.memberships)
    .where(and(eq(schema.memberships.companyId, companyId), isNull(schema.memberships.partnerId)));
  return rows.filter((r) => can(r.role, area, "write") && !except.includes(r.userId)).map((r) => r.userId);
}

/** A contract amendment was asked for: the people who decide on contracts in the buying organisation are told. */
export async function tellAmendment(companyId: string, contractId: string, askedBy: string) {
  const { getI18n } = await import("./i18n");
  const { t } = await getI18n();
  const db = await getDb();
  const [c] = await db.select({ number: schema.contracts.number, title: schema.contracts.title }).from(schema.contracts)
    .where(and(eq(schema.contracts.id, contractId), eq(schema.contracts.companyId, companyId)));
  if (!c) return;
  await notifyTeam(companyId, "contracts", [askedBy], t("ca_mail_request"), `${t("ca_mail_request")}: ${c.number} - ${c.title}`, `/contracts/${contractId}`);
}

/** Tells everyone who can act on `area` in the organisation, except the people listed. */
export async function notifyTeam(companyId: string, area: Area, except: (string | null | undefined)[], subject: string, text: string, path?: string) {
  for (const u of await teamOf(companyId, area, except)) await notifyUser(u, subject, text, path);
}
