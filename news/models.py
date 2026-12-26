import secrets

from django.db import models

from users.models import Teacher

WEEKDAYS = [
    (0, "Dushanba"),
    (1, "Seshanba"),
    (2, "Chorshanba"),
    (3, "Payshanba"),
    (4, "Juma"),
    (5, "Shanba"),
    (6, "Yakshanba"),
]

TURLAR = [
    ("maruza", "Maruza"),
    ("amaliy", "Amaliy"),
    ("lab", "Laboratoriya"),
]


class Group(models.Model):
    name = models.CharField("Guruh nomi", max_length=120)
    teacher = models.ForeignKey(
        Teacher,
        on_delete=models.CASCADE,
        related_name="groups",
        verbose_name="Ustoz",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["name"]
        verbose_name = "Guruh"
        verbose_name_plural = "Guruhlar"

    def __str__(self):
        return self.name


class Semester(models.Model):
    name = models.CharField("Semestr nomi", max_length=120)
    start_date = models.DateField("Boshlanish sanasi")
    end_date = models.DateField("Tugash sanasi")
    is_active = models.BooleanField("Faol", default=True)

    class Meta:
        ordering = ["-is_active", "-start_date"]
        verbose_name = "Semestr"
        verbose_name_plural = "Semestrlar"

    def __str__(self):
        return self.name


class Schedule(models.Model):
    semester = models.ForeignKey(Semester, on_delete=models.CASCADE, related_name="schedules")
    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="schedules")
    teacher = models.ForeignKey(
        Teacher,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="schedules",
    )
    weekday = models.PositiveSmallIntegerField(choices=WEEKDAYS)
    start_time = models.TimeField()
    end_time = models.TimeField()
    subject = models.CharField("Fan", max_length=200, blank=True, default="")
    room = models.CharField("Xona", max_length=80, blank=True, default="")
    tur = models.CharField("Dars turi", max_length=20, choices=TURLAR, default="maruza")

    class Meta:
        ordering = ["weekday", "start_time"]
        verbose_name = "Dars jadvali"
        verbose_name_plural = "Dars jadvallari"

    def __str__(self):
        return f"{self.group.name} — {self.get_weekday_display()} {self.start_time:%H:%M}"


def generate_unique_pin():
    for _ in range(500):
        pin = f"{secrets.randbelow(900000) + 100000}"
        if not Student.objects.filter(pin=pin).exists():
            return pin
    raise RuntimeError("Bo'sh PIN kod topilmadi.")


class Student(models.Model):
    full_name = models.CharField("F.I.SH.", max_length=200)
    group = models.ForeignKey(
        Group,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="students",
    )
    pin = models.CharField("PIN kod", max_length=6, unique=True, default=generate_unique_pin)
    photo = models.ImageField("Rasm", upload_to="students/", blank=True, null=True)
    face_descriptor = models.JSONField("Yuz vektori", blank=True, null=True)
    is_active = models.BooleanField("Faol", default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["full_name"]
        verbose_name = "O'quvchi"
        verbose_name_plural = "O'quvchilar"

    def __str__(self):
        return self.full_name

    @property
    def has_face(self):
        return bool(self.face_descriptor)

    @property
    def photo_url(self):
        if self.photo:
            try:
                return self.photo.url
            except ValueError:
                return None
        return None


class Lesson(models.Model):
    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="lessons")
    teacher = models.ForeignKey(
        Teacher,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="lessons",
    )
    schedule = models.ForeignKey(
        Schedule,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="lessons",
    )
    date = models.DateField()
    start_time = models.TimeField(null=True, blank=True)
    end_time = models.TimeField(null=True, blank=True)
    topic = models.CharField("Mavzu", max_length=300, blank=True, default="")
    summary = models.JSONField(blank=True, null=True)
    finalized_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-date", "start_time"]
        verbose_name = "Dars"
        verbose_name_plural = "Darslar"

    def __str__(self):
        return f"{self.group.name} ({self.date})"


class Attendance(models.Model):
    student = models.ForeignKey(Student, on_delete=models.CASCADE, related_name="attendances")
    lesson = models.ForeignKey(
        Lesson,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="attendances",
    )
    date = models.DateField(db_index=True)
    checked_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-checked_at"]
        verbose_name = "Davomat"
        verbose_name_plural = "Davomat yozuvlari"
        constraints = [
            models.UniqueConstraint(fields=["student", "date"], name="unique_student_daily_attendance"),
        ]

    def __str__(self):
        return f"{self.student.full_name} — {self.date}"


class Sababli(models.Model):
    student = models.ForeignKey(Student, on_delete=models.CASCADE, related_name="sababli_records")
    date = models.DateField(db_index=True)
    note = models.CharField("Izoh", max_length=300, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-date"]
        verbose_name = "Sababli"
        verbose_name_plural = "Sababli yozuvlar"
        constraints = [
            models.UniqueConstraint(fields=["student", "date"], name="unique_student_daily_sababli"),
        ]

    def __str__(self):
        return f"{self.student.full_name} — {self.date}"


class Author(models.Model):
    full_name = models.CharField("F.I.SH.", max_length=150)
    role = models.CharField("Lavozim", max_length=150, blank=True, default="")
    is_visible = models.BooleanField("Ko'rinsin", default=True)

    class Meta:
        ordering = ["id"]
        verbose_name = "Muallif"
        verbose_name_plural = "Mualliflar"

    def __str__(self):
        return self.full_name
