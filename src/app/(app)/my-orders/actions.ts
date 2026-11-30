"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { requireWrite } from "@/lib/auth";
import { fail } from "@/lib/actions";
import { getI18n } from "@/lib/i18n";
import { isIsoDate, isUuid, parseAmount, str, today } from "@/lib/format";
import { UserError } from "@/lib/ledger";
import { deliverOrder, invoiceDelivery, voidDelivery } from "@/lib/trade-links";

/** Sends goods against a purchase order a customer on TAGPILOT issued to this organisation (lib/trade-links). */
export async function deliverAction(fd: FormData) {
  const ctx = await requireWrite("sales");
  const id = str(fd, "orderId");
  let delivery = "";
  try {
    if (!isUuid(id)) throw new UserError("err_not_found");
    const date = str(fd, "date") || today();
    if (!isIsoDate(date)) throw new UserError("err_required");
    const items = fd.getAll("itemId").map(String), qty = fd.getAll("quantity").map(String);
    const lines = fd.getAll("orderLineId").map(String).map((orderLineId, i) => ({ orderLineId, itemId: items[i] ?? "", quantity: parseAmount(qty[i]) }))
      .filter((l) => l.quantity > 0);
    if (lines.some((l) => !isUuid(l.itemId))) throw new UserError("err_dn_stock_item");
    const db = await getDb();
    delivery = await db.transaction((tx) => deliverOrder(tx, ctx, id, { date, notes: str(fd, "notes"), lines }));
  } catch (e) { fail(e, `/my-orders/${id}#deliver`); }
  revalidatePath(`/my-orders/${id}`);
  redirect(`/sales/deliveries/${delivery}`);
}

export async function invoiceDeliveryAction(fd: FormData) {
  const ctx = await requireWrite("sales");
  const id = str(fd, "id");
  let invoice = "";
  try {
    if (!isUuid(id)) throw new UserError("err_not_found");
    const db = await getDb();
    invoice = await db.transaction((tx) => invoiceDelivery(tx, ctx, id));
  } catch (e) { fail(e, `/sales/deliveries/${id}`); }
  redirect(`/sales/invoices/${invoice}`);
}

export async function voidDeliveryAction(fd: FormData) {
  const ctx = await requireWrite("sales");
  const id = str(fd, "id");
  const { t } = await getI18n();
  try {
    if (!isUuid(id)) throw new UserError("err_not_found");
    const db = await getDb();
    await db.transaction((tx) => voidDelivery(tx, ctx, id, t("dn_st_void")));
  } catch (e) { fail(e, `/sales/deliveries/${id}`); }
  revalidatePath(`/sales/deliveries/${id}`);
  redirect(`/sales/deliveries/${id}`);
}
