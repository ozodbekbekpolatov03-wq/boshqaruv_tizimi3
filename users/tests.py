from django.test import TestCase

from .utils import safe_next_url


class AuthUtilsTests(TestCase):
    def test_safe_next_url_allows_local_path(self):
        self.assertEqual(safe_next_url("/admin-panel/"), "/admin-panel/")

    def test_safe_next_url_blocks_external_and_logout(self):
        self.assertEqual(safe_next_url("//evil.com"), "")
        self.assertEqual(safe_next_url("https://evil.com"), "")
        self.assertEqual(safe_next_url("/logout/"), "")
