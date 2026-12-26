from django.contrib import admin

from .models import Teacher


@admin.register(Teacher)
class TeacherAdmin(admin.ModelAdmin):
    list_display = ("full_name", "user", "phone", "has_face", "is_active")
    list_filter = ("is_active",)
    search_fields = ("full_name", "user__username", "phone")
