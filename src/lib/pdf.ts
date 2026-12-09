import "server-only";
import PDFDocument from "pdfkit";
import type { PayrollComponent, PayslipRow } from "@/db/schema";
import { money as fmt, type Lang } from "./format";
import { trimSignature } from "./signature";

// The built-in PDF fonts lack the narrow spaces French number formatting uses; plain spaces print the same.
const amount = (n: number, lang: Lang) => fmt(n, lang, 2).replace(/[  ]/g, " ");

const BLUE = "#1d4ed8", INK = "#121c2e", MUTED = "#56647a", LINE = "#d3dbe8", SOFT = "#eef3fd";

type Company = {
  name: string; registrationNo: string; tin: string; address: string; city: string; country: string; phone: string; email: string; currency: string;
  logo?: Buffer | null; // PNG or JPEG
};

function render(build: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 50, info: { Producer: "TAGPILOT", Creator: "TAGPILOT" } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    build(doc);
    doc.end();
  });
}

/** The TAGPILOT mark, drawn as vectors so it stays sharp when printed. */
function mark(doc: PDFKit.PDFDocument, x: number, y: number, size: number) {
  const s = size / 40;
  doc.save().translate(x, y).scale(s);
  doc.roundedRect(0, 0, 40, 40, 10).fill(BLUE);
  doc.lineWidth(3.2).lineCap("round").lineJoin("round").moveTo(8, 29).lineTo(16, 21.5).lineTo(21, 25.5).lineTo(29.5, 15).stroke("#ffffff");
  doc.polygon([24.2, 12.6], [32.6, 11.4], [31.4, 19.8]).fill("#ffffff");
  doc.circle(8, 29, 2.4).fill("#93c5fd");
  doc.restore();
}

/** Company block on the left, document title and number on the right, then a blue rule. */
function header(doc: PDFKit.PDFDocument, c: Company, title: string, lines: [string, string][]) {
  const top = 50;
  let nameY = top;
  if (c.logo) {
    // A logo that cannot be read must not stop the document; it is simply left out.
    try { doc.image(c.logo, 50, top, { fit: [150, 50] }); nameY = top + 58; } catch (e) { console.error("Logo not embedded", e); }
  }
  doc.fillColor(INK).font("Helvetica-Bold").fontSize(16).text(c.name, 50, nameY, { width: 280 });
  doc.font("Helvetica").fontSize(9).fillColor(MUTED);
  const info = [
    [c.address, c.city, c.country].filter(Boolean).join(", "),
    [c.phone, c.email].filter(Boolean).join(" · "),
    c.registrationNo ? `Reg. No ${c.registrationNo}` : "", c.tin ? `Tax ID ${c.tin}` : "",
  ].filter(Boolean);
  for (const l of info) doc.text(l, { width: 280 });
  const leftEnd = doc.y; // the right-hand block moves doc.y, so remember where the company details end
  doc.font("Helvetica-Bold").fontSize(20).fillColor(BLUE).text(title.toUpperCase(), 330, top, { width: 215, align: "right" });
  // A long title takes two lines; the number and date go below it.
  const titleEnd = doc.y;
  doc.font("Helvetica").fontSize(9);
  let y = Math.max(top + 28, titleEnd + 6);
  for (const [k, v] of lines) {
    doc.fillColor(MUTED).text(k, 330, y, { width: 105, align: "right" });
    doc.fillColor(INK).font("Helvetica-Bold").text(v, 440, y, { width: 105, align: "right" }).font("Helvetica");
    y += 14;
  }
  const below = Math.max(leftEnd, y) + 14;
  doc.moveTo(50, below).lineTo(545, below).lineWidth(2).strokeColor(BLUE).stroke();
  doc.y = below + 16;
}

function footer(doc: PDFKit.PDFDocument, note: string) {
  // The footer sits inside the bottom margin; lift the margin so PDFKit does not start a new page for it.
  doc.page.margins.bottom = 0;
  const y = doc.page.height - 60;
  doc.moveTo(50, y).lineTo(545, y).lineWidth(0.5).strokeColor(LINE).stroke();
  mark(doc, 50, y + 10, 14);
  doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(note, 70, y + 13, { width: 475, lineBreak: false });
}

