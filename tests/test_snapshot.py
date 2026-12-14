"""Lightweight offline checks for this source snapshot, using temporary local accounts."""
import os
from pathlib import Path
import secrets
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient


class StudioTests(unittest.TestCase):
    def test_studio_has_no_saved_conversations(self):
        page = (Path(__file__).resolve().parents[1] / "src/static/studio/index.html").read_text(encoding="utf-8")
        self.assertIn("const memories={nova:[]}", page)
        self.assertIn("const diaries={nova:[]}", page)
        self.assertIn("messages:[]", page)

    @unittest.skipUnless(os.name == "nt", "Windows credential protection required")
    def test_registration_and_login_with_no_external_provider(self):
        with tempfile.TemporaryDirectory() as td, patch.dict(os.environ, {}, clear=True), \
                patch("urllib.request.OpenerDirector.open", side_effect=AssertionError("unexpected external request")):
            from src.webapp import create_app
            app = create_app(Path(td), local_vault=True, external_enabled=False)
            with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000)) as client:
                self.assertEqual(client.get("/studio/").status_code, 200)
                profile = client.get("/api/v2/bootstrap").json()["data"]
                self.assertFalse(profile["authenticated"])
                client.headers["X-FitVision-CSRF"] = profile["csrf_token"]
                account = {"username": "user_" + secrets.token_hex(4), "password": secrets.token_urlsafe(24)}
                result = client.post("/api/v2/account/register", json=account)
                self.assertEqual(result.status_code, 200)
                self.assertTrue(result.json()["data"]["authenticated"])
                for url in ("/api/v2/wardrobe/items", "/api/v2/characters"):
                    self.assertEqual(client.get(url).status_code, 200)
                self.assertEqual(client.post("/api/v2/account/logout").status_code, 200)
                self.assertFalse(client.get("/api/v2/account").json()["data"]["authenticated"])
                self.assertTrue(client.post("/api/v2/account/login", json=account).json()["data"]["authenticated"])


if __name__ == "__main__":
    unittest.main()
