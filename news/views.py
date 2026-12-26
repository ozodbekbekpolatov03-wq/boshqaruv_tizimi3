import base64
import csv
import io
import json
import math
from datetime import date, datetime, time, timedelta

from django.conf import settings
from django.contrib import messages
from django.contrib.auth import login
from django.core.files.base import ContentFile
from django.http import HttpResponse, JsonResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.utils import timezone
from django.views.decorators.http import require_POST

from users.models import Teacher
from users.utils import (
    client_ip,
    get_pin_fails,
    incr_pin_fails,
    is_teacher_user,
    require_staff,
    require_staff_or_teacher,
    require_teacher,
    reset_pin_fails,
)

from .attendance_service import (
    build_group_rows,
    build_trend_stats,
    mark_attendance,
    pick_slot,
    semester_range,
)
from .models import (
    Attendance,
    Group,
    Lesson,
    Sababli,
    Schedule,
    Semester,
    Student,
    TURLAR,
    WEEKDAYS,
    generate_unique_pin,
)
from .pdf_service import build_pdf_response
from .timetable import build_timetable


def _parse_date(val, fallback=None):
    if not val:
        return fallback or timezone.localdate()
    try:
        return date.fromisoformat(str(val).strip())
    except ValueError:
        return fallback or timezone.localdate()


def _parse_time(val):
    if not val:
        return None
    parts = str(val).strip().split(":")
    if len(parts) < 2:
        return None
    try:
        return time(int(parts[0]), int(parts[1]))
    except ValueError:
        return None


def _dist(a, b):
    return math.sqrt(sum((float(x) - float(y)) ** 2 for x, y in zip(a, b)))


def _csv_cell(val):
    s = str("" if val is None else val)
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + s
    return s


def _scoped_groups(user):
    qs = Group.objects.select_related("teacher").order_by("name")
    if is_teacher_user(user):
        return qs.filter(teacher=user.teacher_profile)
    return qs


def _scoped_students(user):
    qs = Student.objects.filter(is_active=True).select_related("group", "group__teacher").order_by("full_name")
    if is_teacher_user(user):
        return qs.filter(group__teacher=user.teacher_profile)
    return qs


def _parse_descriptor(raw):
    if isinstance(raw, str):
        raw = json.loads(raw)
    if not isinstance(raw, list) or len(raw) != 128:
        return None
    try:
        return [float(x) for x in raw]
    except (TypeError, ValueError):
        return None


def _decode_data_url_image(data_url, prefix):
    if not data_url or not isinstance(data_url, str) or not data_url.startswith("data:image/"):
        return None
    header, _, b64 = data_url.partition(",")
    if not b64:
        return None
    ext = "jpg" if "jpeg" in header or "jpg" in header else "png"
    try:
        raw = base64.b64decode(b64)
    except Exception:
        return None
    if len(raw) > 5 * 1024 * 1024:
        return None
    return ContentFile(raw, name=f"{prefix}.{ext}")


def _day_context(day, group_id):
    today = timezone.localdate()
    return {
        "day": day.isoformat(),
        "day_uz": day.strftime("%d.%m.%Y"),
        "prev_day": (day - timedelta(days=1)).isoformat(),
        "next_day": (day + timedelta(days=1)).isoformat(),
        "is_today": day == today,
        "group_id": group_id,
    }


def _schedule_has_conflict(semester, weekday, start_t, end_t, group, teacher, room, exclude_pk=None):
    qs = Schedule.objects.filter(
        semester=semester,
        weekday=weekday,
        start_time__lt=end_t,
        end_time__gt=start_t,
    )
    if exclude_pk:
        qs = qs.exclude(pk=exclude_pk)
    if qs.filter(group=group).exists():
        return "Bu guruhda shu vaqtda boshqa dars mavjud."
    if teacher and qs.filter(teacher=teacher).exists():
        return "Ushbu vaqtda o'qituvchining boshqa darsi bor."
    if room and qs.filter(room__iexact=room).exists():
        return f"«{room}» xonasi shu vaqtda band."
    return None


# ---------- Public Kiosk & Face Auth ----------


def kiosk_view(request):
    return render(request, "davomat/kiosk.html")


def face_login_view(request):
    return render(request, "davomat/face_login.html")


