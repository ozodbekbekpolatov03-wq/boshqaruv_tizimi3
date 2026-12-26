from django.utils import timezone

from users.utils import is_teacher_user

from .models import Author


def davomat_context(request):
    today = timezone.localdate()
    return {
        "site_authors": Author.objects.filter(is_visible=True),
        "today": today.isoformat(),
        "today_uz": today.strftime("%d.%m.%Y"),
        "show_teachers": not is_teacher_user(request.user),
    }
