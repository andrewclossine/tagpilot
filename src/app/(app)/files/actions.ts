"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { getCtx } from "@/lib/auth";
import type { Ctx } from "@/lib/auth";
import { fail } from "@/lib/actions";
import { isUuid, str } from "@/lib/format";
import { UserError } from "@/lib/ledger";
import { audit } from "@/lib/audit";
import { canManageOwnFolder, canWriteOwnFolders, FILE_TYPES, FOLDER_NAME_MAX, folderArea, isFolder, ownFolder } from "@/lib/myfiles";
import { MAX_UPLOAD, saveAttachment } from "@/lib/storage";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const thisMonth = () => new Date().toISOString().slice(0, 7);

/** The files of an upload form, checked: 1 to 20, each small enough and of a type My Files keeps. */
function filesOf(fd: FormData) {
  const files = fd.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) throw new UserError("err_file_required");
  if (files.length > 20) throw new UserError("err_mf_too_many");
  for (const f of files) {
    if (f.size > MAX_UPLOAD) throw new UserError("err_file_size");
    if (!FILE_TYPES.includes(f.type)) throw new UserError("err_mf_type");
  }
  return files;
}

/**
 * Puts one or more files into a month of a folder, or into a folder of the organisation's own (folder "custom" with
 * its id). Only people who may change that part of the books can.
 */
export async function uploadToFolder(fd: FormData) {
  const ctx = await getCtx();
  const folder = str(fd, "folder"), month = str(fd, "month"), folderId = str(fd, "folderId");
  const own = folder === "custom";
  const back = own ? (isUuid(folderId) ? `/files/f/${folderId}` : "/files") : isFolder(folder) && MONTH.test(month) ? `/files/${folder}/${month}` : "/files";
  try {
    const db = await getDb();
    if (own) {
      if (!isUuid(folderId) || !(await ownFolder(ctx, folderId))) throw new UserError("err_not_found");
      if (!canWriteOwnFolders(ctx)) throw new UserError("err_no_access");
    } else {
      if (!isFolder(folder) || !MONTH.test(month)) throw new UserError("err_not_found");
      if (!ctx.can(folderArea(folder), "write")) throw new UserError("err_no_access");
    }
    const files = filesOf(fd);
    for (const f of files) {
      const { id } = await saveAttachment(ctx.company.id, ctx.user.id, f);
      await db.insert(schema.fileUploads).values(own
        ? { companyId: ctx.company.id, folder: "custom", customFolderId: folderId, month: thisMonth(), attachmentId: id, uploadedBy: ctx.user.id }
        : { companyId: ctx.company.id, folder: folder as Exclude<typeof folder, "custom">, month, attachmentId: id, uploadedBy: ctx.user.id });
    }
    await audit(db, ctx.company.id, ctx.user.id, "upload", "my_files", own ? `folder:${folderId}` : `${folder}/${month}`, { files: files.length });
  } catch (e) { fail(e, back); }
  revalidatePath(back);
  redirect(`${back}?saved=1`);
}

/** Takes a file someone put in a folder out again. Documents the system keeps are not deleted from here. */
export async function deleteUpload(fd: FormData) {
  const ctx = await getCtx();
  const id = str(fd, "id");
  let back = "/files";
  try {
    if (!isUuid(id)) throw new UserError("err_not_found");
    const db = await getDb();
    const [u] = await db.select({ u: schema.fileUploads, name: schema.attachments.fileName }).from(schema.fileUploads)
      .innerJoin(schema.attachments, eq(schema.attachments.id, schema.fileUploads.attachmentId))
      .where(and(eq(schema.fileUploads.id, id), eq(schema.fileUploads.companyId, ctx.company.id)));
    if (!u) throw new UserError("err_not_found");
    const own = u.u.folder === "custom";
    back = own ? `/files/f/${u.u.customFolderId}` : `/files/${u.u.folder}/${u.u.month}`;
    if (own ? !canWriteOwnFolders(ctx) : !ctx.can(folderArea(u.u.folder as Exclude<typeof u.u.folder, "custom">), "write")) throw new UserError("err_no_access");
    // The upload row goes with its file; the stored bytes stay with the attachment record, which nothing else uses.
    await db.delete(schema.fileUploads).where(eq(schema.fileUploads.id, id));
    await audit(db, ctx.company.id, ctx.user.id, "delete", "my_files", own ? `folder:${u.u.customFolderId}` : `${u.u.folder}/${u.u.month}`, { file: u.name });
  } catch (e) { fail(e, back); }
  revalidatePath(back);
  redirect(`${back}?saved=1`);
}