@require_POST
def checkin_view(request):
    try:
        data = json.loads(request.body.decode("utf-8")) if request.content_type == "application/json" else request.POST
    except (json.JSONDecodeError, UnicodeDecodeError):
        return JsonResponse({"ok": False, "error": "Noto'g'ri so'rov formati."}, status=400)

    ip = client_ip(request)
    pin = str(data.get("pin") or "").strip()
    if pin:
        if get_pin_fails(ip) >= settings.PIN_MAX_FAILS:
            return JsonResponse({"ok": False, "error": "Juda ko'p xato urinish. Keyinroq urinib ko'ring."}, status=429)
        if not pin.isdigit() or len(pin) != 6:
            incr_pin_fails(ip)
            return JsonResponse({"ok": False, "error": "PIN 6 ta raqamdan iborat bo'lishi kerak."})
        student = Student.objects.filter(pin=pin, is_active=True).select_related("group").first()
        if not student:
            incr_pin_fails(ip)
            return JsonResponse({"ok": False, "error": "PIN kod topilmadi."})
        reset_pin_fails(ip)
        return JsonResponse(mark_attendance(student))

    descriptor = _parse_descriptor(data.get("descriptor"))
    if descriptor is None:
        return JsonResponse({"ok": False, "error": "Yuz vektori noto'g'ri."})

    teacher_only = bool(data.get("teacher_only") is True or str(data.get("teacher_only")).lower() == "true")
    best_teacher = None
    best_teacher_d = settings.FACE_MATCH_THRESHOLD
    for t in Teacher.objects.filter(is_active=True, user__is_active=True).select_related("user"):
        if not t.face_descriptor:
            continue
        d = _dist(descriptor, t.face_descriptor)
        if d < best_teacher_d:
            best_teacher_d = d
            best_teacher = t

    if best_teacher:
        login(request, best_teacher.user)
        return JsonResponse(
            {
                "ok": True,
                "role": "teacher",
                "name": best_teacher.full_name,
                "redirect": f"/profile/?date={timezone.localdate().isoformat()}",
            }
        )

    if teacher_only:
        return JsonResponse({"ok": False, "error": "Ustoz yuzi topilmadi."})

    best_student = None
    best_student_d = settings.FACE_MATCH_THRESHOLD
    for s in Student.objects.filter(is_active=True).select_related("group"):
        if not s.face_descriptor:
            continue
        d = _dist(descriptor, s.face_descriptor)
        if d < best_student_d:
            best_student_d = d
            best_student = s

    if best_student:
        res = mark_attendance(best_student)
        res["role"] = "student"
        return JsonResponse(res)

    return JsonResponse({"ok": False, "error": "Yuz bazada topilmadi."})


# ---------- Enrollment ----------


@require_staff_or_teacher
def enroll_teacher_view(request, teacher_id):
    teacher = get_object_or_404(Teacher, pk=teacher_id)
    if is_teacher_user(request.user) and request.user.teacher_profile.id != teacher.id:
        return redirect("/profile/")
    return render(request, "davomat/enroll_teacher.html", {"teacher": teacher})


@require_POST
@require_staff_or_teacher
def enroll_teacher_save_view(request, teacher_id):
    teacher = get_object_or_404(Teacher, pk=teacher_id)
    if is_teacher_user(request.user) and request.user.teacher_profile.id != teacher.id:
        return JsonResponse({"ok": False, "error": "Ruxsat berilmagan."}, status=403)
    try:
        descriptor = _parse_descriptor(request.POST.get("descriptor"))
    except (json.JSONDecodeError, TypeError, ValueError):
        descriptor = None
    if descriptor is None:
        return JsonResponse({"ok": False, "error": "Yuz vektori noto'g'ri."})
    teacher.face_descriptor = descriptor
    uploaded = request.FILES.get("photo")
    if uploaded and uploaded.size <= 5 * 1024 * 1024:
        teacher.photo.save(f"teacher_{teacher.id}.jpg", uploaded, save=False)
    else:
        photo = _decode_data_url_image(request.POST.get("photo"), f"teacher_{teacher.id}")
        if photo:
            teacher.photo.save(photo.name, photo, save=False)
    teacher.save()
    return JsonResponse({"ok": True, "redirect": "/profile/"})


@require_staff_or_teacher
def enroll_student_view(request, student_id):
    student = get_object_or_404(Student, pk=student_id)
    if is_teacher_user(request.user) and (
        not student.group_id or student.group.teacher_id != request.user.teacher_profile.id
    ):
        return redirect("/groups/")
    return render(request, "davomat/enroll.html", {"student": student})


