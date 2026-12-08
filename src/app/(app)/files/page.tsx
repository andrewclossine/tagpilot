import Link from "next/link";
import { getCtx } from "@/lib/auth";
import { getI18n } from "@/lib/i18n";
import { sp, type SearchParams } from "@/lib/actions";
import { canSeeOwnFolders, canWriteOwnFolders, folderFiles, FOLDER_NAME_MAX, myFolders, ownFolders } from "@/lib/myfiles";
import { ErrorNote, PageHead } from "@/components/ui";
import { getDb } from "@/db";
import { storageLimit, storageUsed } from "@/lib/storage";
import { FolderIcon } from "./FolderIcon";
import { createFolder } from "./actions";

export const metadata = { title: "My Files" };

/** The folders of My Files, with how many files each holds this year. */
export default async function FilesPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await getCtx();
  const { t, err } = await getI18n();
  const q = await sp(searchParams);
  const thisYear = new Date().getFullYear();
  const year = /^\d{4}$/.test(q("year")) ? Number(q("year")) : thisYear;
  const folders = myFolders(ctx);
  const counts = await Promise.all(folders.map(async (f) => (await folderFiles(ctx, f.key, `${year}-01`, `${year}-12`)).length));
  // Folders the organisation made for itself: all their files, whatever the year.
  const own = canSeeOwnFolders(ctx) ? await ownFolders(ctx) : [];
  const canMake = canWriteOwnFolders(ctx);
  // Storage used against the My Files package.
  const db = await getDb();
  const [used, limit] = await Promise.all([storageUsed(db, ctx.company.id), storageLimit(db, ctx.company.id)]);
  // Whole numbers without ".0", as the packages are sold: 50 GB, 2 TB.
  const size = (b: number) => (b >= 1024 ** 4 ? `${+(b / 1024 ** 4).toFixed(2)} TB` : b >= 1024 ** 3 ? `${+(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`);
  const share = limit ? Math.min(1, used / limit) : 1;
  return (
    <div className="stack">
      <PageHead title={t("mf_title")}>
        <div className="row" style={{ gap: 6 }}>
          <Link className="btn sm ghost" href={`/files?year=${year - 1}`} aria-label={t("mf_prev_year")}>←</Link>
          <b>{year}</b>
          {year < thisYear ? <Link className="btn sm ghost" href={`/files?year=${year + 1}`} aria-label={t("mf_next_year")}>→</Link> : null}
        </div>
      </PageHead>
      <div className="panel stack" style={{ gap: 6 }}>
        <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <span className="small">{t("mf_storage_used").replace("{used}", size(used)).replace("{limit}", size(limit))}</span>
          {ctx.isAdmin ? <Link className="small" href="/billing">{t("mf_storage_more")}</Link> : null}
        </div>
        <div className="mf-storage"><i style={{ width: `${Math.round(share * 100)}%`, background: share > 0.9 ? "var(--bad)" : "var(--app-files)" }} /></div>
      </div>
      <ErrorNote message={err(q("error"))} />
      {q("deleted") ? <div className="note ok small">{t("mf_folder_deleted")}</div> : null}
      <div className="small muted">{t("mf_help")}</div>
      {folders.length ? (
        <div className="mf-grid">
          {folders.map((f, i) => (
            <Link key={f.key} href={`/files/${f.key}?year=${year}`} className="mf-folder">
              <FolderIcon />
              <b>{t(`mf_f_${f.key}` as never)}</b>
              <span className="small muted">{t("mf_count").replace("{n}", String(counts[i]))}</span>
            </Link>
          ))}
        </div>
      ) : <div className="note warn">{t("err_no_access")}</div>}
      {canSeeOwnFolders(ctx) ? (
        <>
          <h2 style={{ margin: "8px 0 0" }}>{t("mf_own_title")}</h2>
          <div className="small muted">{t("mf_own_help")}</div>
          {own.length ? (
            <div className="mf-grid">
              {own.map((f) => (
                <Link key={f.id} href={`/files/f/${f.id}`} className={`mf-folder${f.files ? "" : " empty"}`}>
                  <FolderIcon />
                  <b>{f.name}</b>
                  <span className="small muted">{t("mf_count").replace("{n}", String(f.files))}</span>
                </Link>
              ))}
            </div>
          ) : null}
          {canMake ? (
            <form action={createFolder} className="panel row" style={{ gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
              <label className="f" style={{ flex: "1 1 260px", margin: 0 }}>{t("mf_new_folder")}
                <input id="mf-new-folder" name="name" maxLength={FOLDER_NAME_MAX} required placeholder={t("mf_folder_name_ph")} /></label>
              <button type="submit" className="btn primary">{t("mf_create_folder")}</button>
            </form>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