type Col = { label: string; width: number; align?: "left" | "right" | "center" };

function table(doc: PDFKit.PDFDocument, cols: Col[], rows: string[][]) {
  const x0 = 50;
  let y = doc.y;
  doc.font("Helvetica-Bold").fontSize(8);
  // Long headings wrap, so the band is as tall as the tallest of them.
  const headH = Math.max(...cols.map((c) => doc.heightOfString(c.label.toUpperCase() || " ", { width: c.width - 12 }))) + 12;
  doc.rect(x0, y, 495, headH).fill(SOFT);
  doc.fillColor(MUTED);
  let x = x0 + 6;
  for (const c of cols) { doc.text(c.label.toUpperCase(), x, y + 6, { width: c.width - 12, align: c.align ?? "left" }); x += c.width; }
  y += headH + 4;
  doc.font("Helvetica").fontSize(9.5).fillColor(INK);
  for (const r of rows) {
    const h = Math.max(...r.map((v, i) => doc.heightOfString(v, { width: cols[i].width - 12 }))) + 8;
    if (y + h > doc.page.height - 120) { doc.addPage(); y = 50; }
    x = x0 + 6;
    r.forEach((v, i) => { doc.text(v, x, y + 3, { width: cols[i].width - 12, align: cols[i].align ?? "left" }); x += cols[i].width; });
    y += h;
    doc.moveTo(x0, y).lineTo(x0 + 495, y).lineWidth(0.5).strokeColor(LINE).stroke();
  }
  doc.y = y + 10;
}

/** Label-value lines aligned to the right edge; `strong` lines are bold and set on a tinted band. */
function totals(doc: PDFKit.PDFDocument, lines: { label: string; value: string; strong?: boolean }[]) {
  let y = doc.y;
  for (const l of lines) {
    if (l.strong) doc.rect(320, y - 4, 225, 20).fill(SOFT);
    doc.font(l.strong ? "Helvetica-Bold" : "Helvetica").fontSize(l.strong ? 11 : 9.5).fillColor(l.strong ? INK : MUTED)
      .text(l.label, 326, y, { width: 110 }).fillColor(INK).text(l.value, 430, y, { width: 109, align: "right" });
    y += l.strong ? 24 : 16;
  }
  doc.y = y + 6;
}

export type InvoicePdfData = {
  company: Company; lang: Lang;
  labels: Record<"title" | "number" | "date" | "due" | "billTo" | "description" | "qty" | "price" | "vat" | "amount" | "subtotal" | "total" | "paid" | "balance" | "notes" | "footer" | "tin", string>;
  invoice: { number: string; date: string; dueDate: string; subtotal: number; vat: number; total: number; amountPaid: number; notes: string };
  customer: { name: string; tin: string; address: string; email: string; phone: string };
  lines: { description: string; quantity: number; unitPrice: number; vatApplies: boolean; amount: number }[];
  vatRate: number;
  /** A proforma prints who signed it for the organisation, or an empty line to sign on paper. */
  signature?: { label: string; name: string; title: string; at: string; image: string | null; electronically: string };
};

