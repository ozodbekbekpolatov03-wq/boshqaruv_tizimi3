import zlib

from django.conf import settings

PARA_SLOTS = [
    (1, "08:30", "09:50"),
    (2, "10:00", "11:20"),
    (3, "11:30", "12:50"),
    (4, "13:30", "14:50"),
    (5, "15:00", "16:20"),
    (6, "16:30", "17:50"),
    (7, "18:00", "19:20"),
    (8, "19:30", "20:50"),
]

DAYS = [(0, "Du"), (1, "Se"), (2, "Ch"), (3, "Pa"), (4, "Ju"), (5, "Sh")]
TUR_PREFIX = {"maruza": "M", "amaliy": "A", "lab": "L"}
GROUP_COLORS = 8


def _to_minutes(t_str):
    h, m = t_str.split(":")
    return int(h) * 60 + int(m)


def _group_cls(name):
    return f"tt-g{zlib.crc32(name.lower().encode('utf-8')) % GROUP_COLORS}"


def _slot_of(start_str, end_str):
    best = None
    best_diff = None
    for num, s_start, s_end in PARA_SLOTS:
        if start_str < s_end and end_str > s_start:
            diff = abs(_to_minutes(start_str) - _to_minutes(s_start))
            if best is None or diff < best_diff:
                best = num
                best_diff = diff
    return best


def build_timetable(schedule_list):
    merged = {}
    others = []

    for s in schedule_list:
        start_str = s.start_time.strftime("%H:%M")
        end_str = s.end_time.strftime("%H:%M")
        slot = _slot_of(start_str, end_str)
        if slot is None or s.weekday > 5:
            others.append(s)
            continue
        subject = (s.subject or "").strip()
        room = (s.room or "").strip()
        key = (s.weekday, slot, subject, room, s.tur)
        if key not in merged:
            merged[key] = {
                "weekday": s.weekday,
                "slot": slot,
                "groups": set(),
                "subject": subject,
                "room": room,
                "tur": s.tur,
            }
        if s.group_id:
            merged[key]["groups"].add(s.group.name)

    cells = {}
    for item in merged.values():
        groups = sorted(item["groups"])
        bands = list(dict.fromkeys(_group_cls(g) for g in groups))
        prefix = TUR_PREFIX.get(item["tur"], "")
        name = item["subject"] or "Dars"
        title = f"({prefix}) {name}" if prefix else name
        cells.setdefault((item["weekday"], item["slot"]), []).append(
            {
                "title": title,
                "room": item["room"],
                "groups": "/".join(groups),
                "bands": bands,
                "multi": len(bands) > 1,
            }
        )

    return {
        "slots": [{"num": num, "time": f"{a} - {b}"} for num, a, b in PARA_SLOTS],
        "rows": [
            {"day": label, "cells": [cells.get((wd, num), []) for num, _, _ in PARA_SLOTS]}
            for wd, label in DAYS
        ],
        "others": others,
        "has_items": bool(merged),
        "institution": settings.INSTITUTION_NAME,
    }
