import os

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand

User = get_user_model()


class Command(BaseCommand):
    help = "ADMIN_USERNAME va ADMIN_PASSWORD env o'zgaruvchilaridan admin akkaunt yaratish/yangilash"

    def handle(self, *args, **options):
        username = (os.getenv("ADMIN_USERNAME") or "").strip()
        password = os.getenv("ADMIN_PASSWORD") or ""
        if not username or not password:
            self.stderr.write("ADMIN_USERNAME va ADMIN_PASSWORD .env faylida belgilanmagan.")
            return
        user, created = User.objects.get_or_create(username=username, defaults={"is_staff": True, "is_superuser": True})
        user.is_staff = True
        user.is_superuser = True
        user.is_active = True
        user.set_password(password)
        user.save()
        status = "yaratildi" if created else "yangilandi"
        self.stdout.write(self.style.SUCCESS(f"Admin '{username}' {status}."))
