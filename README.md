# Davomat Boshqaruv Tizimi (Python / Django)

Asl Django tuzilishi (`config/`, `users/`, `news/`, `templates/`, `static/`, `fonts/`, `manage.py`) asosida qayta tiklangan va barcha yangi dizayn, xavfsizlik hamda hisobot yaxshilanishlari bilan boyitilgan versiya.

## Ishga tushirish

```bash
python3 -m venv venv
source venv/bin/activate   # Windows: venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env
python manage.py makemigrations users news
python manage.py migrate
python manage.py createsuperuser
python manage.py runserver
```

Yoki `.env` faylida `ADMIN_USERNAME` va `ADMIN_PASSWORD` ni belgilab, quyidagi buyruq orqali administrator yaratishingiz mumkin:

```bash
python manage.py seed_admin
```

## Asosiy sahifalar

- `/` — Davomat kioski (yuz + 6 xonali PIN)
- `/face-login/` — Ustoz yuz orqali kirishi (`teacher_only` qat'iy tekshiruv bilan)
- `/login/` va `/register/` — Kirish / ro'yxatdan o'tish
- `/admin-panel/` — Administrator paneli (`is_staff` foydalanuvchilar uchun)
- `/board/` — Chart.js grafikli Dashboard
- `/present/` va `/absent/` — Kelgan / kelmaganlar (+ barchasini keldi qilish)
- `/groups/` — Guruhlar, o'quvchilar va tarix modali
- `/profile/` — Ustoz profili, parol o'zgartirish va haftalik dars jadvali
- `/semesters/` — Semestrlar boshqaruvi
- `/daily-pdf/`, `/weekly-pdf/`, `/semester-pdf/`, `/export-csv/` — ReportLab PDF va UTF-8 BOM CSV eksportlar