@require_POST
@require_staff_or_teacher
def enroll_student_save_view(request, student_id):
    student = get_object_or_404(Student, pk=student_id)
    if is_teacher_user(request.user) and (
        not student.group_id or student.group.teacher_id != request.user.teacher_profile.id
    ):
        return JsonResponse({"ok": False, "error": "Ruxsat berilmagan."}, status=403)
    try:
        descriptor = _parse_descriptor(request.POST.get("descriptor"))
    except (json.JSONDecodeError, TypeError, ValueError):
        descriptor = None
    if descriptor is None:
        return JsonResponse({"ok": False, "error": "Yuz vektori noto'g'ri."})
    student.face_descriptor = descriptor
    uploaded = request.FILES.get("photo")
    if uploaded and uploaded.size <= 5 * 1024 * 1024:
        student.photo.save(f"student_{student.id}.jpg", uploaded, save=False)
    else:
        photo = _decode_data_url_image(request.POST.get("photo"), f"student_{student.id}")
        if photo:
            student.photo.save(photo.name, photo, save=False)
    student.save()
    return JsonResponse({"ok": True, "redirect": "/groups/"})


# ---------- Profile, Schedule & Lessons ----------


@require_teacher
def profile_view(request):
    teacher = request.user.teacher_profile
    if request.method == "POST":
        full_name = " ".join((request.POST.get("full_name") or "").split())
        if len(full_name) >= 3:
            teacher.full_name = full_name[:200]
        teacher.phone = (request.POST.get("phone") or "").strip()[:20]
        if "photo" in request.FILES:
            teacher.photo = request.FILES["photo"]
        teacher.save()
        messages.success(request, "Profil ma'lumotlari saqlandi.")
        return redirect(f"/profile/?date={request.GET.get('date') or timezone.localdate().isoformat()}")

    day = _parse_date(request.GET.get("date"))
    groups = list(Group.objects.filter(teacher=teacher).order_by("name"))
    semesters = list(Semester.objects.all())
    active_sem = Semester.objects.filter(is_active=True, start_date__lte=day, end_date__gte=day).first() or (
        semesters[0] if semesters else None
    )

    schedules = list(
        Schedule.objects.filter(teacher=teacher)
        .select_related("group", "semester")
        .order_by("weekday", "start_time")
    )
    active_schedules = [s for s in schedules if active_sem and s.semester_id == active_sem.id]
    timetable = build_timetable(active_schedules)

    selected_group_id = request.GET.get("group")
    selected_group = next((g for g in groups if str(g.id) == str(selected_group_id)), groups[0] if groups else None)
    suggested_slot = pick_slot(selected_group.id, day) if selected_group else None
    lessons = list(Lesson.objects.filter(group__teacher=teacher, date=day).select_related("group").order_by("start_time"))

    return render(
        request,
        "davomat/profile.html",
        {
            "teacher": teacher,
            "groups": groups,
            "semesters": semesters,
            "active_sem": active_sem,
            "schedules": schedules,
            "timetable": timetable,
            "weekdays": WEEKDAYS,
            "turlar": TURLAR,
            "day": day.isoformat(),
            "day_uz": day.strftime("%d.%m.%Y"),
            "selected_group": selected_group,
            "suggested_slot": suggested_slot,
            "lessons": lessons,
        },
    )


@require_POST
@require_teacher
def schedule_add_view(request):
    teacher = request.user.teacher_profile
    group = get_object_or_404(Group, pk=request.POST.get("group"), teacher=teacher)
    semester = get_object_or_404(Semester, pk=request.POST.get("semester"))
    try:
        weekday = int(request.POST.get("weekday"))
    except (TypeError, ValueError):
        weekday = -1
    start_t = _parse_time(request.POST.get("start_time"))
    end_t = _parse_time(request.POST.get("end_time"))
    subject = (request.POST.get("subject") or "").strip()[:200]
    room = (request.POST.get("room") or "").strip()[:80]
    tur = request.POST.get("tur") if request.POST.get("tur") in ("maruza", "amaliy", "lab") else "maruza"

    if weekday not in range(7) or not start_t or not end_t or start_t >= end_t:
        messages.error(request, "Dars kuni yoki vaqti noto'g'ri kiritilgan.")
        return redirect("/profile/")

    conflict = _schedule_has_conflict(semester, weekday, start_t, end_t, group, teacher, room)
    if conflict:
        messages.error(request, conflict)
        return redirect("/profile/")

    Schedule.objects.create(
        semester=semester,
        group=group,
        teacher=teacher,
        weekday=weekday,
        start_time=start_t,
        end_time=end_t,
        subject=subject,
        room=room,
        tur=tur,
    )
    messages.success(request, "Dars jadvaliga qo'shildi.")
    return redirect("/profile/")


