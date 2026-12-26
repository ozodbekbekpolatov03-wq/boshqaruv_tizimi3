import re
from urllib.parse import quote

from django.conf import settings
from django.core.cache import cache
from django.shortcuts import redirect, render
from django.utils import timezone


def is_teacher_user(user):
    if not user or not user.is_authenticated:
        return False
    teacher = getattr(user, "teacher_profile", None)
    return bool(teacher and teacher.is_active)


def safe_next_url(next_url):
    if not isinstance(next_url, str):
        return ""
    trimmed = next_url.strip()
    if not trimmed.startswith("/") or trimmed.startswith("//"):
        return ""
    if re.match(r"^/logout(/|\?|$)", trimmed, re.IGNORECASE):
        return ""
    return trimmed


def home_url(user):
    if is_teacher_user(user):
        today = timezone.localdate().isoformat()
        return f"/board/?date={today}"
    if user and user.is_authenticated and user.is_staff:
        return "/admin-panel/"
    return "/"


def client_ip(request):
    fwd = request.META.get("HTTP_X_FORWARDED_FOR", "")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.META.get("REMOTE_ADDR", "unknown")


def get_pin_fails(ip):
    return int(cache.get(f"pin_fail:{ip}", 0))


def incr_pin_fails(ip):
    key = f"pin_fail:{ip}"
    count = get_pin_fails(ip) + 1
    cache.set(key, count, timeout=settings.PIN_LOCK_SECONDS)
    return count


def reset_pin_fails(ip):
    cache.delete(f"pin_fail:{ip}")


def require_staff_or_teacher(view_func):
    def wrapped(request, *args, **kwargs):
        if is_teacher_user(request.user) or (request.user.is_authenticated and request.user.is_staff):
            from news.finalize_lessons import finalize_due_lessons

            finalize_due_lessons()
            return view_func(request, *args, **kwargs)
        next_url = quote(request.get_full_path(), safe="")
        return redirect(f"/login/?next={next_url}")

    return wrapped


def require_teacher(view_func):
    def wrapped(request, *args, **kwargs):
        if is_teacher_user(request.user):
            from news.finalize_lessons import finalize_due_lessons

            finalize_due_lessons()
            return view_func(request, *args, **kwargs)
        if request.user.is_authenticated and request.user.is_staff:
            return redirect("/board/")
        next_url = quote(request.get_full_path(), safe="")
        return redirect(f"/login/?next={next_url}")

    return wrapped


def require_staff(view_func):
    def wrapped(request, *args, **kwargs):
        if not request.user.is_authenticated:
            next_url = quote(request.get_full_path(), safe="")
            return redirect(f"/login/?next={next_url}")
        if request.user.is_staff:
            return view_func(request, *args, **kwargs)
        switch_target = quote(f"/login/?next={quote(request.get_full_path(), safe='')}", safe="")
        return render(
            request,
            "davomat/error.html",
            {
                "status": 403,
                "heading": "Ruxsat berilmagan",
                "message": f"Siz hozir «{request.user.username}» akkauntidasiz. Ushbu bo'lim faqat administratorlar uchun ochiq.",
                "switch_url": f"/logout/?next={switch_target}",
                "switch_label": "Chiqish va admin bilan kirish",
            },
            status=403,
        )

    return wrapped
