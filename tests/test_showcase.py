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
            sent = {}

            def send(req):
                self.assertEqual(req.full_url, url.split("#")[0] + "api/import")
                sent.update(json.loads(req.data))
                for entry in sent["entries"]:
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
            # How many days are missing depends on where the weekends fall.
            self.assertGreater(len(sent["entries"]), 150)
            self.assertEqual(report["imported"], len(sent["entries"]))
            self.assertEqual(report["dayDraftsImported"], len(sent["dayDrafts"]))
            self.assertEqual(report["projectsImported"], 3)
            # The pictures show a finished novel, and every word of it was written on some day.
            novel = sent["projects"][0]
            # The words the pictures show being typed bring it to 100,000.
            self.assertEqual(novel["written"], 100000 - 34)
            self.assertEqual(sum(d["entered"] for d in sent["dayDrafts"] if d["projectId"] == novel["id"]), novel["written"])
            self.assertNotIn(httpd.key, output.getvalue())