export function invoicePdf(d: InvoicePdfData): Promise<Buffer> {
  const m = (n: number) => amount(n, d.lang);
  const cur = d.company.currency;
  return render((doc) => {
    header(doc, d.company, d.labels.title, [[d.labels.number, d.invoice.number], [d.labels.date, d.invoice.date], [d.labels.due, d.invoice.dueDate]]);
    doc.font("Helvetica-Bold").fontSize(8).fillColor(MUTED).text(d.labels.billTo.toUpperCase(), 50);
    doc.font("Helvetica-Bold").fontSize(11).fillColor(INK).text(d.customer.name);
    doc.font("Helvetica").fontSize(9).fillColor(MUTED);
    for (const l of [d.customer.address, [d.customer.phone, d.customer.email].filter(Boolean).join(" · "), d.customer.tin ? `${d.labels.tin} ${d.customer.tin}` : ""]) if (l) doc.text(l);
    doc.moveDown(1.2);
    table(doc, [
      { label: d.labels.description, width: 215 }, { label: d.labels.qty, width: 50, align: "right" },
      { label: d.labels.price, width: 90, align: "right" }, { label: d.labels.vat, width: 45, align: "center" },
      { label: `${d.labels.amount} (${cur})`, width: 95, align: "right" },
    ], d.lines.map((l) => [l.description, String(l.quantity), m(l.unitPrice), l.vatApplies ? `${d.vatRate}%` : "-", m(l.amount)]));
    totals(doc, [
      { label: d.labels.subtotal, value: m(d.invoice.subtotal) },
      { label: `${d.labels.vat} ${d.vatRate}%`, value: m(d.invoice.vat) },
      { label: `${d.labels.total} ${cur}`, value: m(d.invoice.total), strong: true },
      ...(d.invoice.amountPaid ? [{ label: d.labels.paid, value: m(d.invoice.amountPaid) }, { label: `${d.labels.balance} ${cur}`, value: m(d.invoice.total - d.invoice.amountPaid), strong: true }] : []),
    ]);
    if (d.invoice.notes) {
      doc.moveDown(0.5).font("Helvetica-Bold").fontSize(8).fillColor(MUTED).text(d.labels.notes.toUpperCase(), 50);
      doc.font("Helvetica").fontSize(9.5).fillColor(INK).text(d.invoice.notes, { width: 495 });
    }
    if (d.signature) {
      const s = d.signature;
      doc.moveDown(1.5);
      // The signature block stays whole, on a new page if it would not fit.
      if (doc.y > doc.page.height - 170) doc.addPage();
      const x = 345, y = doc.y;
      doc.font("Helvetica-Bold").fontSize(8).fillColor(MUTED).text(s.label.toUpperCase(), x, y, { width: 195 });
      if (s.image) {
        try { doc.image(Buffer.from(trimSignature(s.image).split(",")[1], "base64"), x, y + 14, { fit: [190, 52], align: "center", valign: "center" }); } catch { /* the name stands */ }
      }
      doc.moveTo(x, y + 70).lineTo(x + 195, y + 70).lineWidth(0.5).strokeColor(LINE).stroke();
      doc.font("Helvetica-Bold").fontSize(9.5).fillColor(INK).text(s.name || " ", x, y + 75, { width: 195 });
      if (s.title) doc.font("Helvetica").fontSize(8.5).fillColor(INK).text(s.title, x, doc.y, { width: 195 });
      doc.font("Helvetica").fontSize(8).fillColor(MUTED).text([s.at, s.image ? s.electronically : ""].filter(Boolean).join(" · ") || " ", x, doc.y + 1, { width: 195 });
      doc.x = 50;
    }
    footer(doc, d.labels.footer);
  });
}

export type PayslipPdfData = {
  company: Company; lang: Lang; month: string;
  labels: Record<"title" | "month" | "employee" | "position" | "gross" | "deductions" | "other" | "net" | "employer" | "footer", string>;
  row: PayslipRow; components: PayrollComponent[];
};

export function payslipPdf(d: PayslipPdfData): Promise<Buffer> {
  const m = (n: number) => amount(n, d.lang);
  const cur = d.company.currency, r = d.row;
  return render((doc) => {
    header(doc, d.company, d.labels.title, [[d.labels.month, d.month]]);
    doc.font("Helvetica-Bold").fontSize(8).fillColor(MUTED).text(d.labels.employee.toUpperCase(), 50);
    doc.font("Helvetica-Bold").fontSize(12).fillColor(INK).text(r.name);
    if (r.position) doc.font("Helvetica").fontSize(9.5).fillColor(MUTED).text(`${d.labels.position}: ${r.position}`);
    doc.moveDown(1.2);
    const emp = d.components.filter((c) => c.kind === "employee"), er = d.components.filter((c) => c.kind === "employer");
    table(doc, [{ label: d.labels.deductions, width: 345 }, { label: cur, width: 150, align: "right" }], [
      [d.labels.gross, m(r.gross)],
      ...emp.map((c) => [`${c.name}${c.method === "percent" ? ` (${c.rate}%)` : ""}`, `-${m(r.deductions[c.code] ?? 0)}`]),
      ...(r.otherDeduction ? [[d.labels.other, `-${m(r.otherDeduction)}`]] : []),
    ]);
    totals(doc, [{ label: `${d.labels.net} ${cur}`, value: m(r.net), strong: true }]);
    if (er.length) {
      doc.moveDown(0.5).font("Helvetica-Bold").fontSize(8).fillColor(MUTED).text(d.labels.employer.toUpperCase(), 50);
      doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(er.map((c) => `${c.name}: ${m(r.employer[c.code] ?? 0)}`).join("   ·   "), { width: 495 });
    }
    footer(doc, d.labels.footer);
  });
}

