import "server-only";
import crypto from "node:crypto";
import nodemailer from "nodemailer";
import { inArray } from "drizzle-orm";
import { getDb, platformSetting, rememberPlatformSetting, schema } from "@/db";

/**
 * The email server: what the platform owner saved in Platform → Email, or else the SMTP_* environment variables.
 * The password is stored encrypted with a key from the server's environment (MAIL_KEY, or CRON_SECRET), so a copy
 * of the database alone does not reveal it.
 */
export type MailSettings = { host: string; port: number; user: string; pass: string; from: string };
const KEYS = ["smtp_host", "smtp_port", "smtp_user", "smtp_pass", "smtp_from"] as const;

function secretKey(): Buffer | null {
  const s = process.env.MAIL_KEY || process.env.CRON_SECRET || (process.env.NODE_ENV === "production" ? "" : "dev-only-mail-key");
  return s ? crypto.createHash("sha256").update(`tagpilot-mail|${s}`).digest() : null;
}
export const canStoreSecrets = () => secretKey() !== null;

function encrypt(text: string) {
  const key = secretKey();
  if (!key) throw new Error("No key to encrypt with");
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return `enc:${Buffer.concat([iv, c.getAuthTag(), data]).toString("base64")}`;
}
function decrypt(value: string) {
  if (!value.startsWith("enc:")) return value;
  const key = secretKey();
  if (!key) return "";
  try {
    const raw = Buffer.from(value.slice(4), "base64");
    const d = crypto.createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
  } catch { return ""; }
}

/** What is saved in Platform → Email (the password only as whether one is saved and can be read), for its page. */
export async function savedMailSettings() {
  await getDb(); // opens the database, which loads the settings
  const pass = platformSetting("smtp_pass");
  return {
    host: platformSetting("smtp_host"), port: platformSetting("smtp_port"), user: platformSetting("smtp_user"), from: platformSetting("smtp_from"),
    hasPass: Boolean(pass), passReadable: !pass || Boolean(decrypt(pass)),
  };
}

/** Saves the email server. An empty password keeps the one saved; `clear` removes everything, back to the environment. */
export async function saveMailSettings(input: { host: string; port: string; user: string; pass: string; from: string; clear?: boolean }) {
  const db = await getDb();
  if (input.clear) {
    await db.delete(schema.platformSettings).where(inArray(schema.platformSettings.key, [...KEYS]));
    for (const k of KEYS) rememberPlatformSetting(k, null);
    return;
  }
  const rows: { key: string; value: string }[] = [
    { key: "smtp_host", value: input.host }, { key: "smtp_port", value: input.port },
    { key: "smtp_user", value: input.user }, { key: "smtp_from", value: input.from },
  ];
  if (input.pass) rows.push({ key: "smtp_pass", value: encrypt(input.pass) });
  for (const r of rows) {
    await db.insert(schema.platformSettings).values({ ...r, updatedAt: new Date() })
      .onConflictDoUpdate({ target: schema.platformSettings.key, set: { value: r.value, updatedAt: new Date() } });
    rememberPlatformSetting(r.key, r.value);
  }
}

/** The server to send through; it reads no database row, so it is safe inside a transaction. */
export async function mailSettings(): Promise<MailSettings | null> {
  await getDb();
  const host = platformSetting("smtp_host");
  if (host) {
    const user = platformSetting("smtp_user");
    return { host, port: Number(platformSetting("smtp_port")) || 587, user, pass: decrypt(platformSetting("smtp_pass")), from: platformSetting("smtp_from") || user };
  }
  if (!process.env.SMTP_HOST) return null;
  return {
    host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), user: process.env.SMTP_USER ?? "",
    pass: process.env.SMTP_PASS ?? "", from: process.env.MAIL_FROM || process.env.SMTP_USER || "",
  };
}

export const mailConfigured = async () => (await mailSettings()) !== null;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const URL_RE = /https?:\/\/[^\s<>"]+/g;

/**
 * The HTML version of a plain email, so links can be clicked in every mail program: an address alone on its line
 * becomes a button (with the address under it), and any other address a link. All text is escaped.
 */
export function mailHtml(text: string) {
  const body = text.split(/\r?\n/).map((line) => {
    const t = line.trim();
    const alone = t.match(URL_RE);
    if (alone && alone[0] === t) {
      return `<p style="margin:18px 0"><a href="${esc(t)}" style="background:#0E7A63;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block">Open in TAGPILOT</a><br><span style="font-size:12px;color:#666">${esc(t)}</span></p>`;
    }
    let out = "", at = 0;
    for (const m of line.matchAll(URL_RE)) { out += esc(line.slice(at, m.index)) + `<a href="${esc(m[0])}">${esc(m[0])}</a>`; at = (m.index ?? 0) + m[0].length; }
    return out + esc(line.slice(at));
  }).join("<br>\n");
  return `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#222">${body}</div>`;
}

/** The site's address for a link in an email, from APP_URL; empty when it is not set, so no broken link is sent. */
export function siteLink(path: string) {
  const base = (process.env.APP_URL || (process.env.NODE_ENV === "production" ? "" : `http://localhost:${process.env.PORT || 3000}`)).replace(/\/$/, "");
  return base ? `${base}${path.startsWith("/") ? path : `/${path}`}` : "";
}

export type Attachment = { filename: string; content: Buffer; contentType: string };

/**
 * Sends one email. Without an email server on a developer's computer the message is printed in the terminal
 * instead, so password reset can still be tried.
 */
export async function sendMail(to: string, subject: string, text: string, html: string, attachments: Attachment[] = [], settings?: MailSettings,
  /** An organisation's email: its name shows as the sender and replies go to it. */ as?: { fromName?: string; replyTo?: string }) {
  const cfg = settings ?? await mailSettings();
  if (!cfg) {
    if (process.env.NODE_ENV === "production") throw new Error("SMTP is not configured");
    console.log(`\n--- email to ${to}${as?.replyTo ? ` (reply to ${as.replyTo})` : ""} (SMTP not configured) ---\n${subject}\n\n${text}\n${attachments.map((a) => `[attachment: ${a.filename}, ${a.content.length} bytes]`).join("\n")}\n---\n`);
    return;
  }
  const transport = nodemailer.createTransport({
    host: cfg.host, port: cfg.port, secure: cfg.port === 465,
    auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000,
  });
  // The address stays TAGPILOT's own, so the email passes the domain's checks; only the name shown changes.
  const address = /<([^>]+)>/.exec(cfg.from)?.[1] ?? cfg.from.trim();
  const from = as?.fromName ? { name: as.fromName.replace(/["<>\r\n]/g, "").slice(0, 120), address } : cfg.from;
  await transport.sendMail({ from, to, subject, text, html, attachments, ...(as?.replyTo ? { replyTo: as.replyTo } : {}) });
}
