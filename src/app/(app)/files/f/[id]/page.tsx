import Link from "next/link";
import { notFound } from "next/navigation";
import { getCtx } from "@/lib/auth";
import { getI18n } from "@/lib/i18n";
import { sp, type SearchParams } from "@/lib/actions";
import { isUuid } from "@/lib/format";
import { canManageOwnFolder, canSeeOwnFolders, canWriteOwnFolders, FOLDER_NAME_MAX, ownFolder, ownFolderFiles } from "@/lib/myfiles";
import { ConfirmButton } from "@/components/editors";
import { Empty, ErrorNote, PageHead } from "@/components/ui";
import { UploadForm } from "../../UploadForm";
import { deleteFolder, deleteUpload, renameFolder } from "../../actions";

export const metadata = { title: "My Files" };

/** A folder the organisation made for itself: its files, to open, download or add to; renamed or deleted by its maker. */
export default async function OwnFolderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const ctx = await getCtx();
  if (!canSeeOwnFolders(ctx)) notFound();
  const folder = await ownFolder(ctx, id);
  if (!folder) notFound();
  const { t, err } = await getI18n();
  const q = await sp(searchParams);
  const files = await ownFolderFiles(ctx, id);
  const canWrite = canWriteOwnFolders(ctx), canManage = canManageOwnFolder(ctx, folder);
  const year = new Date().getFullYear();
  return (
    <div className="stack">
      <PageHead title={folder.name}>
        {files.length ? <a className="btn" href={`/api/files/zip?folderId=${id}`} download>{t("mf_download_folder")}</a> : null}
        <Link className="btn ghost" href="/files">{t("back")}</Link>
      </PageHead>
      <ErrorNote message={err(q("error"))} />
      {q("created") ? <div className="note ok small">{t("mf_folder_created")}</div> : q("saved") ? <div className="note ok small">{t("saved")}</div> : null}
      <div className="panel">
        {files.length ? (
          <div className="tbl-wrap"><table>
            <thead><tr><th>{t("mf_name")}</th><th>{t("date")}</th><th /></tr></thead>
            <tbody>
              {files.map((f) => (
                <tr key={f.id}>
                  <td><a href={f.href} target="_blank" rel="noopener">{f.name}</a></td>
                  <td className="small">{f.date}</td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    <a className="btn sm" href={f.href} download>{t("mf_download")}</a>
                    {canWrite ? (
                      <form action={deleteUpload} style={{ display: "inline" }}><input type="hidden" name="id" value={f.uploadId} />
                        <ConfirmButton className="btn sm ghost danger" confirmLabel={t("confirm")}>{t("delete")}</ConfirmButton></form>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        ) : <Empty>{t("mf_folder_empty")}</Empty>}
      </div>
      {canWrite ? <UploadForm t={t} folder="custom" folderId={id} year={year} /> : null}
      {canManage ? (
        <div className="panel stack">
          <h2>{t("mf_folder_settings")}</h2>
          <form action={renameFolder} className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
            <input type="hidden" name="id" value={id} />
            <label className="f" style={{ flex: "1 1 260px", margin: 0 }}>{t("mf_folder_name")}
              <input id="mf-rename" name="name" defaultValue={folder.name} maxLength={FOLDER_NAME_MAX} required /></label>
            <button type="submit" className="btn">{t("mf_rename")}</button>
          </form>
          <form action={deleteFolder} className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <input type="hidden" name="id" value={id} />
            <ConfirmButton className="btn ghost danger" confirmLabel={t("confirm")}>{t("mf_delete_folder")}</ConfirmButton>
            <span className="small muted">{t("mf_delete_folder_help")}</span>
          </form>
        </div>
      ) : null}
    </div>
  );
}