export type VoucherPdfData = {
  company: Company; lang: Lang;
  labels: Record<"title" | "number" | "projectCode" | "date" | "status" | "project" | "line" | "payee" | "amountRequested" | "activityBudget" | "previousExecution" | "totalExecution" | "balance" | "description" | "signature" | "signedElectronically" | "total" | "footer", string>;
  voucher: { number: string; date: string; status: string; amount: number; description: string; payee: string };
  lines: { code: string; title: string; budget: number; previous: number; amount: number }[];
  signatures: { label: string; name: string; at: string; image: string | null }[];
  project: string; projectCode: string;
};

/** The fund request: what is asked for, where it leaves each budget line, and the four signatures. */
export function voucherPdf(d: VoucherPdfData): Promise<Buffer> {
  const m = (n: number) => amount(n, d.lang);
  const cur = d.company.currency, v = d.voucher, l = d.labels;
  return render((doc) => {
    header(doc, d.company, l.title, [[l.number, v.number], [l.projectCode, d.projectCode], [l.date, v.date], [l.status, v.status]]);
    doc.font("Helvetica-Bold").fontSize(9.5).fillColor(INK).text(`${l.project}: `, 50, doc.y, { continued: true }).font("Helvetica").text(d.project);
    if (v.payee) doc.font("Helvetica-Bold").text(`${l.payee}: `, 50, doc.y, { continued: true }).font("Helvetica").text(v.payee);
    doc.moveDown(0.6);
    doc.font("Helvetica-Bold").fontSize(8).fillColor(MUTED).text(l.description.toUpperCase(), 50);
    doc.font("Helvetica").fontSize(10).fillColor(INK).text(v.description, { width: 495 }).moveDown(0.8);
    table(doc, [
      { label: l.line, width: 110 }, { label: l.activityBudget, width: 77, align: "right" }, { label: l.previousExecution, width: 77, align: "right" },
      { label: l.amountRequested, width: 77, align: "right" }, { label: l.totalExecution, width: 77, align: "right" }, { label: l.balance, width: 77, align: "right" },
    ], d.lines.map((x) => [`${x.code} ${x.title}`, m(x.budget), m(x.previous), m(x.amount), `${m(x.previous + x.amount)}${x.budget ? ` (${Math.round(((x.previous + x.amount) / x.budget) * 1000) / 10}%)` : ""}`, m(x.budget - x.previous - x.amount)]));
    totals(doc, [{ label: `${l.total} ${cur}`, value: m(v.amount), strong: true }]);
    doc.moveDown(1.5);
    // The signatures stay together, on a new page if they would not fit under the table.
    if (doc.y > doc.page.height - 190) doc.addPage();
    const y = doc.y;
    d.signatures.forEach((s, i) => {
      const x = 50 + i * 125;
      doc.font("Helvetica-Bold").fontSize(8).fillColor(MUTED).text(s.label.toUpperCase(), x, y, { width: 115 });
      doc.font("Helvetica").fontSize(9).fillColor(INK).text(s.name || " ", x, y + 13, { width: 115 });
      doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(s.at || " ", x, y + 26, { width: 115 });
      if (s.image) {
        // A signature that cannot be drawn must not stop the document: the name and time are still printed.
        // Cut to the ink first, so the signature fills its box instead of shrinking with the empty pad around it.
        try { doc.image(Buffer.from(trimSignature(s.image).split(",")[1], "base64"), x, y + 38, { fit: [112, 38], align: "center", valign: "center" }); } catch { /* the name stands */ }
      }
      doc.moveTo(x, y + 80).lineTo(x + 112, y + 80).lineWidth(0.5).strokeColor(LINE).stroke();
      doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(s.image ? l.signedElectronically : l.signature, x, y + 84, { width: 115 });
    });
    footer(doc, l.footer);
  });
}

