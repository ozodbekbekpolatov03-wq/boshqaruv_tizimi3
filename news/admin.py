from django.contrib import admin

from .models import Attendance, Author, Group, Lesson, Sababli, Schedule, Semester, Student

admin.site.register(Group)
admin.site.register(Semester)
admin.site.register(Schedule)
admin.site.register(Lesson)
admin.site.register(Attendance)
admin.site.register(Sababli)
admin.site.register(Author)


@admin.register(Student)
class StudentAdmin(admin.ModelAdmin):
    list_display = ("full_name", "group", "pin", "has_face", "is_active")
    list_filter = ("group", "is_active")
    search_fields = ("full_name", "pin")
