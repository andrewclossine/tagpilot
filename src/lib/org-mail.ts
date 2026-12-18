import "server-only";
import { and, eq, gt, sql } from "drizzle-orm";
import { schema, type Db, type Tx } from "@/db";
import { dict } from "./i18n-dict";
import { UserError } from "./ledger";
import { sendMail, siteLink, type Attachment } from "./mail";
import { companyStatus } from "./platform";

/** People an organisation that has not paid yet may email in 24 hours, so a fake sign-up cannot send much. */
export const TRIAL_MAIL_PER_DAY = 20;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

/**
 * Sends an email in an organisation's name to people outside TAGPILOT (customers, suppliers, staff, signers).
 * It shows who sent it, replies go to the organisation's own address, and it ends with a link to report misuse.
 * Until the organisation pays, it may reach only TRIAL_MAIL_PER_DAY people a day.
 * `db` may be a transaction: everything here goes through it.
 */
export async function sendOrgMail(db: Db | Tx, companyId: string, to: string, subject: string, text: string, html: string, attachments: Attachment[] = [], lang: "en" | "fr" = "en") {
  const [c] = await db.select().from(schema.companies).where(eq(schema.companies.id, companyId));
  if (!c) throw new UserError("err_not_found");
  const recipients = to.split(",").map((s) => s.trim()).filter(Boolean).length || 1;
  if (companyStatus(c).status !== "paid") {
    const [{ n }] = await db.select({ n: sql<number>`coalesce(sum(${schema.orgMailLog.recipients}), 0)` }).from(schema.orgMailLog)
      .where(and(eq(schema.orgMailLog.companyId, c.id), gt(schema.orgMailLog.at, new Date(Date.now() - 86400000))));
    if (Number(n) + recipients > TRIAL_MAIL_PER_DAY) throw new UserError("err_mail_trial_limit");
  }
  const t = (k: "org_mail_footer" | "org_mail_report") => dict[lang][k] ?? dict.en[k];
  const link = siteLink(`/abuse?c=${c.id}`);
  const note = t("org_mail_footer").replaceAll("{company}", c.name);
  const replyTo = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email) ? c.email : undefined;
  await sendMail(to, subject,
    `${text}\n\n--\n${note}${link ? `\n${t("org_mail_report")}: ${link}` : ""}`,
    `${html}<hr style="border:0;border-top:1px solid #dde3ea;margin:24px 0 12px"><p style="font-family:Arial,sans-serif;font-size:12px;line-height:1.5;color:#6b7684">${esc(note)}${link ? `<br><a href="${esc(link)}" style="color:#6b7684">${esc(t("org_mail_report"))}</a>` : ""}</p>`,
    attachments, undefined, { replyTo, fromName: `${c.name} via TAGPILOT` });
  await db.insert(schema.orgMailLog).values({ companyId: c.id, recipients });
}
