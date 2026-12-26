import io
import os
import re

from django.conf import settings
from django.http import HttpResponse
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

FONT_REG = "Helvetica"
FONT_BOLD = "Helvetica-Bold"
_FONTS_READY = False


def _ensure_fonts():
    global FONT_REG, FONT_BOLD, _FONTS_READY
    if _FONTS_READY:
        return
    reg_path = os.path.join(settings.FONTS_DIR, "Font-Regular.ttf")
    bold_path = os.path.join(settings.FONTS_DIR, "Font-Bold.ttf")
    if os.path.exists(reg_path) and os.path.exists(bold_path):
        pdfmetrics.registerFont(TTFont("DavomatRegular", reg_path))
        pdfmetrics.registerFont(TTFont("DavomatBold", bold_path))
        FONT_REG = "DavomatRegular"
        FONT_BOLD = "DavomatBold"
    _FONTS_READY = True


def _safe_filename(name):
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", str(name or "hisobot.pdf")).strip("_")
    return cleaned if cleaned.lower().endswith(".pdf") else f"{cleaned}.pdf"


class _NumberedCanvas(canvas.Canvas):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._saved_page_states = []

    def showPage(self):
        self._saved_page_states.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        total = len(self._saved_page_states)
        for state in self._saved_page_states:
            self.__dict__.update(state)
            self._draw_footer(total)
            super().showPage()
        super().save()

    def _draw_footer(self, total):
        w, _ = self._pagesize
        self.saveState()
        self.setStrokeColor(colors.HexColor("#cbd5e1"))
        self.setLineWidth(0.5)
        self.line(36, 32, w - 36, 32)
        self.setFont(FONT_REG, 8)
        self.setFillColor(colors.HexColor("#64748b"))
        self.drawString(36, 18, "Davomat boshqaruv tizimi")
        self.drawRightString(w - 36, 18, f"Sahifa {self._pageNumber} / {total}")
        self.restoreState()


def build_pdf_response(filename, title, subtitle, sections, is_landscape=False):
    _ensure_fonts()
    buf = io.BytesIO()
    pagesize = landscape(A4) if is_landscape else A4
    doc = SimpleDocTemplate(
        buf,
        pagesize=pagesize,
        leftMargin=36,
        rightMargin=36,
        topMargin=36,
        bottomMargin=44,
    )

    content_w = pagesize[0] - 72
    title_style = ParagraphStyle("title", fontName=FONT_BOLD, fontSize=16, textColor=colors.HexColor("#0f172a"), leading=20)
    sub_style = ParagraphStyle("sub", fontName=FONT_REG, fontSize=9.5, textColor=colors.HexColor("#475569"), leading=13)
    sec_style = ParagraphStyle("sec", fontName=FONT_BOLD, fontSize=11.5, textColor=colors.HexColor("#0f172a"), leading=15)
    note_style = ParagraphStyle("note", fontName=FONT_REG, fontSize=8.5, textColor=colors.HexColor("#64748b"), leading=12)

    accent_bar = Table([[""]], colWidths=[content_w], rowHeights=[4])
    accent_bar.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#2563eb"))]))

    story = [
        accent_bar,
        Spacer(1, 10),
        Paragraph(title, title_style),
        Spacer(1, 3),
        Paragraph(subtitle, sub_style),
        Spacer(1, 14),
    ]

    for sec in sections:
        if sec.get("heading"):
            story.append(Paragraph(sec["heading"], sec_style))
            story.append(Spacer(1, 6))
        headers = sec["headers"]
        rows = sec["rows"]
        col_widths = sec.get("col_widths")
        if col_widths:
            scale = content_w / sum(col_widths)
            widths = [w * scale for w in col_widths]
        else:
            widths = [content_w / len(headers)] * len(headers)

        data = [headers] + (rows if rows else [["Ma'lumot yo'q"] + [""] * (len(headers) - 1)])
        tbl = Table(data, colWidths=widths, repeatRows=1)
        tbl.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0f172a")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("FONTNAME", (0, 0), (-1, 0), FONT_BOLD),
                    ("FONTNAME", (0, 1), (-1, -1), FONT_REG),
                    ("FONTSIZE", (0, 0), (-1, -1), 8.2),
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
                    ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#cbd5e1")),
                    ("TOPPADDING", (0, 0), (-1, -1), 5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                    ("LEFTPADDING", (0, 0), (-1, -1), 6),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ]
            )
        )
        story.append(tbl)
        if sec.get("note"):
            story.append(Spacer(1, 4))
            story.append(Paragraph(sec["note"], note_style))
        story.append(Spacer(1, 14))

    doc.build(story, canvasmaker=_NumberedCanvas)
    resp = HttpResponse(buf.getvalue(), content_type="application/pdf")
    resp["Content-Disposition"] = f'attachment; filename="{_safe_filename(filename)}"'
    return resp