@require_POST
@require_teacher
def schedule_edit_view(request, pk):
    teacher = request.user.teacher_profile
    sched = get_object_or_404(Schedule, pk=pk, teacher=teacher)
    group = get_object_or_404(Group, pk=request.POST.get("group") or sched.group_id, teacher=teacher)
    semester = get_object_or_404(Semester, pk=request.POST.get("semester") or sched.semester_id)
    try:
        weekday = int(request.POST.get("weekday", sched.weekday))
    except (TypeError, ValueError):
        weekday = sched.weekday
    start_t = _parse_time(request.POST.get("start_time")) or sched.start_time
    end_t = _parse_time(request.POST.get("end_time")) or sched.end_time
    subject = (request.POST.get("subject") or "").strip()[:200]
    room = (request.POST.get("room") or "").strip()[:80]
    tur = request.POST.get("tur") if request.POST.get("tur") in ("maruza", "amaliy", "lab") else sched.tur

    if weekday not in range(7) or start_t >= end_t:
        messages.error(request, "Dars vaqti noto'g'ri.")
        return redirect("/profile/")

    conflict = _schedule_has_conflict(semester, weekday, start_t, end_t, group, teacher, room, exclude_pk=sched.pk)
    if conflict:
        messages.error(request, conflict)
        return redirect("/profile/")

    sched.group = group
    sched.semester = semester
    sched.weekday = weekday
    sched.start_time = start_t
    sched.end_time = end_t
    sched.subject = subject
    sched.room = room
    sched.tur = tur
    sched.save()
    messages.success(request, "Dars yangilandi.")
    return redirect("/profile/")


@require_POST
@require_teacher
def schedule_delete_view(request, pk):
    sched = get_object_or_404(Schedule, pk=pk, teacher=request.user.teacher_profile)
    sched.delete()
    messages.success(request, "Dars jadvaldan o'chirildi.")
    return redirect("/profile/")


@require_POST
@require_teacher
def lesson_save_view(request):
    teacher = request.user.teacher_profile
    group = get_object_or_404(Group, pk=request.POST.get("group"), teacher=teacher)
    day = _parse_date(request.POST.get("date"))
    topic = (request.POST.get("topic") or "").strip()[:300]
    start_t = _parse_time(request.POST.get("start_time"))
    end_t = _parse_time(request.POST.get("end_time"))

    lesson, _ = Lesson.objects.get_or_create(
        group=group,
        date=day,
        start_time=start_t,
        defaults={"end_time": end_t, "teacher": teacher, "topic": topic},
    )
    lesson.topic = topic
    if end_t:
        lesson.end_time = end_t
    lesson.save()
    messages.success(request, "Dars mavzusi saqlandi.")
    return redirect(f"/profile/?date={day.isoformat()}&group={group.id}")


@require_POST
@require_teacher
def lesson_delete_view(request, pk):
    lesson = get_object_or_404(Lesson, pk=pk, group__teacher=request.user.teacher_profile)
    day = lesson.date.isoformat()
    lesson.delete()
    messages.success(request, "Dars yozuvi o'chirildi.")
    return redirect(f"/profile/?date={day}")


# ---------- Semesters (shared-semester RBAC guard) ----------


@require_staff_or_teacher
def semesters_view(request):
    semesters = Semester.objects.all()
    return render(request, "davomat/semesters.html", {"semesters": semesters})


@require_POST
@require_staff_or_teacher
def semester_create_view(request):
    name = (request.POST.get("name") or "").strip()[:120]
    start_d = _parse_date(request.POST.get("start_date"), None)
    end_d = _parse_date(request.POST.get("end_date"), None)
    if not name or not start_d or not end_d or start_d > end_d:
        messages.error(request, "Semestr nomi va sanalarini to'g'ri kiriting.")
        return redirect("/semesters/")
    Semester.objects.create(name=name, start_date=start_d, end_date=end_d, is_active=True)
    messages.success(request, f"«{name}» semestri yaratildi.")
    return redirect("/semesters/")


@require_POST
@require_staff_or_teacher
def semester_toggle_view(request, pk):
    sem = get_object_or_404(Semester, pk=pk)
    if not request.user.is_staff and is_teacher_user(request.user):
        has_others = Schedule.objects.filter(semester=sem).exclude(teacher=request.user.teacher_profile).exists()
        if has_others:
            messages.error(request, "Bu semestrda boshqa ustozlarning dars jadvali mavjud.")
            return redirect("/semesters/")
    sem.is_active = not sem.is_active
    sem.save(update_fields=["is_active"])
    messages.success(request, f"«{sem.name}» holati yangilandi.")
    return redirect("/semesters/")


@require_POST
@require_staff_or_teacher
def semester_delete_view(request, pk):
    sem = get_object_or_404(Semester, pk=pk)
    if not request.user.is_staff and is_teacher_user(request.user):
        has_others = Schedule.objects.filter(semester=sem).exclude(teacher=request.user.teacher_profile).exists()
        if has_others:
            messages.error(request, "Bu semestrda boshqa ustozlarning dars jadvali bor — o'chirib bo'lmaydi.")
            return redirect("/semesters/")
    name = sem.name
    sem.delete()
    messages.success(request, f"«{name}» semestri o'chirildi.")
    return redirect("/semesters/")


