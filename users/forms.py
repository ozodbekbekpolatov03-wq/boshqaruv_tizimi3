import re

from django import forms
from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError

User = get_user_model()


class TeacherRegisterForm(forms.Form):
    full_name = forms.CharField(label="F.I.SH.", max_length=200)
    phone = forms.CharField(label="Telefon", max_length=20, required=False)
    username = forms.CharField(label="Login", max_length=150)
    password1 = forms.CharField(label="Parol", widget=forms.PasswordInput)
    password2 = forms.CharField(label="Parolni takrorlang", widget=forms.PasswordInput)

    def clean_full_name(self):
        name = " ".join(self.cleaned_data["full_name"].split())
        if len(name) < 3:
            raise forms.ValidationError("F.I.SH. ni to'liq kiriting.")
        return name

    def clean_username(self):
        username = self.cleaned_data["username"].strip()
        if not re.match(r"^[\w.@+-]+$", username):
            raise forms.ValidationError("Login noto'g'ri belgilardan iborat.")
        if User.objects.filter(username__iexact=username).exists():
            raise forms.ValidationError("Bu login band.")
        return username

    def clean_password1(self):
        pw = self.cleaned_data["password1"]
        try:
            validate_password(pw)
        except ValidationError as exc:
            raise forms.ValidationError(exc.messages)
        return pw

    def clean(self):
        cleaned = super().clean()
        p1 = cleaned.get("password1")
        p2 = cleaned.get("password2")
        if p1 and p2 and p1 != p2:
            self.add_error("password2", "Parollar mos kelmadi.")
        return cleaned
