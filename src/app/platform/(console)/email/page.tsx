import { getI18n } from "@/lib/i18n";
import { requirePlatformOwner } from "@/lib/platform";
import { sp, type SearchParams } from "@/lib/actions";
import { canStoreSecrets, savedMailSettings } from "@/lib/mail";
import { ConfirmButton } from "@/components/editors";
import { ErrorNote, PageHead } from "@/components/ui";
import { clearMailAction, saveMailAction, testMailAction } from "../../actions";
import { PasswordInput } from "@/components/PasswordInput";

export const metadata = { title: "Email" };

/**
 * The email server the whole site sends through: password resets, approval requests, reports and invoices.
 * The password is never shown again once saved; an empty password field keeps it.
 */
export default async function EmailSettingsPage({ searchParams }: { searchParams: SearchParams }) {
  const owner = await requirePlatformOwner();
  const { t, err } = await getI18n();
  const q = await sp(searchParams);
  const m = await savedMailSettings();
  const canSave = canStoreSecrets();
  const source = m.host ? "saved" : process.env.SMTP_HOST ? "env" : "none";
  return (
    <div className="stack" style={{ maxWidth: 760 }}>
      <PageHead title={t("ml_title")} />
      <div className="small muted">{t("ml_help")}</div>
      <ErrorNote message={err(q("error"))} />
      {q("testerr") ? <div className="note bad" role="alert">{t("err_mail_test")} {q("testerr")}</div> : null}
      {q("saved") ? <div className="note ok small">{t("saved")}</div> : null}
      {q("tested") ? <div className="note ok small">{t("ml_test_sent").replace("{email}", owner.email)}</div> : null}
      <div className={`note small ${source === "none" ? "warn" : "ok"}`}>{t(`ml_source_${source}`)}</div>
      {!canSave ? <div className="note warn small">{t("ml_no_key")}</div> : null}
      {m.hasPass && !m.passReadable ? <div className="note warn small">{t("ml_pass_unreadable")}</div> : null}

      <form action={saveMailAction} className="panel stack" autoComplete="off">
        <div className="fields">
          <label className="f">{t("ml_host")}<input id="ml-host" name="host" defaultValue={m.host} placeholder="smtp-relay.brevo.com" required disabled={!canSave} /></label>
          <label className="f" style={{ maxWidth: 140 }}>{t("ml_port")}<input id="ml-port" name="port" className="num" inputMode="numeric" defaultValue={m.port || "587"} required disabled={!canSave} /></label>
        </div>
        <div className="fields">
          <label className="f">{t("ml_user")}<input id="ml-user" name="user" defaultValue={m.user} autoComplete="off" disabled={!canSave} /></label>
          <label className="f">{t("ml_pass")}
            <PasswordInput id="ml-pass" name="pass" autoComplete="new-password" placeholder={m.hasPass && m.passReadable ? t("ml_pass_keep") : ""} disabled={!canSave} show={t("pw_show")} hide={t("pw_hide")} /></label>
        </div>
        <label className="f">{t("ml_from")}<input id="ml-from" name="from" defaultValue={m.from} placeholder="TAGPILOT <no-reply@tagpilotsolution.com>" disabled={!canSave} /></label>
        <div className="small muted">{t("ml_from_help")}</div>
        <div><button type="submit" className="btn primary" disabled={!canSave}>{t("ml_save")}</button></div>
      </form>

      {source !== "none" ? (
        <div className="row">
          <form action={testMailAction}><button type="submit" className="btn">{t("ml_test").replace("{email}", owner.email)}</button></form>
          {m.host ? (
            <form action={clearMailAction}><ConfirmButton className="btn ghost danger" confirmLabel={t("confirm")}>{t("ml_clear")}</ConfirmButton></form>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
