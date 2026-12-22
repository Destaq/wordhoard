"""Run the screenshot seeder through the authenticated local HTTP handler."""
from io import BytesIO, StringIO
import json
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch

import server
from tests.stdio_server import TestServer


class ShowcaseTest(unittest.TestCase):
    def test_seed_private_journal(self):
        with tempfile.TemporaryDirectory() as home, TestServer(0, Path(home)) as httpd:
            httpd.in_memory = True
            url = server.launch_url(httpd.server_port, httpd.key)

            def send(req):
                self.assertEqual(req.full_url, url.split("#")[0] + "api/import")
                for entry in json.loads(req.data)["entries"]:
                    paragraphs = entry["text"].split("\n\n")
                    self.assertEqual(len(paragraphs), len(set(paragraphs)), entry["date"])
                status, body, _ = httpd.exchange(req.get_method(), req.selector, req.data, req.headers)
                self.assertEqual(status, 200)
                return BytesIO(body)

            script = Path(__file__).resolve().parents[1] / "scripts/showcase/seed.py"
            with patch("urllib.request.urlopen", send), patch.object(sys, "stdin", StringIO(url + "\n")), \
                    patch.object(sys, "stdout", StringIO()) as output:
                runpy.run_path(str(script))
            report = json.loads(output.getvalue())
            self.assertEqual(report["imported"], 111)
            self.assertEqual(report["projectsImported"], 2)
            self.assertNotIn(httpd.key, output.getvalue())