export type LetterPdfData = {
  company: Company; title: string; lines: [string, string][]; subject: string; addressee?: string; body: string; footer: string;
  columns?: { label: string; width: number; align?: "left" | "right" | "center" }[]; rows?: string[][];
  /** Boxes at the end for the people who signed (a purchase order: prepared, checked, approved by), with a line to sign on. */
  signatures?: { label: string; name: string; at: string; note?: string }[]; signLabel?: string;
};

/** A procurement document: the request for quotation or tender, an opening or evaluation record, a notification. */
export function letterPdf(d: LetterPdfData): Promise<Buffer> {
  return render((doc) => {
    header(doc, d.company, d.title, d.lines);
    if (d.addressee) doc.font("Helvetica").fontSize(10).fillColor(INK).text(d.addressee, 50).moveDown(0.8);
    doc.font("Helvetica-Bold").fontSize(12).fillColor(INK).text(d.subject, 50, doc.y, { width: 495 }).moveDown(0.8);
    if (d.body) doc.font("Helvetica").fontSize(10).fillColor(INK).text(d.body, 50, doc.y, { width: 495 }).moveDown(1);
    if (d.columns && d.rows?.length) table(doc, d.columns, d.rows);
    if (d.signatures?.length) {
      doc.moveDown(2);
      if (doc.y > doc.page.height - 170) doc.addPage();
      const y = doc.y, w = Math.floor(495 / d.signatures.length);
      d.signatures.forEach((s, i) => {
        const x = 50 + i * w;
        doc.font("Helvetica-Bold").fontSize(8).fillColor(MUTED).text(s.label.toUpperCase(), x, y, { width: w - 12 });
        doc.font("Helvetica").fontSize(9.5).fillColor(INK).text(s.name || " ", x, y + 14, { width: w - 12 });
        doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(s.at || " ", x, y + 28, { width: w - 12 });
        if (s.note) doc.font("Helvetica-Oblique").fontSize(7.5).fillColor(MUTED).text(s.note, x, y + 40, { width: w - 12, height: 20, ellipsis: true });
        doc.moveTo(x, y + 80).lineTo(x + w - 20, y + 80).lineWidth(0.5).strokeColor(LINE).stroke();
        doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(d.signLabel ?? "", x, y + 84, { width: w - 12 });
      });
      doc.x = 50; doc.y = y + 100;
    }
    footer(doc, d.footer);
  });
}

export type ReportPdfData = {
  company: string; title: string; period: string; currency: string; lang: Lang; printed: string; pageLabel: string;
  report: import("./financial-reports").Report;
};

/**
 * Any report as a PDF, laid out like a QuickBooks report: the company, title and period centred on top, the column
 * headings repeated on every page, sections in bold, totals ruled, and the page number below. Wide reports turn
 * the page to landscape.
 */
