from django.conf import settings
from django.db import models


class Teacher(models.Model):
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="teacher_profile",
    )
    full_name = models.CharField("F.I.SH.", max_length=200)
    phone = models.CharField("Telefon", max_length=20, blank=True, default="")
    photo = models.ImageField("Rasm", upload_to="teachers/", blank=True, null=True)
    face_descriptor = models.JSONField("Yuz vektori", blank=True, null=True)
    is_active = models.BooleanField("Faol", default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["full_name"]
        verbose_name = "Ustoz"
        verbose_name_plural = "Ustozlar"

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