# ---------- Admin Panel ----------


def admin_redirect_view(_request):
    return redirect("/admin-panel/")


@require_staff
def admin_panel_view(request):
    teachers = []
    for t in Teacher.objects.select_related("user").order_by("full_name"):
        teachers.append(
            {
                "full_name": t.full_name,
                "username": t.user.username,
                "phone": t.phone,
                "group_count": t.groups.count(),
                "has_face": t.has_face,
                "is_active": t.is_active and t.user.is_active,
            }
        )
    return render(
        request,
        "davomat/admin_panel.html",
        {
            "teachers": teachers,
            "total_groups": Group.objects.count(),
            "total_students": Student.objects.filter(is_active=True).count(),
            "total_attendance": Attendance.objects.count(),
        },
    )


# ---------- Groups & Students ----------


@require_teacher
def groups_view(request):
    teacher = request.user.teacher_profile
    groups = list(Group.objects.filter(teacher=teacher).prefetch_related("students").order_by("name"))
    group_list = []
    total_students = 0
    face_count = 0
    for g in groups:
        sts = list(g.students.filter(is_active=True).order_by("full_name"))
        total_students += len(sts)
        face_count += sum(1 for s in sts if s.has_face)
        group_list.append({"id": g.id, "name": g.name, "students": sts})
    free_students = list(Student.objects.filter(is_active=True, group__isnull=True).order_by("full_name"))
    return render(
        request,
        "davomat/groups.html",
        {
            "groups": group_list,
            "free_students": free_students,
            "total_students": total_students,
            "face_count": face_count,
        },
    )


@require_POST
@require_teacher
def group_create_view(request):
    name = (request.POST.get("name") or "").strip()[:120]
    if not name:
        messages.error(request, "Guruh nomini kiriting.")
        return redirect("/groups/")
    Group.objects.create(name=name, teacher=request.user.teacher_profile)
    messages.success(request, f"«{name}» guruhi yaratildi.")
    return redirect("/groups/")


@require_POST
@require_teacher
def group_rename_view(request, pk):
    group = get_object_or_404(Group, pk=pk, teacher=request.user.teacher_profile)
    name = (request.POST.get("name") or "").strip()[:120]
    if name:
        group.name = name
        group.save(update_fields=["name"])
        messages.success(request, "Guruh nomi yangilandi.")
    return redirect("/groups/")


@require_POST
@require_teacher
def group_delete_view(request, pk):
    group = get_object_or_404(Group, pk=pk, teacher=request.user.teacher_profile)
    name = group.name
    group.delete()
    messages.success(request, f"«{name}» guruhi o'chirildi.")
    return redirect("/groups/")


@require_POST
@require_teacher
def student_add_view(request):
    teacher = request.user.teacher_profile
    full_name = " ".join((request.POST.get("full_name") or "").split())[:200]
    group_id = request.POST.get("group")
    if not full_name:
        messages.error(request, "O'quvchi F.I.SH. ini kiriting.")
        return redirect("/groups/")
    group = get_object_or_404(Group, pk=group_id, teacher=teacher) if group_id else None
    Student.objects.create(full_name=full_name, group=group, pin=generate_unique_pin())
    messages.success(request, f"«{full_name}» qo'shildi.")
    return redirect("/groups/")


@require_POST
@require_teacher
def student_assign_view(request):
    teacher = request.user.teacher_profile
    student = get_object_or_404(Student, pk=request.POST.get("student"), group__isnull=True)
    group = get_object_or_404(Group, pk=request.POST.get("group"), teacher=teacher)
    student.group = group
    student.save(update_fields=["group"])
    messages.success(request, f"«{student.full_name}» «{group.name}» guruhiga biriktirildi.")
    return redirect("/groups/")


@require_POST
@require_teacher
def student_edit_view(request, pk):
    teacher = request.user.teacher_profile
    student = get_object_or_404(Student, pk=pk, group__teacher=teacher)
    full_name = " ".join((request.POST.get("full_name") or "").split())[:200]
    if full_name:
        student.full_name = full_name
    group_id = request.POST.get("group")
    if group_id:
        student.group = get_object_or_404(Group, pk=group_id, teacher=teacher)
    if request.POST.get("new_pin") in ("1", "on", "true"):
        student.pin = generate_unique_pin()
    student.save()
    messages.success(request, "O'quvchi ma'lumotlari yangilandi.")
    return redirect("/groups/")


@require_POST
@require_teacher
def student_delete_view(request, pk):
    student = get_object_or_404(Student, pk=pk, group__teacher=request.user.teacher_profile)
    name = student.full_name
    student.delete()
    messages.success(request, f"«{name}» o'chirildi.")
    return redirect("/groups/")


