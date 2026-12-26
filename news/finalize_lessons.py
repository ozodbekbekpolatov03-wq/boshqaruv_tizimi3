from django.utils import timezone

from .models import Attendance, Lesson, Sababli, Student


def finalize_lesson(lesson, now=None):
    if lesson.finalized_at:
        return False
    now = now or timezone.now()
    students = list(Student.objects.filter(is_active=True, group_id=lesson.group_id))
    student_ids = [s.id for s in students]
    att_ids = set(Attendance.objects.filter(lesson=lesson).values_list("student_id", flat=True))
    excused_ids = set(
        Sababli.objects.filter(date=lesson.date, student_id__in=student_ids).values_list("student_id", flat=True)
    )
    absent_ids = [s.id for s in students if s.id not in att_ids and s.id not in excused_ids]
    excused_count = sum(1 for s in students if s.id not in att_ids and s.id in excused_ids)
    lesson.summary = {
        "total": len(students),
        "came": len(att_ids),
        "excused": excused_count,
        "absent": len(absent_ids),
        "absent_ids": absent_ids,
    }
    lesson.finalized_at = now
    lesson.save(update_fields=["summary", "finalized_at"])
    return True


def finalize_due_lessons(now=None):
    now = timezone.localtime(now or timezone.now())
    today = now.date()
    cur_time = now.time()
    count = 0
    qs = Lesson.objects.filter(finalized_at__isnull=True, end_time__isnull=False)
    for lesson in qs:
        if lesson.date < today or (lesson.date == today and lesson.end_time <= cur_time):
            if finalize_lesson(lesson, now):
                count += 1
    return count
