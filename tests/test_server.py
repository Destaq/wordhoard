"""Run from the project directory with python3 -B -m unittest discover -s tests."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import date
import gzip
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

import server
from tests.stdio_server import TestServer


DAY = "2024-02-29"
server.DURABLE = False
PATH = "/api/entries/" + DAY
PROJECT = {
    "id": "fd7b7832-1765-4400-b53e-87184f3894a3", "title": "The Door", "kind": "story",
    "revision": 0, "updatedAt": 1655000060000, "archived": False,
    "chapters": [
        {"id": "5b3226d7-6ef7-41e6-9263-f8343ff26c88", "title": "", "text": "Příběh…"},
        {"id": "a9b3760a-71a1-4de8-a48b-77de809277e5", "title": "Two", "text": "Another page."},
    ],
}
MANUSCRIPT = "/api/projects/" + PROJECT["id"]


class StartupTest(unittest.TestCase):
    def test_opening_a_journal_removes_an_old_spotify_sign_in(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            home.chmod(0o700)
            path = server.Journal(home).path
            with closing(sqlite3.connect(path)) as db, db:
                db.execute("CREATE TABLE spotify (id INTEGER PRIMARY KEY, client_id TEXT, refresh TEXT, connection_id TEXT)")
                db.execute("INSERT INTO spotify VALUES (1,'client','old-refresh-token','x')")
            server.Journal(home)
            with closing(sqlite3.connect(path)) as db:
                self.assertIsNone(db.execute("SELECT 1 FROM sqlite_master WHERE name='spotify'").fetchone())
                db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            self.assertNotIn(b"old-refresh-token", path.read_bytes())

    def test_backup_arriving_during_creation_stays_out_of_rotation(self):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root)
            backups = home / "backups"
            original = backups / "2000-01-01.json"
            create = server.Journal._create_schema

            def restore(journal, path):
                create(journal, path)
                backups.mkdir()
                original.write_text("recovered")

            with patch.object(server.Journal, "_create_schema", restore):
                journal = server.Journal(home)
            journal.save(DAY, {"text": "First", "revision": 0})
            for day in range(1, 15):
                (backups / f"2001-01-{day:02d}.json").write_text('{"entries":[{"date":"2000-01-01","text":"First"}],"projects":[]}')
            journal.save(DAY, {"text": "Second", "revision": 1})
            self.assertEqual(original.read_text(), "recovered")
            self.assertFalse((backups / "2001-01-01.json").exists())
            self.assertEqual(len(list(backups.iterdir())), 15)

    def test_the_start_never_waits_for_this_computers_name(self):
        with tempfile.TemporaryDirectory() as root, \
                patch("socket.getfqdn", side_effect=AssertionError("looked up a name")):
            try:
                httpd = server.LocalServer(0, Path(root) / "notes")
            except PermissionError:
                self.skipTest("this sandbox forbids bind()")
            with httpd:
                self.assertEqual(httpd.server_address, ("127.0.0.1", httpd.server_port))
                self.assertGreater(httpd.server_port, 0)

    def test_server_checks_its_own_asset_directory(self):
        with tempfile.TemporaryDirectory() as root, patch.object(server.LocalServer, "server_bind"), \
                patch.object(server.LocalServer, "server_activate"):
            public = Path(root)
            with self.assertRaisesRegex(ValueError, "outside public/"):
                with server.LocalServer(0, public / "notes", public):
                    pass
            self.assertEqual(list(public.iterdir()), [])

    def test_occupied_port_leaves_journal_alone(self):
        with patch.object(server.LocalServer, "server_bind", side_effect=OSError("Port in use")), \
                patch.object(server, "open_journal") as open_journal:
            with self.assertRaisesRegex(OSError, "Port in use"):
                server.LocalServer(0)
            open_journal.assert_not_called()


class WritingDayTest(unittest.TestCase):
    """Move only the date. test_native_store crosses real time zones in both stores."""
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.journal = server.Journal(Path(folder.name) / "data")
        local = patch.object(server, "local_date", lambda: self.today)
        local.start()
        self.addCleanup(local.stop)

    def pages(self):
        return {e["date"]: e for e in self.journal.read()["entries"]}

    def write(self, day, words):
        prior = self.pages().get(day)
        text = " ".join(["rain"] * words)
        key = PROJECT["id"][:-8] + day.replace("-", "")  # Each day has its own source of words.
        status, page = self.journal.save(day, {
            "text": text, "revision": prior["revision"] if prior else 0, "origins": [[0, len(text), "typed", day]],
            "ids": {"0": [key, 0]}, "tokens": "0,4" + ",1,4" * (words - 1), "pageWords": words,
            "live": {key: list(range(0, words * 5, 5))}, "peakWords": words})
        self.assertEqual((status, page["text"]), (200, text))
        return page["pageWords"] if "survivors" not in page else None

    def rename(self):
        books = self.journal.projects()["projects"]
        chapters = [dict(c, frozen=0, origins=[], tokens="", text="") for c in PROJECT["chapters"]]
        book = dict(PROJECT, title=self.today, frozen=0, chapters=chapters, revision=books[0]["revision"] if books else 0)
        self.assertEqual(self.journal.save_project(PROJECT["id"], book)[0], 200)

    def closed(self):
        return {day for day, page in self.pages().items() if "survivors" in page}

    def test_next_day(self):
        for day, following in (("2026-12-31", "2027-01-01"), ("2028-02-28", "2028-02-29"), ("2027-02-28", "2027-03-01"),
                               ("9999-12-31", "9999-12-31")):
            self.assertEqual(server.next_day(day), following)

    def test_flying_west_then_the_date_passing(self):
        self.today = "2027-01-10"
        self.write("2027-01-10", 1)
        self.today = "2027-01-09"
        self.rename()
        self.assertEqual(self.write("2027-01-10", 2), 2)
        self.today = "2027-01-10"
        self.rename()
        self.assertEqual(self.write("2027-01-10", 3), 3)
        self.today = "2027-01-11"
        self.rename()
        self.assertEqual(self.closed(), {"2027-01-10"})

    def test_clock_a_year_ahead_and_back(self):
        self.today = "2027-01-10"
        self.write("2027-01-10", 1)
        self.today = "2028-01-10"
        self.assertEqual(self.write("2028-01-10", 2), 2)
        self.assertEqual(self.closed(), {"2027-01-10"})
        self.today = "2027-01-11"
        self.write("2027-01-11", 3)
        self.rename()
        self.assertEqual(self.write("2027-01-11", 4), 4)
        self.today = "2027-01-12"
        self.rename()
        self.assertEqual(self.closed(), {"2027-01-10", "2027-01-11"})
        self.assertEqual(self.pages()["2028-01-10"]["pageWords"], 2)

    def test_a_book_keeps_words_from_a_wrong_clock_after_that_date_passes(self):
        def book(revision, **page):
            credit = dict(date="2027-01-20", words=3)
            chapter = dict(PROJECT["chapters"][0], text="rain rain rain", frozen=0, written=3, tokens="0,4,1,4,1,4",
                           origins=[[0, 14, "typed", "2027-01-20"]], ids={"0": [PROJECT["id"], 0]},
                           credit=dict(credit, live={PROJECT["id"]: [0, 5, 10]}))
            status, saved = self.journal.save_project(PROJECT["id"], dict(
                PROJECT, title=self.today, frozen=0, written=3, chapters=[chapter], credit=credit, revision=revision, **page))
            self.assertEqual((status, saved["written"]), (200, 3))

        self.today = "2027-01-20"
        book(0, activity=dict(date=self.today, text="", origins=[], tokens="", revision=0, peakWords=3,
                              manuscripts={PROJECT["id"]: 3}, projectWords=3))
        for revision, self.today in enumerate(("2027-01-10", "2027-01-19", "2027-01-20", "2027-01-21", "2027-02-01"), 1):
            book(revision)

    def test_only_a_used_page_for_tomorrow_counts(self):
        self.today = "2027-01-10"
        following = "2027-01-11"
        self.write(self.today, 1)
        self.assertEqual(self.journal.save(following, {"text": "", "revision": 0})[0], 200)
        self.rename()
        self.assertEqual(self.closed(), set())
        self.assertEqual(self.journal.save(following, {"text": "", "title": "Landing", "revision": 1})[0], 200)
        self.rename()
        self.assertEqual(self.closed(), {"2027-01-10"})

    def test_damaged_page_for_tomorrow_blocks_nothing(self):
        self.today = "2027-01-10"
        self.write(self.today, 1)
        for body in ("[]", b'{"date":"2027-01-11","text":"\xff"}', '{"date":"2027-01-11","text":3}',
                     '{"date":"2027-01-12","text":"Elsewhere"}'):
            with self.subTest(body=body):
                with closing(self.journal.connect()) as db, db:
                    db.execute("INSERT OR REPLACE INTO entries VALUES ('2027-01-11',CAST(? AS TEXT))", (body,))
                self.rename()
                with closing(self.journal.connect()) as db, db:
                    db.execute("DELETE FROM entries WHERE day='2027-01-11'")
                self.assertEqual(self.closed(), set())


class ServerTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        self.home = root / "data"
        public = root / "public"
        public.mkdir()
        (public / "index.html").write_text("The desk")
        (public / "icons.svg").write_text("<svg/>")
        (public / "main.js").write_text("export default 1")
        (public / ".private").write_text("private")
        (public / "bad-link").symlink_to(self.home / "journal.sqlite3")
        self.start(public)

    def start(self, public):
        self.httpd = TestServer(0, self.home, public)
        self.port = self.httpd.server_port
        self.assertEqual(self.httpd.server_address[0], "127.0.0.1")
        self.addCleanup(self.httpd.server_close)
        if not self.httpd.in_memory:
            worker = threading.Thread(target=self.httpd.serve_forever, args=(.01,), daemon=True)
            worker.start()
            self.addCleanup(worker.join)
            self.addCleanup(self.httpd.shutdown)

    def call(self, method, path, body=None, headers=None, *, authenticated=True):
        headers = dict(headers or {})
        if authenticated:
            headers.setdefault("X-Wordhoard-Key", self.httpd.key)
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
            headers.setdefault("Content-Type", "application/json")
        status, result, response_headers = self.httpd.exchange(method, path, body, headers)
        if result and response_headers.get_content_type() == "application/json":
            result = json.loads(result)
        return status, result, response_headers

    def request(self, method, path, body=None, headers=None, status=200):
        actual, result, response_headers = self.call(method, path, body, headers)
        self.assertEqual(actual, status, result)
        self.assertEqual(response_headers["Cache-Control"], "no-store")
        self.assertIsNone(response_headers.get("Access-Control-Allow-Origin"))
        return result

    def test_roundtrip_and_persistence(self):
        self.assertEqual(self.request("GET", "/api/entries"), {"entries": []})
        initial = {
            "date": DAY, "text": "Příliš žluťoučký kůň\n📝\n\n",
            "activeMs": 55000, "breaks": 2, "breaksAtGoal": 0, "completedAt": 1655000060000,
            "startedAt": 1655000000000, "timeTo750Ms": 52000, "peakWords": 821,
            "revision": 0, "updatedAt": 1,
        }
        saved = self.request("PUT", PATH, initial, {"Origin": f"http://127.0.0.1:{self.port}"})
        self.assertGreater(saved["updatedAt"], 1)
        self.assertEqual(saved, dict(initial, updatedAt=saved["updatedAt"], revision=1,
                                     goal=750, timeline=[], projectWords=0))
        self.assertEqual(server.Journal(self.home).read(), {"entries": [saved]})
        self.assertEqual(self.home.stat().st_mode & 0o777, 0o700)
        self.assertEqual((self.home / "journal.sqlite3").stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.request("PUT", PATH, initial, status=409), {"entry": saved})
        self.assertEqual(self.request("GET", "/api/entries"), {"entries": [saved]})

    def test_conflicting_tabs(self):
        first = self.request("PUT", PATH, {"text": "first", "revision": 0})
        with ThreadPoolExecutor(max_workers=2) as pool:
            writes = list(pool.map(lambda text: self.call("PUT", PATH, dict(first, text=text)), ["a", "b"]))
        success, conflict = sorted(writes, key=lambda x: x[0])
        self.assertEqual((success[0], conflict[0]), (200, 409))
        self.assertEqual(conflict[1], {"entry": success[1]})
        self.assertEqual(self.request("GET", PATH + "/revisions")["entries"], [first])

    def test_snapshots_and_recovery(self):
        initial = self.request("PUT", PATH, {"text": "keep me", "revision": 0})
        saved = self.request("PUT", PATH, dict(initial, text=""))
        previous = self.request("GET", PATH + "/revisions")["entries"][0]
        self.assertEqual(initial, previous)
        restored = self.request("PUT", PATH, dict(previous, revision=saved["revision"]))
        self.assertEqual(restored["text"], "keep me")
        for i in range(25):
            restored = self.request("PUT", PATH, dict(restored, text=str(i)))
        self.request("PUT", PATH, dict(restored, activeMs=5))
        history = self.request("GET", PATH + "/revisions")["entries"]
        self.assertEqual([e["text"] for e in history[:5]], ["23", "22", "21", "20", "19"])
        self.assertEqual(history[-1], initial)
        self.assertEqual(self.request("GET", PATH + "/revisions/1"), {"entries": [initial]})
        self.assertEqual(self.request("GET", PATH + "/revisions/list")["versions"][-1],
                         {"revision": 1, "updatedAt": initial["updatedAt"]})
        backup = self.home / "backups" / (date.today().isoformat() + ".json.gz")
        self.assertEqual(json.loads(gzip.decompress(backup.read_bytes())),
                         {"snapshotSequence": 1, "version": 2, "entries": [initial], "projects": []})
        self.assertEqual(backup.stat().st_mode & 0o777, 0o600)

    def test_bad_snapshot_location_does_not_lose_content(self):
        saved = self.request("PUT", PATH, {"text": "safe", "revision": 0})
        (self.home / "backups").write_text("block mkdir")
        for text in ("also safe", "still safe"):
            saved = self.request("PUT", PATH, dict(saved, text=text))
            self.assertIn("backups folder", saved.pop("backupWarning"))
        self.request("POST", "/api/import", {"entries": [{"date": "2024-03-01", "text": "new"}]}, status=500)
        self.assertEqual(self.request("GET", "/api/entries"), {"entries": [saved]})
        (self.home / "backups").unlink()
        self.request("POST", "/api/import", {"entries": [{"date": "2024-03-01", "text": "new"}]})

    def test_a_confirmed_save_is_on_the_disk(self):
        with patch.object(server, "DURABLE", True), closing(self.httpd.journal.connect()) as db:
            self.assertEqual(db.execute("PRAGMA synchronous").fetchone(), (3,))
            self.assertEqual(db.execute("PRAGMA fullfsync").fetchone(), (1,))
        flushed = []

        def flush(folder):
            self.assertFalse((folder / "journal.sqlite3-journal").exists())
            with closing(sqlite3.connect(folder / "journal.sqlite3")) as db:
                flushed.append(db.execute("SELECT json_extract(body,'$.text') FROM entries ORDER BY day").fetchall())

        with patch.object(server, "flush", flush):
            saved = self.request("PUT", PATH, {"text": "one", "revision": 0})
            self.request("PUT", PATH, dict(saved, text="two"))
            self.request("POST", "/api/import", {"entries": [{"date": "2024-03-01", "text": "three"}]})
        self.assertEqual(flushed, [[("one",)], [("two",)], [("two",), ("three",)]])
        with patch.object(server, "DURABLE", True):
            server.flush(self.home)
            server.flush(self.home / "missing")  # The save itself has succeeded.
            if full := getattr(server.fcntl, "F_FULLFSYNC", None):
                with patch.object(server.fcntl, "fcntl") as sync:
                    server.flush(self.home)
                self.assertEqual([call.args[1] for call in sync.call_args_list], [full])

    def test_atomic_import(self):
        saved = self.request("PUT", PATH, {"text": "keep", "revision": 0})
        incoming = {"date": "2024-03-01", "text": "new", "updatedAt": 1234, "revision": 77}
        self.request("POST", "/api/import", {"entries": [incoming, {"date": "2024-02-31", "text": ""}]}, status=400)
        self.assertEqual(self.request("GET", "/api/entries"), {"entries": [saved]})
        items = [dict(saved, text="do not overwrite"), incoming, dict(incoming, text="duplicate")]
        result = self.request("POST", "/api/import", {"entries": items})
        self.assertEqual(result, {"imported": 1, "skipped": 2})
        new, old = self.request("GET", "/api/entries")["entries"]
        self.assertEqual(old, saved)
        self.assertEqual(new, server.entry_data(dict(incoming, revision=1)))
        self.assertEqual(self.request("POST", "/api/import", {"entries": items}), {"imported": 0, "skipped": 3})

    def test_shared_daily_goal(self):
        self.assertEqual(self.request("GET", "/api/settings"), {})
        entry = self.request("PUT", PATH, {"text": "old goal", "revision": 0})
        for goal in [1, 100000, 875]:
            self.assertEqual(self.request("PUT", "/api/settings", {"goal": goal}), {"goal": goal})
            self.assertEqual(self.request("GET", "/api/settings"), {"goal": goal})
        for invalid in [[], {}, {"goal": True}, {"goal": 0}, {"goal": 100001}, {"goal": "300"}]:
            self.request("PUT", "/api/settings", invalid, status=400)
        self.assertEqual(server.Journal(self.home).settings(), {"goal": 875})
        self.assertEqual(self.request("GET", "/api/entries"), {"entries": [entry]})
        self.assertEqual(entry["goal"], 750)

    def test_goal_timeline_and_old_database(self):
        old = {"date": DAY, "text": "hello", "updatedAt": 500, "revision": 1}
        with closing(self.httpd.journal.connect()) as db, db:
            db.execute("INSERT INTO entries VALUES (?,?)", (DAY, json.dumps(old)))
        [entry] = self.request("GET", "/api/entries")["entries"]
        self.assertEqual((entry["goal"], entry["projectWords"], entry["timeline"]), (750, 0, []))
        data = dict(entry, goal=100000, projectWords=8, timeline=[[i, i * 2] for i in range(5000)])
        saved = self.request("PUT", PATH, data)
        self.assertEqual(saved, dict(data, updatedAt=saved["updatedAt"], revision=2))
        for change in [
            {"goal": 0}, {"goal": True}, {"goal": 100001}, {"goal": 2.5},
        ]:
            self.request("PUT", PATH, dict(old, **change), status=400)
        self.assertEqual(self.request("GET", "/api/entries"), {"entries": [saved]})

    def test_project_persistence_archive_and_revisions(self):
        self.assertEqual(self.request("GET", "/api/projects"), {"projects": []})
        first = self.request("PUT", MANUSCRIPT, PROJECT)
        self.assertGreater(first["updatedAt"], PROJECT["updatedAt"])
        self.assertEqual(first, dict(PROJECT, revision=1, updatedAt=first["updatedAt"]))
        edited = self.request("PUT", MANUSCRIPT, dict(first, kind="book", archived=True,
                                                    chapters=first["chapters"][::-1]))
        self.assertEqual(self.request("PUT", MANUSCRIPT, PROJECT, status=409), {"project": edited})
        self.assertEqual(server.Journal(self.home).projects(), {"projects": [edited]})
        self.assertEqual(self.request("GET", MANUSCRIPT + "/revisions"), {"projects": [first]})
        backup = self.home / "backups" / (date.today().isoformat() + ".json.gz")
        self.assertEqual(json.loads(gzip.decompress(backup.read_bytes())),
                         {"snapshotSequence": 1, "version": 2, "entries": [], "projects": [first]})
        restored = self.request("PUT", MANUSCRIPT, dict(first, revision=edited["revision"]))
        for i in range(22):
            restored = self.request("PUT", MANUSCRIPT, dict(restored, title=str(i)))
        previous = self.request("GET", MANUSCRIPT + "/revisions")["projects"]
        self.assertEqual([p["title"] for p in previous[:5]], [str(i) for i in range(20, 15, -1)])
        self.assertEqual(previous[-1], first)
        self.assertEqual(self.request("GET", MANUSCRIPT + "/revisions/1"), {"projects": [first]})
        self.assertEqual(self.request("GET", MANUSCRIPT + "/revisions/list")["versions"][-1],
                         {"revision": 1, "updatedAt": first["updatedAt"]})

    def test_atomic_activity_conflicts_and_combined_backup(self):
        data = {"date": DAY, "text": "journal", "revision": 0, "goal": 250,
                "projectWords": 4, "timeline": [[1655000060000, 5]]}
        first = self.request("PUT", MANUSCRIPT, dict(PROJECT, activity=data))
        entry = first.pop("activity")
        self.assertEqual(entry["revision"], 1)
        self.assertEqual(self.request("GET", "/api/projects"), {"projects": [first]})
        self.assertEqual(self.request("GET", "/api/entries"), {"entries": [entry]})
        # A stale entry must block the project, even when the project revision is right.
        conflict = self.request("PUT", MANUSCRIPT, dict(first, title="lost", activity=data), status=409)
        self.assertEqual(conflict, {"project": first, "entry": entry})
        # A stale project must likewise never update the entry.
        conflict = self.request("PUT", MANUSCRIPT, dict(PROJECT, activity=dict(entry, projectWords=15)), status=409)
        self.assertEqual(conflict, {"project": first, "entry": entry})
        self.assertEqual(self.request("GET", MANUSCRIPT + "/revisions"), {"projects": []})
        retry = dict(first, title="New title", activity=dict(entry, projectWords=7, text="Journal edit"))
        with ThreadPoolExecutor(max_workers=2) as pool:
            writes = list(pool.map(lambda _: self.call("PUT", MANUSCRIPT, retry), range(2)))
        success, conflict = sorted(writes, key=lambda x: x[0])
        self.assertEqual((success[0], conflict[0]), (200, 409))
        project = success[1]
        saved = project.pop("activity")
        self.assertEqual(conflict[1], {"project": project, "entry": saved})
        self.assertEqual((project["revision"], saved["revision"], saved["projectWords"]), (2, 2, 7))
        self.assertEqual(self.request("GET", MANUSCRIPT + "/revisions"), {"projects": [first]})
        self.assertEqual(self.request("GET", PATH + "/revisions"), {"entries": [entry]})
        backup = self.home / "backups" / (date.today().isoformat() + ".json.gz")
        self.assertEqual(json.loads(gzip.decompress(backup.read_bytes())),
                         {"snapshotSequence": 1, "version": 2, "entries": [entry], "projects": [first]})

    def test_atomic_activity_storage_failure(self):
        first = self.request("PUT", MANUSCRIPT, PROJECT)
        with closing(self.httpd.journal.connect()) as db, db:
            db.execute("""
                CREATE TRIGGER block_entry BEFORE INSERT ON entries BEGIN
                    SELECT RAISE(ABORT, 'writing activity failed');
                END
            """)
        activity = {"date": DAY, "revision": 0, "text": "", "projectWords": 5}
        self.request("PUT", MANUSCRIPT, dict(first, title="new", activity=activity), status=500)
        self.assertEqual(self.request("GET", "/api/projects"), {"projects": [first]})
        self.assertEqual(self.request("GET", MANUSCRIPT + "/revisions"), {"projects": []})
        self.assertEqual(self.request("GET", "/api/entries"), {"entries": []})

    def test_atomic_project_import(self):
        data = {"date": DAY, "text": "a", "projectWords": 2, "goal": 100}
        instance = dict(PROJECT, revision=42)
        for projects in [False, {}, [instance, dict(instance, chapters=None)]]:
            self.request("POST", "/api/import", {"entries": [data], "projects": projects}, status=400)
        self.assertEqual(self.request("GET", "/api/entries"), {"entries": []})
        self.assertEqual(self.request("GET", "/api/projects"), {"projects": []})
        mixed = {"entries": [data], "projects": [instance, dict(instance, title="duplicate")]}
        self.assertEqual(self.request("POST", "/api/import", mixed), {
            "imported": 1, "skipped": 0, "projectsImported": 1, "projectsSkipped": 1,
        })
        self.assertEqual(self.request("POST", "/api/import", mixed), {
            "imported": 0, "skipped": 1, "projectsImported": 0, "projectsSkipped": 2,
        })
        self.assertEqual(self.request("GET", "/api/projects"), {"projects": [dict(PROJECT, revision=1)]})
        self.assertEqual(self.request("POST", "/api/import", {"entries": []}), {"imported": 0, "skipped": 0})

    def test_split_import_requires_a_source_and_allows_reordering(self):
        left, right = PROJECT["chapters"]
        split = {"from": left["id"], "date": DAY, "at": 1, "before": 3, "words": 2}
        project = dict(PROJECT, chapters=[dict(right, split=split)])
        batch = {"entries": [], "projects": [project]}
        self.request("POST", "/api/import", batch, status=400)
        project["chapters"].append(left)
        self.assertEqual(self.request("POST", "/api/import", batch)["projectsImported"], 1)
        note = {"date": DAY, "text": "", "revision": 0}
        self.request("PUT", MANUSCRIPT, dict(project, revision=1, editedChapter=right["id"], activity=note))

    def test_title_and_project_credit_survive_backup_and_import(self):
        credit = {"date": DAY, "words": 7}
        entry = {"date": DAY, "title": "Čtvrtek", "revision": 0, "projectWords": 7, "text": "Thoughts"}
        project = self.request("PUT", MANUSCRIPT, dict(PROJECT, credit=credit, activity=entry))
        first = project.pop("activity")
        self.assertEqual(first["title"], entry["title"])
        self.assertEqual(project["credit"], credit)
        self.request("PUT", PATH, dict(first, title=""))
        self.assertEqual(self.request("GET", PATH + "/revisions")["entries"], [first])
        backup = self.home / "backups" / (date.today().isoformat() + ".json.gz")
        snapshot = json.loads(gzip.decompress(backup.read_bytes()))
        self.assertEqual(snapshot, {"snapshotSequence": 1, "version": 2, "entries": [first], "projects": [project]})
        restored = server.Journal(self.home / "restored")
        restored.import_entries(snapshot)
        self.assertEqual(restored.read(), {"entries": [first]})
        self.assertEqual(restored.projects(), {"projects": [project]})
        cleared = self.request("PUT", MANUSCRIPT, dict(PROJECT, revision=project["revision"]))
        self.assertNotIn("credit", cleared)
        self.assertEqual(self.request("GET", MANUSCRIPT + "/revisions"), {"projects": [project]})

    def test_daily_chapters_capture_each_last_edit_without_changing_word_credit(self):
        one, two = PROJECT["chapters"]
        note = {"date": DAY, "text": "Personal note", "revision": 0, "projectWords": 0}
        self.assertEqual(self.request("GET", PATH + "/chapters"), {"chapters": []})
        first = self.request("PUT", MANUSCRIPT, dict(PROJECT, editedChapter=one["id"], activity=note))
        entry = first.pop("activity")
        self.assertNotIn("editedChapter", first)
        self.assertEqual(self.request("GET", "/api/projects"), {"projects": [first]})
        self.assertEqual(self.request("GET", "/api/entries"), {"entries": [entry]})
        self.assertEqual(entry["projectWords"], 0)
        expected = {
            "projectId": first["id"], "projectTitle": first["title"], "chapterId": one["id"],
            "title": one["title"], "text": one["text"], "updatedAt": first["updatedAt"],
            "chapterOrder": [one["id"], two["id"]],
        }
        self.assertEqual(self.request("GET", PATH + "/chapters"), {"chapters": [expected]})
        revised = dict(one, text="Last edit of the day.", title="Opening")
        second = self.request("PUT", MANUSCRIPT, dict(first, activity=entry, editedChapter=one["id"],
                                                       chapters=[revised, two]))
        more = self.request("PUT", MANUSCRIPT, dict(second, editedChapter=two["id"]))
        saved = self.request("GET", PATH + "/chapters")["chapters"]
        self.assertEqual(len(saved), 2)
        by_chapter = {c["chapterId"]: c for c in saved}
        self.assertEqual(by_chapter[one["id"]], dict(expected, title=revised["title"], text=revised["text"],
                                                     updatedAt=second["updatedAt"]))
        self.assertEqual(by_chapter[two["id"]]["text"], two["text"])
        tomorrow = dict(note, date="2024-03-01")
        later = self.request("PUT", MANUSCRIPT, dict(more, title="Renamed book", activity=tomorrow,
                                                     editedChapter=one["id"], chapters=[dict(one, text=""), two]))
        self.request("PUT", MANUSCRIPT, dict(more, editedChapter=one["id"]), status=409)
        self.assertEqual(self.request("GET", PATH + "/chapters")["chapters"], saved)
        self.assertEqual(self.request("GET", "/api/entries/2024-03-01/chapters"), {
            "chapters": [dict(expected, text="", projectTitle="Renamed book", updatedAt=later["updatedAt"])],
        })
        all_days = self.request("GET", "/api/day-drafts")["dayDrafts"]
        self.assertEqual([d["date"] for d in all_days], [DAY, DAY, tomorrow["date"]])
        self.assertEqual(server.Journal(self.home).day_drafts(), {"dayDrafts": all_days})

    def test_dated_drafts_keep_only_same_day_credit(self):
        chapter = dict(PROJECT["chapters"][0], credit={"date": DAY, "words": 0, "growth": 500})
        note = {"date": DAY, "text": "", "revision": 0, "projectWords": 200}
        project = dict(PROJECT, chapters=[chapter], credit={"date": DAY, "words": 100, "entered": 130, "nonWriting": 15})
        saved = self.request("PUT", MANUSCRIPT, dict(project, editedChapter=chapter["id"], activity=note))
        tomorrow = dict(note, date="2024-03-01")
        self.request("PUT", MANUSCRIPT, dict(saved, editedChapter=chapter["id"], activity=tomorrow))
        first, second = self.request("GET", "/api/day-drafts")["dayDrafts"]
        self.assertEqual(first["chapterWords"], 0)
        self.assertEqual(first["projectWords"], 100)
        self.assertNotIn("chapterWords", second)
        self.assertNotIn("projectWords", second)

    def test_chapter_backup_and_import_ignore_duplicates(self):
        chapter = PROJECT["chapters"][0]
        note = {"date": DAY, "text": "", "revision": 0}
        project = self.request("PUT", MANUSCRIPT, dict(PROJECT, editedChapter=chapter["id"], activity=note))
        entry = project.pop("activity")
        drafts = self.request("GET", "/api/day-drafts")["dayDrafts"]
        self.assertEqual(len(drafts), 1)
        self.request("PUT", PATH, dict(entry, text="After backup"))
        backup = self.home / "backups" / (date.today().isoformat() + ".json.gz")
        snapshot = json.loads(gzip.decompress(backup.read_bytes()))
        self.assertEqual(snapshot, {"snapshotSequence": 1, "version": 2, "entries": [entry],
                                    "projects": [project], "dayDrafts": drafts})
        restored = server.Journal(self.home / "restored")
        self.assertEqual(restored.import_entries(snapshot)["dayDraftsImported"], 1)
        self.assertEqual(restored.day_drafts(), {"dayDrafts": drafts})

        # A previous manuscript need not still exist for its history to be recoverable.
        detached = dict(drafts[0], projectId=PROJECT["chapters"][1]["id"])
        result = self.request("POST", "/api/import", {
            "entries": [], "dayDrafts": [dict(drafts[0], text="Do not overwrite"), detached, detached],
        })
        self.assertEqual(result, {"imported": 0, "skipped": 0, "dayDraftsImported": 1, "dayDraftsSkipped": 2})
        self.assertCountEqual(self.request("GET", "/api/day-drafts")["dayDrafts"], [drafts[0], detached])

    def test_daily_chapter_validation_and_atomic_import(self):
        chapter = PROJECT["chapters"][0]
        note = {"date": DAY, "text": "", "revision": 0}
        for data in [
            dict(PROJECT, editedChapter=chapter["id"]),
            dict(PROJECT, editedChapter=PROJECT["id"], activity=note),
            dict(PROJECT, editedChapter=None, activity=note),
        ]:
            self.request("PUT", MANUSCRIPT, data, status=400)
        item = {
            "date": DAY, "projectId": PROJECT["id"], "chapterId": chapter["id"],
            "projectTitle": PROJECT["title"], "title": chapter["title"], "text": "Valid", "updatedAt": 5,
        }
        for change in [
            {"date": "2023-02-29"}, {"chapterId": None}, {"projectId": "bad"}, {"projectTitle": "a" * 4097},
            {"updatedAt": True}, {"title": 1}, {"text": None}, {"chapterWords": False}, {"projectWords": -1},
        ]:
            self.request("POST", "/api/import", {
                "entries": [note], "projects": [PROJECT], "dayDrafts": [item, dict(item, **change)],
            }, status=400)
        self.request("GET", "/api/entries/2023-02-29/chapters", status=400)
        self.request("PUT", PATH + "/chapters", item, status=404)
        self.request("POST", "/api/import", {"entries": [], "dayDrafts": {}}, status=400)
        self.assertEqual(self.request("GET", "/api/entries"), {"entries": []})
        self.assertEqual(self.request("GET", "/api/projects"), {"projects": []})
        self.assertEqual(self.request("GET", "/api/day-drafts"), {"dayDrafts": []})

    def test_chapter_storage_failure_rolls_back_project_and_activity(self):
        with closing(self.httpd.journal.connect()) as db, db:
            db.execute("""
                CREATE TRIGGER block_draft BEFORE INSERT ON day_drafts BEGIN
                    SELECT RAISE(ABORT, 'writing chapter copy failed');
                END
            """)
        note = {"date": DAY, "text": "unsaved", "revision": 0, "projectWords": 10}
        data = dict(PROJECT, activity=note, editedChapter=PROJECT["chapters"][0]["id"])
        self.request("PUT", MANUSCRIPT, data, status=500)
        self.assertEqual(self.request("GET", "/api/projects"), {"projects": []})
        self.assertEqual(self.request("GET", "/api/entries"), {"entries": []})
        self.assertEqual(self.request("GET", "/api/day-drafts"), {"dayDrafts": []})

    def test_invalid_credit_and_title(self):
        valid = {"date": DAY, "words": 0}
        book = PROJECT
        for credit in [None, [], {}, {"words": 0}, {"date": DAY}, dict(valid, date="2023-02-29"),
                       dict(valid, nonWriting=-1), dict(valid, pastNonWriting=10**7 + 1),
                       dict(valid, words=10**7 + 1), dict(valid, words=-1), dict(valid, words=True)]:
            book = self.request("PUT", MANUSCRIPT, dict(book, credit=credit))
            self.assertTrue(book["settled"])
            self.assertNotIn("credit", book)
            self.assertEqual(book["chapters"], PROJECT["chapters"])
        for value in [False, 1, None, "ů" * 2049]:
            self.request("PUT", PATH, {"text": "", "revision": 0, "title": value}, status=400)
        data = {"text": "", "revision": 0, "title": "ů" * 2048}
        self.assertEqual(self.request("PUT", PATH, data)["title"], data["title"])
        self.assertEqual(self.request("PUT", MANUSCRIPT, dict(book, credit=valid))["credit"], valid)

    def test_invalid_projects(self):
        chapter = PROJECT["chapters"][0]
        for update in [
            {"id": PROJECT["id"].upper()}, {"id": chapter["id"]}, {"revision": -1},
            {"kind": "essay"}, {"archived": 1}, {"chapters": [chapter, chapter]}, {"title": 4},
            {"title": "a" * 4097}, {"chapters": [dict(chapter, id="bad")]},
            {"chapters": [dict(chapter, text=False)]}, {"activity": None},
            {"activity": {"date": DAY, "text": ""}}, {"activity": {"date": DAY, "text": "", "revision": -1}},
        ]:
            self.request("PUT", MANUSCRIPT, dict(PROJECT, **update), status=400)
        self.request("PUT", MANUSCRIPT.upper(), PROJECT, status=404)
        self.request("PUT", MANUSCRIPT, {k: v for k, v in PROJECT.items() if k != "revision"}, status=400)
        self.assertEqual(self.request("GET", "/api/projects"), {"projects": []})

    def test_api_requires_a_launch_header_even_for_local_requests(self):
        for method, target, body in [
            ("GET", "/api/health", None), ("GET", "/api/backup", None),
            ("GET", "/api/entries", None), ("HEAD", "/api/projects", None),
            ("PUT", PATH, {"revision": 0, "text": "must not save"}),
            ("POST", "/api/import", {"entries": []}),
        ]:
            for headers in [{}, {"Cookie": f"wordhoard-{self.port}={self.httpd.key}"}, {"X-Wordhoard-Key": "wrong"},
                            {"Origin": f"http://127.0.0.1:{self.port}", "Sec-Fetch-Site": "same-origin"}]:
                with self.subTest(method=method, target=target, headers=headers):
                    self.assertEqual(self.call(method, target, body, headers, authenticated=False)[0], 403)
        self.assertEqual(self.httpd.journal.read(), {"entries": []})

    def test_only_drawings_are_kept(self):
        self.assertEqual(self.call("GET", "/icons.svg")[2].get_all("Cache-Control"), ["private, max-age=3600"])
        self.assertEqual(self.call("GET", "/index.html")[2].get_all("Cache-Control"), ["no-store"])

    def test_launch_does_not_issue_a_cookie_shared_with_other_ports(self):
        key = self.httpd.key
        self.assertRegex(key, r"^[0-9a-f]{64}$")
        url = urlsplit(server.launch_url(self.port, key))
        # The browser sends the path and query only. No cookie (even one
        # restricted to /api/) can safely hold a secret on a shared host.
        for target in [url.path + ("?" + url.query if url.query else ""), "/?key=" + key]:
            status, body, headers = self.call("GET", target, authenticated=False)
            self.assertNotIn("Set-Cookie", headers)
            self.assertEqual((status, body), (200, b"The desk"))
            self.assertEqual(headers["Cache-Control"], "no-store")
            self.assertEqual(headers["Referrer-Policy"], "no-referrer")
        self.assertEqual((url.query, url.fragment), ("", "key=" + key))
        self.assertEqual(self.call("GET", "/api/entries?key=" + key, authenticated=False)[0], 403)
        self.assertEqual(self.request("GET", "/api/entries"), {"entries": []})
        for wrong in ["x" + key, key + "x", "other=" + key]:
            self.request("GET", "/api/entries", headers={"X-Wordhoard-Key": wrong}, status=403)
        self.request("GET", "/api/entries", headers={"x-wordhoard-key": key}, status=403)  # duplicate
        with TestServer(0, self.home) as other:
            self.assertNotEqual(other.key, key)

    def test_publish_launch_key_without_following_a_link(self):
        self.home.mkdir(mode=0o700)
        token = self.home / f".launch-{self.port}"
        target = self.httpd.public / "index.html"
        token.symlink_to(target)
        with server.published_url(self.httpd):
            self.assertFalse(token.is_symlink())
            self.assertEqual(token.read_text(), self.httpd.key)
            self.assertEqual(token.stat().st_mode & 0o777, 0o600)
        self.assertFalse(token.exists())
        self.assertEqual(target.read_text(), "The desk")

    def test_default_launch_opens_the_journal_before_publishing_the_key(self):
        with patch.dict(os.environ, {"HOME": str(self.home)}, clear=True):
            home = server.launch_home()
            server.Journal(home).save(DAY, {"text": "Before", "revision": 0})
            self.home = None
            with patch.object(server, "open_journal", side_effect=ValueError("Missing journal")):
                with self.assertRaisesRegex(ValueError, "Missing journal"):
                    server.LocalServer(0, public=self.httpd.public)
            self.start(self.httpd.public)
            with server.published_url(self.httpd) as url:
                self.assertEqual(server.running_url(home, self.port), url)
                self.assertEqual(self.call("GET", "/api/settings", authenticated=False)[0], 403)
                self.assertEqual(self.request("GET", "/api/settings"), {})
                self.assertEqual(self.request("GET", "/api/entries")["entries"][0]["text"], "Before")

    def test_launch_key_never_creates_the_journal_folder(self):
        with server.published_url(self.httpd) as url:
            self.assertFalse(self.home.exists())
            self.assertEqual(server.running_url(self.home, self.port), url)

    def test_reopen_after_repairing_journal_permissions(self):
        self.home = self.home.with_name("shared")
        self.home.mkdir()
        self.home.chmod(0o755)
        self.start(self.httpd.public)
        with server.published_url(self.httpd) as url:
            [token] = server.launch_files(self.home, self.port)
            self.assertEqual(token.parent.stat().st_mode & 0o777, 0o700)
            self.assertEqual(token.stat().st_mode & 0o777, 0o600)
            self.assertEqual(server.running_url(self.home, self.port), url)
            self.assertIsNone(server.running_url(self.home.with_name("other"), self.port))
            self.assertEqual(self.call("GET", "/", authenticated=False)[:2], (200, b"The desk"))
            self.assertEqual(self.call("GET", "/api/entries", authenticated=False)[0], 403)
            self.request("GET", "/api/entries", status=500)
            self.assertEqual(list(self.home.iterdir()), [])
            self.home.chmod(0o700)
            self.assertEqual(server.running_url(self.home, self.port), url)
            self.assertEqual(self.request("GET", "/api/entries"), {"entries": []})
            self.assertTrue((self.home / "journal.sqlite3").is_file())
        self.assertIsNone(server.running_url(self.home, self.port))
        self.assertFalse(token.exists())

    def test_no_external_access(self):
        for headers in [
            {"Host": f"example.org:{self.port}"},
            {"Host": "127.0.0.1:1"},
            {"Origin": "https://example.org"},
            {"Origin": "null"},
            {"Origin": "http://127.0.0.1:8888"},
            {"Sec-Fetch-Site": "cross-site"},
            {"Sec-Fetch-Site": "same-site"},
        ]:
            for method in ["GET", "OPTIONS", "PUT"]:
                self.request(method, PATH if method == "PUT" else "/api/entries",
                             {"revision": 0, "text": "x"} if method == "PUT" else None,
                             headers=headers, status=403)
        self.assertEqual(self.request("GET", "/api/entries"), {"entries": []})

    def test_open_app_from_external_link(self):
        headers = {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate"}
        self.assertEqual(self.request("GET", "/", headers=headers), b"The desk")
        self.request("GET","/api/projects",headers=headers,status=403)
        self.request("GET", PATH + "/chapters", headers=headers, status=403)
        self.request("GET", "/api/day-drafts", headers=headers, status=403)
        self.request("GET", "/api/backup", headers=headers, status=403)
        self.request("GET","/",headers={"Host": "invalid.example"},status=403)

    def test_only_public_assets(self):
        alias = self.httpd.public / "alias"
        alias.symlink_to(self.httpd.public / ".private")
        loop = self.httpd.public / "loop"
        loop.symlink_to(loop)
        self.assertEqual(self.request("GET", "/"), b"The desk")
        status, js, headers = self.call("GET", "/main.js?ver=1")
        self.assertEqual(status, 200)
        self.assertEqual(js, b"export default 1")
        self.assertIn("javascript", headers["Content-Type"])
        self.assertIn("connect-src 'self'", headers["Content-Security-Policy"])
        self.assertEqual(self.request("HEAD", "/"), b"")
        for url in ["/server.py", "/.private", "/../data/journal.sqlite3", "/%2E%2E/data/journal.sqlite3",
                    "/bad-link", "/alias", "/loop", "/index.html%00.txt",
                    "/%2Fetc/passwd", "/api/other", "/api/entries/2024-02-29"]:
            self.request("GET", url, status=404)

    def test_project_written_counts_and_paste_credit(self):
        chapter = {"id": "c1a2b3c4-0000-4000-8000-000000000001", "title": "One", "text": "a b", "written": -3}
        chapter["credit"] = {"date": DAY, "words": 0, "pasted": 400}
        raw = {"id": "a1a2b3c4-0000-4000-8000-000000000001", "title": "T", "kind": "book", "archived": False,
               "chapters": [chapter], "written": 12,
               "credit": {"date": DAY, "words": 2, "pasted": 400, "cut": 5}}
        clean = server.project_data(raw)
        self.assertEqual(clean["written"], 12)
        self.assertEqual(clean["chapters"][0]["written"], -3)
        self.assertEqual(clean["credit"], raw["credit"])
        self.assertEqual(clean["chapters"][0]["credit"], chapter["credit"])
        for bad in [dict(raw, written=-1), dict(raw, written="12"),
                    dict(raw, chapters=[dict(chapter, written=0.5)]),
                    dict(raw, chapters=[dict(chapter, credit=None)]),
                    dict(raw, credit=dict(raw["credit"], cut=-1)),
                    dict(raw, credit={"date": "2026-12-21", "words": 2, "pasted": -1})]:
            with self.assertRaises(ValueError):
                server.project_data(bad)

    def test_asset_byte_ranges(self):
        status, body, headers = self.call("GET", "/main.js", headers={"Range": "bytes=7-13"})
        self.assertEqual((status, body), (206, b"default"))
        self.assertEqual(headers["Content-Range"], "bytes 7-13/16")
        status, body, headers = self.call("GET", "/main.js", headers={"Range": "bytes=-1"})
        self.assertEqual((status, body), (206, b"1"))
        status, body, headers = self.call("GET", "/main.js", headers={"Range": "bytes=99-"})
        self.assertEqual(status, 416)
        self.assertEqual(headers["Content-Range"], "bytes */16")
        status, body, headers = self.call("GET", "/main.js")
        self.assertEqual((status, headers["Accept-Ranges"]), (200, "bytes"))

    def test_reject_invalid_entries(self):
        valid = {"revision": 0, "text": "first"}
        for update in [
            {"date": "2024-02-27"}, {"revision": False}, {"revision": -1},
            {"text": None}, {"text": "\udfff"}, {"activeMs": -2}, {"breaks": 0.3},
            {"startedAt": {}},
        ]:
            self.request("PUT", PATH, dict(valid, **update), status=400)
        self.request("PUT", PATH, {"text": "no revision"}, status=400)
        self.request("PUT", PATH, {"revision": 0}, status=400)
        self.request("PUT", PATH, valid, {"Content-Type": "text/plain"}, status=415)
        self.request("PUT", PATH, b"{}", {"Content-Type": "application/json", "Content-Length": "99999999"}, status=413)
        self.request("PUT", "/api/entries/2023-02-29", valid, status=400)
        self.request("POST", "/api/import", {"entries": "hello"}, status=400)
        self.assertEqual(self.request("GET", "/api/entries"), {"entries": []})

    def test_repair_invalid_credit(self):
        valid = {"revision": 0, "text": "first"}
        for update in [
            {"completedAt": "none"}, {"peakWords": 10**25}, {"projectWords": -1},
            {"timeline": [[111, True]]}, {"timeline": [[-1, 0]]}, {"timeline": ["oops"]},
            {"timeline": [[0, 0]] * 5001}, {"timeline": [[15, 20, 25]]}, {"timeline": None},
            {"nonWriting": False}, {"badgePeak": -1}, {"projectNonWriting": -1},
            {"badgeTimeline": [[1, False]]}, {"badgeTimeline": None},
        ]:
            valid = self.request("PUT", PATH, dict(valid, **update))
            self.assertTrue(valid["settled"])
            self.assertEqual(valid["text"], "first")

    def test_isolated_command_line(self):
        home = self.home / "isolated"
        script = Path(server.__file__)
        launcher = script.with_name("Open Wordhoard.command")
        self.assertTrue(os.access(launcher, os.X_OK))
        subprocess.run(["/bin/bash", "-n", str(launcher)], check=True)
        env = dict(os.environ, WORDS_HOME=str(home))
        helper = Path(__file__).with_name("stdio_server.py")
        proc = subprocess.Popen([sys.executable, "-B", str(helper), "--port", "0"],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env)
        try:
            line = proc.stdout.readline()
            url = line.strip().split()[-1]
            self.assertRegex(url, r"^http://127\.0\.0\.1:\d+/#key=[0-9a-f]{64}$")
            port = urlsplit(url).port
            command = [sys.executable, "-B", str(script), "--port", str(port), "--launch-url"]
            self.assertEqual(subprocess.check_output(command, text=True, env=env).strip(), url)
            self.assertEqual((home / f".launch-{port}").stat().st_mode & 0o777, 0o600)
            auth = {"X-Wordhoard-Key": urlsplit(url).fragment[4:]}
            for target, expected in [("/api/health", server.Journal(home).health()), ("/api/entries", {"entries": []})]:
                if line.startswith("stdio "):
                    print(json.dumps({"method": "GET", "path": target, "headers": auth}), file=proc.stdin, flush=True)
                    result = json.loads(proc.stdout.readline())
                    status, headers, body = result["status"], result["headers"], result["body"]
                else:
                    with closing(HTTPConnection("127.0.0.1", port, timeout=5)) as client:
                        client.request("GET", target, headers=auth)
                        response = client.getresponse()
                        status, headers, body = response.status, response.headers, response.read()
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(body), expected)
                self.assertNotIn("Set-Cookie", headers)
            self.assertTrue((home / "journal.sqlite3").is_file())
        finally:
            proc.terminate()
            proc.wait(timeout=5)
            proc.stdin.close()
            proc.stdout.close()
        self.assertIsNone(server.running_url(home, port))


if __name__ == "__main__":
    unittest.main()