@require_POST
@require_teacher
def student_excuse_view(request, pk):
    student = get_object_or_404(Student, pk=pk, group__teacher=request.user.teacher_profile)
    day = _parse_date(request.POST.get("date"))
    existing = Sababli.objects.filter(student=student, date=day).first()
    if existing:
        existing.delete()
        messages.success(request, "Sababli belgisi bekor qilindi.")
    else:
        Sababli.objects.create(student=student, date=day)
        messages.success(request, "Sababli deb belgilandi.")
    return redirect(f"/absent/?date={day.isoformat()}&group={student.group_id}")


@require_POST
@require_teacher
def student_attendance_mark_view(request, pk):
    student = get_object_or_404(Student, pk=pk, group__teacher=request.user.teacher_profile)
    day = _parse_date(request.POST.get("date"))
    Attendance.objects.get_or_create(student=student, date=day)
    Sababli.objects.filter(student=student, date=day).delete()
    messages.success(request, f"«{student.full_name}» keldi deb belgilandi.")
    return redirect(f"/absent/?date={day.isoformat()}&group={student.group_id}")


@require_POST
@require_teacher
def group_mark_all_view(request, pk):
    group = get_object_or_404(Group, pk=pk, teacher=request.user.teacher_profile)
    day = _parse_date(request.POST.get("date"))
    marked = 0
    for s in Student.objects.filter(group=group, is_active=True):
        _, created = Attendance.objects.get_or_create(student=s, date=day)
        if created:
            marked += 1
    Sababli.objects.filter(student__group=group, date=day).delete()
    messages.success(request, f"{marked} nafar o'quvchi keldi deb belgilandi.")
    return redirect(f"/absent/?date={day.isoformat()}&group={group.id}")


@require_POST
@require_teacher
def student_attendance_remove_view(request, pk):
    student = get_object_or_404(Student, pk=pk, group__teacher=request.user.teacher_profile)
    day = _parse_date(request.POST.get("date"))
    Attendance.objects.filter(student=student, date=day).delete()
    messages.success(request, "Davomat yozuvi olib tashlandi.")
    return redirect(f"/present/?date={day.isoformat()}&group={student.group_id}")


@require_staff_or_teacher
def student_history_api(request, pk):
    student = get_object_or_404(Student, pk=pk)
    if is_teacher_user(request.user) and (
        not student.group_id or student.group.teacher_id != request.user.teacher_profile.id
    ):
        return JsonResponse({"ok": False, "error": "Ruxsat berilmagan."}, status=403)
    items = []
    for a in Attendance.objects.filter(student=student).select_related("lesson").order_by("-date", "-checked_at")[:30]:
        slot = ""
        if a.lesson and a.lesson.start_time:
            end_s = f"–{a.lesson.end_time:%H:%M}" if a.lesson.end_time else ""
            slot = f"{a.lesson.start_time:%H:%M}{end_s}"
        items.append(
            {
                "date": a.date.strftime("%d.%m.%Y"),
                "time": timezone.localtime(a.checked_at).strftime("%H:%M"),
                "topic": a.lesson.topic if a.lesson and a.lesson.topic else "",
                "slot": slot,
            }
        )
    return JsonResponse({"ok": True, "student": student.full_name, "history": items})


# ---------- Views: Present, Absent, Board ----------


@require_staff_or_teacher
def present_view(request):
    day = _parse_date(request.GET.get("date"))
    groups = list(_scoped_groups(request.user))
    group_id = int(request.GET["group"]) if request.GET.get("group", "").isdigit() else None
    if group_id and not any(g.id == group_id for g in groups):
        group_id = None
    students = list(_scoped_students(request.user))
    group_rows = build_group_rows(groups, students, [day])[day]

    came = []
    if group_id:
        for a in (
            Attendance.objects.filter(date=day, student__group_id=group_id)
            .select_related("student", "student__group", "student__group__teacher")
            .order_by("checked_at")
        ):
            came.append(
                {
                    "student": a.student,
                    "time": timezone.localtime(a.checked_at).strftime("%H:%M"),
                }
            )

    ctx = _day_context(day, group_id)
    ctx.update({"groups": groups, "group_rows": group_rows, "came": came})
    return render(request, "davomat/present.html", ctx)