// ---------- folders of the organisation's own ----------

/** A folder name: trimmed, single spaces, 1 to 60 characters, and not already used by another folder. */
async function folderName(ctx: Ctx, raw: string, except?: string) {
  const name = raw.replace(/\s+/g, " ").trim();
  if (!name || name.length > FOLDER_NAME_MAX || /[\\/:*?"<>|]/.test(name)) throw new UserError("err_mf_folder_name");
  const db = await getDb();
  const [taken] = await db.select({ id: schema.fileFolders.id }).from(schema.fileFolders)
    .where(and(eq(schema.fileFolders.companyId, ctx.company.id), sql`lower(${schema.fileFolders.name}) = ${name.toLowerCase()}`, ...(except ? [ne(schema.fileFolders.id, except)] : [])));
  if (taken) throw new UserError("err_mf_folder_taken");
  return name;
}

/** Makes a new folder of the organisation's own, then opens it. */
export async function createFolder(fd: FormData) {
  const ctx = await getCtx();
  let id = "";
  try {
    if (!canWriteOwnFolders(ctx)) throw new UserError("err_no_access");
    const name = await folderName(ctx, str(fd, "name"));
    const db = await getDb();
    [{ id }] = await db.insert(schema.fileFolders).values({ companyId: ctx.company.id, name, createdBy: ctx.user.id }).returning({ id: schema.fileFolders.id });
    await audit(db, ctx.company.id, ctx.user.id, "create", "my_files", `folder:${id}`, { name });
  } catch (e) { fail(e, "/files"); }
  revalidatePath("/files");
  redirect(`/files/f/${id}?created=1`);
}

/** Renames a folder of the organisation's own: the person who made it, or an administrator. */
export async function renameFolder(fd: FormData) {
  const ctx = await getCtx();
  const id = str(fd, "id"), back = isUuid(id) ? `/files/f/${id}` : "/files";
  try {
    const f = isUuid(id) ? await ownFolder(ctx, id) : undefined;
    if (!f) throw new UserError("err_not_found");
    if (!canManageOwnFolder(ctx, f)) throw new UserError("err_no_access");
    const name = await folderName(ctx, str(fd, "name"), id);
    const db = await getDb();
    await db.update(schema.fileFolders).set({ name }).where(eq(schema.fileFolders.id, id));
    await audit(db, ctx.company.id, ctx.user.id, "update", "my_files", `folder:${id}`, { from: f.name, to: name });
  } catch (e) { fail(e, back); }
  revalidatePath("/files");
  redirect(`${back}?saved=1`);
}

/** Deletes an empty folder of the organisation's own. Files are never deleted with a folder: take them out first. */
export async function deleteFolder(fd: FormData) {
  const ctx = await getCtx();
  const id = str(fd, "id"), back = isUuid(id) ? `/files/f/${id}` : "/files";
  try {
    const f = isUuid(id) ? await ownFolder(ctx, id) : undefined;
    if (!f) throw new UserError("err_not_found");
    if (!canManageOwnFolder(ctx, f)) throw new UserError("err_no_access");
    const db = await getDb();
    const [file] = await db.select({ id: schema.fileUploads.id }).from(schema.fileUploads).where(eq(schema.fileUploads.customFolderId, id)).limit(1);
    if (file) throw new UserError("err_mf_folder_not_empty");
    await db.delete(schema.fileFolders).where(eq(schema.fileFolders.id, id));
    await audit(db, ctx.company.id, ctx.user.id, "delete", "my_files", `folder:${id}`, { name: f.name });
  } catch (e) { fail(e, back); }
  revalidatePath("/files");
  redirect("/files?deleted=1");
}
