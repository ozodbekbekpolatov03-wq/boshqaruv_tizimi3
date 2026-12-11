"""Haftalik dars jadvalini katak (setka) ko'rinishiga keltiradi: ustunlar - para, qatorlar - hafta kuni."""
import zlib
from datetime import time

from django.conf import settings

# (para raqami, boshlanish, tugash). Vaqtlarni o'z institutingizga moslab o'zgartiring.
PARA_SLOTS = [
    (1, time(8, 30), time(9, 50)),
    (2, time(10, 0), time(11, 20)),
    (3, time(11, 30), time(12, 50)),
    (4, time(13, 30), time(14, 50)),
    (5, time(15, 0), time(16, 20)),
    (6, time(16, 30), time(17, 50)),
    (7, time(18, 0), time(19, 20)),
    (8, time(19, 30), time(20, 50)),
]
DAYS = [(0, "Du"), (1, "Se"), (2, "Ch"), (3, "Pa"), (4, "Ju"), (5, "Sh")]
TUR_PREFIX = {"maruza": "M", "amaliy": "A", "lab": "L"}
GROUP_COLORS = 8  # timetable.css dagi .tt-g0 ... .tt-g7 soni


def _group_cls(name):
    return "tt-g%d" % (zlib.crc32(name.lower().encode("utf-8")) % GROUP_COLORS)


def _minutes(t):
    return t.hour * 60 + t.minute


def _slot_of(s):
    """Dars qaysi parada ekanini topadi: vaqti bilan kesishadigan, boshlanishi eng yaqin para."""
    best, best_diff = None, None
    for num, start, end in PARA_SLOTS:
        if s.start_time < end and s.end_time > start:
            diff = abs(_minutes(s.start_time) - _minutes(start))
            if best is None or diff < best_diff:
                best, best_diff = num, diff
    return best


def build_timetable(schedule_qs):
    """schedule_qs: DarsJadvali yozuvlari (group select_related bo'lgani yaxshi)."""
    merged, others = {}, []
    for s in schedule_qs:
        slot = _slot_of(s)
        if slot is None or s.weekday > 5:
            others.append(s)  # jadvalga sig'maganlari (yakshanba yoki noma'lum vaqt) pastda ro'yxat bo'ladi
            continue
        subject = (s.subject or "").strip()
        room = (s.room or "").strip()
        key = (s.weekday, slot, subject, room, s.tur)
        item = merged.setdefault(key, {"groups": set(), "subject": subject, "room": room, "tur": s.tur})
        item["groups"].add(s.group.name)

    cells = {}
    for (weekday, slot, _subject, _room, _tur), item in merged.items():
        name = item["subject"] or "Dars"
        groups = sorted(item["groups"])
        bands = list(dict.fromkeys(_group_cls(g) for g in groups))
        cells.setdefault((weekday, slot), []).append({
            "title": f"({TUR_PREFIX.get(item['tur'], '')}) {name}".replace("() ", ""),
            "room": item["room"],
            "groups": "/".join(groups),
            "bands": bands,  # har bir guruh o'z rangida (bir xil ranglar bir marta)
            "multi": len(bands) > 1,
        })

    return {
        "slots": [{"num": n, "time": f"{a:%H:%M} - {b:%H:%M}"} for n, a, b in PARA_SLOTS],
        "rows": [
            {"day": label, "cells": [cells.get((wd, n), []) for n, _a, _b in PARA_SLOTS]}
            for wd, label in DAYS
        ],
        "others": others,
        "has_items": bool(merged),
        "institution": getattr(settings, "INSTITUTION_NAME", ""),
    }