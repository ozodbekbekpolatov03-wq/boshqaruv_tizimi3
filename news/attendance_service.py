from datetime import datetime, timedelta

from django.conf import settings
from django.utils import timezone

from .models import Attendance, Lesson, Sababli, Schedule, Semester


def active_slots(group_id, target_date):
    wd = target_date.weekday()
    active_sem_ids = Semester.objects.filter(
        is_active=True,
        start_date__lte=target_date,
        end_date__gte=target_date,
    ).values_list("id", flat=True)
    return list(
        Schedule.objects.filter(
            group_id=group_id,
            weekday=wd,
            semester_id__in=active_sem_ids,
        ).order_by("start_time")
    )


def find_current_slot(group_id, now=None):
    now = timezone.localtime(now or timezone.now())
    today = now.date()
    early = timedelta(minutes=settings.ATT_EARLY_MINUTES)
    tz = timezone.get_current_timezone()
    for slot in active_slots(group_id, today):
        start_dt = timezone.make_aware(datetime.combine(today, slot.start_time), tz) - early
        end_dt = timezone.make_aware(datetime.combine(today, slot.end_time), tz)
        if start_dt <= now < end_dt:
            return slot
    return None


def pick_slot(group_id, target_date, now=None):
    slots = active_slots(group_id, target_date)
    if not slots:
        return None
    now = timezone.localtime(now or timezone.now())
    if target_date == now.date():
        running = find_current_slot(group_id, now)
        if running:
            return running
        tz = timezone.get_current_timezone()
        upcoming = [
            s for s in slots if timezone.make_aware(datetime.combine(target_date, s.start_time), tz) > now
        ]
        return upcoming[0] if upcoming else slots[-1]
    for s in slots:
        has_topic = Lesson.objects.filter(
            group_id=group_id, date=target_date, start_time=s.start_time
        ).exclude(topic="").exists()
        if not has_topic:
            return s
    return slots[0]


def get_or_create_lesson(slot, target_date):
    lesson, _ = Lesson.objects.get_or_create(
        group_id=slot.group_id,
        date=target_date,
        start_time=slot.start_time,
        defaults={
            "end_time": slot.end_time,
            "schedule": slot,
            "teacher": slot.teacher or slot.group.teacher,
            "topic": "",
        },
    )
    return lesson


def _format_result(att, student, already, lesson=None):
    checked = timezone.localtime(att.checked_at)
    return {
        "ok": True,
        "name": student.full_name,
        "already": already,
        "time": checked.strftime("%H:%M"),
        "group": student.group.name if student.group else "",
        "lesson_start": lesson.start_time.strftime("%H:%M") if lesson and lesson.start_time else "",
        "lesson_end": lesson.end_time.strftime("%H:%M") if lesson and lesson.end_time else "",
    }


def mark_attendance(student, now=None):
    now = timezone.localtime(now or timezone.now())
    today = now.date()

    has_active_schedule = False
    if student.group_id:
        has_active_schedule = Schedule.objects.filter(
            group_id=student.group_id,
            semester__is_active=True,
            semester__start_date__lte=today,
            semester__end_date__gte=today,
        ).exists()

    if not student.group_id or not has_active_schedule:
        att, created = Attendance.objects.get_or_create(
            student=student,
            date=today,
            defaults={"lesson": None},
        )
        return _format_result(att, student, not created)

    slot = find_current_slot(student.group_id, now)
    if not slot:
        times = ", ".join(f"{s.start_time:%H:%M}-{s.end_time:%H:%M}" for s in active_slots(student.group_id, today))
        msg = (
            f"Hozir guruhingizning darsi yo'q. Bugungi dars: {times}"
            if times
            else "Bugun guruhingizda dars yo'q"
        )
        return {"ok": False, "error": msg}

    lesson = get_or_create_lesson(slot, today)
    att, created = Attendance.objects.get_or_create(
        student=student,
        date=today,
        defaults={"lesson": lesson},
    )
    return _format_result(att, student, not created, lesson)


def build_group_rows(groups, students_list, days):
    student_group = {s.id: s.group_id for s in students_list}
    student_ids = set(student_group.keys())
    totals = {}
    for s in students_list:
        totals[s.group_id] = totals.get(s.group_id, 0) + 1

    days_set = set(days)
    attended_keys = set()
    came_by_dg = {}
    for att in Attendance.objects.filter(date__in=days_set, student_id__in=student_ids).only("date", "student_id"):
        key = (att.date, att.student_id)
        if key in attended_keys:
            continue
        attended_keys.add(key)
        gid = student_group[att.student_id]
        came_by_dg[(att.date, gid)] = came_by_dg.get((att.date, gid), 0) + 1

    excused_by_dg = {}
    for sab in Sababli.objects.filter(date__in=days_set, student_id__in=student_ids).only("date", "student_id"):
        if (sab.date, sab.student_id) in attended_keys:
            continue
        gid = student_group[sab.student_id]
        excused_by_dg[(sab.date, gid)] = excused_by_dg.get((sab.date, gid), 0) + 1

    group_ids = [g.id for g in groups]
    topics_by_dg = {}
    for les in Lesson.objects.filter(date__in=days_set, group_id__in=group_ids).exclude(topic="").only(
        "date", "group_id", "topic"
    ):
        topics_by_dg.setdefault((les.date, les.group_id), []).append(les.topic)

    result = {}
    for d in days:
        rows = []
        for g in groups:
            total = totals.get(g.id, 0)
            came = came_by_dg.get((d, g.id), 0)
            excused = excused_by_dg.get((d, g.id), 0)
            topics = topics_by_dg.get((d, g.id), [])
            rows.append(
                {
                    "group": g,
                    "teacher": g.teacher,
                    "total": total,
                    "came": came,
                    "absent": max(total - came - excused, 0),
                    "excused": excused,
                    "rate": round((came * 100) / total) if total > 0 else 0,
                    "topics": topics,
                    "held": bool(topics) or came > 0,
                }
            )
        result[d] = rows
    return result


def build_trend_stats(groups, students_list, end_day, num_days=7):
    days = [end_day - timedelta(days=i) for i in range(num_days - 1, -1, -1)]
    by_day = build_group_rows(groups, students_list, days)
    return [
        {
            "date": d.isoformat(),
            "label": d.strftime("%d.%m"),
            "total": sum(r["total"] for r in by_day[d]),
            "came": sum(r["came"] for r in by_day[d]),
            "excused": sum(r["excused"] for r in by_day[d]),
            "absent": sum(r["absent"] for r in by_day[d]),
        }
        for d in days
    ]


def semester_range(target_date, sem=0):
    if sem not in (1, 2):
        matched = (
            Semester.objects.filter(start_date__lte=target_date, end_date__gte=target_date)
            .order_by("-is_active", "-start_date")
            .first()
        )
        if matched:
            return matched.start_date, matched.end_date, matched.name
        sem = 1 if target_date.month >= 9 or target_date.month == 1 else 2

    if sem == 1:
        y = target_date.year if target_date.month >= 9 else target_date.year - 1
        return datetime(y, 9, 1).date(), datetime(y + 1, 1, 31).date(), "1-semestr"
    y = target_date.year + 1 if target_date.month >= 9 else target_date.year
    return datetime(y, 2, 1).date(), datetime(y, 6, 30).date(), "2-semestr"
