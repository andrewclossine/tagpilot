import { getDb } from "@/db";
import { getCtx, type Ctx } from "@/lib/auth";
import { isUuid } from "@/lib/format";
import { UserError } from "@/lib/ledger";
import { buildInvoicePdf, buildProformaPdf } from "@/lib/pdf-data";
import { incomingDocument } from "@/lib/trade-links";

/**
 * An invoice or proforma a supplier on TAGPILOT addressed to this organisation, printed as the supplier prints it:
 * the supplier's letterhead and numbers. Only an organisation the document was sent to can open it.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const ctx = await getCtx();
  const { kind, id } = await params;
  if ((kind !== "invoice" && kind !== "proforma") || !isUuid(id) || !(ctx.can("purchases") || ctx.can("procurement"))) return new Response("Not found", { status: 404 });
  const db = await getDb();
  const row = await incomingDocument(db, ctx.company.id, kind, id);
  if (!row) return new Response("Not found", { status: 404 });
  const seller = { ...ctx, company: row.seller } as Ctx;
  try {
    const { pdf, filename } = kind === "invoice" ? await buildInvoicePdf(seller, id) : await buildProformaPdf(seller, id);
    return new Response(new Uint8Array(pdf), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${filename}"`, "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    if (e instanceof UserError) return new Response("Not found", { status: 404 });
    throw e;
  }
}