@require_staff_or_teacher
def absent_view(request):
    day = _parse_date(request.GET.get("date"))
    groups = list(_scoped_groups(request.user))
    group_id = int(request.GET["group"]) if request.GET.get("group", "").isdigit() else None
    if group_id and not any(g.id == group_id for g in groups):
        group_id = None
    students = list(_scoped_students(request.user))
    group_rows = build_group_rows(groups, students, [day])[day]

    absent = []
    excused_ids = set()
    if group_id:
        came_ids = set(
            Attendance.objects.filter(date=day, student__group_id=group_id).values_list("student_id", flat=True)
        )
        excused_ids = set(
            Sababli.objects.filter(date=day, student__group_id=group_id).values_list("student_id", flat=True)
        )
        absent = [s for s in students if s.group_id == group_id and s.id not in came_ids]

    ctx = _day_context(day, group_id)
    ctx.update({"groups": groups, "group_rows": group_rows, "absent": absent, "excused_ids": excused_ids})
    return render(request, "davomat/absent.html", ctx)


@require_staff_or_teacher
def board_view(request):
    day = _parse_date(request.GET.get("date"))
    groups = list(_scoped_groups(request.user))
    group_id = int(request.GET["group"]) if request.GET.get("group", "").isdigit() else None
    if group_id and not any(g.id == group_id for g in groups):
        group_id = None
    active_groups = [g for g in groups if g.id == group_id] if group_id else groups
    students = [s for s in _scoped_students(request.user) if not group_id or s.group_id == group_id]

    group_rows = build_group_rows(active_groups, students, [day])[day]
    total_count = sum(r["total"] for r in group_rows)
    came_count = sum(r["came"] for r in group_rows)
    absent_count = sum(r["absent"] for r in group_rows)
    excused_count = sum(r["excused"] for r in group_rows)
    rate = round((came_count * 100) / total_count) if total_count > 0 else 0

    trend_stats = build_trend_stats(active_groups, students, day, 7)
    lessons = list(Lesson.objects.filter(group__in=active_groups, date=day).select_related("group").order_by("start_time"))

    ctx = _day_context(day, group_id)
    ctx.update(
        {
            "groups": groups,
            "group_rows": group_rows,
            "total_count": total_count,
            "came_count": came_count,
            "absent_count": absent_count,
            "excused_count": excused_count,
            "attendance_rate": rate,
            "trend_json": json.dumps(
                {
                    "trend": trend_stats,
                    "today": {"came": came_count, "absent": absent_count, "excused": excused_count, "rate": rate},
                }
            ),
            "lessons": lessons,
        }
    )
    return render(request, "davomat/board.html", ctx)


# ---------- Exports: CSV & PDF ----------


@require_staff_or_teacher
def export_csv_view(request):
    day = _parse_date(request.GET.get("date"))
    groups = list(_scoped_groups(request.user))
    group_id = int(request.GET["group"]) if request.GET.get("group", "").isdigit() else None
    active_groups = [g for g in groups if g.id == group_id] if group_id else groups
    students = [s for s in _scoped_students(request.user) if not group_id or s.group_id == group_id]

    came_map = {
        a.student_id: timezone.localtime(a.checked_at).strftime("%H:%M")
        for a in Attendance.objects.filter(date=day, student__in=students)
    }
    excused_ids = set(Sababli.objects.filter(date=day, student__in=students).values_list("student_id", flat=True))

    buf = io.StringIO()
    buf.write("\ufeff")
    writer = csv.writer(buf)
    writer.writerow(["F.I.SH.", "Guruh", "PIN", "Holati", "Vaqt"])
    for s in students:
        if s.id in came_map:
            status, tm = "Keldi", came_map[s.id]
        elif s.id in excused_ids:
            status, tm = "Sababli", ""
        else:
            status, tm = "Kelmagan", ""
        writer.writerow([_csv_cell(s.full_name), _csv_cell(s.group.name if s.group else ""), _csv_cell(s.pin), status, tm])

    resp = HttpResponse(buf.getvalue(), content_type="text/csv; charset=utf-8")
    resp["Content-Disposition"] = f'attachment; filename="davomat_{day.isoformat()}.csv"'
    return resp


