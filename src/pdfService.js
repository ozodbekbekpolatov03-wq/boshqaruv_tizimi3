import fs from "fs";
import path from "path";
import PDFDocument from "pdfkit";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const REGULAR_FONT = path.join(ROOT, "fonts", "Font-Regular.ttf");
const BOLD_FONT = path.join(ROOT, "fonts", "Font-Bold.ttf");

function registerFonts(doc) {
  if (fs.existsSync(REGULAR_FONT) && fs.existsSync(BOLD_FONT)) {
    doc.registerFont("AppFont", REGULAR_FONT);
    doc.registerFont("AppFont-Bold", BOLD_FONT);
    return { font: "AppFont", bold: "AppFont-Bold" };
  }
  return { font: "Helvetica", bold: "Helvetica-Bold" };
}

function safeFilename(name) {
  return String(name || "hisobot.pdf").replace(/[^a-zA-Z0-9._-]/g, "_");
}

/**
 * Generates a refined A4 landscape PDF table report and streams it to Express.
 */
export function sendPdfTable(res, { title, filename, infoLines = [], headers, rows, colWidths, cellStyles = {} }) {
  const doc = new PDFDocument({
    size: "A4",
    layout: "landscape",
    margin: 34,
    bufferPages: true,
    info: { Title: title },
  });

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${safeFilename(filename)}"`);
  doc.pipe(res);

  const { font, bold } = registerFonts(doc);
  const startX = doc.page.margins.left;
  const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const maxY = doc.page.height - doc.page.margins.bottom - 18;
  const totalTableW = colWidths.reduce((s, w) => s + w, 0);
  const scale = totalTableW > pageWidth ? pageWidth / totalTableW : 1;
  const widths = colWidths.map((w) => w * scale);
  const tableW = widths.reduce((s, w) => s + w, 0);

  // Header accent strip
  doc.save().fillColor("#2563eb").rect(startX, doc.y, 4, 34).fill().restore();
  const titleX = startX + 12;
  const titleY = doc.y;
  doc.font(bold).fontSize(15).fillColor("#0f172a").text(title, titleX, titleY);
  doc.font(font).fontSize(9).fillColor("#475569");
  for (const line of infoLines) {
    doc.text(line, titleX, doc.y + 1);
  }
  doc.y = Math.max(doc.y + 10, titleY + 46);

  const rowHeightMin = 21;
  const padX = 6;
  const padY = 5;

  function drawRow(cells, rowIdx, isHeader, isFooter) {
    let h = rowHeightMin;
    doc.font(isHeader || isFooter ? bold : font).fontSize(8);
    cells.forEach((cellText, cIdx) => {
      const w = widths[cIdx] - padX * 2;
      const textH = doc.heightOfString(String(cellText ?? ""), { width: Math.max(w, 10) });
      if (textH + padY * 2 > h) h = textH + padY * 2;
    });

    if (doc.y + h > maxY) {
      doc.addPage();
      doc.y = doc.page.margins.top;
      if (!isHeader) {
        drawRow(headers, 0, true, false);
      }
    }

    const y = doc.y;
    let x = startX;
    const isEven = !isHeader && !isFooter && rowIdx % 2 === 0;

    cells.forEach((cellText, cIdx) => {
      const w = widths[cIdx];
      const style = cellStyles[`${rowIdx},${cIdx}`] || {};
      const bg = isHeader
        ? "#0f172a"
        : isFooter
          ? "#f1f5f9"
          : style.bg || (isEven ? "#f8fafc" : "#ffffff");
      const color = isHeader ? "#f8fafc" : style.color || "#0f172a";
      const align = style.align || (isHeader ? "center" : "left");

      doc.save().fillColor(bg).rect(x, y, w, h).fill().restore();
      doc
        .save()
        .strokeColor(isHeader ? "#0f172a" : "#cbd5e1")
        .lineWidth(0.5)
        .rect(x, y, w, h)
        .stroke()
        .restore();

      doc
        .font(isHeader || isFooter ? bold : font)
        .fontSize(8)
        .fillColor(color)
        .text(String(cellText ?? ""), x + padX, y + padY, {
          width: Math.max(w - padX * 2, 10),
          align,
          lineBreak: true,
        });
      x += w;
    });
    doc.y = y + h;
    doc.x = startX;
  }

  drawRow(headers, 0, true, false);
  rows.forEach((r, idx) => {
    const isFooter = r._footer === true;
    const cells = isFooter ? r.cells : r;
    drawRow(cells, idx + 1, false, isFooter);
  });

  // Page footer with page numbers
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const footerY = doc.page.height - doc.page.margins.bottom + 2;
    doc.font(font).fontSize(7.5).fillColor("#64748b");
    doc.text("Davomat boshqaruv tizimi", startX, footerY, { width: tableW / 2, align: "left", lineBreak: false });
    doc.text(`Sahifa ${i + 1} / ${range.count}`, startX + tableW / 2, footerY, {
      width: tableW / 2,
      align: "right",
      lineBreak: false,
    });
  }

  doc.end();
}