export function reportPdf(d: ReportPdfData): Promise<Buffer> {
  const { report } = d;
  const cols = report.columns;
  const landscape = cols.length > 5;
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", layout: landscape ? "landscape" : "portrait", margin: 40, bufferPages: true, info: { Producer: "TAGPILOT", Creator: "TAGPILOT", Title: d.title } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const left = 40, W = doc.page.width - 80, bottom = doc.page.height - 60;
    const weight = (i: number) => (cols[i].type !== "text" ? 1.15 : i === 0 ? (cols.length <= 3 ? 4 : 2.6) : 1.6);
    const sum = cols.reduce((s, _, i) => s + weight(i), 0);
    const widths = cols.map((_, i) => (W * weight(i)) / sum);
    const xs = widths.map((_, i) => left + widths.slice(0, i).reduce((s, w) => s + w, 0));
    const show = (v: import("./financial-reports").Cell, i: number) => {
      if (v === null || v === "") return "";
      if (typeof v === "string") return v;
      if (cols[i]?.type === "pct") return `${(v * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
      if (cols[i]?.type === "money") return amount(v, d.lang);
      return String(v);
    };
    const fontSize = cols.length > 8 ? 7 : cols.length > 5 ? 8 : 9;

    const top = () => {
      doc.font("Helvetica-Bold").fontSize(13).fillColor(INK).text(d.company, left, 40, { width: W, align: "center" });
      doc.font("Helvetica-Bold").fontSize(11).fillColor(BLUE).text(d.title, left, doc.y + 2, { width: W, align: "center" });
      doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(`${d.period} · ${d.currency}`, left, doc.y + 2, { width: W, align: "center" });
      let y = doc.y + 10;
      if (cols.length) {
        doc.font("Helvetica-Bold").fontSize(fontSize - 0.5);
        const h = Math.max(...cols.map((c, i) => doc.heightOfString(c.label || " ", { width: widths[i] - 8 }))) + 8;
        doc.rect(left, y, W, h).fill(SOFT);
        doc.fillColor(MUTED);
        cols.forEach((c, i) => doc.text(c.label, xs[i] + 4, y + 4, { width: widths[i] - 8, align: c.type === "text" ? "left" : "right" }));
        y += h;
        doc.moveTo(left, y).lineTo(left + W, y).lineWidth(0.8).strokeColor(INK).stroke();
      }
      return y + 4;
    };

    let y = top();
    if (!report.rows.length) doc.font("Helvetica").fontSize(10).fillColor(MUTED).text("—", left, y + 10, { width: W, align: "center" });
    for (const r of report.rows) {
      // A row's name runs across the empty text cells after it, as on screen.
      let span = 1;
      if (r.cells.length === 1) span = cols.length || 1;
      else { while (span < r.cells.length && r.cells[span] === null) span++; while (span > 1 && cols[span - 1]?.type !== "text") span--; }
      const bold = r.style !== "line";
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(r.style === "total" ? fontSize + 0.5 : fontSize);
      const indent = (r.indent ? 10 : 0) + (r.depth ?? 0) * 10;
      const labelW = (span >= cols.length ? W : xs[span] - left) - 8 - indent;
      const parts = r.cells.slice(span).map((v, k) => ({ i: k + span, text: show(v, k + span) }));
      const h = Math.max(doc.heightOfString(show(r.cells[0], 0) || " ", { width: Math.max(labelW, 20) }), ...parts.map((p) => doc.heightOfString(p.text || " ", { width: widths[p.i] - 8 }))) + (r.style === "head" ? 9 : 5);
      if (y + h > bottom) { doc.addPage(); y = top(); }
      if (r.style === "head" || r.style === "group") y += 3;
      if (r.style === "sub" || r.style === "total") doc.moveTo(xs[Math.min(span, cols.length - 1)] ?? left, y).lineTo(left + W, y).lineWidth(0.5).strokeColor(INK).stroke();
      doc.fillColor(r.style === "head" ? BLUE : INK).text(show(r.cells[0], 0), left + 4 + indent, y + 2.5, { width: Math.max(labelW, 20) });
      for (const p of parts) doc.text(p.text, xs[p.i] + 4, y + 2.5, { width: widths[p.i] - 8, align: cols[p.i]?.type === "text" ? "left" : "right" });
      y += h;
      if (r.style === "total") {
        const x0 = xs[Math.min(span, cols.length - 1)] ?? left;
        doc.moveTo(x0, y).lineTo(left + W, y).lineWidth(0.5).strokeColor(INK).stroke();
        doc.moveTo(x0, y + 2).lineTo(left + W, y + 2).stroke();
        y += 4;
      }
    }
    if (report.note) { doc.font("Helvetica").fontSize(8).fillColor(MUTED); if (y + doc.heightOfString(report.note, { width: W }) + 10 > bottom) { doc.addPage(); y = top(); } doc.text(report.note, left, y + 10, { width: W }); }

    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      doc.page.margins.bottom = 0;
      const fy = doc.page.height - 40;
      doc.moveTo(left, fy - 6).lineTo(left + W, fy - 6).lineWidth(0.5).strokeColor(LINE).stroke();
      mark(doc, left, fy - 1, 10);
      doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(`${d.printed} · TAGPILOT`, left + 14, fy, { width: W / 2, lineBreak: false });
      doc.text(d.pageLabel.replace("{n}", String(i + 1)).replace("{total}", String(range.count)), left + W / 2, fy, { width: W / 2, align: "right", lineBreak: false });
    }
    doc.end();
  });
}
