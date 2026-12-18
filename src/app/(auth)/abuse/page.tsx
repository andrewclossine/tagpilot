import Link from "next/link";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { getI18n } from "@/lib/i18n";
import { isUuid } from "@/lib/format";
import { sp, type SearchParams } from "@/lib/actions";
import { ErrorNote } from "@/components/ui";
import { Logo } from "@/components/Logo";
import { reportAbuse } from "./actions";

export const metadata = { title: "Report misuse" };

/** The page every email sent in an organisation's name links to, to report it. */
export default async function AbusePage({ searchParams }: { searchParams: SearchParams }) {
  const { t, err } = await getI18n();
  const q = await sp(searchParams);
  const c = q("c");
  const [company] = isUuid(c) ? await (await getDb()).select({ name: schema.companies.name }).from(schema.companies).where(eq(schema.companies.id, c)) : [];
  return (
    <div className="auth">
      <form action={reportAbuse} className="panel stack">
        <Logo size={34} />
        <h1>{t("abuse_title")}</h1>
        <ErrorNote message={err(q("error"))} />
        {q("sent") ? <div className="note ok small">{t("abuse_sent")}</div> : (
          <>
            <p className="muted small" style={{ margin: 0 }}>{t("abuse_help")}</p>
            <input type="hidden" name="c" value={company ? c : ""} />
            <div className="f">{t("abuse_from")}<b style={{ display: "block", marginTop: 4 }}>{company?.name ?? t("abuse_unknown")}</b></div>
            <label className="f">{t("abuse_message")}<textarea id="ab-message" name="message" rows={6} minLength={10} maxLength={3000} required /><span className="small muted">{t("abuse_message_help")}</span></label>
            <label className="f">{t("abuse_email")}<input id="ab-email" name="email" type="email" autoComplete="email" /></label>
            <label className="hp" aria-hidden="true">Website<input name="website" tabIndex={-1} autoComplete="off" /></label>
            <button type="submit" className="btn primary">{t("abuse_send")}</button>
          </>
        )}
        <div className="small"><Link href="/">TAGPILOT</Link></div>
      </form>
    </div>
  );
}