@require_staff_or_teacher
def daily_pdf_view(request):
    day = _parse_date(request.GET.get("date"))
    groups = list(_scoped_groups(request.user))
    group_id = int(request.GET["group"]) if request.GET.get("group", "").isdigit() else None
    active_groups = [g for g in groups if g.id == group_id] if group_id else groups
    students = [s for s in _scoped_students(request.user) if not group_id or s.group_id == group_id]

    group_rows = build_group_rows(active_groups, students, [day])[day]
    came_map = {
        a.student_id: timezone.localtime(a.checked_at).strftime("%H:%M")
        for a in Attendance.objects.filter(date=day, student__in=students)
    }
    excused_ids = set(Sababli.objects.filter(date=day, student__in=students).values_list("student_id", flat=True))

    sections = [
        {
            "heading": "Guruhlar kesimida xulosa",
            "headers": ["Guruh", "Jami", "O'tgan", "O'tmagan", "Sababli", "Qatnashish"],
            "col_widths": [2, 1, 1, 1, 1, 1],
            "rows": [
                [r["group"].name, r["total"], r["came"], r["absent"], r["excused"], f"{r['rate']}%"]
                for r in group_rows
            ],
        },
        {
            "heading": "O'quvchilar ro'yxati",
            "headers": ["F.I.SH.", "Guruh", "Holati", "Vaqt"],
            "col_widths": [3, 1.5, 1.2, 1],
            "rows": [
                [
                    s.full_name,
                    s.group.name if s.group else "-",
                    "Keldi" if s.id in came_map else ("Sababli" if s.id in excused_ids else "Kelmagan"),
                    came_map.get(s.id, "—"),
                ]
                for s in students
            ],
        },
    ]
    return build_pdf_response(
        f"kunlik_davomat_{day.isoformat()}.pdf",
        "Kunlik davomat hisoboti",
        f"Sana: {day.strftime('%d.%m.%Y')}",
        sections,
    )


@require_staff_or_teacher
def weekly_pdf_view(request):
    day = _parse_date(request.GET.get("date"))
    start = day - timedelta(days=day.weekday())
    days = [start + timedelta(days=i) for i in range(6)]
    groups = list(_scoped_groups(request.user))
    group_id = int(request.GET["group"]) if request.GET.get("group", "").isdigit() else None
    active_groups = [g for g in groups if g.id == group_id] if group_id else groups
    students = [s for s in _scoped_students(request.user) if not group_id or s.group_id == group_id]

    att_set = set(Attendance.objects.filter(date__in=days, student__in=students).values_list("student_id", "date"))
    sab_set = set(Sababli.objects.filter(date__in=days, student__in=students).values_list("student_id", "date"))
    headers = ["F.I.SH.", "Guruh"] + [d.strftime("%d.%m") for d in days] + ["Jami"]
    rows = []
    for s in students:
        marks = []
        cnt = 0
        for d in days:
            if (s.id, d) in att_set:
                marks.append("+")
                cnt += 1
            elif (s.id, d) in sab_set:
                marks.append("S")
            else:
                marks.append("-")
        rows.append([s.full_name, s.group.name if s.group else "-"] + marks + [f"{cnt}/{len(days)}"])

    return build_pdf_response(
        f"haftalik_davomat_{start.isoformat()}.pdf",
        "Haftalik davomat hisoboti",
        f"Davr: {start.strftime('%d.%m.%Y')} — {days[-1].strftime('%d.%m.%Y')}",
        [{"headers": headers, "rows": rows, "note": "+ : keldi, S : sababli, - : kelmagan"}],
        is_landscape=True,
    )


@require_staff_or_teacher
def semester_pdf_view(request):
    day = _parse_date(request.GET.get("date"))
    start, end, name = semester_range(day)
    groups = list(_scoped_groups(request.user))
    group_id = int(request.GET["group"]) if request.GET.get("group", "").isdigit() else None
    active_groups = [g for g in groups if g.id == group_id] if group_id else groups
    students = [s for s in _scoped_students(request.user) if not group_id or s.group_id == group_id]

    total_days_by_group = {}
    for g in active_groups:
        dates = set(
            Lesson.objects.filter(group=g, date__gte=start, date__lte=end).values_list("date", flat=True)
        )
        att_dates = set(
            Attendance.objects.filter(student__group=g, date__gte=start, date__lte=end).values_list("date", flat=True)
        )
        total_days_by_group[g.id] = len(dates | att_dates)

    rows = []
    for s in students:
        came = Attendance.objects.filter(student=s, date__gte=start, date__lte=end).values("date").distinct().count()
        sab = Sababli.objects.filter(student=s, date__gte=start, date__lte=end).values("date").distinct().count()
        tot = total_days_by_group.get(s.group_id, 0)
        pct = f"{round((came * 100) / tot)}%" if tot > 0 else "—"
        rows.append([s.full_name, s.group.name if s.group else "-", tot, came, sab, max(tot - came - sab, 0), pct])

    return build_pdf_response(
        f"semestr_davomat_{start.isoformat()}.pdf",
        f"Semestr davomat hisoboti — {name}",
        f"Davr: {start.strftime('%d.%m.%Y')} — {end.strftime('%d.%m.%Y')}",
        [
            {
                "headers": ["F.I.SH.", "Guruh", "Darslar", "Kelgan", "Sababli", "Kelmagan", "Foiz"],
                "col_widths": [2.8, 1.5, 0.9, 0.9, 0.9, 1, 0.9],
                "rows": rows,
            }
        ],
        is_landscape=True,
    )
