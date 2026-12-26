from datetime import date

from django.test import TestCase

from .attendance_service import semester_range
from .models import generate_unique_pin


class DavomatHelpersTests(TestCase):
    def test_generate_unique_pin_format(self):
        pin = generate_unique_pin()
        self.assertEqual(len(pin), 6)
        self.assertTrue(pin.isdigit())

    def test_semester_range_fall(self):
        start, end, name = semester_range(date(2026, 10, 15))
        self.assertEqual(start, date(2026, 9, 1))
        self.assertEqual(end, date(2027, 1, 31))
        self.assertEqual(name, "1-semestr")

    def test_semester_range_spring(self):
        start, end, name = semester_range(date(2026, 3, 10))
        self.assertEqual(start, date(2026, 2, 1))
        self.assertEqual(end, date(2026, 6, 30))
        self.assertEqual(name, "2-semestr")
