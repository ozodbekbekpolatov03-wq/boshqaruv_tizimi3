from django.conf import settings
from django.contrib import messages
from django.contrib.auth import authenticate, get_user_model, login, logout, update_session_auth_hash
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError
from django.shortcuts import redirect, render
from django.views.decorators.http import require_POST

from .forms import TeacherRegisterForm
from .models import Teacher
from .utils import home_url, require_teacher, safe_next_url

User = get_user_model()


def login_view(request):
    if request.user.is_authenticated:
        return redirect(home_url(request.user))

    error = None
    next_url = safe_next_url(request.POST.get("next") or request.GET.get("next"))

    if request.method == "POST":
        username = (request.POST.get("username") or "").strip()
        password = request.POST.get("password") or ""
        matched_user = User.objects.filter(username__iexact=username).first()
        user = authenticate(request, username=matched_user.username, password=password) if matched_user else None
        if user and user.is_active:
            login(request, user)
            return redirect(next_url or home_url(user))
        error = "Login yoki parol noto'g'ri."

    return render(
        request,
        "users/login.html",
        {
            "error": error,
            "next": next_url,
            "registration_open": settings.TEACHER_REGISTRATION_OPEN,
        },
    )


def logout_view(request):
    dest = safe_next_url(request.GET.get("next")) or "/"
    logout(request)
    return redirect(dest)


def register_view(request):
    if not settings.TEACHER_REGISTRATION_OPEN:
        messages.error(request, "Hozircha ro'yxatdan o'tish yopiq. Administrator bilan bog'laning.")
        return redirect("/login/")
    if request.user.is_authenticated:
        return redirect(home_url(request.user))

    errors = {}
    values = {}
    if request.method == "POST":
        values = {
            "full_name": request.POST.get("full_name", ""),
            "phone": request.POST.get("phone", ""),
            "username": request.POST.get("username", ""),
        }
        form = TeacherRegisterForm(request.POST)
        if form.is_valid():
            user = User.objects.create_user(
                username=form.cleaned_data["username"],
                password=form.cleaned_data["password1"],
                is_staff=False,
                is_active=True,
            )
            Teacher.objects.create(
                user=user,
                full_name=form.cleaned_data["full_name"],
                phone=form.cleaned_data.get("phone", "").strip()[:20],
                is_active=True,
            )
            login(request, user)
            messages.success(request, "Ro'yxatdan o'tish muvaffaqiyatli yakunlandi!")
            return redirect(home_url(user))
        for field, errs in form.errors.items():
            key = "non_field" if field == "__all__" else field
            errors[key] = errs[0]

    return render(request, "users/register.html", {"errors": errors, "values": values})


@require_POST
@require_teacher
def change_password_view(request):
    cur = request.POST.get("current_password") or ""
    p1 = request.POST.get("new_password1") or ""
    p2 = request.POST.get("new_password2") or ""
    if not request.user.check_password(cur):
        messages.error(request, "Joriy parol noto'g'ri.")
        return redirect("/profile/")
    if p1 != p2:
        messages.error(request, "Yangi parollar mos kelmadi.")
        return redirect("/profile/")
    try:
        validate_password(p1, user=request.user)
    except ValidationError as exc:
        messages.error(request, exc.messages[0])
        return redirect("/profile/")
    request.user.set_password(p1)
    request.user.save()
    update_session_auth_hash(request, request.user)
    messages.success(request, "Parol muvaffaqiyatli yangilandi.")
    return redirect("/profile/")
