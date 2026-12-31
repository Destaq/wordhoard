"""Build with desktop/build.sh --test before running this compatibility test."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import date, datetime, time as clock, timedelta, timezone
from email.message import Message
import gzip
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import resource
import select
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import server


server.DURABLE = False
DESKTOP = Path(__file__).resolve().parents[1] / "desktop"
BINARY = DESKTOP / "build/Wordhoard.app/Contents/MacOS/Wordhoard"
DESKTOP_TESTS = DESKTOP / "build/tests"
DAY = "2024-02-29"
ENTRY = "/api/entries/" + DAY
BOOK_ID = "64f81d73-dff9-4442-8ab3-60913d25cb5d"
BOOK = "/api/projects/" + BOOK_ID
ONE = {"id": "a35466c2-8db4-48ef-bcdb-c825017b8648", "title": "Úvod", "text": "Řeka 🦦", "written": 1}
TWO = {"id": "4a7b315f-70de-4b87-912d-46ea36520370", "title": "", "text": "二"}
EMPTY_BACKUP = dict(version=2, entries=[], projects=[], dayDrafts=[], revisions=[], projectRevisions=[])
READS = [
    "/api/settings", "/api/entries", "/api/projects", "/api/day-drafts", "/api/backup",
    ENTRY + "/chapters", ENTRY + "/revisions", BOOK + "/revisions",
]


class Reference(server.Handler):
    """Use the browser's dispatcher and validation without opening a socket."""

    def __init__(self, journal):
        self.server = SimpleNamespace(journal=journal, server_port=7590, key="a" * 64)

    def request(self, method, path, body=None, rawBody=None, headers=None):
        payload = (rawBody if rawBody is not None else server.dumps(body)).encode()
        self.command, self.path = method, path
        self.rfile = BytesIO(payload)
        self.headers = Message()
        fields = {"Host": "127.0.0.1:7590", "Content-Type": "application/json",
                  "X-Wordhoard-Key": self.server.key,
                  "Content-Length": str(len(payload))}
        fields.update(headers or {})
        for name, value in fields.items():
            self.headers[name] = value
        self.response = None
        self.dispatch()
        return self.response

    def reply(self, status, body, mime=None, headers=None):
        self.response = {"status": status, "body": None if self.command == "HEAD" else body}


def opened(path):
    """A daily copy, as gunzip or a double click in Finder unpacks it."""
    data = path.read_bytes()
    return json.loads(gzip.decompress(data) if path.suffix == ".gz" else data)


def current_build(binary, *folders):
    if not binary.is_file():
        return False
    built = binary.stat().st_mtime_ns
    return all(f.stat().st_mtime_ns <= built for folder in folders for f in (DESKTOP / folder).glob("*.swift"))


class DataFolderTest(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.user = Path(root.name).resolve()
        self.env = {"HOME": str(self.user)}
        self.home = self.user / "Library/Application Support/Wordhoard"
        self.db = "journal.sqlite3"

    def command(self):
        return [sys.executable, "-B", "-c", """
import server
from pathlib import Path
server.PUBLIC = Path.home() / "public"
journal = server.open_journal()
print(server.dumps([str(journal.home), journal.settings()]))
"""]

    def run_command(self, command):
        return subprocess.run(command, cwd=DESKTOP.parent, env=self.env, capture_output=True, text=True, timeout=20)

    def opened(self, result):
        self.assertEqual(result.returncode, 0, result.stderr)
        home, settings = json.loads(result.stdout)
        # Foundation can return /var for the same temporary directory Python sees as /private/var.
        return Path(home).resolve(strict=True), settings

    def launch(self, *, fails=False):
        result = self.run_command(self.command())
        self.log = result.stderr
        if fails:
            self.assertEqual(result.returncode, 1, self.log)
            self.assertEqual(result.stdout, "")
            return
        return self.opened(result)[0]

    def test_fresh_install(self):
        self.assertEqual(self.launch(), self.home)
        self.assertEqual(list(self.home.parent.iterdir()), [self.home])
        self.assertEqual(list(self.home.iterdir()), [self.home / self.db])
        self.assertEqual(self.home.stat().st_mode & 0o777, 0o700)
        self.assertEqual((self.home / self.db).stat().st_mode & 0o777, 0o600)
        server.Journal(self.home).set_goal({"goal": 400})
        self.assertEqual(self.opened(self.run_command(self.command())), (self.home, {"goal": 400}))

    def test_interrupted_fresh_install(self):
        self.home.mkdir(mode=0o700, parents=True)
        self.assertEqual(self.launch(), self.home)

    def test_folder_must_be_private(self):
        self.home.mkdir(parents=True)
        self.home.chmod(0o755)
        self.launch(fails=True)
        self.assertEqual(list(self.home.iterdir()), [])

    def test_file_in_place_of_folder(self):
        self.home.parent.mkdir(parents=True)
        self.home.write_bytes(b"other data")
        self.launch(fails=True)
        self.assertEqual(self.home.read_bytes(), b"other data")

    def test_failed_schema_creation_can_retry(self):
        # Allow the empty file to be created, then fail SQLite's first write.
        result = self.run_command([sys.executable, "-B", "-c", """
import os, resource, signal, sys
signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
os.execv(sys.argv[1], sys.argv[1:])
""", *self.command()])
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(list(self.home.iterdir()), [])
        self.assertEqual(self.launch(), self.home)
        self.assertGreater((self.home / self.db).stat().st_size, 0)

    def test_unknown_database_is_never_replaced(self):
        self.home.mkdir(mode=0o700, parents=True)
        path = self.home / self.db
        for data in (b"", b"broken journal"):
            with self.subTest(data=data):
                path.write_bytes(data)
                original = path.stat()
                self.launch(fails=True)
                self.assertTrue(os.path.samestat(original, path.stat()))
                self.assertEqual(path.read_bytes(), data)

    def check_unrelated_sqlite(self, schema):
        self.home.mkdir(mode=0o700, parents=True, exist_ok=True)
        path = self.home / self.db
        with closing(sqlite3.connect(path)) as db:
            db.executescript(schema)
        path.chmod(0o640)
        original = path.read_bytes()
        self.launch(fails=True)
        self.assertEqual(path.stat().st_mode & 0o777, 0o640)
        self.assertEqual(path.read_bytes(), original)

    def test_unrelated_sqlite_is_untouched(self):
        self.check_unrelated_sqlite("CREATE TABLE notes (text TEXT)")

    def test_unrelated_entries_table_is_untouched(self):
        self.check_unrelated_sqlite("CREATE TABLE entries (text TEXT)")

    def test_incompatible_managed_table_is_untouched(self):
        for table in (
            "projects (body TEXT NOT NULL, id TEXT PRIMARY KEY)",
            "projects (id TEXT PRIMARY KEY, body TEXT GENERATED ALWAYS AS (id))",
            "settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)",
            "revisions (day TEXT, revision INTEGER, body TEXT, PRIMARY KEY (revision,day))",
            "project_revisions (id TEXT, revision INTEGER, body TEXT)",
            "day_drafts (day TEXT, projectId TEXT, chapterId TEXT, PRIMARY KEY (day,projectId,chapterId))",
        ):
            with self.subTest(table=table):
                self.check_unrelated_sqlite(f"""
                    CREATE TABLE entries (day TEXT PRIMARY KEY, body TEXT NOT NULL);
                    CREATE TABLE {table};
                """)
                (self.home / self.db).unlink()

    def test_invalid_bodies_are_untouched(self):
        for body in ("Plain text", '{"date":"2024-01-01","text":"Wrong day"}',
                     '{"date":"2024-02-29","text":9}', '{"date":"2024-02-29","text":"Bad JSON",}'):
            with self.subTest(body=body):
                self.check_unrelated_sqlite(f"""
                    CREATE TABLE entries (day TEXT PRIMARY KEY, body TEXT NOT NULL);
                    INSERT INTO entries (day,body) VALUES ('2001-01-01','{{"date":"2001-01-01","text":"Valid"}}');
                    INSERT INTO entries (day,body) VALUES ('{DAY}','{body}');
                """)
                (self.home / self.db).unlink()

    def test_entries_only_journal_can_upgrade(self):
        self.home.mkdir(mode=0o700, parents=True)
        with closing(sqlite3.connect(self.home / self.db)) as db, db:
            db.execute("CREATE TABLE entries (day TEXT PRIMARY KEY, body TEXT NOT NULL)")
            db.execute("INSERT INTO entries VALUES (?, ?)", (DAY, server.dumps({"date": DAY, "text": "First"})))
        self.assertEqual(self.launch(), self.home)
        self.assertEqual(server.Journal(self.home).read()["entries"][0]["text"], "First")

    def check_concurrent_launches(self, home, commands):
        with ThreadPoolExecutor(max_workers=len(commands)) as pool:
            results = list(pool.map(self.run_command, commands))
        for result in results:
            self.assertEqual(self.opened(result), (home, {}))
        self.assertEqual(list(home.iterdir()), [home / self.db])
        self.assertEqual((home / self.db).stat().st_mode & 0o777, 0o600)

    def test_concurrent_fresh_install(self):
        self.check_concurrent_launches(self.home, [self.command()] * 4)

    def test_concurrent_fresh_override(self):
        shared = self.user / "shared"
        self.env["WORDS_HOME"] = str(shared)
        self.check_concurrent_launches(shared, [self.command()] * 4)
        self.assertFalse(self.home.exists())

    def test_another_store_publishes_first(self):
        shared = self.user / "shared"
        self.env["WORDS_HOME"] = str(shared)
        link = os.link

        def publish(temporary, path):
            # Pause Python just before publication. Let another launch create
            # the journal and save a setting before Python discovers it lost.
            self.assertEqual(path, shared / self.db)
            self.assertFalse(path.exists())
            self.assertEqual(Path(temporary).stat().st_mode & 0o777, 0o600)
            self.assertEqual(self.launch(), shared)
            server.Journal(shared).set_goal({"goal": 400})
            link(temporary, path)

        with patch("os.link", publish):
            journal = server.Journal(shared)
        self.assertEqual(journal.settings(), {"goal": 400})
        self.assertEqual(list(shared.iterdir()), [journal.path])

    @unittest.skipIf(os.geteuid() == 0, "Root bypasses directory permissions")
    def test_inaccessible_folder(self):
        server.Journal(self.home)
        self.home.chmod(0o600)
        try:
            self.launch(fails=True)
        finally:
            self.home.chmod(0o700)
        self.assertEqual(list(self.home.iterdir()), [self.home / self.db])

    def test_dangling_link_does_not_start_a_new_journal(self):
        self.home.parent.mkdir(parents=True)
        for target in ("missing", self.home.name):
            with self.subTest(target=target):
                self.home.symlink_to(target)
                self.launch(fails=True)
                self.assertEqual(os.readlink(self.home), target)
                self.assertEqual(list(self.home.parent.iterdir()), [self.home])
                self.home.unlink()

    def test_relocated_journal(self):
        relocated = server.Journal(self.user / "elsewhere")
        relocated.set_goal({"goal": 400})
        self.home.parent.mkdir(parents=True)
        self.home.symlink_to(relocated.home)
        original = relocated.path.stat()
        self.assertEqual(self.opened(self.run_command(self.command())), (relocated.home, {"goal": 400}))
        self.assertEqual(Path(os.readlink(self.home)), relocated.home)
        self.assertTrue(os.path.samestat(original, (self.home / self.db).stat()))

    def test_invalid_relocated_journal(self):
        self.home.parent.mkdir(parents=True)
        target = self.user / "elsewhere"
        target.mkdir()
        target.chmod(0o755)
        self.home.symlink_to(target)
        self.launch(fails=True)
        self.assertEqual(list(target.iterdir()), [])
        target.chmod(0o700)
        (target / self.db).write_bytes(b"broken journal")
        self.launch(fails=True)
        self.assertEqual((target / self.db).read_bytes(), b"broken journal")
        self.home.unlink()
        public = self.user / "public"
        public.mkdir(mode=0o700)
        self.home.symlink_to(public)
        self.launch(fails=True)
        self.assertEqual(list(public.iterdir()), [])

    def test_public_alias_by_case(self):
        public = self.user / "public"
        public.mkdir(mode=0o700)
        alias = self.user / "PUBLIC"
        if not alias.exists():
            self.skipTest("Requires a case-insensitive filesystem")
        notes = public / "notes"
        notes.mkdir(mode=0o700)
        self.home.parent.mkdir(parents=True)
        self.home.symlink_to(alias / "notes")
        self.launch(fails=True)
        self.assertIn("public/", self.log)
        self.assertEqual(list(notes.iterdir()), [])
        self.env["WORDS_HOME"] = str(alias / "new/home")
        self.launch(fails=True)
        self.assertFalse((public / "new").exists())

    def test_orphaned_sidecars_do_not_start_an_empty_journal(self):
        self.home.mkdir(mode=0o700, parents=True)
        for suffix in ("-wal", "-shm", "-journal"):
            with self.subTest(suffix=suffix):
                log = self.home / (self.db + suffix)
                log.write_bytes(b"unrecovered")
                self.launch(fails=True)
                self.assertIn("restore", self.log.lower())
                self.assertEqual(log.read_bytes(), b"unrecovered")
                self.assertFalse((self.home / self.db).exists())
                log.unlink()

    def check_backups_without_database(self, folder):
        folder.mkdir(mode=0o700, parents=True)
        backups = folder / "backups"
        backups.mkdir()
        copies = {"2001-01-14.json.gz": b"newer", "2001-01-01.json": b"older", "other.json": b"extra"}
        for name, data in copies.items():
            (backups / name).write_bytes(data)
        self.launch(fails=True)
        self.assertIn(str(folder.relative_to(self.user.parent)), self.log)
        self.assertIn("backups/2001-01-14.json.gz. ", self.log)
        self.assertIn("restore", self.log.lower())
        self.assertFalse(folder.is_symlink())
        self.assertEqual(list(folder.iterdir()), [backups])
        self.assertEqual({p.name: p.read_bytes() for p in backups.iterdir()}, copies)

    def test_backups_without_database(self):
        self.check_backups_without_database(self.home)

    def test_recovery_advice_after_clock_rollback(self):
        self.home.mkdir(mode=0o700, parents=True)
        folder = self.home / "backups"
        folder.mkdir()
        for sequence, name in enumerate(("2099-12-31.json", "2000-01-01.json", "1999-12-31.json.gz")):
            copy = folder / name
            snapshot = dict(entries=[dict(date=DAY, text=name)])
            if sequence:
                snapshot = dict(snapshotSequence=sequence, **snapshot)
            data = server.dumps(snapshot).encode()
            copy.write_bytes(gzip.compress(data) if copy.suffix == ".gz" else data)
            os.utime(copy, (4100000000 - sequence,) * 2)
        self.launch(fails=True)
        self.assertIn("Newest backup is backups/1999-12-31.json.gz. To use it instead, move everything", self.log)

    def test_recovery_advice_after_going_back_to_an_earlier_version(self):
        # 1.2.1 doesn't see compressed copies, so its own start again at 1.
        self.home.mkdir(mode=0o700, parents=True)
        folder = self.home / "backups"
        folder.mkdir()
        for day, name, number in ((5, "2000-01-05.json.gz", 7), (5, "2000-01-05.json", 1), (6, "2000-01-06.json", 2)):
            data = server.dumps(dict(snapshotSequence=number, entries=[dict(date=DAY, text=name)])).encode()
            (folder / name).write_bytes(gzip.compress(data) if name.endswith(".gz") else data)
            os.utime(folder / name, (datetime(2000, 1, day, 12 + number % 7).timestamp(),) * 2)
        self.launch(fails=True)
        self.assertIn("Newest backup is backups/2000-01-06.json. ", self.log)
        # Its number can reach that of the last compressed copy.
        (folder / "2000-01-06.json").write_text(server.dumps(dict(snapshotSequence=7, entries=[dict(date=DAY, text="7")])))
        os.utime(folder / "2000-01-06.json", (datetime(2000, 1, 6, 12).timestamp(),) * 2)
        self.launch(fails=True)
        self.assertIn("Newest backup is backups/2000-01-06.json. ", self.log)
        (folder / "2000-01-06.json").unlink()
        self.launch(fails=True)
        self.assertIn("Newest backup is backups/2000-01-05.json. ", self.log)

    def test_override_backups_without_database(self):
        folder = self.user / "override"
        self.env["WORDS_HOME"] = str(folder)
        self.check_backups_without_database(folder)

    def test_override(self):
        self.env["WORDS_HOME"] = ""
        self.launch(fails=True)
        self.assertIn("WORDS_HOME", self.log)
        self.env["WORDS_HOME"] = "~/isolated"
        self.assertEqual(self.launch(), self.user / "isolated")
        self.assertFalse(self.home.exists())
        server.Journal(self.home)
        self.assertEqual(self.launch(), self.user / "isolated")

    def test_override_parent_traversal(self):
        self.env["WORDS_HOME"] = str(self.user / "missing/../writing")
        self.assertEqual(self.launch(), self.user / "writing")
        (self.user / "file").touch()
        self.env["WORDS_HOME"] = str(self.user / "file/../writing")
        self.launch(fails=True)
        public = self.user / "public"
        (public / "child").mkdir(parents=True)
        (self.user / "alias").symlink_to(public / "child")
        self.env["WORDS_HOME"] = str(self.user / "alias/../private")
        self.launch(fails=True)
        self.assertIn("public/", self.log)
        self.assertFalse((public / "private").exists())

    def test_dangling_override_never_recreates_its_target(self):
        link = self.user / "override"
        link.symlink_to("missing")
        for path in (link, link / "child"):
            with self.subTest(path=path):
                self.env["WORDS_HOME"] = str(path)
                self.launch(fails=True)
                self.assertEqual(os.readlink(link), "missing")
                self.assertFalse((self.user / "missing").exists())


@unittest.skipUnless(current_build(DESKTOP_TESTS, "Sources", "Tests"), "Run desktop/build.sh --test for folder parity")
class NativeDataFolderTest(DataFolderTest):
    def command(self):
        return [DESKTOP_TESTS, "--data-folder", self.user]

    def test_browser_and_native_launch_together(self):
        self.check_concurrent_launches(self.home, [super().command(), self.command()] * 2)

    def test_folders_above_the_container_need_not_be_readable(self):
        # Hide every folder above the container from stat, as an iPhone may.
        container = self.user / "outer/container"
        (container / "tmp").mkdir(parents=True)
        (self.user / "public").mkdir()
        hidden = "".join(f'(literal "{folder}")' for folder in list(container.parents)[:-1])
        sandbox = ["sandbox-exec", "-p", f"(version 1)(allow default)(deny file-read-metadata {hidden})"]
        if subprocess.run(["sandbox-exec", "-p", "(version 1)(allow default)", "true"], capture_output=True).returncode:
            self.skipTest("Requires sandbox-exec")
        home = container / "Library/Application Support/Wordhoard"
        opened = [*sandbox, DESKTOP_TESTS, "--container", container]
        for path in (home, home, container / "tmp/../Library/Application Support/Wordhoard"):
            self.assertEqual(self.opened(self.run_command([*opened, path])), (home, {}))
        # /var and /private/var name the same folder.
        alias = Path("/", *home.parts[2:]) if home.parts[1] == "private" else home
        self.assertEqual(self.opened(self.run_command([*opened, alias])), (home, {}))
        self.assertEqual(list(home.iterdir()), [home / self.db])
        # The Mac app has no container, so it still checks the whole path.
        self.assertEqual(self.run_command([*sandbox, *self.command()]).returncode, 1)
        # Only folders above the container are exempt.
        result = self.run_command([DESKTOP_TESTS, "--container", container, self.user / "public/home"])
        self.assertEqual(result.returncode, 1)
        self.assertIn("public/", result.stderr)
        (container / "link").symlink_to(self.user / "public")
        result = self.run_command([DESKTOP_TESTS, "--container", container, container / "link/home"])
        self.assertEqual(result.returncode, 1)
        self.assertIn("public/", result.stderr)
        self.assertEqual(list((self.user / "public").iterdir()), [])


class StoreTestCase(unittest.TestCase):
    command = [BINARY, "--serve-stdio"]

    def launch(self, home, zone=None, prepare=None):
        process = subprocess.Popen([*self.command, home], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   preexec_fn=prepare,
                                   env=dict(os.environ, TZ=zone) if zone else None)

        def finish():
            process.stdin.close()
            process.stdout.close()
            try:
                self.assertEqual(process.wait(timeout=5), 0)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
                raise

        self.addCleanup(finish)

        def request(method, path, body=None, patience=20, **options):
            line = server.dumps(dict(method=method, path=path, body=body, **options))
            process.stdin.write((line + "\n").encode())
            process.stdin.flush()
            # A build without --serve-stdio opens its window instead of answering.
            ready, _, _ = select.select([process.stdout], [], [], patience)
            self.assertTrue(ready, f"Wordhoard did not answer {method} {path}; is the build current?")
            response = process.stdout.readline()
            self.assertTrue(response, f"Wordhoard exited during {method} {path}")
            return json.loads(response)

        return request

    def check_repair(self, request, path, body):
        # PUT repairs bookkeeping on the way to disk. A backup import is
        # still strict, including when it would skip the malformed record.
        project = path == BOOK
        records = "projects" if project else "entries"
        saved = request("GET", "/api/" + records)["body"][records]
        payload = dict(body, revision=saved[0]["revision"] if saved else 0)
        result = request("PUT", path, payload)
        self.assertEqual(result["status"], 200, result)
        record = result["body"]
        self.assertTrue(record.pop("settled"))
        record.pop("backfilled", None)
        self.assertEqual(request("GET", "/api/" + records)["body"][records], [record])
        if project:
            self.assertEqual([c["text"] for c in record["chapters"]], [c["text"] for c in body["chapters"]])
        else:
            self.assertEqual(record["text"], body["text"])

    def stores(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        home = Path(folder.name)
        yield home / "python", Reference(server.Journal(home / "python")).request
        if current_build(BINARY, "Sources"):
            yield home / "swift", self.launch(home / "swift")


class WritingDayTest(StoreTestCase):
    """Cross real time zones. These two are always exactly one calendar day apart."""
    east, west = "Etc/GMT-12", "Etc/GMT+12"

    def setUp(self):
        now = datetime.now(timezone.utc)
        self.here = (now - timedelta(hours=12)).date()  # The date after landing.
        self.day = self.date(1)  # The date where he took off, and of his page.

    def date(self, offset):
        return (self.here + timedelta(days=offset)).isoformat()

    def journals(self):
        """Open one journal per store in either zone, as a restart would."""
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        home = self.folder = Path(folder.name)

        def python(zone):
            request = Reference(server.Journal(home / "python")).request

            def zoned(*args, **options):
                try:
                    with patch.dict(os.environ, TZ=zone):
                        time.tzset()
                        return request(*args, **options)
                finally:
                    time.tzset()

            return zoned

        yield "python", python
        if current_build(BINARY, "Sources"):
            yield "swift", lambda zone: self.launch(home / "swift", zone)

    def write(self, request, day, words, status=200):
        """Write this many words by hand. Return the page as saved."""
        pages = {e["date"]: e for e in request("GET", "/api/entries")["body"]["entries"]}
        key = TWO["id"][:-8] + day.replace("-", "")  # Each day has its own source of words.
        text = " ".join(["rain"] * words)
        page = dict(text=text, revision=pages[day]["revision"] if day in pages else 0, tokens="0,4" + ",1,4" * (words - 1),
                    origins=[[0, len(text), "typed", day]], ids={"0": [key, 0]},
                    live={key: list(range(0, words * 5, 5))}, pageWords=words, peakWords=words)
        result = request("PUT", "/api/entries/" + day, page)
        self.assertEqual(result["status"], status, result)
        self.assertEqual(result["body"]["text"], text)
        return result["body"]

    def rename(self, request, title):
        """Save a manuscript without a page, as a title change does."""
        books = request("GET", "/api/projects")["body"]["projects"]
        chapter = dict(ONE, text="Old", written=0, frozen=0, origins=[[0, 3, "pasted"]], tokens="")
        book = dict(id=BOOK_ID, title=title, kind="book", archived=False, frozen=0, chapters=[chapter],
                    revision=books[0]["revision"] if books else 0)
        self.assertEqual(request("PUT", BOOK, book)["status"], 200)

    def open_days(self, request):
        entries = request("GET", "/api/entries")["body"]["entries"]
        return {e["date"] for e in entries if "survivors" not in e}

    def test_backups_keep_the_real_local_date(self):
        for name, journal in self.journals():
            with self.subTest(store=name):
                # The first snapshot needs something saved before it.
                self.write(journal(self.east), self.day, 1)
                for zone in (self.east, self.west):
                    self.rename(journal(zone), zone)
                copies = {f.name for f in (self.folder / name / "backups").iterdir()}
                self.assertEqual(copies, {self.day + ".json.gz", self.date(0) + ".json.gz"})

    def test_flying_west_keeps_the_page_open(self):
        for name, journal in self.journals():
            with self.subTest(store=name):
                self.write(journal(self.east), self.date(0), 2)
                self.write(journal(self.east), self.day, 2)
                landed = journal(self.west)
                self.rename(landed, "Landed")
                self.assertEqual(self.open_days(landed), {self.day})
                page = self.write(landed, self.day, 5)
                self.assertEqual((page["pageWords"], page.get("settled")), (5, None))

    def test_flying_west_keeps_manuscript_words(self):
        # The day has words only in a book, so the page itself is blank.
        for name, journal in self.journals():
            with self.subTest(store=name):
                def book(words, revision):
                    text = " ".join(["rain"] * words)
                    credit = dict(date=self.day, words=words, live={TWO["id"]: list(range(0, words * 5, 5))})
                    chapter = dict(ONE, text=text, frozen=0, written=words, origins=[[0, len(text), "typed", self.day]],
                                   ids={"0": [TWO["id"], 0]}, tokens="0,4" + ",1,4" * (words - 1), credit=credit)
                    page = dict(date=self.day, text="", origins=[], tokens="", revision=revision,
                                manuscripts={BOOK_ID: words}, projectWords=words, peakWords=words)
                    return dict(id=BOOK_ID, title=f"Book {words}", kind="book", archived=False, revision=revision, frozen=0,
                                written=words, chapters=[chapter], credit=dict(date=self.day, words=words), activity=page)

                self.assertEqual(journal(self.east)("PUT", BOOK, book(2, 0))["status"], 200)
                landed = journal(self.west)
                title = {k: v for k, v in book(2, 1).items() if k != "activity"}
                renamed = landed("PUT", BOOK, dict(title, title="Landed"))
                self.assertEqual((renamed["status"], renamed["body"]["written"]), (200, 2))
                self.assertEqual(self.open_days(landed), {self.day})
                more = book(4, 2)
                more["activity"]["revision"] = 1
                saved = landed("PUT", BOOK, more)["body"]
                self.assertEqual((saved["written"], saved["activity"]["projectWords"]), (4, 4))
                self.assertNotIn("settled", saved)

    def test_first_save_after_landing_keeps_the_day_before_in_the_book(self):
        # He passed midnight but saved nothing on the new page until he landed.
        for name, journal in self.journals():
            with self.subTest(store=name):
                def book(revision, day, origins, ids, live, written, count):
                    text = " ".join(["rain"] * written)
                    credit = dict(date=day, words=count, live=live)
                    chapter = dict(ONE, text=text, frozen=0, written=written, origins=origins, ids=ids,
                                   tokens="0,4" + ",1,4" * (written - 1), credit=credit)
                    page = dict(date=day, text="", origins=[], tokens="", revision=0, manuscripts={BOOK_ID: count},
                                projectWords=count, peakWords=count)
                    return dict(id=BOOK_ID, title="Book", kind="book", archived=False, revision=revision, frozen=0,
                                written=written, chapters=[chapter], credit=dict(date=day, words=count), activity=page)

                request = journal(self.west)
                before, first = self.date(0), {TWO["id"]: [0, 5]}
                self.assertEqual(request("PUT", BOOK, book(0, before, [[0, 9, "typed", before]], {"0": [TWO["id"], 0]},
                                                           first, 2, 2))["status"], 200)
                saved = request("PUT", BOOK, book(1, self.day, [[0, 9, "typed", before], [9, 14, "typed", self.day]],
                                                  {"0": [TWO["id"], 0], "1": [BOOK_ID, 0]}, {BOOK_ID: [1]}, 3, 1))["body"]
                self.assertEqual((saved["written"], saved["bank"], saved["activity"]["projectWords"]), (3, first, 1))
                self.assertEqual(self.open_days(request), {self.day})

    def test_flying_east_moves_the_date_on(self):
        for name, journal in self.journals():
            with self.subTest(store=name):
                self.write(journal(self.west), self.date(0), 2)
                landed = journal(self.east)
                self.rename(landed, "Landed")
                self.assertEqual(self.open_days(landed), set())
                self.assertEqual(self.write(landed, self.day, 1)["pageWords"], 1)

    def test_both_ways_twice(self):
        for name, journal in self.journals():
            with self.subTest(store=name):
                self.write(journal(self.east), self.day, 1)
                for words, zone in enumerate([self.west, self.east] * 2, start=2):
                    landed = journal(zone)
                    self.rename(landed, f"{zone} {words}")
                    self.assertEqual(self.write(landed, self.day, words)["pageWords"], words)

    def test_a_delayed_first_save_counts_before_its_day_closes(self):
        for name, journal in self.journals():
            with self.subTest(store=name):
                request = journal(self.east)
                self.write(request, self.day, 2)
                self.assertEqual(self.write(request, self.date(0), 3)["pageWords"], 3)
                self.rename(request, "Later")
                self.assertEqual(self.open_days(request), {self.day})

    def test_a_restored_page_dated_tomorrow_stays_open(self):
        for name, journal in self.journals():
            with self.subTest(store=name):
                before = journal(self.east)
                self.write(before, self.date(0), 2)
                self.write(before, self.day, 2)
                backup = before("GET", "/api/backup")["body"]
                target = next(make for other, make in self.journals() if other == name)(self.west)
                self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                self.assertEqual(self.open_days(target), {self.day})
                self.assertEqual(self.write(target, self.day, 4)["pageWords"], 4)

    def test_a_page_two_days_ahead_neither_holds_the_date_nor_closes(self):
        for name, journal in self.journals():
            with self.subTest(store=name):
                request = journal(self.west)
                self.write(request, self.date(-1), 1)
                far = dict(date=self.date(2), text="Stray", origins=[[0, 5, "pasted"]], tokens="")
                self.assertEqual(request("POST", "/api/import", {"entries": [far]})["status"], 200)
                self.write(request, self.date(0), 2)
                self.rename(request, "Stray")
                self.assertEqual(self.open_days(request), {self.date(0), self.date(2)})

    def stray(self, *parts, revision=0, key=BOOK_ID, chapter=ONE["id"]):
        """A manuscript with this many words typed on each day. The last day has its credit."""
        origins, ids, at = [], {}, 0
        for day, words in parts:
            size = words * 5 - (day == parts[-1][0])
            ids[str(len(ids))] = [TWO["id"][:-8] + day.replace("-", ""), 0]
            origins.append([at, at + size, "typed", day])
            at += size
        total, (day, words) = sum(n for _, n in parts), parts[-1]
        credit = dict(date=day, words=words, live={ids[str(len(ids) - 1)][0]: list(range(0, words * 5, 5))} if words else {})
        chapter = dict(id=chapter, title="", text=" ".join(["rain"] * total), frozen=0, written=total, origins=origins,
                       ids=ids, tokens="0,4" + ",1,4" * (total - 1) if total else "", credit=credit)
        return dict(id=key, title="Book", kind="book", archived=False, revision=revision, frozen=0, written=total,
                    chapters=[chapter], credit=dict(date=day, words=words))

    def page(self, day, **books):
        words = sum(books.values())
        return dict(date=day, text="", origins=[], tokens="", revision=0, manuscripts=books, projectWords=words, peakWords=words)

    def strays(self):
        """Each store with a book whose last three words are dated ten days ahead."""
        self.far = self.date(10)
        for name, journal in self.journals():
            request = journal(self.west)
            book = dict(self.stray((self.far, 3)), activity=self.page(self.far, **{BOOK_ID: 3}))
            saved = request("PUT", BOOK, book)
            self.assertEqual((saved["status"], saved["body"]["written"]), (200, 3))
            self.assertEqual(self.open_days(request), {self.far})
            yield name, request

    def saved(self, request, day):
        return next(e for e in request("GET", "/api/entries")["body"]["entries"] if e["date"] == day)

    def test_a_book_keeps_words_dated_days_ahead_when_renamed(self):
        for name, request in self.strays():
            with self.subTest(store=name):
                for revision in (1, 2):
                    saved = request("PUT", BOOK, dict(self.stray((self.far, 3), revision=revision), title=f"Title {revision}"))["body"]
                    self.assertEqual((saved["written"], saved["chapters"][0]["written"]), (3, 3))
                self.assertEqual(self.saved(request, self.far)["projectWords"], 3)

    def test_a_book_keeps_words_dated_days_ahead_when_he_writes_on(self):
        for name, request in self.strays():
            with self.subTest(store=name):
                book = dict(self.stray((self.far, 3), (self.date(0), 2), revision=1), activity=self.page(self.date(0), **{BOOK_ID: 2}))
                saved = request("PUT", BOOK, book)["body"]
                self.assertEqual((saved["written"], saved["activity"]["projectWords"]), (5, 2))
                saved = request("PUT", BOOK, dict(self.stray((self.far, 3), (self.date(0), 2), revision=2), title="Later"))["body"]
                self.assertEqual(saved["written"], 5)
                self.assertEqual(self.saved(request, self.far)["projectWords"], 3)
                self.assertEqual(self.open_days(request), {self.date(0)})

    def test_a_restored_book_keeps_words_dated_days_ahead(self):
        for name, request in self.strays():
            with self.subTest(store=name):
                backup = request("GET", "/api/backup")["body"]
                target = next(make for other, make in self.journals() if other == name)(self.west)
                self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                [book] = target("GET", "/api/projects")["body"]["projects"]
                self.assertEqual((book["written"], book["chapters"][0]["text"]), (3, "rain rain rain"))
                saved = target("PUT", BOOK, dict(self.stray((self.far, 3), revision=book["revision"]), title="Later"))["body"]
                self.assertEqual(saved["written"], 3)

    def test_words_dated_days_ahead_count_in_the_book_they_move_to(self):
        other = OwnershipTest.other
        for name, request in self.strays():
            with self.subTest(store=name):
                empty = self.stray((self.date(0), 0), revision=1)
                self.assertEqual(request("PUT", BOOK, dict(empty, activity=self.page(self.date(0))))["body"]["written"], 0)
                moved = self.stray((self.far, 3), key=other, chapter=TWO["id"])
                saved = request("PUT", "/api/projects/" + other, moved)["body"]
                self.assertEqual(saved["written"], 3)

    def test_an_imported_book_cannot_add_words_to_a_day_ahead_kept_here(self):
        for name, request in self.strays():
            with self.subTest(store=name):
                other = self.stray((self.far, 4), key=OwnershipTest.other, chapter=TWO["id"])
                other["chapters"][0]["ids"]["0"][0] = key = OwnershipTest.other
                other["chapters"][0]["credit"]["live"] = {key: [0, 5, 10, 15]}
                self.assertEqual(request("POST", "/api/import", dict(entries=[], projects=[other]))["status"], 200)
                books = {p["id"]: p["written"] for p in request("GET", "/api/projects")["body"]["projects"]}
                self.assertEqual(books, {BOOK_ID: 3, OwnershipTest.other: 0})
                self.assertNotIn(key, self.saved(request, self.far)["survivors"])
                saved = request("PUT", BOOK, dict(self.stray((self.far, 3), revision=1), title="Later"))["body"]
                self.assertEqual(saved["written"], 3)

    def test_goal_without_a_date_belongs_to_the_writing_day(self):
        for name, journal in self.journals():
            with self.subTest(store=name):
                self.write(journal(self.east), self.day, 1)
                # The page exists, so an undated change must be told about it.
                result = journal(self.west)("PUT", "/api/settings", {"goal": 50})
                self.assertEqual((result["status"], result["body"]["entry"]["date"]), (409, self.day))

    def test_an_order_change_after_flying_west_reaches_the_page_day(self):
        for name, journal in self.journals():
            with self.subTest(store=name):
                chapters = [dict(ONE, text="One"), dict(TWO, text="Two")]
                book = dict(id=BOOK_ID, title="Title", kind="book", archived=False, revision=0, frozen=0, chapters=chapters,
                            editedChapters=[c["id"] for c in chapters], projectSize=1,
                            activity=dict(date=self.day, revision=0, text="Dawn"))
                saved = journal(self.east)("PUT", BOOK, book)["body"]
                saved.pop("activity")
                landed = journal(self.west)
                self.assertEqual(landed("PUT", BOOK, dict(saved, chapters=chapters[::-1]))["status"], 200)
                drafts = landed("GET", f"/api/entries/{self.day}/chapters")["body"]["chapters"]
                self.assertEqual([d["chapterOrder"] for d in drafts if "chapterOrder" in d], [[TWO["id"], ONE["id"]]])


class OwnershipTest(StoreTestCase):
    other = "3659a476-60ae-45c5-8ac1-da3a80c718e8"
    today = date.today().isoformat()
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    tomorrow = (date.today() + timedelta(days=1)).isoformat()
    address = {TWO["id"]: [0]}

    def entry(self, day, **overrides):
        return dict(dict(date=day, text="", origins=[], tokens="", revision=0), **overrides)

    def book(self, key, day, text="rain", *, offset=0):
        words = int(bool(text))
        live = day == self.yesterday
        credit = dict(date=day, words=words if live else 0)
        c = dict(ONE, text=text, frozen=0, written=words, origins=[], tokens="", credit=credit)
        if text:
            c.update(origins=[[0, len(text), "typed", self.yesterday]], ids={"0": [TWO["id"], offset]},
                     tokens=f"0,{len(text)}")
            if live:
                c["credit"] = dict(credit, live={TWO["id"]: [offset]})
        result = dict(id=key, title="Book", kind="book", archived=False, revision=0, updatedAt=1,
                      chapters=[c], frozen=0, written=words, credit=credit)
        if not live:
            result["bank"] = self.address
        return result

    def test_partial_word_does_not_reach_goal_when_only_first_letter_is_free(self):
        self.yesterday = self.today
        note = self.entry(self.today, manuscripts={BOOK_ID: 1}, projectWords=1, floor=748, peakWords=749)
        left = self.book(BOOK_ID, self.today, "ain", offset=1)
        right = self.book(self.other, self.today)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.assertEqual(request("PUT", BOOK, dict(left, activity=note))["status"], 200)
                incoming = dict(entries=[note], projects=[self.book(BOOK_ID, self.today, ""), right])
                self.assertEqual(request("POST", "/api/import", incoming)["status"], 200)
                saved = request("GET", "/api/backup")["body"]
                [page] = saved["entries"]
                self.assertEqual((page["projectWords"], page["peakWords"], page["completedAt"]), (1, 749, None))
                b = next(p for p in saved["projects"] if p["id"] == self.other)
                self.assertEqual(b["written"], 0)
                [chapter] = b["chapters"]
                self.assertEqual(chapter["origins"], [[0, 1, "typed", self.today], [1, 4, "pasted"]])
                self.assertEqual(chapter["tokens"], "")

    def test_skipped_projects_cannot_contribute_activity_via_missing_drafts(self):
        self.yesterday = self.today
        note = self.entry(self.today, floor=300, peakWords=300)
        inactive = self.book(BOOK_ID, self.today, "")
        other = self.book(BOOK_ID, self.today)
        draft = server.dated_chapter(other, other["chapters"][0], self.today)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.assertEqual(request("PUT", BOOK, dict(inactive, activity=note))["status"], 200)
                branch = self.entry(self.today, manuscripts={BOOK_ID: 1}, projectWords=1)
                batch = dict(entries=[branch], projects=[other], dayDrafts=[draft])
                result = request("POST", "/api/import", batch)["body"]
                self.assertEqual((result["skipped"], result["projectsSkipped"], result["dayDraftsImported"]), (1, 1, 1))
                [copy] = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                self.assertEqual(copy["text"], "rain")
                self.assertEqual((copy["chapterWords"], copy["projectWords"], copy.get("activity", 0)), (0, 0, 0))
                self.assertEqual(copy["kind"], "structure")

    def cut(self, request):
        note = self.entry(self.yesterday, manuscripts={BOOK_ID: 1}, projectWords=1, peakWords=1)
        before = self.book(BOOK_ID, self.yesterday)
        self.assertEqual(request("PUT", BOOK, dict(before, activity=note, editedChapter=ONE["id"]))["status"], 200)
        cut = self.book(BOOK_ID, self.today, "")
        result = request("PUT", BOOK, dict(cut, revision=1, activity=self.entry(self.today)))
        self.assertEqual(result["status"], 200)
        return result["body"]["activity"]

    def test_stale_restore_keeps_text_and_drops_only_duplicate_banked_ownership(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                activity = self.cut(request)
                destination = self.book(self.other, self.today)
                saved = request("PUT", "/api/projects/" + self.other, dict(destination, activity=activity))
                self.assertEqual(saved["body"]["written"], 1)
                stale = self.book(BOOK_ID, self.tomorrow)
                updated = request("PUT", BOOK, dict(stale, revision=2, activity=self.entry(self.tomorrow)))
                self.assertEqual(updated["status"], 200)
                book = updated["body"]
                self.assertEqual(book["written"], 0)
                self.assertTrue(book["settled"])
                self.assertEqual(book["chapters"][0]["text"], "rain")
                self.assertEqual(book["chapters"][0]["origins"], [[0, 4, "pasted"]])
                self.assertEqual(sum(p["written"] for p in request("GET", "/api/projects")["body"]["projects"]), 1)

    def test_delayed_first_save_cannot_close_today(self):
        def page(day, key, text):
            starts = list(range(0, len(text), 5))
            return self.entry(day, text=text, origins=[[0, len(text), "typed", day]], ids={"0": [key, 0]},
                              tokens="0,4" + ",1,4" * (len(starts) - 1), live={key: starts}, pageWords=len(starts))

        path = "/api/entries/" + self.today
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", path, page(self.today, ONE["id"], "Dawn"))["body"]
                late = page(self.yesterday, TWO["id"], "Dusk")
                self.assertEqual(request("PUT", "/api/entries/" + self.yesterday, late)["status"], 200)
                more = page(self.today, ONE["id"], "Dawn rain song")
                self.assertEqual(request("PUT", path, dict(more, revision=first["revision"]))["status"], 200)
                today, yesterday = request("GET", "/api/entries")["body"]["entries"]
                self.assertEqual((today["text"], today["pageWords"]), (more["text"], 3))
                self.assertNotIn("survivors", today)
                self.assertEqual(yesterday["survivors"], self.address)

    def test_version_before_a_large_change_stays_in_history(self):
        one = dict(title="Book", kind="book", archived=False, chapters=[ONE])
        two = dict(one, chapters=[ONE, dict(TWO, text="Precious words.")])
        replaced = dict(one, chapters=[ONE, dict(TWO, text="Precious word.")], editedChapters=[TWO["id"]],
                        activity={"date": "2024-03-01", "text": "", "revision": 0})
        for home, request in self.stores():
            for path, saves in (
                (ENTRY, [{"text": "First."}, {"text": "First. Precious words."}, *({"text": "x" * n} for n in range(1, 9))]),
                (BOOK, [one, two, *[one] * 8]),
                ("/api/projects/" + self.other, [one, two, replaced, *[one] * 8]),
            ):
                with self.subTest(store=home.name, path=path):
                    for revision, body in enumerate(saves):
                        self.assertEqual(request("PUT", path, dict(body, id=path[-36:], revision=revision))["status"], 200)
                    self.assertIn("Precious words.", server.dumps(request("GET", path + "/revisions/2")["body"]))

    def test_history_keeps_the_last_fifty_versions_from_before_a_large_change(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                for revision in range(120):
                    text = "" if revision % 2 else f"A long passage, number {revision}."
                    self.assertEqual(request("PUT", ENTRY, {"text": text, "revision": revision})["status"], 200)
                versions = request("GET", ENTRY + "/revisions/list")["body"]["versions"]
                # Revision 21 is the first of the last 50 with a passage. The
                # others are the day's opening copy and the last five.
                kept = {v["revision"] for v in versions}
                self.assertLessEqual(set(range(21, 120, 2)), kept)
                self.assertLessEqual(len(kept), 50 + 5 + 2)
                with closing(sqlite3.connect(home / "journal.sqlite3")) as db:
                    marks, = db.execute("SELECT count(*) FROM settings WHERE name GLOB 'kept:*'").fetchone()
                self.assertEqual(marks, 50)

    def test_wrong_clock_keeps_the_daily_versions(self):
        for ago in (400, 45, -1):  # The clock runs ahead, then behind.
            for home, request in self.stores():
                with self.subTest(store=home.name, ago=ago):
                    request("GET", "/api/entries")  # Wait for the store to open.
                    with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                        for i in range(1, 21):
                            stamp = int((time.time() - (ago - i) * 86400) * 1000)
                            body = server.dumps({"date": DAY, "text": str(i), "revision": i, "updatedAt": stamp})
                            db.execute("INSERT INTO revisions VALUES (?,?,?)", (DAY, i, body))
                        db.execute("DELETE FROM revisions WHERE revision=20")
                        db.execute("INSERT INTO entries VALUES (?,?)", (DAY, body))
                    for i in range(20, 28):
                        self.assertEqual(request("PUT", ENTRY, {"text": f"now {i}", "revision": i})["status"], 200)
                    versions = request("GET", ENTRY + "/revisions/list")["body"]["versions"]
                    self.assertLessEqual(set(range(1, 21)), {v["revision"] for v in versions})

    def test_history_keeps_the_last_thirty_days_written(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                request("GET", "/api/entries")  # Wait for the store to open.
                with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                    for i in range(1, 82):  # Two versions on every fourth day.
                        stamp = int((time.time() - (164 - i // 2 * 4) * 86400) * 1000)
                        body = server.dumps({"date": DAY, "text": str(i), "revision": i, "updatedAt": stamp})
                        db.execute("INSERT INTO revisions VALUES (?,?,?)", (DAY, i, body))
                    db.execute("DELETE FROM revisions WHERE revision=81")
                    db.execute("INSERT INTO entries VALUES (?,?)", (DAY, body))
                for i in range(81, 88):
                    self.assertEqual(request("PUT", ENTRY, {"text": f"now {i}", "revision": i})["status"], 200)
                versions = request("GET", ENTRY + "/revisions/list")["body"]["versions"]
                past = [v["revision"] for v in versions if v["revision"] <= 81]
                self.assertEqual(past, [81, *range(79, 21, -2)])

    def test_damaged_old_version_never_blocks_a_save(self):
        words = "Old words " * 1000
        for damage in ("byte", "block"):
            for home, request in self.stores():
                with self.subTest(store=home.name, damage=damage):
                    path = home / "journal.sqlite3"
                    for revision in range(14):
                        if revision == 4:  # Damage version 2 in both tables.
                            raw = bytearray(path.read_bytes())
                            if damage == "byte":
                                raw = raw.replace(b"Title 1", b"Title\x001")
                            else:
                                pages = [i for i in range(0, len(raw), 4096) if b"Mark 1" in raw[i:i + 4096]]
                                # Text right after the pointer to the next page tells these from free pages.
                                pages = [i for i in pages if b"words" in raw[i + 4:i + 24]]
                                self.assertGreaterEqual(len(pages), 2)
                                for at in pages:
                                    raw[at:at + 512] = bytes(512)
                            path.write_bytes(raw)
                        text = f"{words}Mark {revision}{words}"
                        doc = dict(id=BOOK_ID, kind="book", archived=False, chapters=[dict(ONE, text=text)], text=text)
                        for url in (ENTRY, BOOK):
                            saved = request("PUT", url, dict(doc, title=f"Title {revision}", revision=revision))
                            self.assertEqual(saved["status"], 200, saved)
                    # Thinning still removes the versions that SQLite can read.
                    with closing(sqlite3.connect(path)) as db:
                        for table in ("revisions", "project_revisions"):
                            kept = {revision for revision, in db.execute(f"SELECT revision FROM {table}")}
                            self.assertLessEqual({2, 9, 10, 11, 12, 13}, kept)
                            self.assertLessEqual(len(kept), 8)

    def test_closed_days_are_immutable_in_both_clock_directions(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                activity = self.cut(request)
                path = "/api/entries/" + self.yesterday
                [_, old] = request("GET", "/api/entries")["body"]["entries"]
                self.assertEqual(old.get("survivors"), self.address)
                stale = dict(old, survivors={}, projectWords=0, manuscripts={}, peakWords=0, text="sky",
                             origins=[[0, 3, "typed", self.yesterday]], ids={"0": [ONE["id"], 0]},
                             tokens="0,3", pageWords=1, live={ONE["id"]: [0]})
                response = request("PUT", path, stale)
                self.assertEqual(response["status"], 200)
                settled = response["body"]
                self.assertEqual(settled["text"], "sky")
                self.assertEqual(settled["survivors"], self.address)
                self.assertEqual((settled["projectWords"], settled["peakWords"], settled.get("pageWords", 0)), (1, 1, 0))
                [future, _] = request("GET", "/api/entries")["body"]["entries"]
                self.assertEqual(future, activity)  # A late page save cannot close today.
                goal = dict(date=self.yesterday, goal=2, revision=settled["revision"])
                response = request("PUT", "/api/settings", goal)
                self.assertEqual(response["status"], 200)
                self.assertEqual(response["body"]["goal"], 2)
                self.assertEqual(response["body"]["entry"]["goal"], 750)

    def test_a_move_after_midnight_can_keep_survivors_banked_in_another_book(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.cut(request)
                first = request("GET", "/api/backup")["body"]
                moved = self.book(self.other, self.today)
                second = dict(first, projects=first["projects"] + [moved])
                restore = home / "merge"
                target = self.launch(restore) if home.name == "swift" else Reference(server.Journal(restore)).request
                for backup in (first, second):
                    self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                saved = target("GET", "/api/backup")["body"]
                self.assertEqual(sum(p["written"] for p in saved["projects"]), 1)
                b = next(p for p in saved["projects"] if p["id"] == self.other)
                self.assertEqual(b["written"], 1)
                self.assertEqual(b["bank"], self.address)

    def test_explicit_close_snapshots_saved_page_and_books_once_without_editing_text(self):
        note = self.entry(self.yesterday, text="sky ", origins=[[0, 4, "typed", self.yesterday]],
                          tokens="0,3", ids={"0": [BOOK_ID, 0]}, live={BOOK_ID: [0]}, pageWords=1,
                          manuscripts={BOOK_ID: 1}, projectWords=1)
        book = self.book(BOOK_ID, self.yesterday)
        path = "/api/entries/" + self.yesterday + "/close"
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.assertEqual(request("PUT", path, {})["body"], {"survivors": None})
                self.assertEqual(request("PUT", "/api/entries/2026-02-29/close", {})["status"], 400)
                self.assertEqual(request("PUT", path, {"survivors": {}})["status"], 400)
                saved = request("PUT", BOOK, dict(book, activity=note))["body"]["activity"]
                expected = dict(survivors={**self.address, BOOK_ID: [0]})
                for _ in range(2):
                    self.assertEqual(request("PUT", path, {})["body"], expected)
                self.assertEqual(request("GET", "/api/entries")["body"]["entries"], [dict(saved, **expected)])

    def test_closing_a_misidentified_entry_cannot_overwrite_another_day(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                path = "/api/entries/" + self.today
                self.assertEqual(request("PUT", ENTRY, dict(text="safe", revision=0))["status"], 200)
                self.assertEqual(request("PUT", path, self.entry(self.today))["status"], 200)
                with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                    db.execute("UPDATE entries SET body=json_set(body,'$.date',?) WHERE day=?", (DAY, self.today))
                self.assertEqual(request("PUT", path + "/close", {})["status"], 400)
                with closing(sqlite3.connect(home / "journal.sqlite3")) as db:
                    body, = db.execute("SELECT body FROM entries WHERE day=?", (DAY,)).fetchone()
                    self.assertEqual(json.loads(body)["text"], "safe")

    def test_metadata_only_save_freezes_yesterday_without_rewriting_the_draft(self):
        note = self.entry(self.yesterday, manuscripts={BOOK_ID: 1}, projectWords=1)
        book = self.book(BOOK_ID, self.yesterday)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", BOOK, dict(book, activity=note, editedChapter=ONE["id"]))["body"]
                before = request("GET", "/api/day-drafts")["body"]
                first.pop("activity")
                saved = request("PUT", BOOK, dict(first, title="After midnight"))["body"]
                self.assertEqual(saved["credit"], book["credit"])
                self.assertEqual(saved["chapters"], book["chapters"])
                [day] = request("GET", "/api/entries")["body"]["entries"]
                self.assertEqual(day["survivors"], self.address)
                self.assertEqual(request("GET", "/api/day-drafts")["body"], before)

    def test_stale_destination_can_recover_eligible_word_without_a_local_bank(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                page = self.cut(request)
                path = "/api/projects/" + self.other
                empty = self.book(self.other, self.today, "")
                empty.pop("bank")
                initial = request("PUT", path, dict(empty, activity=page))["body"]
                moved = self.book(self.other, self.today)
                moved.pop("bank")
                moved["written"] = moved["chapters"][0]["written"] = 0
                saved = request("PUT", path, dict(moved, activity=initial["activity"], revision=1))["body"]
                self.assertTrue(saved["settled"])
                self.assertEqual((saved["written"], saved["bank"]), (1, self.address))

    def test_duplicate_live_claim_does_not_set_progress_on_save(self):
        self.yesterday = self.today
        note = self.entry(self.today, manuscripts={BOOK_ID: 1}, projectWords=1, peakWords=749, floor=748)
        first = self.book(BOOK_ID, self.today)
        next_book = self.book(self.other, self.today)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = request("PUT", BOOK, dict(first, activity=note))["body"]
                page = dict(saved["activity"], manuscripts={BOOK_ID: 1, self.other: 1}, projectWords=2,
                            peakWords=750, completedAt=9, timeTo750Ms=3, breaksAtGoal=0)
                result = request("PUT", "/api/projects/" + self.other, dict(next_book, activity=page))["body"]
                self.assertTrue(result["settled"])
                page = result["activity"]
                self.assertEqual((page["projectWords"], page["peakWords"], page["completedAt"]), (1, 749, None))
                self.assertNotIn("breaksAtGoal", page)
                self.assertEqual(result["chapters"][0]["text"], "rain")

    def test_discontinuous_visible_word_must_keep_all_spans_after_a_page_conflict(self):
        day = self.today
        page = self.entry(day, text="in", tokens="0,2", origins=[[0, 2, "typed", day]],
                          ids={"0": [TWO["id"], 2]}, live={TWO["id"]: [2]}, pageWords=1)
        runs = [[0, 2, "typed", day], [2, 4, "pasted"], [4, 6, "typed", day], [6, 9, "pasted"], [9, 13, "typed", day]]
        ids = {"0": [TWO["id"], 0], "2": [TWO["id"], 2], "4": [TWO["id"], 5]}
        chapter = dict(ONE, text="ra**in** wind", tokens="0,-2,2,2,3,4", origins=runs, ids=ids, frozen=0,
                       written=2, credit=dict(date=day, words=2, live={TWO["id"]: [0, 5]}))
        book = dict(self.book(BOOK_ID, day), chapters=[chapter], credit=dict(date=day, words=2), written=2)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                local = request("PUT", "/api/entries/" + day, page)["body"]
                activity = dict(local, projectWords=2, manuscripts={BOOK_ID: 2})
                result = request("PUT", BOOK, dict(book, activity=activity))["body"]
                [saved] = result["chapters"]
                self.assertEqual(saved["text"], chapter["text"])
                self.assertEqual(saved["tokens"], "9,4")
                self.assertEqual(saved["credit"]["live"], {TWO["id"]: [5]})
                self.assertEqual((result["written"], result["activity"]["projectWords"]), (1, 1))

    def test_import_closes_an_unsaved_midnight_before_replacing_a_placeholder(self):
        day = self.yesterday
        incoming = self.entry(day, text="rain", origins=[[0, 4, "typed", day]], tokens="0,4",
                              ids={"0": [TWO["id"], 0]}, live=self.address, pageWords=1)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = request("PUT", "/api/entries/" + day, self.entry(day))["body"]
                report = request("POST", "/api/import", dict(entries=[incoming]))["body"]
                self.assertEqual(report["skipped"], 1)
                [old] = request("GET", "/api/entries")["body"]["entries"]
                self.assertEqual(old, dict(saved, survivors={}))

    def test_move_in_backup_can_recover_word_without_reassigning_closed_day_activity(self):
        day = self.yesterday
        book = self.book(self.other, day)
        draft = server.dated_chapter(book, book["chapters"][0], day)
        branch = self.entry(day, manuscripts={self.other: 1}, projectWords=1)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.cut(request)
                batch = dict(entries=[branch], projects=[book], dayDrafts=[draft])
                self.assertEqual(request("POST", "/api/import", batch)["status"], 200)
                backup = request("GET", "/api/backup")["body"]
                other = next(p for p in backup["projects"] if p["id"] == self.other)
                self.assertEqual((other["written"], other["credit"]["words"]), (1, 0))
                copies = {d["projectId"]: d for d in backup["dayDrafts"]}
                self.assertEqual(copies[self.other]["text"], "rain")
                self.assertEqual((copies[self.other]["chapterWords"], copies[self.other]["projectWords"]), (0, 0))
                self.assertEqual(copies[BOOK_ID]["projectWords"], 1)

    def test_skipped_manuscript_drafts_never_override_retained_project_activity(self):
        day = self.yesterday
        branch = self.entry(day, manuscripts={BOOK_ID: 2}, projectWords=2)
        old = dict(date=day, projectId=BOOK_ID, chapterId=TWO["id"], projectTitle="Book", title="",
                   text="sky", projectWords=2, chapterWords=1, updatedAt=9999999999999)
        modern = dict(old, chapterId=self.other, origins=[[0, 3, "typed", day]], ids={"0": [BOOK_ID, 0]})
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.cut(request)
                batch = dict(entries=[branch], projects=[self.book(BOOK_ID, day)], dayDrafts=[old, modern])
                self.assertEqual(request("POST", "/api/import", batch)["status"], 200)
                copies = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                self.assertEqual(len(copies), 3)
                for d in copies:
                    if d["chapterId"] == ONE["id"]:
                        self.assertEqual(d["projectWords"], 1)
                    else:
                        self.assertEqual(d["text"], "sky")
                        self.assertEqual(d["chapterWords"], 0)
                        self.assertNotIn("projectWords", d)

    def test_rejected_compact_draft_without_prose_cannot_insert_a_counter(self):
        day = self.yesterday
        total = dict(date=day, projectId=BOOK_ID, chapterId="", projectTitle="Book", title="",
                     text="", projectWords=999, updatedAt=9999999999999)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.cut(request)
                report = request("POST", "/api/import", dict(entries=[], dayDrafts=[total]))["body"]
                self.assertEqual((report["dayDraftsImported"], report["dayDraftsSkipped"]), (0, 1))
                [retained] = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                self.assertEqual(retained["projectWords"], 1)

    def test_versioned_restore_settles_ownership_after_restoring_history(self):
        day = self.yesterday
        prior = self.entry(day, text="rain", origins=[[0, 4, "typed", day]], tokens="0,4",
                           ids={"0": [TWO["id"], 0]}, live=self.address, pageWords=1)
        moved = self.entry(self.today, text="rain", origins=prior["origins"], tokens="0,4", ids=prior["ids"],
                           revision=4, updatedAt=2)
        older = self.entry(self.today, text="sky", origins=[[0, 3, "pasted"]], revision=3, updatedAt=1)
        data = dict(version=2, entries=[moved], revisions=[older], projectRevisions=[])
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.assertEqual(request("PUT", "/api/entries/" + day, prior)["status"], 200)
                self.assertEqual(request("POST", "/api/import", data)["status"], 200)
                saved = request("GET", "/api/backup")["body"]
                page = saved["entries"][0]
                self.assertEqual((page["text"], page["origins"], page["revision"]), ("rain", [[0, 4, "pasted"]], 5))
                old, submitted = saved["revisions"]
                self.assertEqual((old["text"], old["revision"]), ("sky", 3))
                self.assertEqual((submitted["ids"], submitted["revision"]), (prior["ids"], 4))

    def test_imported_page_preserves_original_revision_when_an_old_claim_is_removed(self):
        day = self.yesterday
        prior = self.entry(day, text="rain", origins=[[0, 4, "typed", day]], tokens="0,4",
                           ids={"0": [TWO["id"], 0]}, live=self.address, pageWords=1)
        moved = self.entry(self.today, text="rain", origins=prior["origins"], tokens="0,4", ids=prior["ids"])
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.assertEqual(request("PUT", "/api/entries/" + day, prior)["status"], 200)
                self.assertEqual(request("POST", "/api/import", dict(entries=[moved]))["status"], 200)
                [saved, _] = request("GET", "/api/entries")["body"]["entries"]
                self.assertEqual((saved["text"], saved["origins"], saved["revision"]), ("rain", [[0, 4, "pasted"]], 2))
                [submitted] = request("GET", "/api/entries/" + self.today + "/revisions")["body"]["entries"]
                self.assertEqual((submitted["ids"], submitted["revision"]), (prior["ids"], 1))

    def test_new_active_page_cannot_keep_peak_from_rejected_manuscript(self):
        self.yesterday = self.today
        day = self.today
        page = self.entry(day, floor=749, manuscripts={BOOK_ID: 1}, projectWords=1,
                          peakWords=750, completedAt=9, breaksAtGoal=0, timeTo750Ms=8)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.assertEqual(request("PUT", BOOK, self.book(BOOK_ID, day, ""))["status"], 200)
                batch = dict(entries=[page], projects=[self.book(BOOK_ID, day)])
                self.assertEqual(request("POST", "/api/import", batch)["status"], 200)
                [saved] = request("GET", "/api/entries")["body"]["entries"]
                self.assertEqual((saved["projectWords"], saved["peakWords"], saved["completedAt"]), (0, 749, None))
                self.assertIsNone(saved["timeTo750Ms"])
                self.assertNotIn("breaksAtGoal", saved)

    def test_failed_save_id_write_rolls_back_the_page_manuscript_and_draft(self):
        note = self.entry(self.today, text="rain", saveId=ONE["id"])
        book = dict(self.book(BOOK_ID, self.today), saveId=TWO["id"], activity=note, editedChapter=ONE["id"])
        for home, request in self.stores():
            with self.subTest(store=home.name):
                request("GET", "/api/health")
                with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                    db.execute("""
                        CREATE TRIGGER block_id BEFORE INSERT ON settings WHEN new.name LIKE 'save:%' BEGIN
                            SELECT RAISE(ABORT, 'failed to record save');
                        END
                    """)
                for path, change in (("/api/entries/" + self.today, note), (BOOK, book)):
                    self.assertEqual(request("PUT", path, change)["status"], 500)
                    self.assertEqual(request("GET", "/api/backup")["body"], EMPTY_BACKUP)

    def test_bad_offsets_cannot_hide_a_page_or_chapter_and_retries_are_idempotent(self):
        text = "> Rain\n    Wind\nSky\n\nDay"
        bad = self.entry(self.today, text=text, origins=[[0, len(text), "typed", self.today]],
                         tokens="2,4,5,4,1,3,-3,3", ids={"0": [ONE["id"], 0]})
        book = self.book(BOOK_ID, self.today)
        book.update(saveId=self.other, activity=bad, editedChapter=ONE["id"],
                    projectSize=-1, chapters=[dict(ONE, text=text, origins=[[0, 3, "typed", self.today]]), TWO])
        for home, request in self.stores():
            with self.subTest(store=home.name):
                result = request("PUT", BOOK, book)
                self.assertEqual(result["status"], 200)
                saved = result["body"]
                self.assertTrue(saved["settled"])
                self.assertEqual(saved["chapters"][1], TWO)
                self.assertEqual(saved["chapters"][0]["text"], text)
                self.assertEqual(saved["activity"]["text"], text)
                self.assertEqual(request("PUT", BOOK, book), result)
                self.assertEqual(request("PUT", BOOK, dict(book, saveId=ONE["id"]))["status"], 409)
                backup = request("GET", "/api/backup")["body"]
                self.assertNotIn("saveId", server.dumps(backup))
                [draft] = backup["dayDrafts"]
                self.assertEqual(draft["text"], text)
                self.assertEqual(request("POST", "/api/import", backup)["status"], 200)
                path = "/api/entries/" + self.today
                newer = dict(bad, revision=1, text=text + " 🌙", saveId=TWO["id"], timeline=[[1, 10**7 + 1]])
                page = request("PUT", path, newer)
                self.assertEqual(page["body"]["text"], newer["text"])
                self.assertEqual(request("PUT", path, newer), page)
                self.assertEqual(request("PUT", BOOK, book)["status"], 409)

    def test_title_only_page_closes_credit_received_by_import(self):
        self.yesterday = self.today
        path = "/api/entries/" + self.today
        incoming = dict(entries=[self.entry(self.today, manuscripts={BOOK_ID: 1}, projectWords=1)],
                        projects=[self.book(BOOK_ID, self.today)])
        for home, request in self.stores():
            with self.subTest(store=home.name):
                request("PUT", path, dict(text="", title="Morning", revision=0))
                self.assertEqual(request("POST", "/api/import", incoming)["status"], 200)
                [saved] = request("GET", "/api/entries")["body"]["entries"]
                self.assertEqual((saved["title"], saved["tokens"], saved["projectWords"]), ("Morning", "", 1))
                # Only a page with something on it moves the day past the clock.
                request("PUT", "/api/entries/" + self.tomorrow, self.entry(self.tomorrow, title="Later"))
                [_, closed] = request("GET", "/api/entries")["body"]["entries"]
                self.assertEqual(closed["survivors"], self.address)

    def test_legacy_page_without_runs_still_closes_imported_credit(self):
        self.yesterday = self.today
        path = "/api/entries/" + self.today
        for home, request in self.stores():
            with self.subTest(store=home.name):
                request("PUT", path, dict(text="rain", revision=0, entered=1))
                incoming = dict(entries=[], projects=[self.book(BOOK_ID, self.today)])
                self.assertEqual(request("POST", "/api/import", incoming)["status"], 200)
                request("PUT", "/api/entries/" + self.tomorrow, self.entry(self.tomorrow, title="Later"))
                [_, saved] = request("GET", "/api/entries")["body"]["entries"]
                self.assertNotIn("origins", saved)
                self.assertEqual((saved["text"], saved["survivors"]), ("rain", self.address))

    def test_day_draft_keeps_its_own_offsets_across_different_utf8_spellings(self):
        self.yesterday = self.today
        for home, request in self.stores():
            with self.subTest(store=home.name):
                page = self.entry(self.today, manuscripts={BOOK_ID: 1}, projectWords=1)
                saved = self.book(BOOK_ID, self.today, "café")
                request("PUT", BOOK, dict(saved, activity=page))
                other = self.book(BOOK_ID, self.today, "cafe\u0301")
                draft = server.dated_chapter(other, other["chapters"][0], self.today)
                incoming = dict(entries=[page], projects=[other], dayDrafts=[draft])
                self.assertEqual(request("POST", "/api/import", incoming)["status"], 200)
                backup = request("GET", "/api/backup")["body"]
                [copy] = backup["dayDrafts"]
                self.assertEqual((copy["text"], copy["origins"]), (draft["text"], draft["origins"]))
                self.assertEqual(request("POST", "/api/import", backup)["status"], 200)

    def test_intact_backup_preserves_running_draft_totals(self):
        self.yesterday = self.today
        page = self.entry(self.today, manuscripts={BOOK_ID: 2}, projectWords=2)
        book = self.book(BOOK_ID, self.today)
        first = book["chapters"][0]
        second = self.book(BOOK_ID, self.today, offset=5)["chapters"][0]
        second["id"] = TWO["id"]
        book.update(chapters=[first, second], written=2, credit=dict(date=self.today, words=2))
        copies = [server.dated_chapter(book, c, self.today) for c in book["chapters"]]
        copies[0]["projectWords"] = 1
        for home, request in self.stores():
            with self.subTest(store=home.name):
                incoming = dict(entries=[page], projects=[book], dayDrafts=copies)
                self.assertEqual(request("POST", "/api/import", incoming)["status"], 200)
                self.assertEqual(request("GET", "/api/day-drafts")["body"]["dayDrafts"], copies)

    def test_invalid_token_ranges_and_closed_word_sets(self):
        note = self.entry(self.today)
        book = self.book(BOOK_ID, self.today)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                for bad in (None, [0, 4], "range", "0", "0,0", "0,-1", "-1,2", "0,3,0,2", "0,5", "00,4", "0,+4",
                            "0,4,", "0,1,,2", "1,-0", "0,004", "0, 2", "2,999999999999999999999999"):
                    c = dict(book["chapters"][0], tokens=bad)
                    self.check_repair(request, BOOK, dict(book, chapters=[c]))
                    self.assertEqual(request("POST", "/api/import", dict(entries=[dict(note, tokens=bad)]))["status"], 400)
                for bad in (None, [], {BOOK_ID: [1, 0]}, {"invalid": [0]}):
                    self.assertEqual(request("POST", "/api/import", dict(entries=[dict(note, survivors=bad)]))["status"], 400)


class JournalTest(StoreTestCase):
    def test_a_replaced_version_outlives_the_next_saves(self):
        page = dict(date=DAY, text="Three newer minutes.", revision=0)
        book = dict(id=BOOK_ID, title="Book", kind="book", archived=False, revision=0, chapters=[dict(ONE, text="Newer chapter.")])

        for home, request in self.stores():
            for keep in (False, True):
                with self.subTest(store=home.name, keep=keep):
                    day = DAY if keep else "2024-03-01"
                    path, manuscript = "/api/entries/" + day, dict(book, id=BOOK_ID if keep else TWO["id"])
                    # An opening copy and one more in the same ten minutes come first.
                    entry = request("PUT", path, dict(page, date=day, text="Opening."))["body"]
                    project = request("PUT", "/api/projects/" + manuscript["id"], dict(manuscript, title="Opening"))["body"]
                    entry = request("PUT", path, dict(entry, text=page["text"]))["body"]
                    project = request("PUT", "/api/projects/" + manuscript["id"], dict(project, title="Newer title"))["body"]
                    flag = dict(keepPrevious=True) if keep else {}
                    replaced = entry["revision"], project["revision"]
                    # Without the flag nothing large goes, which is kept as well.
                    entry = request("PUT", path, dict(entry, text="An old draft." if keep else page["text"] + " One more.", **flag))["body"]
                    old = [dict(ONE, text="An old chapter." if keep else "Newer chapter. More.")]
                    project = request("PUT", "/api/projects/" + manuscript["id"], dict(project, title="Old", chapters=old, **flag))["body"]
                    self.assertNotIn("keepPrevious", entry | project)
                    for i in range(10):
                        entry = request("PUT", path, dict(entry, text=f"{entry['text']} More {i}"))["body"]
                        project = request("PUT", "/api/projects/" + manuscript["id"], dict(project, title=f"More {i}"))["body"]
                    versions = [v["revision"] for v in request("GET", path + "/revisions/list")["body"]["versions"]]
                    self.assertEqual(replaced[0] in versions, keep, versions)
                    books = request("GET", f"/api/projects/{manuscript['id']}/revisions")["body"]["projects"]
                    self.assertEqual(replaced[1] in [v["revision"] for v in books], keep)
                    if keep:
                        [kept] = [v for v in books if v["revision"] == replaced[1]]
                        self.assertEqual(kept["chapters"][0]["text"], "Newer chapter.")
                        [kept] = request("GET", f"{path}/revisions/{replaced[0]}")["body"]["entries"]
                        self.assertEqual(kept["text"], page["text"])
                        # Exports and restores carry it, and the mark stays behind.
                        backup = request("GET", "/api/backup")["body"]
                        self.assertIn(page["text"], [v["text"] for v in backup["revisions"]])
                        # Nor does it go by itself when a month has passed.
                        with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                            db.execute("UPDATE settings SET value=value-31*86400 WHERE name GLOB 'kept:*'")
                        request("PUT", path, dict(entry, text=entry["text"] + " Last."))
                        versions = [v["revision"] for v in request("GET", path + "/revisions/list")["body"]["versions"]]
                        self.assertIn(replaced[0], versions)

    def test_partial_restore_reconciles_live_writing_under_the_import_lock(self):
        today = date.today().isoformat()
        path = "/api/entries/" + today
        note = dict(date=today, text="one", revision=0, origins=[[0, 3, "typed", today]], pageWords=1,
                    floor=13, manuscripts={"legacy": 12}, projectWords=12, goal=763, peakWords=14)
        chapter = dict(ONE, text="rain " * 749, origins=[[0, 3745, "typed", today]], ids={"0": [BOOK_ID, 0]},
                       credit=dict(date=today, words=756, base=7, baseActivity=3, live={BOOK_ID: list(range(0, 3745, 5))}),
                       written=756, frozen=7)
        book = dict(id=BOOK_ID, title="Book", kind="book", archived=False, revision=0, chapters=[chapter],
                    written=756, frozen=7, credit=dict(date=today, words=756, base=7))
        batch = dict(id=TWO["id"], total=2, index=0)
        incoming = dict(entries=[dict(note, text="two")], projects=[book])
        for home, request in self.stores():
            with self.subTest(store=home.name):
                old = request("PUT", ENTRY, dict(note, date=DAY))["body"]
                self.assertEqual(request("POST", "/api/import", dict(incoming, batch=batch))["status"], 200)
                # A different tab wrote the page after the first batch was staged.
                local = request("PUT", path, note)["body"]
                result = request("POST", "/api/import", dict(entries=[], batch=dict(batch, index=1)))["body"]
                self.assertEqual((result["skipped"], result["projectsImported"]), (1, 1))
                new = request("GET", "/api/entries")["body"]["entries"][0]
                self.assertEqual((new["text"], new["floor"], new["projectWords"]), ("one", 13, 761))
                self.assertEqual(new["manuscripts"], {"legacy": 12, BOOK_ID: 749})
                self.assertEqual(new["revision"], local["revision"] + 1)
                self.assertEqual(new["peakWords"], 763)
                self.assertIsNotNone(new["completedAt"])
                self.assertEqual(request("PUT", path, local)["status"], 409)
                self.assertEqual(request("GET", "/api/entries")["body"]["entries"], [new, old])
                self.assertEqual(request("POST", "/api/import", incoming)["body"]["projectsSkipped"], 1)
                self.assertEqual(request("GET", "/api/entries")["body"]["entries"], [new, old])

    def test_partial_restore_cannot_duplicate_a_move_from_the_journal(self):
        today = date.today().isoformat()
        path = "/api/entries/" + today
        note = dict(date=today, revision=0, text="rain", origins=[[0, 4, "typed", today]],
                    ids={"0": [TWO["id"], 0]}, live={TWO["id"]: [0]}, pageWords=1)
        chapter = dict(ONE, text="rain wind", origins=[[0, 9, "typed", today]], ids=note["ids"], tokens="0,4,1,4",
                       credit=dict(date=today, words=2, live={TWO["id"]: [0, 5]}), written=2, frozen=0)
        book = dict(id=BOOK_ID, title="Book", kind="book", archived=False, revision=0, chapters=[chapter],
                    written=2, frozen=0, credit=dict(date=today, words=2))
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.assertEqual(request("PUT", path, note)["status"], 200)
                draft = server.dated_chapter(dict(book, updatedAt=1), chapter, today)
                data = dict(entries=[], projects=[book], dayDrafts=[draft])
                self.assertEqual(request("POST", "/api/import", data)["status"], 200)
                new = request("GET", "/api/entries")["body"]["entries"][0]
                self.assertEqual(new["manuscripts"], {BOOK_ID: 1})
                [updated] = request("GET", "/api/projects")["body"]["projects"]
                [restored] = updated["chapters"]
                self.assertEqual(updated["written"], 1)
                self.assertEqual(restored["text"], chapter["text"])
                self.assertEqual(restored["origins"], [[0, 4, "pasted"], [4, 9, "typed", today]])
                self.assertEqual(restored["ids"], {"1": [TWO["id"], 4]})
                self.assertEqual(restored["credit"]["live"], {TWO["id"]: [5]})
                [saved] = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                self.assertEqual(saved["ids"], restored["ids"])
                self.assertEqual(saved["origins"], restored["origins"])
                self.assertEqual((saved["chapterWords"], saved["projectWords"]), (1, 1))

    def test_reconciliation_failure_rolls_back_the_whole_import(self):
        today = date.today().isoformat()
        note = dict(date=today, revision=0, text="", floor=10**7, origins=[])
        credit = dict(date=today, words=1)
        chapter = dict(ONE, text="rain", origins=[[0, 4, "typed", today]], credit=credit, frozen=0)
        book = dict(id=BOOK_ID, title="Book", kind="book", archived=False, chapters=[chapter],
                    written=1, frozen=0, credit=credit)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                local = request("PUT", "/api/entries/" + today, note)["body"]
                batch = dict(entries=[dict(date=DAY, text="More")], projects=[book])
                self.assertEqual(request("POST", "/api/import", batch)["status"], 400)
                self.assertEqual(request("GET", "/api/backup")["body"], dict(EMPTY_BACKUP, entries=[local]))

    def test_partial_restore_preserves_preupgrade_floor_inputs(self):
        today = date.today().isoformat()
        note = dict(date=today, revision=0, text="rain", projectWords=99, entered=100, projectGrowth=99)
        credit = dict(date=today, words=1)
        chapter = dict(ONE, text="wind", origins=[[0, 4, "typed", today]], credit=credit, frozen=0)
        book = dict(id=BOOK_ID, title="Book", kind="book", archived=False, chapters=[chapter],
                    written=1, frozen=0, credit=credit)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                local = request("PUT", "/api/entries/" + today, note)["body"]
                self.assertEqual(request("POST", "/api/import", dict(entries=[], projects=[book]))["status"], 200)
                [saved] = request("GET", "/api/entries")["body"]["entries"]
                self.assertEqual(saved, dict(local, revision=2, updatedAt=saved["updatedAt"],
                                             manuscripts={"legacy": 99, BOOK_ID: 1}))

    def test_partial_restore_does_not_reopen_closed_days(self):
        note = dict(date=DAY, text="one", revision=0, origins=[[0, 3, "typed", DAY]], pageWords=1, manuscripts={})
        chapter = dict(ONE, text="one", origins=note["origins"], ids={"0": [TWO["id"], 0]}, tokens="0,3",
                       credit=dict(date=DAY, words=1, live={TWO["id"]: [0]}), written=1, frozen=0)
        book = dict(id=BOOK_ID, title="Book", kind="book", archived=False, revision=0, chapters=[chapter],
                    written=1, frozen=0, credit=dict(date=DAY, words=1), bank={TWO["id"]: [0]})
        for home, request in self.stores():
            with self.subTest(store=home.name):
                local = request("PUT", ENTRY, note)["body"]
                draft = server.dated_chapter(dict(book, updatedAt=1), chapter, DAY)
                data = dict(entries=[note], projects=[book], dayDrafts=[draft])
                self.assertEqual(request("POST", "/api/import", data)["status"], 200)
                self.assertEqual(request("GET", "/api/entries")["body"]["entries"], [local])
                [updated] = request("GET", "/api/projects")["body"]["projects"]
                self.assertEqual(updated["written"], 0)
                self.assertEqual(updated["bank"], {})
                [restored] = updated["chapters"]
                self.assertEqual((restored["written"], restored["credit"]["words"]), (0, 0))
                [copy] = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual((copy["text"], copy["chapterWords"], copy["projectWords"]), ("one", 0, 0))

    def test_restoring_a_later_move_never_banks_the_retained_books_words_twice(self):
        other = "3659a476-60ae-45c5-8ac1-da3a80c718e8"
        note = dict(date=DAY, text="", revision=0, origins=[], manuscripts={BOOK_ID: 1, other: 1}, projectWords=2)
        first = {ONE["id"]: [0]}
        a = dict(ONE, text="rain", origins=[[0, 4, "typed", DAY]], ids={"0": [ONE["id"], 0]},
                 credit=dict(date=DAY, words=1, live=first), written=1, frozen=0)
        local = dict(id=BOOK_ID, title="Local", kind="book", archived=False, revision=0, chapters=[a],
                     written=1, frozen=0, credit=dict(date=DAY, words=1), bank=first, activity=note)
        both = {**first, TWO["id"]: [0]}
        note["survivors"] = both
        b = dict(TWO, text="rain wind", origins=[[0, 5, "typed", DAY], [5, 9, "typed", DAY]], tokens="0,4,1,4",
                 ids={"0": [ONE["id"], 0], "1": [TWO["id"], 0]},
                 credit=dict(date=DAY, words=2, live=both), written=2, frozen=0)
        incoming = dict(id=other, title="Backup", kind="book", archived=False, chapters=[b],
                        written=2, frozen=0, credit=dict(date=DAY, words=2), bank=both)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                entry = request("PUT", BOOK, local)["body"]["activity"]
                draft = server.dated_chapter(dict(incoming, updatedAt=1), b, DAY)
                data = dict(entries=[note], projects=[incoming], dayDrafts=[draft])
                self.assertEqual(request("POST", "/api/import", data)["status"], 200)
                self.assertEqual(request("GET", "/api/entries")["body"]["entries"], [entry])
                projects = request("GET", "/api/projects")["body"]["projects"]
                self.assertEqual(sum(p["written"] for p in projects), 2)
                restored = next(p for p in projects if p["id"] == other)
                self.assertEqual(restored["bank"], {TWO["id"]: [0]})
                self.assertEqual(restored["chapters"][0]["origins"][0], [0, 4, "pasted"])
                self.assertEqual(restored["credit"]["words"], 1)
                copies = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                saved = next(d for d in copies if d["projectId"] == other)
                self.assertEqual((saved["chapterWords"], saved["projectWords"]), (1, 1))

    def test_damaged_manuscript_credit_keeps_the_other_fields_on_read_and_backup(self):
        today = date.today().isoformat()
        credit = dict(date=today, words=3)
        chapter = dict(ONE, text="Moon and tide.", frozen=0, written=3, origins=[[0, 14, "typed", today]],
                       ids={"0": [TWO["id"], 0]}, tokens="0,4,1,3,1,4", credit=dict(credit, live={TWO["id"]: [0, 5, 9]}))
        book = dict(id=BOOK_ID, title="Book", kind="book", archived=False, revision=0, chapters=[chapter],
                    frozen=0, written=3, bank={}, legacyFloors={}, removedChapters=[], credit=credit)
        note = dict(date=today, revision=0, text="", origins=[], manuscripts={BOOK_ID: 3}, projectWords=3)
        for home, request in self.stores():
            saved = request("PUT", BOOK, dict(book, activity=note))["body"]
            saved.pop("activity")
            for field in ("frozen", "written", "credit", "removedChapters", "legacyFloors", "bank"):
                with self.subTest(store=home.name, field=field):
                    broken = dict(saved, **{field: {"bad": []}})
                    with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                        db.execute("UPDATE projects SET body=?", (server.dumps(broken),))
                    expected = {k: v for k, v in saved.items() if k != field}
                    self.assertEqual(request("GET", "/api/projects")["body"]["projects"], [expected])
                    backup = request("GET", "/api/backup")["body"]
                    self.assertEqual(backup["projects"], [expected])
                    if field == "bank":
                        restored = home / "restored"
                        target = self.launch(restored) if home.name == "swift" else Reference(server.Journal(restored)).request
                        self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                        self.assertEqual(target("GET", "/api/projects")["body"]["projects"], [expected])

    def test_legacy_floors_survive_missing_chapters_revisions_and_backup(self):
        credit = dict(date=DAY, words=270, base=15, baseActivity=8)
        floors = {ONE["id"]: credit, TWO["id"]: dict(date=DAY, words=90)}
        book = dict(id=BOOK_ID, title="Book", kind="book", archived=False, revision=0, chapters=[ONE])
        for home, request in self.stores():
            with self.subTest(store=home.name):
                for bad in (None, [], {"unknown": credit}, {TWO["id"]: {}}, {ONE["id"]: dict(credit, words=-1)},
                            {ONE["id"]: dict(credit, base=True)}, {TWO["id"]: dict(credit, date="2023-02-29")}):
                    invalid = dict(book, legacyFloors=bad)
                    self.assertEqual(request("POST", "/api/import", dict(entries=[], projects=[invalid]))["status"], 400)
                saved = request("PUT", BOOK, dict(book, legacyFloors=floors))["body"]
                self.assertEqual(saved["legacyFloors"], floors)
                self.assertEqual(request("PUT", BOOK, dict(saved, chapters=[ONE, TWO]))["status"], 200)
                [version] = request("GET", BOOK + "/revisions/1")["body"]["projects"]
                self.assertEqual(version["legacyFloors"], floors)
                backup = request("GET", "/api/backup")["body"]
                self.assertEqual(backup["projects"][0]["legacyFloors"], floors)

    def test_word_ids_banked_offsets_and_migrated_subtotals_round_trip(self):
        ids = {"0": [TWO["id"], 18]}
        note = dict(date=DAY, text="ab", revision=0, origins=[[0, 2, "typed", DAY]], ids=ids, pageWords=1)
        credit = dict(date=DAY, words=7, base=6)
        chapter = dict(ONE, text="ab", origins=note["origins"], ids=ids, credit=credit)
        book = dict(id=BOOK_ID, title="Book", kind="book", archived=False, revision=0, chapters=[chapter],
                    bank={ONE["id"]: [0, 4, 1000000000]}, credit=credit, editedChapter=ONE["id"], activity=note)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = request("PUT", BOOK, book)["body"]
                self.assertEqual(saved["activity"]["ids"], ids)
                self.assertEqual(saved["activity"]["pageWords"], 1)
                self.assertEqual(saved["chapters"], [chapter])
                self.assertEqual(saved["credit"], credit)
                self.assertEqual(saved["bank"], book["bank"])
                backup = request("GET", "/api/backup")["body"]
                self.assertEqual(backup["dayDrafts"][0]["ids"], ids)
                self.assertEqual(backup["projects"][0]["bank"], book["bank"])
                self.assertEqual(request("POST", "/api/import", backup)["status"], 200)

    def test_invalid_word_ids_banked_offsets_and_subtotals_are_repaired(self):
        note = dict(date=DAY, text="ab", revision=0, origins=[[0, 2, "typed", DAY]])
        chapter = dict(ONE, text="ab", origins=note["origins"])
        book = dict(id=BOOK_ID, title="Title", kind="book", archived=False, revision=0, chapters=[chapter])
        for home, request in self.stores():
            with self.subTest(store=home.name):
                for bad in (None, [], {"0": ["unknown", 1]}, {"1": [BOOK_ID, 1]}, {"00": [BOOK_ID, 1]},
                            {"0": [BOOK_ID]}, {"0": [BOOK_ID, 0, 1]}, {"0": [BOOK_ID, True]}, {"0": [BOOK_ID, -1]},
                            {"0": [BOOK_ID, 1000000001]}):
                    self.check_repair(request, ENTRY, dict(note, ids=bad))
                    invalid = dict(book, chapters=[dict(chapter, ids=bad)])
                    self.check_repair(request, BOOK, invalid)
                for bad in (None, [], {"unknown": [1]}, {BOOK_ID: None}, {BOOK_ID: [-1]}, {BOOK_ID: [True]},
                            {BOOK_ID: [1, 1]}, {BOOK_ID: [3, 2]}, {BOOK_ID: [1000000000, 1000000001]}):
                    self.check_repair(request, BOOK, dict(book, bank=bad))
                    self.check_repair(request, ENTRY, dict(note, live=bad))
                    invalid = dict(chapter, credit=dict(date=DAY, words=9, live=bad))
                    self.check_repair(request, BOOK, dict(book, chapters=[invalid]))
                for bad in (-1, None, True, 10**7 + 1):
                    self.check_repair(request, ENTRY, dict(note, pageWords=bad))
                    invalid = dict(book, credit=dict(date=DAY, words=9, base=bad))
                    self.check_repair(request, BOOK, invalid)
                    invalid = dict(book, credit=dict(date=DAY, words=9, baseActivity=bad))
                    self.check_repair(request, BOOK, invalid)

    def test_word_origins_survive_revisions_dated_copies_and_backup(self):
        # The otter takes two UTF-16 offsets. Include dated legacy locations
        # and adjacent typed runs that belong to different chapter sessions.
        runs = [[0, 3, "legacy"], [3, 7, "legacy", "2024-02-28"], [7, 11, "typed", DAY],
                [11, 15, "typed", DAY], [15, 21, "dictated", DAY], [21, 26, "short paste", DAY],
                [26, 32, "pasted"], [32, 40, "imported"]]
        note = dict(date=DAY, text="🦦 old one two three four paste imported", revision=0, origins=runs, floor=9,
                    projectWords=5, manuscripts={BOOK_ID: 4, "legacy": 1})
        credit = dict(date=DAY, words=4)
        chapter = dict(ONE, text=note["text"], origins=runs, sources={"2": TWO["id"]},
                       credit=dict(credit, activity=3), frozen=1, written=5)
        book = dict(id=BOOK_ID, title="Title", kind="book", archived=False, revision=0, credit=credit,
                    frozen=1, written=5, chapters=[chapter], editedChapter=ONE["id"], activity=note, projectSize=7)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = request("PUT", BOOK, book)["body"]
                self.assertEqual(saved["chapters"], [chapter])
                self.assertEqual(saved["frozen"], 1)
                for key in ("origins", "floor", "manuscripts"):
                    self.assertEqual(saved["activity"][key], note[key])
                [draft] = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                self.assertEqual(draft["origins"], runs)
                self.assertEqual((draft["chapterWords"], draft["activity"], draft["projectWords"]), (4, 3, 4))
                self.assertNotIn("entered", draft)
                self.assertNotIn("growth", draft)
                # Replacing the same spelling changes its origin and still
                # needs an archived version. A stale tab cannot overwrite it.
                page = dict(saved["activity"], origins=[[0, 40, "pasted"]])
                update = dict(saved, activity=page, chapters=[dict(chapter, sources={}, credit=credit)])
                self.assertEqual(request("PUT", BOOK, update)["status"], 200)
                stale = request("PUT", BOOK, saved)
                self.assertEqual(stale["status"], 409)
                self.assertEqual(stale["body"]["entry"]["origins"], page["origins"])
                self.assertEqual(request("GET", ENTRY + "/revisions/1")["body"]["entries"], [saved["activity"]])
                [version] = request("GET", BOOK + "/revisions/1")["body"]["projects"]
                self.assertEqual(version["chapters"], [chapter])
                page = stale["body"]["entry"]
                self.assertEqual(request("PUT", ENTRY, dict(page, origins=runs))["status"], 200)
                self.assertEqual(request("GET", ENTRY + "/revisions/2")["body"]["entries"], [page])
                backup = request("GET", "/api/backup")["body"]
                restored = home / "restored"
                target = self.launch(restored) if home.name == "swift" else Reference(server.Journal(restored)).request
                self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                returned = target("GET", "/api/backup")["body"]
                # Historical manuscript activity closes with the imported projection.
                backup["entries"][0]["survivors"] = {}
                self.assertEqual(returned, backup)

    def test_saves_repair_run_coverage_kinds_dates_and_metadata(self):
        note = dict(date=DAY, text="ab", revision=0, origins=[[0, 2, "typed", DAY]])
        chapter = dict(ONE, text=note["text"], origins=note["origins"])
        book = dict(id=BOOK_ID, title="Title", kind="book", archived=False, revision=0, chapters=[chapter])
        draft = dict(date=DAY, projectId=BOOK_ID, projectTitle="Title", chapterId=ONE["id"],
                     title="", text=note["text"], origins=note["origins"], updatedAt=1)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                for bad in (None, {}, [], [None], [[]], [[0, 2]], [[0, 2, "x"]], [[0, 2, "typed"]],
                            [[0, 2, "dictated"]], [[0, 2, "short paste"]], [[0, 2, "imported", DAY]],
                            [[0, 2, "pasted", DAY]], [[0, 2, "legacy", "0000-01-01"]], [[0, 2, "typed", None]],
                            [[0, 2, "typed", "2023-02-29"]], [[0, 2, "typed", DAY, 1]], [[0, 1, "legacy"]],
                            [[0, 0, "legacy"], [0, 2, "legacy"]], [[1, 2, "legacy"]], [[0, 3, "legacy"]],
                            [[0, 1, "legacy"], [0, 2, "pasted"]], [[0, 2, "legacy"], [2, 3, "legacy"]],
                            [[False, 2, "legacy"]], [[0, 2.0, "pasted"]]):
                    with self.subTest(origins=bad):
                        self.check_repair(request, ENTRY, dict(note, origins=bad))
                        invalid = dict(book, chapters=[dict(chapter, origins=bad)])
                        self.check_repair(request, BOOK, invalid)
                        batch = {"entries": [], "dayDrafts": [dict(draft, origins=bad)]}
                        self.assertEqual(request("POST", "/api/import", batch)["status"], 400)
                for bad in (-1, 10**7 + 1, True, None):
                    self.check_repair(request, ENTRY, dict(note, floor=bad))
                    self.check_repair(request, BOOK, dict(book, frozen=bad))
                    invalid = dict(book, chapters=[dict(chapter, frozen=bad)])
                    self.check_repair(request, BOOK, invalid)
                    batch = {"entries": [], "dayDrafts": [dict(draft, activity=bad)]}
                    self.assertEqual(request("POST", "/api/import", batch)["status"], 400)
                for bad in (None, [], {BOOK_ID: True}, {BOOK_ID: 0}, {"unknown": 1}, {"legacy": -1}):
                    self.check_repair(request, ENTRY, dict(note, manuscripts=bad))
                for bad in (None, [], {"0": "unknown"}, {"1": TWO["id"]}, {"-1": TWO["id"]}, {"00": TWO["id"]}):
                    invalid = dict(book, chapters=[dict(chapter, sources=bad)])
                    self.check_repair(request, BOOK, invalid)
                backup = request("GET", "/api/backup")["body"]
                self.assertEqual(request("POST", "/api/import", backup)["status"], 200)

    def test_dated_order_survives_reordering_deletion_and_full_backup(self):
        day = date.today().isoformat()
        one = dict(ONE, text="Letter.[^1]")
        two = dict(TWO, text="[^1]: Private.")
        third = dict(two, id="3659a476-60ae-45c5-8ac1-da3a80c718e8", text="[^1]: Other.")
        book = dict(id=BOOK_ID, title="Title", kind="book", archived=False, revision=0, frozen=0,
                    chapters=[one, two, third], editedChapters=[c["id"] for c in [one, two, third]],
                    activity=dict(date=day, revision=0, text=""), projectSize=1)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                def order():
                    drafts = request("GET", "/api/entries/" + day + "/chapters")["body"]["chapters"]
                    self.assertEqual(len(drafts), 3)  # Deleted prose remains available for recovery.
                    return [d["chapterOrder"] for d in drafts if "chapterOrder" in d]

                saved = request("PUT", BOOK, book)["body"]
                activity = saved.pop("activity")
                self.assertEqual(order(), [book["editedChapters"]])
                moved = request("PUT", BOOK, dict(saved, chapters=[one, third, two]))["body"]
                self.assertEqual(order(), [[one["id"], third["id"], two["id"]]])
                request("PUT", BOOK, dict(moved, chapters=[one, two], activity=activity, projectSize=1))
                self.assertEqual(order(), [[one["id"], two["id"]]])
                backup = request("GET", "/api/backup")["body"]
                target = self.launch(home / "copy") if home.name == "swift" else Reference(server.Journal(home / "copy")).request
                self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                self.assertEqual(target("GET", "/api/day-drafts")["body"]["dayDrafts"], backup["dayDrafts"])
                for bad in ([one["id"], one["id"]], ["unknown"], None):
                    batch = dict(entries=[], dayDrafts=[dict(backup["dayDrafts"][0], chapterOrder=bad)])
                    self.assertEqual(request("POST", "/api/import", batch)["status"], 400)

    def test_deletion_zeros_current_credit_and_keeps_a_readable_copy(self):
        note = dict(date=DAY, revision=0, text="", origins=[], projectWords=1, manuscripts={BOOK_ID: 1})
        credit = dict(date=DAY, words=1)
        one = dict(ONE, text="writing", origins=[[0, 7, "typed", DAY]], credit=credit, frozen=0, written=1)
        two = dict(TWO, origins=[[0, 1, "imported"]], frozen=0)
        third = dict(two, id="3659a476-60ae-45c5-8ac1-da3a80c718e8")
        book = dict(id=BOOK_ID, title="Title", kind="book", archived=False, revision=0, credit=credit,
                    frozen=0, written=1, chapters=[one, two, third], editedChapter=ONE["id"], activity=note, projectSize=3)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = request("PUT", BOOK, book)["body"]
                after = dict(saved, activity=dict(saved["activity"], projectWords=0, manuscripts={}),
                             chapters=[two, third], credit=dict(date=DAY, words=0), written=0, projectSize=2)
                deleted = request("PUT", BOOK, after)["body"]
                # Restoring the list of remaining chapters can stamp their
                # zero credit without recording an editing day.
                remaining = dict(third, credit=after["credit"])
                last = request("PUT", BOOK, dict(deleted, chapters=[remaining], projectSize=1))["body"]
                tomorrow = dict(date="2024-03-01", words=0)
                edit = dict(last, chapters=[dict(remaining, credit=tomorrow)], editedChapter=third["id"],
                            credit=tomorrow, activity=dict(date=tomorrow["date"], text="", revision=0), projectSize=1)
                self.assertEqual(request("PUT", BOOK, edit)["status"], 200)
                drafts = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                [readable, removal] = [d for d in drafts if d["date"] == DAY]
                self.assertEqual((readable["text"], readable["origins"]), (one["text"], one["origins"]))
                self.assertEqual((removal["kind"], removal["origins"]), ("removal", []))
                for copy in (readable, removal):
                    self.assertEqual((copy["chapterWords"], copy["projectWords"]), (0, 0))
                    self.assertNotIn("entered", copy)
                    self.assertNotIn("growth", copy)
                batch = {"entries": [], "dayDrafts": [readable, removal]}
                self.assertEqual(request("POST", "/api/import", batch)["body"]["dayDraftsSkipped"], 2)

    def test_restoring_a_pure_split_keeps_the_previous_edit_date_for_salmon(self):
        self.check_restored_split("\n\n")

    def test_restoring_scene_breaks_preserves_salmon_and_book_stats(self):
        for divider in ("\n⁂\n", "\n\n * * *\n\n", "\n---\n", "\n☾\n", "\n###\n", "\n# # #\n", "\n• • •\n"):
            with self.subTest(divider=divider):
                self.check_restored_split(divider)

    def check_restored_split(self, divider):
        old, tomorrow = "2024-01-01", "2024-03-01"
        source = "alpha" + divider + "beta"
        whole = dict(ONE, text=source, origins=[[0, len(source), "typed", old]], frozen=0, written=2,
                     credit=dict(date=old, words=2))
        book = dict(id=BOOK_ID, title="Title", kind="book", archived=False, revision=0, chapters=[whole],
                    written=2, frozen=0, credit=whole["credit"], editedChapter=ONE["id"], projectSize=2,
                    activity=dict(date=old, revision=0, text="", projectWords=2, origins=[]))
        credit = dict(date=DAY, words=0)
        first = dict(ONE, text="alpha", origins=[[0, 5, "typed", old]], frozen=1, written=1, credit=credit)
        next_part = dict(TWO, text="beta", origins=[[0, 4, "typed", old]], frozen=1, written=1, credit=credit,
                         split=dict(date=DAY, at=source.index("beta"), before=2, words=1, **{"from": ONE["id"]}))
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = request("PUT", BOOK, book)["body"]
                halves = dict(saved, chapters=[first, next_part], editedChapters=[ONE["id"], TWO["id"]],
                              credit=credit, frozen=2, projectSize=2, activity=dict(date=DAY, revision=0, text="", origins=[]))
                split = request("PUT", BOOK, halves)["body"]
                undo = dict(split, chapters=[dict(whole, credit=credit, frozen=2)], editedChapters=[ONE["id"]], projectSize=2)
                restored = request("PUT", BOOK, undo)["body"]
                [draft] = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual((draft.get("kind"), draft["chapterWords"], draft["text"]), ("structure", 0, whole["text"]))
                later = dict(date=tomorrow, words=500)
                text = whole["text"] + " rain" * 500
                chapter = dict(whole, text=text, origins=whole["origins"] + [[len(source), len(text), "typed", tomorrow]],
                               credit=later, frozen=2, written=502)
                edit = dict(restored, chapters=[chapter], editedChapter=ONE["id"], projectSize=502,
                            credit=later, written=502, activity=dict(date=tomorrow, revision=0, text="", origins=[], projectWords=500))
                self.assertEqual(request("PUT", BOOK, edit)["status"], 200)
                history = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                self.assertEqual([(d["date"], d["chapterWords"]) for d in history if not d.get("kind")], [(old, 2), (tomorrow, 500)])

    def test_restoring_a_join_and_rejoining_preserves_real_edits(self):
        book = dict(id=BOOK_ID, title="Title", kind="book", archived=False, revision=0,
                    chapters=[ONE, TWO], activity=dict(date=DAY, revision=0, text=""))
        joined = dict(ONE, text=ONE["text"] + "\n\n" + TWO["text"], joinedIds=[TWO["id"]])
        ids = [ONE["id"], TWO["id"]]
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = request("PUT", BOOK, book)["body"]
                merged = request("PUT", BOOK, dict(saved, chapters=[joined], editedChapters=ids[:1], joinedChapter=ids[1]))["body"]
                restored = request("PUT", BOOK, dict(merged, chapters=[ONE, TWO], editedChapters=ids))["body"]
                drafts = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual([d.get("kind") for d in drafts], ["structure", "structure"])
                second = dict(TWO, text=TWO["text"] + "!")
                both = request("PUT", BOOK, dict(restored, chapters=[ONE, second], editedChapter=ids[1]))["body"]
                single = dict(joined, text=joined["text"] + "!")
                self.assertEqual(request("PUT", BOOK, dict(both, chapters=[single], editedChapters=ids[:1]))["status"], 200)
                [draft] = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertNotIn("kind", draft)

    def check_saved_journal(self, chapter, entry, fields, earned=None):
        # Reopen the old rows directly. Going through today's import validator
        # first could hide a field that it silently discarded.
        entry = dict(date=DAY, text="", goal=750, revision=1, updatedAt=10, timeline=[], peakWords=1,
                     startedAt=10, completedAt=None, timeTo750Ms=None, activeMs=0, breaks=0, **entry)
        credit = {"date": DAY, "words": 1, "entered": entry["projectEntered"], "growth": 1}
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 1,
                "updatedAt": 10, "chapters": [chapter], "credit": credit, "written": 1}
        draft = dict(date=DAY, projectId=BOOK_ID, projectTitle=book["title"], chapterId=chapter["id"],
                     title=chapter["title"], text=chapter["text"], updatedAt=10, **fields)
        expected = dict(EMPTY_BACKUP, entries=[entry], projects=[book], dayDrafts=[draft])
        if earned:
            expected["earned"] = earned
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        for store in ("python", "swift") if current_build(BINARY, "Sources") else ("python",):
            with self.subTest(store=store):
                home = Path(root.name) / store
                with closing(server.Journal(home).connect()) as db, db:
                    db.execute("INSERT INTO entries VALUES (?,?)", (DAY, server.dumps(entry)))
                    db.execute("INSERT INTO projects VALUES (?,?)", (BOOK_ID, server.dumps(book)))
                    db.execute("INSERT INTO day_drafts VALUES (?,?,?,?)",
                               (DAY, BOOK_ID, chapter["id"], server.dumps(draft)))
                    for key, day in (earned or {}).items():
                        db.execute("INSERT INTO settings VALUES (?,?)", ("badge:" + key, day))
                request = self.launch(home) if store == "swift" else Reference(server.Journal(home)).request
                self.assertEqual(request("GET", "/api/backup")["body"], expected)
                tomorrow = dict(credit, date="2024-03-01", entered=1)
                change = dict(book, credit=tomorrow, chapters=[dict(ONE, text="Řeka 🦦 boat", credit=tomorrow)],
                              editedChapter=ONE["id"], projectSize=2,
                              activity={"date": tomorrow["date"], "revision": 0, "text": "", "projectWords": 1})
                self.assertEqual(request("PUT", BOOK, change)["status"], 200)
                backup = request("GET", "/api/backup")["body"]
                self.assertEqual(backup["entries"][-1], entry)
                self.assertEqual(backup["dayDrafts"][0], dict(draft, projectWords=1))
                self.assertEqual(backup.get("earned"), earned)

    def test_reopen_main_ledger_journal(self):
        counts = dict(entered=2, growth=1, joinedRewrites=1, joinedCuts=1)
        chapter = dict(ONE, joinedIds=[TWO["id"]], credit=dict(counts, date=DAY, words=1))
        self.check_saved_journal(chapter, dict(entered=2, projectEntered=2, projectGrowth=1, projectWords=1),
                                 dict(counts, projectSize=1))

    def test_reopen_navigation_journal(self):
        counts = dict(entered=1, growth=1, editGrowth=-1)
        chapter = dict(ONE, origins="t", credit=dict(counts, date=DAY, words=1))
        self.check_saved_journal(chapter, dict(entered=1, projectEntered=1, projectGrowth=1, projectWords=1,
                                               projectEdits=-1, journalEdits=2),
                                 dict(counts, projectSize=1))

    def test_reopen_badges_journal(self):
        credit = dict(date=DAY, words=1, entered=1, growth=1, chapterEntered=0, chapterGrowth=0)
        chapter = dict(ONE, typed=[0, 4], credit=credit)
        self.check_saved_journal(chapter, dict(entered=1, projectEntered=1, projectGrowth=1, projectWords=1,
                                               badgePeak=1, sessionTimeline=[[10, 1]]),
                                 dict(typed=[0, 4], chapterWords=0, projectWords=1), {"robin": DAY})

    def test_project_only_credit_survives_an_untouched_join_until_a_removal_records_the_balance(self):
        third = dict(TWO, id="3659a476-60ae-45c5-8ac1-da3a80c718e8")
        book = dict(id=BOOK_ID, title="Title", kind="book", archived=False, chapters=[ONE, TWO, third],
                    credit={"date": DAY, "words": 3})
        total = dict(date=DAY, projectId=BOOK_ID, projectTitle="Title", chapterId="", title="", text="",
                     updatedAt=10, projectWords=3)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                data = {"entries": [], "projects": [book], "dayDrafts": [total]}
                self.assertEqual(request("POST", "/api/import", data)["status"], 200)
                merged = dict(ONE, text=ONE["text"] + " " + TWO["text"], joinedIds=[TWO["id"]])
                join = dict(book, revision=1, chapters=[merged, third], editedChapters=[ONE["id"]],
                            joinedChapter=TWO["id"], projectSize=3, activity={"text": "", "date": DAY, "revision": 0})
                saved = request("PUT", BOOK, join)["body"]
                self.assertEqual(request("GET", "/api/day-drafts")["body"]["dayDrafts"], [total])
                removed = dict(id=third["id"], written=0, credit=dict(date=DAY, entered=0, growth=-1, words=0))
                change = dict(saved, chapters=[merged], projectSize=2, removedChapters=[removed],
                              credit=dict(date=DAY, entered=3, growth=2, words=2))
                self.assertEqual(request("PUT", BOOK, change)["status"], 200)
                [draft] = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                self.assertEqual((draft["kind"], draft["projectWords"], draft["growth"]), ("removal", 2, -1))
                self.assertEqual(request("GET", ENTRY + "/chapters")["body"]["chapters"], [])

    def test_drafts_share_the_chapter_ledger_with_original_activity_offsets(self):
        credit = dict(date=DAY, entered=5, growth=2, words=2, nonWriting=1, joinedCuts=1)
        old = dict(credit, chapterEntered=6, chapterGrowth=1)
        current = dict(credit, movedEntered=-2, movedGrowth=1)
        chapter = dict(ONE, credit=old, typed=[0, 4])
        book = dict(id=BOOK_ID, title="Title", kind="book", archived=False, revision=0, credit=credit,
                    chapters=[chapter], editedChapter=ONE["id"], projectSize=1,
                    activity={"date": DAY, "revision": 0, "text": ""})
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", BOOK, book)["body"]
                [draft] = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                self.assertNotIn("chapterWords", draft)
                self.assertEqual((draft["entered"], draft["growth"], draft["nonWriting"]), (5, 2, 1))
                self.assertEqual((draft["movedEntered"], draft["movedGrowth"]), (-2, 1))
                self.assertEqual((draft["typed"], draft["projectWords"], draft["projectSize"]), ([0, 4], 2, 1))
                edit = dict(first, chapters=[dict(chapter, credit=current)], editedChapter=ONE["id"], projectSize=1)
                second = request("PUT", BOOK, edit)["body"]
                self.assertEqual(second["chapters"][0]["credit"], current)
                backup = request("GET", "/api/backup")["body"]
                self.assertEqual(backup["dayDrafts"], [dict(draft, updatedAt=second["updatedAt"])])
                restored = home / "restored"
                target = self.launch(restored) if home.name == "swift" else Reference(server.Journal(restored)).request
                self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                restored_backup = target("GET", "/api/backup")["body"]
                self.assertEqual(restored_backup["dayDrafts"], backup["dayDrafts"])
                self.assertEqual(restored_backup["projects"][0]["chapters"], second["chapters"])

    def test_chapter_deletion_does_not_date_the_remaining_chapter_on_rollover(self):
        older, today = "2024-01-01", "2024-03-01"
        prior = {"date": older, "words": 1}
        one, two = dict(ONE, credit=prior), dict(TWO, credit=prior)
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "activity": {"date": older, "revision": 0, "text": "", "projectWords": 2},
                "credit": {"date": older, "words": 2}, "chapters": [one, two],
                "editedChapters": [one["id"], two["id"]]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = request("PUT", BOOK, book)["body"]
                deletion = dict(saved, chapters=[one], credit={"date": DAY, "words": 0, "growth": -1},
                                activity={"date": DAY, "revision": 0, "text": "", "projectWords": 0})
                deleted = request("PUT", BOOK, deletion)["body"]
                credit = {"date": today, "words": 500}
                edit = dict(deleted, credit=credit, editedChapter=one["id"],
                            chapters=[dict(one, text=one["text"] + " new" * 500, credit=credit)],
                            activity={"date": today, "revision": 0, "text": "", "projectWords": 500})
                self.assertEqual(request("PUT", BOOK, edit)["status"], 200)
                drafts = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                self.assertEqual([d["date"] for d in drafts], [older, older, today])
                self.assertEqual(request("GET", ENTRY + "/chapters")["body"]["chapters"], [])

    def test_scripts_are_saved_and_unknown_formats_are_refused(self):
        book = {"id": BOOK_ID, "title": "Low tide", "kind": "script", "archived": False, "revision": 0, "chapters": [ONE]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.assertEqual(request("PUT", BOOK, book)["body"]["kind"], "script")
                self.assertEqual(request("PUT", BOOK, dict(book, revision=1, kind="essay"))["status"], 400)
                backup = request("GET", "/api/backup")["body"]
                self.assertEqual(backup["projects"][0]["kind"], "script")

    def test_legacy_project_only_credit_survives_without_creating_a_chapter(self):
        today = "2024-03-01"
        book = {"id": BOOK_ID, "title": "Old", "kind": "story", "archived": False, "updatedAt": 20,
                "credit": {"date": DAY, "words": 1100, "nonWriting": 100}, "chapters": [ONE, TWO]}
        total = {"date": DAY, "projectId": BOOK_ID, "projectTitle": "Old", "projectWords": 1000,
                 "chapterId": "", "title": "", "text": "", "updatedAt": 20}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.assertEqual(request("POST", "/api/import", {"entries": [], "projects": [book]})["status"], 200)
                credit = {"date": today, "words": 1}
                edit = dict(book, revision=1, credit=credit, editedChapter=ONE["id"],
                            chapters=[dict(ONE, credit=credit), TWO],
                            activity={"date": today, "revision": 0, "text": "", "projectWords": 1})
                self.assertTrue(request("PUT", BOOK, edit)["body"]["backfilled"])
                backup = request("GET", "/api/backup")["body"]
                self.assertEqual(backup["dayDrafts"][0], total)
                self.assertEqual(request("GET", ENTRY + "/chapters")["body"]["chapters"], [])
                restored = home / "restored"
                target = self.launch(restored) if home.name == "swift" else Reference(server.Journal(restored)).request
                self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                self.assertEqual(target("GET", "/api/day-drafts")["body"]["dayDrafts"], backup["dayDrafts"])
                self.assertEqual(target("GET", ENTRY + "/chapters")["body"]["chapters"], [])
                for invalid in ({"projectWords": 0}, {"chapterWords": 0}, {"typed": []}, {"text": "prose"}, {"title": "A"},
                                {"entered": 0, "growth": 0}, {"editGrowth": 1}, {"kind": "structure"}, {"projectSize": 2},
                                {"movedEntered": 1}, {"movedGrowth": -1}, {"nonWriting": 3}, {"splitIds": []}):
                    data = {"entries": [], "dayDrafts": [dict(total, **invalid)]}
                    self.assertEqual(target("POST", "/api/import", data)["status"], 400)
                # A restored total can belong to the current writing day.
                # A later deletion can reduce that balance to zero.
                deletion = dict(book, revision=backup["projects"][0]["revision"], chapters=[ONE], credit={"date": DAY, "words": 0},
                                activity={"date": DAY, "revision": 0, "text": ""})
                self.assertEqual(target("PUT", BOOK, deletion)["status"], 200)
                remaining = target("GET", "/api/backup")["body"]["dayDrafts"]
                self.assertFalse(any(d["date"] == DAY for d in remaining))

    def test_imported_word_balance_is_validated_and_preserved(self):
        credit = {"date": DAY, "words": 0, "imported": 10}
        book = {"id": BOOK_ID, "title": "Imported", "kind": "book", "archived": False, "revision": 0,
                "credit": credit, "chapters": [dict(ONE, credit=credit, typed=[])]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = request("PUT", BOOK, book)["body"]
                self.assertEqual(saved["credit"], credit)
                self.assertEqual(saved["chapters"], book["chapters"])
                [project] = request("GET", "/api/backup")["body"]["projects"]
                self.assertEqual(project, saved)
                for n in (-1, True, 1.5, 10**7 + 1):
                    invalid = dict(saved, credit=dict(credit, imported=n))
                    self.check_repair(request, BOOK, invalid)

    def test_writing_and_import_ranges_survive_saves_revisions_and_backup(self):
        # The opening words are imported. Both later words count for writing,
        # but only the first of them was typed by hand.
        credit = dict(date=DAY, entered=2, growth=3, words=2, remainingImport=1)
        chapter = dict(ONE, text="🦦 river rain wind", typed=[9, 13], writing=[9, 18],
                       importRanges=[0, 9], credit=credit, written=2)
        activity = dict(date=DAY, revision=0, text="sun 🌤", typed=[], importRanges=[0, 6])
        book = dict(id=BOOK_ID, title="Imported", kind="book", archived=False, revision=0,
                    credit=dict(credit, imported=1), chapters=[chapter, dict(TWO, writing=[], importRanges=[])],
                    activity=activity, editedChapter=ONE["id"], projectSize=4)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = request("PUT", BOOK, book)["body"]
                self.assertEqual(saved["chapters"], book["chapters"])
                self.assertEqual(saved["credit"], book["credit"])
                self.assertEqual(saved["activity"]["importRanges"], activity["importRanges"])
                backup = request("GET", "/api/backup")["body"]
                [draft] = backup["dayDrafts"]
                self.assertEqual((draft["remainingImport"], draft["typed"]), (1, [9, 13]))
                restored = home / "restored"
                target = self.launch(restored) if home.name == "swift" else Reference(server.Journal(restored)).request
                self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                self.assertEqual(target("GET", "/api/backup")["body"], backup)
                updated = dict(saved, title="Renamed", activity=dict(saved["activity"], text="sun 🌤!"))
                self.assertEqual(request("PUT", BOOK, updated)["status"], 200)
                self.assertEqual(request("GET", BOOK + "/revisions/1")["body"]["projects"], backup["projects"])
                self.assertEqual(request("GET", ENTRY + "/revisions/1")["body"]["entries"], backup["entries"])

    def test_legacy_import_backfills_empty_typing_without_changing_saved_ranges_or_text(self):
        old = dict(date=DAY, words=0, entered=0, growth=100)
        text = " ".join("word" + str(i) for i in range(100))
        ids = [ONE["id"], TWO["id"], "3659a476-60ae-45c5-8ac1-da3a80c718e8", BOOK_ID]
        chapters = [dict(id=key, title="", text=text, credit=old, written=0) for key in ids]
        book = dict(id=BOOK_ID, title="Old", kind="book", archived=False, updatedAt=10, chapters=chapters,
                    credit=dict(old, growth=400, imported=400), written=0)
        draft = dict(date=DAY, projectId=BOOK_ID, projectTitle="Old", title="", text=text, updatedAt=10)
        # One chapter has no dated row. Two older formats saved prose alone
        # or the final word count, and the last row already has provenance.
        drafts = [dict(draft, chapterId=ids[1], text=text + "!"),
                  dict(draft, chapterId=ids[2], chapterWords=0, projectWords=0),
                  dict(draft, chapterId=ids[3], typed=[0, 5])]
        tomorrow = dict(old, date="2024-03-01", growth=0)
        changed = dict(chapters[0], text=text + ".", typed=[], credit=tomorrow)
        edit = dict(book, revision=1, credit=tomorrow, chapters=[changed, *chapters[1:]],
                    activity=dict(text="", date=tomorrow["date"], revision=0), editedChapter=ids[0])
        for home, request in self.stores():
            with self.subTest(store=home.name):
                data = {"entries": [], "projects": [book], "dayDrafts": drafts}
                self.assertEqual(request("POST", "/api/import", data)["status"], 200)
                self.assertTrue(request("PUT", BOOK, edit)["body"]["backfilled"])
                rows = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                saved = {row["chapterId"]: row for row in rows}
                self.assertEqual([saved[key].get("typed") for key in ids], [[], [], [], [0, 5]])
                self.assertEqual(saved[ids[1]]["text"], text + "!")
                self.assertEqual(saved[ids[2]]["chapterWords"], 0)

    def test_legacy_manuscript_credit_is_backfilled_before_the_next_days_edit(self):
        # Early drafts only carried prose. The second chapter has no dated
        # copy at all, and its most recent credit predates the book total.
        older, today = "2024-01-30", "2024-03-01"
        credit = {"date": DAY, "words": 1000, "entered": 1010, "nonWriting": 15}
        book = {"id": BOOK_ID, "title": "Old", "kind": "story", "archived": False, "credit": credit,
                "updatedAt": 20, "chapters": [dict(ONE, credit=credit), dict(TWO, credit={"date": older, "words": 500})]}
        draft = {"date": DAY, "chapterId": ONE["id"], "title": "Earlier", "text": "Original",
                 "projectId": BOOK_ID, "projectTitle": "Old", "updatedAt": 10}
        new_credit = {"date": today, "words": 1}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                data = {"entries": [], "projects": [book], "dayDrafts": [draft]}
                self.assertEqual(request("POST", "/api/import", data)["status"], 200)
                update = dict(book, revision=1, chapters=[dict(ONE, credit=new_credit), TWO], credit=new_credit,
                              activity={"text": "", "date": today, "revision": 0}, editedChapter=ONE["id"])
                saved = request("PUT", BOOK, update)["body"]
                self.assertTrue(saved["backfilled"])
                backup = request("GET", "/api/backup")["body"]
                self.assertNotIn("backfilled", backup["projects"][0])
                missing, backfilled, current = backup["dayDrafts"]
                self.assertEqual(backfilled, dict(draft, chapterWords=995, projectWords=995))
                self.assertEqual((missing["date"], missing["text"], missing["chapterWords"]), (older, TWO["text"], 500))
                self.assertEqual((current["chapterWords"], current["projectWords"]), (1, 1))
                saved["editedChapter"] = ONE["id"]
                self.assertNotIn("backfilled", request("PUT", BOOK, saved)["body"])

    def test_typed_ranges_sessions_and_original_chapter_credit_survive_a_backup(self):
        activity = {"date": DAY, "text": "fox 🦊", "typed": [0, 3, 4, 6], "revision": 0,
                    "sessionTimeline": [[1, 500], [2, 1500]], "activeMs": 3600123, "badgeActiveMs": 123}
        credit = {"date": DAY, "words": 500, "chapterEntered": 0, "chapterGrowth": -2}
        chapter = dict(ONE, credit=credit, typed=[0, 4])
        book = {"id": BOOK_ID, "title": "Joined", "kind": "book", "archived": False, "revision": 0,
                "activity": activity, "editedChapter": ONE["id"], "credit": {"date": DAY, "words": 500},
                "chapters": [chapter, dict(TWO, typed=[])]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = request("PUT", BOOK, book)["body"]
                self.assertEqual(saved["chapters"], book["chapters"])
                for key in ("typed", "sessionTimeline", "badgeActiveMs"):
                    self.assertEqual(saved["activity"][key], activity[key])
                backup = request("GET", "/api/backup")["body"]
                [draft] = backup["dayDrafts"]
                self.assertEqual(draft["typed"], chapter["typed"])
                self.assertEqual((draft["chapterWords"], draft["projectWords"]), (0, 500))
                restored = home / "restored"
                target = self.launch(restored) if home.name == "swift" else Reference(server.Journal(restored)).request
                self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                self.assertEqual(target("GET", "/api/backup")["body"], backup)

    def test_repair_invalid_badge_metadata(self):
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0}
        draft = {"date": DAY, "projectId": BOOK_ID, "chapterId": ONE["id"], "title": "",
                 "projectTitle": "Title", "text": "abc", "updatedAt": 0}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                for typed in (None, "abc", [-1, 1], [0], [1, 1], [0, 1, 1, 2], [0, 4], [False, 1]):
                    for field in ("typed", "importRanges", "writing"):
                        if field != "writing":
                            page = {"text": "abc", "revision": 0, field: typed}
                            self.check_repair(request, ENTRY, page)
                        chapter = dict(ONE, text="abc", **{field: typed})
                        self.check_repair(request, BOOK, dict(book, chapters=[chapter]))
                    batch = {"entries": [], "dayDrafts": [dict(draft, typed=typed)]}
                    self.assertEqual(request("POST", "/api/import", batch)["status"], 400)
                for key, value in (("sessionTimeline", [[1, -1]]), ("badgeActiveMs", -1)):
                    page = {"text": "abc", "revision": 0, key: value}
                    self.check_repair(request, ENTRY, page)
                for key, value in (("chapterEntered", -1), ("chapterGrowth", -10**7-1)):
                    chapter = dict(ONE, credit={"date": DAY, "words": 1, key: value})
                    self.check_repair(request, BOOK, dict(book, chapters=[chapter]))

    def test_earned_dates_persist_across_recounts_and_legacy_backup_restore(self):
        earned = {"hatchling": DAY, "the-nest": DAY}
        old = {"date": DAY, "revision": 1, "text": "rain " * 750, "updatedAt": 42}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.assertEqual(request("POST", "/api/import", {"entries": [old]})["status"], 200)
                self.assertEqual(request("PUT", "/api/badges", {"earned": earned})["body"], {"earned": earned})
                again = request("PUT", "/api/badges", {"earned": {"hatchling": "2025-02-28"}})
                self.assertEqual(again["body"], {"earned": earned})
                self.assertEqual(request("GET", "/api/settings")["body"]["earned"], earned)
                self.assertEqual(request("PUT", ENTRY, {"revision": 1, "text": ""})["status"], 200)
                automatic = opened(next((home / "backups").glob("*.json.gz")))
                self.assertEqual(automatic["earned"], earned)
                self.assertEqual(request("GET", "/api/backup")["body"]["earned"], earned)
                restored = home / "restored"
                target = self.launch(restored) if home.name == "swift" else Reference(server.Journal(restored)).request
                self.assertEqual(target("POST", "/api/import", automatic)["status"], 200)
                backup = target("GET", "/api/backup")["body"]
                self.assertEqual(backup["earned"], earned)
                for key, value in old.items():
                    self.assertEqual(backup["entries"][0][key], value)

    def test_earned_imports_merge_only_at_publication_and_validate_keys_and_dates(self):
        first = {"entries": [], "earned": {"rowan": DAY}, "batch": {"id": BOOK_ID, "index": 0, "total": 2}}
        last = {"entries": [], "earned": {"rowan": "2025-01-01", "foxglove": DAY},
                "batch": dict(first["batch"], index=1)}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                for bad in (None, [], {"23": DAY}, {"x" * 65: DAY}, {"rowan": "2024-02-30"},
                            {f"plant-{i}": DAY for i in range(257)}):
                    self.assertEqual(request("PUT", "/api/badges", {"earned": bad})["status"], 400)
                    self.assertEqual(request("POST", "/api/import", {"entries": [], "earned": bad})["status"], 400)
                self.assertEqual(request("POST", "/api/import", first)["status"], 200)
                self.assertNotIn("earned", request("GET", "/api/settings")["body"])
                earlier = "2023-01-01"
                self.assertEqual(request("PUT", "/api/badges", {"earned": {"foxglove": earlier}})["status"], 200)
                result = request("POST", "/api/import", last)
                self.assertEqual(result["status"], 200)
                self.assertEqual(result["body"]["badgesImported"], 1)
                again = request("POST", "/api/import", {"entries": [], "earned": last["earned"]})
                self.assertEqual(again["body"]["badgesImported"], 0)
                self.assertEqual(request("GET", "/api/settings")["body"]["earned"], {"rowan": DAY, "foxglove": earlier})

    def test_wrong_journal_header_blocks_reads_even_with_the_current_launch_key(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                wrong = {"X-Wordhoard-Journal": BOOK_ID}
                health = request("GET", "/api/health")
                self.assertEqual(request("GET", "/api/health", headers=wrong), health)
                current = {"X-Wordhoard-Journal": health["body"]["journalId"]}
                failure = {"status": 403, "body": {"error": "This is a different journal", "differentJournal": True}}
                for path in READS:
                    with self.subTest(path=path):
                        self.assertEqual(request("GET", path, headers=current)["status"], 200)
                        self.assertEqual(request("GET", path, headers=wrong), failure)
                self.assertEqual(request("HEAD", "/api/entries", headers=wrong), {"status": 403, "body": None})

    def test_wrong_journal_header_blocks_writes_and_live_replacement_blocks_reads_too(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                entry = {"text": "A private draft", "revision": 0}
                wrong = {"X-Wordhoard-Journal": BOOK_ID}
                failure = {"status": 403, "body": {"error": "This is a different journal", "differentJournal": True}}
                self.assertEqual(request("PUT", ENTRY, entry, headers=wrong), failure)
                expected = request("GET", "/api/health")["body"]["journalId"]
                original = server.Journal(home).path
                replacement = server.Journal(home / "other").path
                saved = original.rename(home / "saved.sqlite3")
                replacement.rename(original)
                self.assertEqual(request("PUT", ENTRY, entry, headers={"X-Wordhoard-Journal": expected}), failure)
                for path in ["/api/health", *READS]:
                    with self.subTest(path=path):
                        self.assertEqual(request("GET", path), failure)
                original.rename(replacement)
                saved.rename(original)
                self.assertEqual(request("GET", "/api/health")["body"]["journalId"], expected)
                self.assertEqual(request("GET", "/api/entries")["body"], {"entries": []})
                self.assertEqual(request("GET", "/api/backup")["body"], EMPTY_BACKUP)

    def test_health_identifies_a_journal_across_restarts_and_rejects_other_journals_writes(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                health = request("GET", "/api/health")["body"]
                self.assertEqual(health.get("app"), "wordhoard")
                self.assertRegex(health.get("journalId", ""), "^" + server.UUID4.pattern + "$")
                journal = server.Journal(home)
                with closing(journal.connect()) as db:
                    identity, = db.execute("SELECT value FROM settings WHERE name='journalId'").fetchone()
                self.assertEqual(health["journalId"], identity)
                self.assertEqual(Reference(journal).request("GET", "/api/health")["body"], health)
                other = Reference(server.Journal(home / "other")).request("GET", "/api/health")["body"]
                self.assertNotEqual(other["journalId"], identity)
                different = {"X-Wordhoard-Journal": other["journalId"]}
                entry = {"text": "A private draft", "revision": 0}
                book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False,
                        "revision": 0, "chapters": [ONE]}
                for method, path, body in [("PUT", ENTRY, entry), ("PUT", BOOK, book),
                                           ("PUT", "/api/settings", {"goal": 200}),
                                           ("PUT", "/api/badges", {"earned": {"rowan": DAY}}),
                                           ("POST", "/api/import", {"entries": [dict(entry, date=DAY)]})]:
                    self.assertEqual(request(method, path, body, headers=different),
                                     {"status": 403, "body": {"error": "This is a different journal", "differentJournal": True}})
                self.assertEqual(request("GET", "/api/backup")["body"], EMPTY_BACKUP)
                self.assertEqual(journal.settings(), {})
                self.assertEqual(request("PUT", ENTRY, entry, headers={"X-Wordhoard-Journal": identity})["status"], 200)

    def test_simultaneous_dated_chapters_keep_manuscript_order_through_backup_and_restore(self):
        # UUID order and the request's selection order both disagree with reading order.
        ids = [ONE["id"], TWO["id"]]
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "activity": {"date": DAY, "revision": 0, "text": "", "projectWords": 7, "entered": 8,
                             "nonWriting": 5, "projectNonWriting": 5, "badgePeak": 3,
                             "timeline": [[1000, 4], [2000, 7]], "badgeTimeline": [[1000, 0], [2000, 3]]},
                "credit": {"date": DAY, "words": 7, "entered": 8, "nonWriting": 5, "pastNonWriting": 9},
                "editedChapters": ids[::-1],
                "chapters": [dict(ONE, credit={"date": DAY, "words": 4, "entered": 4, "nonWriting": 4}),
                             dict(TWO, credit={"date": DAY, "words": 3, "entered": 4, "nonWriting": 1})]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = request("PUT", BOOK, book)["body"]
                self.assertEqual(saved["activity"]["nonWriting"], 5)
                self.assertEqual(saved["activity"]["projectNonWriting"], 5)
                self.assertEqual(saved["activity"]["badgePeak"], 3)
                self.assertEqual(saved["activity"]["badgeTimeline"], book["activity"]["badgeTimeline"])
                self.assertEqual(saved["credit"], book["credit"])
                self.assertEqual(saved["chapters"], book["chapters"])
                drafts = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual([c["chapterId"] for c in drafts], ids)
                self.assertEqual([c["updatedAt"] for c in drafts], [saved["updatedAt"]] * 2)
                self.assertEqual([c["chapterWords"] for c in drafts], [0, 3])
                self.assertEqual([c["projectWords"] for c in drafts], [3, 3])
                backup = request("GET", "/api/backup")["body"]
                self.assertEqual([c["chapterId"] for c in backup["dayDrafts"]], ids)
                self.assertEqual(request("GET", "/api/day-drafts")["body"]["dayDrafts"], backup["dayDrafts"])
                # A later reorder must leave the dated copies in their original order.
                saved.pop("activity")
                request("PUT", BOOK, dict(saved, chapters=[TWO, ONE]))
                self.assertEqual(request("GET", ENTRY + "/chapters")["body"]["chapters"], drafts)
                automatic = opened(next((home / "backups").glob("*.json.gz")))
                self.assertEqual(automatic["dayDrafts"], backup["dayDrafts"])
                restored = home / "restored"
                target = self.launch(restored) if home.name == "swift" else Reference(server.Journal(restored)).request
                self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                self.assertEqual(target("GET", "/api/backup")["body"], backup)
                self.assertEqual(target("GET", ENTRY + "/chapters")["body"]["chapters"], drafts)

    def test_dated_chapters_only_capture_their_own_days_ledger(self):
        note = {"date": DAY, "revision": 0, "text": ""}
        credit = {"date": DAY, "words": 1, "entered": 2, "growth": 1}
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "activity": note, "chapters": [dict(ONE, credit=credit)], "editedChapter": ONE["id"], "projectSize": 1}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", BOOK, book)["body"]
                self.assertNotIn("projectSize", first)
                [draft] = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual((draft["entered"], draft["growth"], draft["projectSize"]), (2, 1, 1))
                self.assertNotIn("credit", draft)
                changed = dict(ONE, text="", credit=dict(credit, words=0, growth=0))
                payload = dict(first, chapters=[changed], editedChapter=ONE["id"], projectSize=0)
                last = request("PUT", BOOK, payload)["body"]
                [today] = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                self.assertEqual(today, dict(draft, date=DAY, text="", growth=0, projectSize=0,
                                             updatedAt=last["updatedAt"]))

                # The unchanged chapter's credit is stale on the next day. A legacy
                # credit with words but no complete counter pair is also insufficient.
                new_day = dict(note, date="2024-03-01")
                legacy = dict(TWO, credit={"date": new_day["date"], "words": 1})
                payload = dict(last, activity=new_day, chapters=[changed, legacy], editedChapters=[ONE["id"], TWO["id"]])
                self.assertEqual(request("PUT", BOOK, payload)["status"], 200)
                backup = request("GET", "/api/backup")["body"]
                self.assertNotIn("projectSize", backup["projects"][0])
                past, stale, older = backup["dayDrafts"]
                self.assertEqual(past, today)
                for row in [stale, older]:
                    self.assertFalse({"entered", "growth", "projectSize"}.intersection(row))
                restored = home / "restored"
                target = self.launch(restored) if home.name == "swift" else Reference(server.Journal(restored)).request
                self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                self.assertEqual(target("GET", "/api/day-drafts")["body"]["dayDrafts"], backup["dayDrafts"])

    def test_title_only_restore_records_zero_instead_of_reusing_yesterdays_credit(self):
        yesterday = {"date": "2024-02-28", "words": 1, "entered": 2, "growth": 1}
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "chapters": [dict(ONE, credit=yesterday), TWO]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", BOOK, book)["body"]
                changed = dict(first, title="Restored", activity={"date": DAY, "revision": 0, "text": ""},
                               editedChapters=[ONE["id"], TWO["id"]], projectSize=2)
                restored = request("PUT", BOOK, changed)["body"]
                self.assertEqual(restored["chapters"], book["chapters"])
                drafts = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual([(d["entered"], d["growth"], d["projectSize"]) for d in drafts], [(0, 0, 2)] * 2)
                self.assertEqual([d.get("kind") for d in drafts], ["structure", "structure"])
                edited = dict(ONE, text=ONE["text"] + "!", credit=dict(date=DAY, words=0, entered=0, growth=0))
                update = dict(restored, chapters=[edited, TWO], editedChapter=ONE["id"], projectSize=2)
                live = request("PUT", BOOK, update)["body"]
                # Another title change and a retired ID cannot demote a real
                # punctuation edit to a structural row or date it twice.
                change = dict(live, title="Title", chapters=[edited], editedChapters=[ONE["id"]], projectSize=1)
                self.assertEqual(request("PUT", BOOK, change)["status"], 200)
                [remaining] = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual(remaining["chapterId"], ONE["id"])
                self.assertNotIn("kind", remaining)

    def test_join_reconciles_actual_drafts_after_a_title_only_restore(self):
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "chapters": [ONE, TWO]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", BOOK, book)["body"]
                activity = {"date": DAY, "revision": 0, "text": ""}
                changed = dict(first, title="Restored", activity=activity,
                               editedChapters=[ONE["id"], TWO["id"]], projectSize=2)
                restored = request("PUT", BOOK, changed)["body"]
                merged = dict(ONE, text=ONE["text"] + "\n\n" + TWO["text"])
                joining = dict(restored, chapters=[merged], joinedChapter=TWO["id"],
                               editedChapters=[ONE["id"]], projectSize=2)
                self.assertEqual(request("PUT", BOOK, dict(joining, joinedChapter=ONE["id"]))["status"], 400)
                joined = request("PUT", BOOK, joining)["body"]
                [draft] = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual((draft["text"], draft.get("kind")), (merged["text"], "structure"))
                credit = {"date": DAY, "words": 1, "entered": 1, "growth": 1}
                edited = dict(merged, text=merged["text"] + " five", credit=credit)
                after = dict(joined, chapters=[edited], editedChapter=ONE["id"], projectSize=3)
                self.assertEqual(request("PUT", BOOK, after)["status"], 200)
                [draft] = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual(draft["text"], edited["text"])
                self.assertNotIn("kind", draft)

    def test_join_records_transferred_definitions_even_without_prior_edits_today(self):
        link = dict(TWO, text="[archive]: https://north.example")
        book = dict(id=BOOK_ID, title="Title", kind="book", archived=False, revision=0, chapters=[ONE, link])
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", BOOK, book)["body"]
                merged = dict(ONE, text=ONE["text"] + "\n\n" + link["text"])
                joining = dict(first, activity=dict(date=DAY, revision=0, text=""), chapters=[merged],
                               joinedChapter=link["id"], editedChapters=[ONE["id"]], projectSize=1)
                self.assertEqual(request("PUT", BOOK, joining)["status"], 200)
                [draft] = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual((draft["kind"], draft["text"]), ("structure", merged["text"]))

    def test_a_partial_import_cannot_supply_an_order_for_a_legacy_day(self):
        letter = dict(date=DAY, projectId=BOOK_ID, projectTitle="Title", chapterId=ONE["id"], title="",
                      text="Letter.[^1]", updatedAt=1)
        note = dict(letter, chapterId=TWO["id"], text="[^1]: Private.", chapterOrder=[ONE["id"], TWO["id"]])
        for home, request in self.stores():
            with self.subTest(store=home.name):
                for draft in (letter, note):
                    self.assertEqual(request("POST", "/api/import", dict(entries=[], dayDrafts=[draft]))["status"], 200)
                drafts = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual([d["text"] for d in drafts], [letter["text"], note["text"]])
                self.assertFalse(any("chapterOrder" in d for d in drafts))

    def test_join_without_dated_copies_is_not_a_new_draft(self):
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "chapters": [ONE, TWO]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", BOOK, book)["body"]
                merged = dict(ONE, text=ONE["text"] + "\n\n" + TWO["text"])
                joining = dict(first, activity={"date": DAY, "revision": 0, "text": ""}, chapters=[merged],
                               joinedChapter=TWO["id"], editedChapters=[ONE["id"]], projectSize=2)
                self.assertEqual(request("PUT", BOOK, joining)["status"], 200)
                self.assertEqual(request("GET", "/api/day-drafts")["body"]["dayDrafts"], [])

    def test_removal_without_a_reading_copy_survives_backup_and_restore(self):
        old = dict(TWO, text="word " * 1000)
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "chapters": [dict(ONE, text=""), old]}
        removed = {"id": old["id"], "written": 1000, "credit": {"date": DAY, "entered": 0, "growth": -1000, "words": 0}}
        for scenario in ["deletion", "after writing", "version restore"]:
            for home, request in self.stores():
                with self.subTest(store=home.name, scenario=scenario):
                    saved = request("PUT", BOOK, book)["body"]
                    saved["activity"] = {"date": DAY, "revision": 0, "text": ""}
                    size = 0
                    if scenario == "after writing":
                        size = 5
                        chapter = dict(ONE, text="one two three four five",
                                       credit={"date": DAY, "entered": 5, "growth": 5, "words": 5})
                        edit = dict(saved, chapters=[chapter, old], editedChapter=ONE["id"], projectSize=1005)
                        saved = request("PUT", BOOK, edit)["body"]
                    deleting = dict(saved, chapters=saved["chapters"][:1], removedChapters=[removed], projectSize=size)
                    if scenario == "version restore":
                        deleting["editedChapters"] = [ONE["id"]]
                    self.assertEqual(request("PUT", BOOK, deleting)["status"], 200)
                    backup = request("GET", "/api/backup")["body"]
                    rows = backup["dayDrafts"]
                    self.assertEqual(rows[-1]["projectSize"] if rows else None, size)
                    [row] = [d for d in rows if d["chapterId"] == old["id"]]
                    self.assertEqual((row["kind"], row["growth"], row["text"]), ("removal", -1000, ""))
                    restored = home / "restored"
                    target = self.launch(restored) if home.name == "swift" else Reference(server.Journal(restored)).request
                    self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                    self.assertEqual(target("GET", "/api/day-drafts")["body"]["dayDrafts"], rows)
                    for read in [request, target]:
                        chapters = read("GET", ENTRY + "/chapters")["body"]["chapters"]
                        self.assertNotIn(old["id"], [c["chapterId"] for c in chapters])

    def test_draft_ledger_validation_on_save_and_import(self):
        note = {"date": DAY, "revision": 0, "text": ""}
        credit = {"date": DAY, "words": 0, "entered": 10**7, "growth": -10**7}
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "activity": note, "chapters": [dict(ONE, credit=credit)], "editedChapter": ONE["id"], "projectSize": 10**7}
        invalid = []
        for field, minimum in [("projectSize", 0), ("entered", 0), ("growth", -10**7), ("editGrowth", -10**7),
                               ("remainingImport", 0), ("joinedCuts", 0), ("joinedRewrites", 0), ("nonWriting", 0),
                               ("movedEntered", -10**7), ("movedGrowth", -10**7)]:
            invalid.extend((field, n) for n in [None, True, 1.5, "1", 10**7 + 1, minimum - 1])
        for home, request in self.stores():
            with self.subTest(store=home.name):
                for field, bad in invalid:
                    if field != "projectSize":
                        payload = dict(book, chapters=[dict(ONE, credit={**credit, field: bad})])
                        batch = dict(entries=[], projects=[payload])
                        self.assertEqual(request("POST", "/api/import", batch)["status"], 400, (field, bad))
                self.assertEqual(request("PUT", BOOK, book)["status"], 200)
                [valid] = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                self.assertEqual((valid["entered"], valid["growth"], valid["projectSize"]), (10**7, -10**7, 10**7))
                other = dict(valid, chapterId=TWO["id"], growth=10**7, entered=2, joinedCuts=1, joinedRewrites=2)
                malformed = [{**other, field: bad} for field, bad in invalid]
                malformed.extend(dict(other, kind=bad) for bad in [True, "unknown", None, "removal"])
                for missing in ["entered", "growth"]:
                    malformed.append({k: v for k, v in other.items() if k != missing})
                for draft in malformed:
                    payload = {"entries": [], "dayDrafts": [draft]}
                    self.assertEqual(request("POST", "/api/import", payload)["status"], 400, draft)
                result = request("POST", "/api/import", {"entries": [], "dayDrafts": [other]})
                self.assertEqual(result["body"]["dayDraftsImported"], 1)
                other.pop("chapterOrder")
                self.assertEqual(request("GET", "/api/day-drafts")["body"]["dayDrafts"], [valid, other])

    def test_passage_origins_and_edit_growth_survive_saves_and_backups(self):
        credit = {"date": DAY, "words": 1, "growth": 2, "entered": 2, "editGrowth": 1}
        chapter = dict(ONE, credit=credit, text="one two three four five", origins="bpteg")
        note = {"date": DAY, "text": "", "revision": 0, "projectEdits": 1, "journalEdits": -2}
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "chapters": [chapter], "credit": credit, "editedChapter": ONE["id"], "projectSize": 5, "activity": note}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                for bad in [None, "p!", "pt\n", 1]:
                    invalid = dict(book, chapters=[dict(chapter, origins=bad)])
                    self.assertEqual(request("POST", "/api/import", dict(entries=[], projects=[invalid]))["status"], 400)
                for key in ["projectEdits", "journalEdits"]:
                    for bad in [True, None, 1.5, 10**7 + 1, -10**7 - 1]:
                        batch = dict(entries=[{**note, key: bad}])
                        self.assertEqual(request("POST", "/api/import", batch)["status"], 400)
                self.assertEqual(request("PUT", BOOK, book)["status"], 200)
                backup = request("GET", "/api/backup")["body"]
                self.assertEqual(backup["projects"][0]["chapters"], [chapter])
                self.assertEqual(backup["projects"][0]["credit"], credit)
                self.assertEqual(backup["entries"][0]["projectEdits"], 1)
                self.assertEqual(backup["entries"][0]["journalEdits"], -2)
                self.assertEqual(backup["dayDrafts"][0]["editGrowth"], 1)
                restored = home / "restored"
                target = self.launch(restored) if home.name == "swift" else Reference(server.Journal(restored)).request
                self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                self.assertEqual(target("GET", "/api/backup")["body"], backup)

    def test_join_ancestry_and_ledger_round_trip(self):
        credit = {"date": DAY, "entered": 5, "growth": 2, "words": 2, "joinedCuts": 3, "joinedRewrites": 1}
        chapter = dict(ONE, credit=credit, joinedIds=[TWO["id"]])
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "chapters": [chapter], "editedChapter": ONE["id"], "projectSize": 5,
                "activity": {"date": DAY, "text": "", "revision": 0}}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                for invalid in [[ONE["id"]], [TWO["id"], TWO["id"]], ["bad"], None]:
                    payload = dict(book, chapters=[dict(chapter, joinedIds=invalid)])
                    self.assertEqual(request("PUT", BOOK, payload)["status"], 400)
                self.assertEqual(request("PUT", BOOK, book)["status"], 200)
                backup = request("GET", "/api/backup")["body"]
                self.assertEqual(backup["projects"][0]["chapters"], [chapter])
                [row] = backup["dayDrafts"]
                self.assertEqual([row["joinedCuts"], row["joinedRewrites"]], [3, 1])
                restored = home / "restored"
                target = self.launch(restored) if home.name == "swift" else Reference(server.Journal(restored)).request
                self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                self.assertEqual(target("GET", "/api/backup")["body"], backup)

    def test_reference_definition_change_captures_only_affected_chapters(self):
        credit = {"date": DAY, "words": 2, "entered": 2, "growth": 2}
        one = dict(ONE, text="[boat][river]", credit=credit)
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "activity": {"date": DAY, "revision": 0, "text": ""}, "chapters": [one, TWO],
                "editedChapter": ONE["id"], "projectSize": 3}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", BOOK, book)["body"]
                linked = dict(one, credit=dict(credit, words=1, growth=1))
                definition = dict(TWO, text="[river]: /water", credit=dict(credit, words=0, growth=-1, entered=0))
                second = request("PUT", BOOK, dict(first, chapters=[linked, definition], editedChapter=TWO["id"],
                                                   projectSize=1))["body"]
                left, right = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual((left["text"], left["entered"], left["growth"], left["projectSize"]),
                                 (one["text"], 2, 1, 1))
                self.assertEqual((right["entered"], right["growth"]), (0, -1))
                # A later edit to the second chapter leaves the first copy alone.
                revised = dict(definition, text=definition["text"] + "\n\nNext",
                               credit=dict(credit, words=0, growth=0, entered=1))
                later = dict(second, chapters=[linked, revised], editedChapter=TWO["id"], projectSize=2)
                saved = request("PUT", BOOK, later)["body"]
                original, changed = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual(original, left)
                self.assertEqual((changed["projectSize"], changed["growth"]), (2, 0))
                # Deleting the definition makes the reference label visible again.
                removed = {"id": TWO["id"], "credit": dict(revised["credit"], growth=-1), "written": 0}
                deleted = dict(saved, chapters=[one], removedChapters=[removed], projectSize=2)
                self.assertEqual(request("PUT", BOOK, deleted)["status"], 200)
                drafts = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual({d["chapterId"]: d["growth"] for d in drafts}, {ONE["id"]: 2, TWO["id"]: -1})

    def test_an_older_journal_gets_one_identity_without_changing_its_goal(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        for store in ("python", "swift") if current_build(BINARY, "Sources") else ("python",):
            with self.subTest(store=store):
                home = Path(root.name) / store
                older = server.Journal(home)
                older.set_goal({"goal": 450})
                with closing(older.connect()) as db, db:
                    db.execute("DELETE FROM settings WHERE name='journalId'")
                request = self.launch(home) if store == "swift" else Reference(server.Journal(home)).request
                health = request("GET", "/api/health")
                self.assertIn("journalId", health["body"])
                self.assertEqual(Reference(server.Journal(home)).request("GET", "/api/health"), health)
                self.assertEqual(request("GET", "/api/settings")["body"], {"goal": 450})

    def test_full_backup_sees_a_single_revision_even_while_another_window_saves(self):
        book = {"id": BOOK_ID, "title": "Book", "kind": "book", "archived": False, "revision": 0,
                "activity": {"date": DAY, "revision": 0, "text": "0", "entered": 20,
                             "legacyCredit": 10, "projectEntered": 19, "projectGrowth": -2}}
        credit = {"date": DAY, "words": 0, "entered": 19, "growth": -2}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.assertEqual(request("GET", "/api/backup")["body"], EMPTY_BACKUP)
                journal = server.Journal(home)
                with closing(journal.connect()) as db:
                    db.execute("PRAGMA journal_mode=WAL")

                def save(previous, i):
                    chapter = dict(ONE, text=str(i), credit=credit)
                    payload = dict(previous, chapters=[chapter], editedChapter=ONE["id"], credit=credit,
                                   activity=dict(previous["activity"], text=str(i)))
                    status, saved = journal.save_project(BOOK_ID, payload)
                    self.assertEqual(status, 200)
                    return saved

                def write(first):
                    for i in range(1, 21):
                        first = save(first, i)

                with ThreadPoolExecutor(max_workers=1) as pool:
                    writer = pool.submit(write, save(book, 0))
                    for _ in range(20):
                        backup = request("GET", "/api/backup")["body"]
                        [entry], [project], [draft] = backup["entries"], backup["projects"], backup["dayDrafts"]
                        self.assertEqual(entry["text"], project["chapters"][0]["text"])
                        self.assertEqual(entry["text"], draft["text"])
                        self.assertEqual(entry["projectGrowth"], -2)
                        self.assertEqual(entry["legacyCredit"], 10)
                        self.assertEqual(project["credit"], credit)
                    writer.result()
                latest = request("GET", "/api/backup")["body"]
                self.assertEqual(latest, {**journal.read(), **journal.projects(), **journal.day_drafts(), "version": 2,
                                          "revisions": journal.history(DAY, None)["entries"][::-1],
                                          "projectRevisions": journal.history(BOOK_ID, None, project=True)["projects"][::-1]})
                self.assertEqual(latest["entries"][0]["text"], "20")

    def test_goal_change_checks_revision_and_rolls_back_both_writes(self):
        settings = "/api/settings"
        initial = {"date": DAY, "revision": 0, "goal": 750}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                for invalid in [{"date": DAY}, {"revision": 0}, {"date": DAY, "revision": False}]:
                    self.assertEqual(request("PUT", settings, dict(invalid, goal=300))["status"], 400)
                self.assertEqual(request("PUT", settings, initial)["body"], {"goal": 750, "entry": None})
                self.assertEqual(request("GET", "/api/entries")["body"]["entries"], [])
                entry = request("PUT", ENTRY, dict(initial, text="First", peakWords=760, completedAt=20,
                                                   timeTo750Ms=10, breaksAtGoal=0))["body"]
                change = dict(initial, goal=300, revision=entry["revision"])
                newer = request("PUT", ENTRY, dict(entry, text="Another window"))["body"]
                self.assertEqual(request("PUT", settings, change), {"status": 409, "body": {"entry": newer}})
                journal = server.Journal(home)
                self.assertEqual(journal.settings(), {"goal": 750})
                self.assertEqual(journal.read()["entries"], [newer])
                change["revision"] = newer["revision"]
                with closing(journal.connect()) as db:
                    db.execute("""
                        CREATE TRIGGER block_goal BEFORE INSERT ON settings BEGIN
                            SELECT RAISE(ABORT, 'goal write failed');
                        END
                    """)
                    self.assertEqual(request("PUT", settings, change)["status"], 500)
                    self.assertEqual(journal.settings(), {"goal": 750})
                    self.assertEqual(journal.read()["entries"], [newer])
                    db.execute("DROP TRIGGER block_goal")
                result = request("PUT", settings, change)["body"]
                updated = dict(newer, revision=newer["revision"] + 1, updatedAt=result["entry"]["updatedAt"],
                               goal=300, completedAt=None, timeTo750Ms=None)
                del updated["breaksAtGoal"]
                self.assertEqual(result, {"goal": 300, "entry": updated})
                self.assertEqual(journal.settings(), {"goal": 300})
                self.assertEqual(journal.read()["entries"], [updated])
                self.assertEqual(request("PUT", settings, dict(change, revision=updated["revision"]))["body"], result)

    def test_first_save_rechecks_goals_changed_while_the_day_was_blank(self):
        today = date.today().isoformat()
        path = "/api/entries/" + today
        entry = {"date": today, "revision": 0, "text": "First", "goal": 750}
        book = {"id": BOOK_ID, "title": "Book", "kind": "book", "archived": False, "revision": 0,
                "editedChapter": ONE["id"], "chapters": [ONE], "activity": entry, "checkGoal": True}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                settings = {"goal": 50, "date": today, "revision": 0}
                self.assertEqual(request("PUT", "/api/settings", settings)["status"], 200)
                stale = {"status": 412, "body": {"goal": 50}}
                self.assertEqual(request("PUT", path, dict(entry, checkGoal=True)), stale)
                self.assertEqual(request("PUT", BOOK, book), stale)
                self.assertEqual(request("GET", "/api/backup")["body"], dict(EMPTY_BACKUP, goal=50))
                self.assertEqual(request("PUT", BOOK, dict(book, revision=1))["status"], 409)
                self.assertEqual(request("PUT", ENTRY, dict(entry, date=DAY, checkGoal=True))["status"], 200)
                saved = request("PUT", BOOK, dict(book, activity=dict(entry, goal=50)))["body"]
                self.assertEqual(saved["activity"]["goal"], 50)
                self.assertNotIn("checkGoal", saved)
                self.assertEqual(request("PUT", path, dict(entry, checkGoal=True))["status"], 409)
                self.assertEqual(request("PUT", BOOK, book)["status"], 409)

    def test_restore_rejects_exhausted_revisions_before_publishing_any_writing(self):
        note = dict(date=DAY, text="Old", revision=2, updatedAt=1)
        book = dict(id=BOOK_ID, title="Book", kind="book", archived=False, chapters=[ONE], revision=2, updatedAt=1)
        backup = dict(version=2, entries=[note], projects=[book], revisions=[dict(note, revision=1, text="Earlier")])
        for home, request in self.stores():
            for section in ("entries", "projects"):
                with self.subTest(store=home.name, section=section):
                    bad = {**backup, section: [dict(backup[section][0], revision=server.MAX_REVISION)]}
                    self.assertEqual(request("POST", "/api/import", bad)["status"], 400)
                    self.assertEqual(request("GET", "/api/backup")["body"], EMPTY_BACKUP)
            self.assertEqual(request("POST", "/api/import", backup)["status"], 200)
            self.assertEqual(request("PUT", ENTRY, dict(note, text="Updated"))["status"], 200)
            restored = server.Journal(home).backup()
            self.assertEqual([e["text"] for e in restored["revisions"]], ["Earlier", "Old"])
            self.assertEqual(restored["entries"][0]["text"], "Updated")

    def test_preexisting_revision_limit_never_writes_an_unreadable_version(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.assertEqual(request("PUT", ENTRY, dict(revision=0, text=""))["status"], 200)
                with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                    db.execute("UPDATE entries SET body=json_set(body,'$.revision',?)", (server.MAX_REVISION,))
                before = request("GET", "/api/backup")
                self.assertEqual(before["status"], 200)
                note = dict(date=DAY, text="New", revision=server.MAX_REVISION)
                self.assertEqual(request("PUT", ENTRY, note)["status"], 400)
                self.assertEqual(request("POST", "/api/import", dict(entries=[note]))["status"], 400)
                self.assertEqual(request("GET", "/api/backup"), before)

    def test_batched_import_snapshots_the_complete_restored_journal(self):
        part = {"id": TWO["id"], "index": 0, "total": 2}
        book = {"id": BOOK_ID, "title": "First", "kind": "book", "archived": False,
                "chapters": [dict(ONE, text="x" * (5 * 1024 ** 2))]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = {"entries": [], "projects": [book], "batch": part}
                last = dict(first, projects=[dict(book, id=ONE["id"], title="Second")], batch=dict(part, index=1))
                self.assertEqual(request("POST", "/api/import", first)["status"], 200)
                self.assertEqual(len(request("GET", "/api/projects")["body"]["projects"]), 0)
                result = request("POST", "/api/import", last)
                self.assertEqual(result["body"]["projectsImported"], 2)
                backup = home / "backups" / (date.today().isoformat() + ".json.gz")
                self.assertFalse(backup.exists())
                self.assertEqual(request("PUT", ENTRY, {"revision": 0, "text": "After"})["status"], 200)
                restored = opened(backup)["projects"]
                self.assertCountEqual([p["title"] for p in restored], ["First", "Second"])

    def test_batched_import_checks_order_and_snapshots_only_preexisting_rows(self):
        part = {"id": TWO["id"], "index": 0, "total": 2}
        first = {"entries": [{"date": DAY, "text": "Import"}], "batch": part}
        last = {"entries": [], "batch": dict(part, index=1)}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = request("PUT", ENTRY, {"revision": 0, "text": "Keep"})["body"]
                for invalid in [None, {}, dict(part, id="bad"), dict(part, total=0), dict(part, index=False),
                                dict(part, index=1), dict(part, index=2)]:
                    self.assertEqual(request("POST", "/api/import", dict(first, batch=invalid))["status"], 400)
                more = dict(first, entries=[*first["entries"], {"date": "2024-03-01", "text": "New"}])
                self.assertEqual(request("POST", "/api/import", more)["body"]["imported"], 0)
                for bad in [dict(last, batch=dict(part, index=1, total=3)),
                            dict(last, entries=[{"date": "bad", "text": "Invalid"}])]:
                    self.assertEqual(request("POST", "/api/import", bad)["status"], 400)
                    self.assertEqual(request("POST", "/api/import", more)["body"]["imported"], 0)
                self.assertEqual(request("GET", "/api/entries")["body"]["entries"], [saved])
                backup = home / "backups" / (date.today().isoformat() + ".json.gz")
                self.assertFalse(backup.exists())
                result = request("POST", "/api/import", dict(last, entries=more["entries"]))["body"]
                self.assertEqual((result["imported"], result["skipped"]), (1, 3))
                self.assertEqual(opened(backup),
                                 {"snapshotSequence": 1, "version": 2, "entries": [saved], "projects": []})
                self.assertEqual(request("POST", "/api/import", last)["status"], 400)

    def test_batch_commit_preserves_concurrent_edits_and_rolls_back_all_tables_on_failure(self):
        part = {"id": TWO["id"], "index": 0, "total": 2}
        first = {"entries": [{"date": DAY, "text": "Old"}, {"date": "2024-03-01", "text": "New"}], "batch": part}
        draft = {"date": DAY, "projectId": BOOK_ID, "chapterId": ONE["id"], "title": "",
                 "projectTitle": "Book", "text": "Chapter", "updatedAt": 2}
        last = {"entries": [], "dayDrafts": [draft], "batch": dict(part, index=1)}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                journal = server.Journal(home)
                self.assertEqual(request("POST", "/api/import", first)["status"], 200)
                status, saved = journal.save(DAY, {"revision": 0, "text": "Concurrent"})
                self.assertEqual(status, 200)
                with closing(journal.connect()) as db, db:
                    db.execute("""
                        CREATE TRIGGER block_draft BEFORE INSERT ON day_drafts BEGIN
                            SELECT RAISE(ABORT, 'final insert failed');
                        END
                    """)
                self.assertEqual(request("POST", "/api/import", last)["status"], 500)
                self.assertEqual(journal.read()["entries"], [saved])
                self.assertEqual(journal.day_drafts()["dayDrafts"], [])
                with closing(journal.connect()) as db, db:
                    db.execute("DROP TRIGGER block_draft")
                self.assertEqual(request("POST", "/api/import", first)["status"], 200)
                result = request("POST", "/api/import", last)["body"]
                self.assertEqual((result["imported"], result["skipped"], result["dayDraftsImported"]), (1, 1, 1))
                self.assertEqual(journal.read()["entries"][-1], saved)

    def test_batch_publication_rechecks_the_schema_under_the_writer_lock(self):
        part = {"id": TWO["id"], "index": 0, "total": 2}
        first = {"entries": [{"date": DAY, "text": "New"}], "batch": part}
        last = {"entries": [], "batch": dict(part, index=1)}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.assertEqual(request("POST", "/api/import", first)["status"], 200)
                with closing(server.Journal(home).connect()) as db:
                    db.executescript("DROP TABLE projects; CREATE TABLE projects (body TEXT NOT NULL, id TEXT PRIMARY KEY)")
                self.assertEqual(request("POST", "/api/import", last)["status"], 500)
                self.assertEqual(request("GET", "/api/entries")["body"], {"entries": []})

    def test_chapter_deletion_keeps_the_last_dated_copy(self):
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "activity": {"date": DAY, "revision": 0, "text": "", "projectWords": 1},
                "chapters": [ONE, TWO], "editedChapter": ONE["id"]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", BOOK, book)["body"]
                before = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual([d["chapterId"] for d in before], [ONE["id"]])
                deleted = dict(first, chapters=[TWO], activity=dict(first["activity"], projectWords=0))
                self.assertEqual(request("PUT", BOOK, deleted)["status"], 200)
                self.assertEqual(request("GET", ENTRY + "/chapters")["body"]["chapters"],
                                 [dict(before[0], chapterOrder=[TWO["id"]])])

    def test_chapter_deletion_corrects_dated_credit_without_changing_prose(self):
        one = dict(ONE, credit={"date": DAY, "words": 500})
        two = dict(TWO, credit={"date": DAY, "words": 100})
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "activity": {"date": DAY, "revision": 0, "text": "", "projectWords": 600},
                "credit": {"date": DAY, "words": 600}, "chapters": [one, two],
                "editedChapters": [one["id"], two["id"]]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", BOOK, book)["body"]
                a, b = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                prior = dict(a, date="2024-02-28")
                other = dict(a, projectId=TWO["id"])
                self.assertEqual(request("POST", "/api/import", {"entries": [], "dayDrafts": [prior, other]})["status"], 200)
                deletion = dict(first, chapters=[two], credit={"date": DAY, "words": 100, "nonWriting": 9},
                                activity=dict(first["activity"], projectWords=100))
                self.assertEqual(request("PUT", BOOK, deletion)["status"], 200)
                drafts = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                self.assertCountEqual(drafts, [prior, other, dict(a, chapterWords=0, chapterOrder=[two["id"]]),
                                               dict(b, projectWords=91)])

    def test_deletion_updates_only_the_existing_copy_of_the_just_removed_chapter(self):
        credit = {"date": DAY, "words": 1, "entered": 1, "growth": 1}
        third = dict(TWO, id="3659a476-60ae-45c5-8ac1-da3a80c718e8", text="")
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "activity": {"date": DAY, "revision": 0, "text": "", "projectWords": 1},
                "chapters": [dict(ONE, credit=dict(credit, growth=2, editGrowth=1)), TWO, third], "editedChapter": ONE["id"], "projectSize": 2}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", BOOK, book)["body"]
                [draft] = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual(draft.pop("editGrowth"), 1)
                removed = {"id": ONE["id"], "written": 0, "credit": dict(credit, growth=0, words=0)}
                deleted = dict(first, title="Renamed", chapters=[TWO, third], removedChapters=[removed],
                               activity=dict(first["activity"], projectWords=0), projectSize=1)
                saved = request("PUT", BOOK, deleted)["body"]
                expected = [dict(draft, entered=1, growth=0, updatedAt=saved["updatedAt"], projectSize=1,
                                 chapterOrder=[TWO["id"], third["id"]])]
                self.assertEqual(request("GET", ENTRY + "/chapters")["body"]["chapters"], expected)
                # The second chapter had no dated copy. The first one's removal
                # balance still travels with the project but is no longer new.
                other = dict(removed, id=TWO["id"], credit=dict(credit, entered=0, growth=-1, words=0))
                again = dict(saved, chapters=[third], removedChapters=[removed, other], projectSize=0)
                self.assertEqual(request("PUT", BOOK, again)["status"], 200)
                expected[0]["chapterOrder"] = [third["id"]]
                self.assertEqual(request("GET", ENTRY + "/chapters")["body"]["chapters"], expected)

    def test_split_keeps_both_dated_chapters_after_only_the_first_is_edited(self):
        one, two = dict(ONE, text="left " * 150, written=150), dict(TWO, text="right " * 150, written=150)
        ids = [one["id"], two["id"]]
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "activity": {"date": DAY, "revision": 0, "text": "", "projectWords": 300},
                "chapters": [dict(one, text=one["text"] + two["text"], written=300)], "editedChapter": one["id"]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                original = request("PUT", BOOK, book)["body"]
                payload = dict(original, chapters=[one, two], editedChapters=ids)
                journal = server.Journal(home)
                before = journal.day_drafts()
                with closing(journal.connect()) as db, db:
                    db.execute("""
                        CREATE TRIGGER block_second BEFORE INSERT ON day_drafts
                        WHEN json_extract(NEW.body, '$.title')='' BEGIN
                            SELECT RAISE(ABORT, 'second draft failed');
                        END
                    """)
                self.assertEqual(request("PUT", BOOK, payload)["status"], 500)
                self.assertEqual(journal.day_drafts(), before)
                with closing(journal.connect()) as db, db:
                    db.execute("DROP TRIGGER block_second")
                split = request("PUT", BOOK, payload)["body"]
                self.assertEqual(split["activity"]["projectWords"], 300)
                self.assertNotIn("editedChapters", split)
                edited = dict(one, text=one["text"] + "!")
                after = dict(split, chapters=[edited, two], editedChapter=one["id"])
                self.assertEqual(request("PUT", BOOK, after)["status"], 200)
                drafts = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual({d["chapterId"]: d["text"] for d in drafts},
                                 {one["id"]: edited["text"], two["id"]: two["text"]})

    def test_restore_retires_only_superseded_drafts_for_that_day_in_the_same_transaction(self):
        whole = "one two three four"
        original_credit = {"date": DAY, "words": 0, "entered": 0, "growth": 0}
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "activity": {"date": DAY, "revision": 0, "text": ""},
                "chapters": [dict(ONE, text=whole, credit=original_credit)], "editedChapter": ONE["id"], "projectSize": 4}
        prior = {"date": "2024-02-28", "projectId": BOOK_ID, "chapterId": TWO["id"], "title": "",
                 "projectTitle": "Title", "text": "Yesterday", "updatedAt": 2}
        other = dict(prior, date=DAY, projectId=ONE["id"], text="Another manuscript")
        for home, request in self.stores():
            with self.subTest(store=home.name):
                request("POST", "/api/import", {"entries": [], "dayDrafts": [prior, other]})
                original = request("PUT", BOOK, book)["body"]
                halves = [dict(ONE, text="one two ", credit=original_credit),
                          dict(TWO, text="three four", credit=original_credit)]
                payload = dict(original, chapters=halves, editedChapters=[ONE["id"], TWO["id"]], projectSize=4)
                split = request("PUT", BOOK, payload)["body"]
                restore = dict(split, chapters=book["chapters"], editedChapters=[ONE["id"]], projectSize=4)
                journal = server.Journal(home)
                before = journal.day_drafts()
                with closing(journal.connect()) as db, db:
                    db.execute("""
                        CREATE TRIGGER block_restore BEFORE INSERT ON day_drafts BEGIN
                            SELECT RAISE(ABORT, 'draft failed');
                        END
                    """)
                self.assertEqual(request("PUT", BOOK, restore)["status"], 500)
                self.assertEqual(journal.day_drafts(), before)
                with closing(journal.connect()) as db, db:
                    db.execute("DROP TRIGGER block_restore")
                restored = request("PUT", BOOK, restore)["body"]
                drafts = request("GET", "/api/day-drafts")["body"]["dayDrafts"]
                self.assertIn(prior, drafts)
                self.assertIn(other, drafts)
                self.assertEqual([d["text"] for d in drafts if d not in [prior, other]], [whole])

                # Append one word to the restored whole, then restore the archived
                # halves on another day. The old right half must not reappear today.
                added = dict(ONE, text=whole + " five", credit=dict(original_credit, entered=1, growth=1, words=1))
                after = dict(restored, chapters=[added], editedChapter=ONE["id"], projectSize=5)
                latest = request("PUT", BOOK, after)["body"]
                path = BOOK + "/revisions/" + str(split["revision"])
                [archived] = request("GET", path)["body"]["projects"]
                tomorrow = {"date": "2024-03-01", "revision": 0, "text": ""}
                back = dict(latest, chapters=archived["chapters"], activity=tomorrow,
                            editedChapters=[ONE["id"], TWO["id"]], projectSize=4)
                self.assertEqual(request("PUT", BOOK, back)["status"], 200)
                drafts = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                [only] = [d for d in drafts if d["projectId"] == BOOK_ID]
                self.assertEqual((only["text"], only["projectSize"], only["entered"], only["growth"]),
                                 (whole + " five", 5, 1, 1))

    def test_import_fills_a_split_only_date_without_losing_drafts_or_reusing_a_revision(self):
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "chapters": [dict(ONE, text="alpha beta")]}
        incoming = {"date": DAY, "text": "Today's entry", "journalBulk": 100, "projectDeficit": 7}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                original = request("PUT", BOOK, book)["body"]
                payload = dict(original, chapters=[dict(ONE, text="alpha "), dict(TWO, text="beta")],
                               activity={"date": DAY, "text": "", "revision": 0}, editedChapters=[ONE["id"], TWO["id"]])
                placeholder = request("PUT", BOOK, payload)["body"]["activity"]
                before = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual(len(before), 2)
                result = request("POST", "/api/import", {"entries": [incoming, dict(incoming, text="Duplicate")]})
                self.assertEqual(result["body"], {"imported": 1, "skipped": 1})
                [saved] = request("GET", "/api/entries")["body"]["entries"]
                self.assertEqual(saved, server.entry_data(dict(incoming, revision=placeholder["revision"] + 1,
                                                              updatedAt=saved["updatedAt"])))
                self.assertEqual(request("GET", ENTRY + "/chapters")["body"]["chapters"], before)
                self.assertEqual(request("PUT", ENTRY, dict(placeholder, text="Stale"))["status"], 409)

    def test_import_rechecks_blank_dates_and_preserves_existing_activity(self):
        changes = [{"title": "Keep"}, {"startedAt": 0}, {"peakWords": 1}, {"projectWords": 1}, {"projectDeficit": 1},
                   {"journalBulk": 100}, {"timeline": [[1, 0]]}, {"text": "\0Keep"}, {"entered": 1},
                   {"legacyCredit": 1}, {"projectEntered": 1}, {"projectGrowth": -1}, {"breaksAtGoal": 0},
                   {"projectEdits": -1}, {"journalEdits": 1},
                   {"nonWriting": 1}, {"projectNonWriting": 1}, {"badgePeak": 1}, {"badgeTimeline": [[1, 0]]},
                   {"badgeActiveMs": 1}, {"sessionTimeline": [[1, 0]]}]
        for home, request in self.stores():
            with self.subTest(store=home.name):
                blank = request("PUT", ENTRY, {"revision": 0, "text": ""})["body"]
                for i, change in enumerate(changes, 1):
                    path = f"/api/entries/2024-03-{i:02d}"
                    self.assertEqual(request("PUT", path, dict({"revision": 0, "text": ""}, **change))["status"], 200)
                entries = request("GET", "/api/entries")["body"]["entries"]
                part = {"id": TWO["id"], "index": 0, "total": 2}
                first = {"entries": [dict(e, text="Incoming") for e in entries], "batch": part}
                self.assertEqual(request("POST", "/api/import", first)["status"], 200)
                self.assertEqual(request("PUT", ENTRY, dict(blank, text="Typed elsewhere"))["status"], 200)
                before = request("GET", "/api/entries")["body"]
                last = request("POST", "/api/import", {"entries": [], "batch": dict(part, index=1)})["body"]
                self.assertEqual((last["imported"], last["skipped"]), (0, len(entries)))
                self.assertEqual(request("GET", "/api/entries")["body"], before)

    def test_plain_import_uses_placeholder_or_configured_goal_and_rechecks_at_publication(self):
        today = date.today().isoformat()
        today_path = "/api/entries/" + today
        for home, request in self.stores():
            with self.subTest(store=home.name):
                request("PUT", "/api/settings", {"goal": 50, "date": today, "revision": 0})
                request("PUT", ENTRY, {"revision": 0, "text": "", "goal": 25})
                incoming = {"date": today, "text": "word " * 60, "goal": 50, "plainText": True,
                            "entered": 60, "peakWords": 60, "completedAt": 10, "breaksAtGoal": 0}
                part = {"id": TWO["id"], "index": 0, "total": 2}
                first = {"entries": [incoming, {"date": DAY, "text": "Older writing"}], "batch": part}
                self.assertEqual(request("POST", "/api/import", first)["status"], 200)
                request("PUT", "/api/settings", {"goal": 75, "date": today, "revision": 0})
                last = {"entries": [], "batch": dict(part, index=1)}
                self.assertEqual(request("POST", "/api/import", last)["status"], 400)
                self.assertEqual([e["text"] for e in request("GET", "/api/entries")["body"]["entries"]], [""])
                request("PUT", today_path, {"revision": 0, "text": "", "goal": 50})
                result = request("POST", "/api/import", {"entries": first["entries"]})["body"]
                self.assertEqual(result, {"imported": 2, "skipped": 0})
                new, old = request("GET", "/api/entries")["body"]["entries"]
                self.assertEqual((new["goal"], old["goal"]), (50, 25))
                self.assertEqual(new, server.entry_data(dict(incoming, revision=2, updatedAt=new["updatedAt"])))
                self.assertEqual(request("GET", "/api/settings")["body"], {"goal": 75})

    def test_new_import_today_without_a_goal_and_manuscript_only_activity_on_a_blank_day(self):
        today = date.today().isoformat()
        manuscript = {"date": DAY, "text": "", "goal": 750, "peakWords": 750, "completedAt": 99,
                      "projectWords": 750, "projectEntered": 750, "entered": 750, "projectGrowth": 750}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                request("PUT", "/api/settings", {"goal": 50, "date": today, "revision": 0})
                request("PUT", ENTRY, {"revision": 0, "text": "", "goal": 50})
                blank = {"date": DAY, "text": "", "entered": 0, "projectGrowth": 0, "goal": 300}
                self.assertEqual(request("POST", "/api/import", {"entries": [blank]})["body"]["skipped"], 1)
                incoming = {"entries": [manuscript, {"date": today, "text": "word " * 60}]}
                self.assertEqual(request("POST", "/api/import", incoming)["body"], {"imported": 2, "skipped": 0})
                new, saved = request("GET", "/api/entries")["body"]["entries"]
                self.assertEqual(new["goal"], 50)
                self.assertEqual(saved, server.entry_data(dict(manuscript, revision=2, updatedAt=saved["updatedAt"])))
                self.assertEqual(request("POST", "/api/import", incoming)["body"]["skipped"], 2)

    def test_removed_chapters_keep_only_distinct_credit_counters(self):
        removed = {"id": TWO["id"], "written": 120, "credit": {"date": DAY, "words": 0, "entered": 8, "growth": -120}}
        book = {"id": BOOK_ID, "title": "Book", "kind": "book", "archived": False, "revision": 0, "chapters": [ONE]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                for invalid in [None, [removed, removed], [dict(removed, id=ONE["id"])], [dict(removed, id="bad")],
                                [dict(removed, written=-1)], [dict(removed, credit=None)], [TWO]]:
                    self.assertEqual(request("POST", "/api/import", dict(entries=[], projects=[dict(book, removedChapters=invalid)]))["status"], 400)
                saved = request("PUT", BOOK, dict(book, removedChapters=[dict(removed, text="Old prose")]))["body"]
                self.assertEqual(saved["removedChapters"], [removed])
                backup = request("GET", "/api/backup")["body"]
                self.assertEqual(backup["projects"], [saved])
                restored = server.Journal(home / "restored")
                restored.import_entries(backup)
                self.assertEqual(restored.projects()["projects"], [saved])

    def test_manuscript_import_baseline_is_validated_and_preserved(self):
        credit = {"date": DAY, "words": 0, "entered": 0, "growth": 1, "imported": 1}
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "chapters": [ONE], "credit": credit}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                for bad in [-1, True, 0.5, 10**7 + 1]:
                    invalid = dict(book, credit=dict(credit, imported=bad))
                    self.assertEqual(request("POST", "/api/import", dict(entries=[], projects=[invalid]))["status"], 400)
                self.assertEqual(request("PUT", BOOK, book)["body"]["credit"], credit)
                [saved] = request("GET", "/api/backup")["body"]["projects"]
                self.assertEqual(saved["credit"], credit)

    def test_legacy_credit_survives_a_backup(self):
        credit = {"date": DAY, "words": 1}
        chapter = dict(ONE, credit=dict(credit, marks="012"), text="one two three")
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "chapters": [chapter], "credit": dict(credit, clipboard="0123456789abcdef:220")}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.assertEqual(request("POST", "/api/import", {"entries": [], "projects": [book]})["status"], 200)
                self.assertEqual(request("PUT", ENTRY, {"revision": 0, "text": "After"})["status"], 200)
                backup = home / "backups" / (date.today().isoformat() + ".json.gz")
                [saved] = opened(backup)["projects"]
                self.assertEqual(saved["chapters"], [chapter])
                self.assertEqual(saved["credit"], book["credit"])

    def test_the_look_of_a_manuscript_is_kept_everywhere_or_dropped_alone(self):
        looks = json.loads((Path(__file__).parent / "looks.json").read_text())
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "updatedAt": 1, "chapters": [dict(ONE, text="One\n***\ntwo")]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = dict(book)
                for key, values in looks.items():
                    for good, value in [(good, v) for good in ("good", "bad") for v in values[good]]:
                        change = dict(book, revision=saved["revision"], **{key: value})
                        saved = request("PUT", BOOK, change)["body"]
                        self.assertEqual(saved.get(key), value if good == "good" else None, (key, value))
                        self.assertEqual(saved["chapters"][0]["text"], book["chapters"][0]["text"])
                look = {"sceneBreak": "🐑", "icon": "a-newer-icon"}
                saved = request("PUT", BOOK, dict(book, revision=saved["revision"], **look))["body"]
                self.assertEqual({key: saved[key] for key in look}, look)
                # Clearing both keeps them in the version before.
                request("PUT", BOOK, dict(book, revision=saved["revision"]))
                versions = request("GET", BOOK + "/revisions")["body"]["projects"]
                self.assertEqual({key: versions[0][key] for key in look}, look)
                [saved] = request("GET", "/api/backup")["body"]["projects"]
                self.assertNotIn("sceneBreak", saved)
                self.assertNotIn("icon", saved)
                imported = [dict(book, id=ONE["id"], **look), dict(book, id=TWO["id"], sceneBreak=" ", icon=7)]
                self.assertEqual(request("POST", "/api/import", dict(entries=[], projects=imported))["status"], 200)
                projects = {p["id"]: p for p in request("GET", "/api/backup")["body"]["projects"]}
                self.assertEqual({key: projects[ONE["id"]][key] for key in look}, look)
                self.assertFalse(look.keys() & projects[TWO["id"]].keys())

    def test_choosing_an_icon_keeps_the_date_of_the_manuscript(self):
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "updatedAt": 1, "chapters": [ONE, TWO]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = request("PUT", BOOK, book)["body"]
                written = saved["updatedAt"]

                def change(**fields):
                    nonlocal saved
                    time.sleep(.003)
                    before, saved = saved, request("PUT", BOOK, dict(book, revision=saved["revision"], **fields))["body"]
                    self.assertEqual(saved["revision"], before["revision"] + 1)
                    return saved["updatedAt"]

                # The page adds its own counts to an older manuscript. That isn't writing either.
                counted = [dict(ONE, origins=[[0, len(ONE["text"]), "legacy"]], frozen=0), dict(TWO, written=0, frozen=0)]
                for look in ({"icon": "ghost"}, {"icon": "ghost", "sceneBreak": "🐑"}, {}, {"icon": "cat", "chapters": counted}):
                    self.assertEqual(change(**look), written, look)
                stored = request("GET", "/api/backup")["body"]
                self.assertEqual([p["updatedAt"] for p in stored["projects"]], [written])
                self.assertEqual(stored["dayDrafts"], [])
                for more in ({"icon": "ghost", "title": "New"}, {"archived": True}, {"archived": True, "target": {"words": 9, "mode": "atLeast"}},
                             {"icon": "cat", "chapters": [ONE, dict(TWO, text="三")]}, {"icon": "cat", "chapters": [TWO, ONE]}):
                    updated = change(**more)
                    self.assertGreater(updated, written, more)
                    written = updated


@unittest.skipUnless(current_build(DESKTOP_TESTS, "Sources", "Tests"), "Run desktop/build.sh --test for import roots")
class ImportRootsTest(StoreTestCase):
    """The store keeps every imported document as it arrived."""
    command = [DESKTOP_TESTS, "--keep-originals"]
    other, today, yesterday = OwnershipTest.other, OwnershipTest.today, OwnershipTest.yesterday
    entry, book = OwnershipTest.entry, OwnershipTest.book
    address, typed = OwnershipTest.address, [[0, 4, "typed", yesterday]]

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name) / "swift"
        self.request = self.launch(self.home)

    def sql(self, query, *values):
        with closing(sqlite3.connect(self.home / "journal.sqlite3")) as db, db:
            return db.execute(query, values).fetchall()

    def roots(self):
        rows = self.sql("SELECT name,text,body,at FROM sync_root ORDER BY name")
        return {name: (text, json.loads(body), at) for name, text, body, at in rows}

    def tables(self):
        return [name for name, in self.sql("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]

    def restore(self, status=200, **data):
        result = self.request("POST", "/api/import", dict(dict(entries=[]), **data))
        self.assertEqual(result["status"], status, result)
        return result["body"]

    def documents(self):
        """A page and a book that both lose word credit when they are restored."""
        page = self.entry(self.yesterday, text="rain", origins=[[0, 4, "typed", self.yesterday]], tokens="0,4",
                          ids={"0": [TWO["id"], 0]}, live={TWO["id"]: [0]}, pageWords=1)
        self.assertEqual(self.request("PUT", "/api/entries/" + self.yesterday, page)["status"], 200)
        return dict(entries=[dict(page, date=self.today)], projects=[self.book(BOOK_ID, self.today)])

    def test_new_and_edited_journals_have_no_roots(self):
        self.request("PUT", ENTRY, dict(date=DAY, text="Rain", revision=0))
        self.assertNotIn("sync_root", self.tables())
        self.assertNotIn("sync_root", str(self.request("GET", "/api/backup")["body"]))

    def test_roots_are_stored_before_credit_is_settled(self):
        data = self.documents()
        started = int(time.time() * 1000)
        self.restore(**data)
        roots = self.roots()
        book = "book." + BOOK_ID
        self.assertEqual(set(roots), {"day." + self.today, "chapter." + ONE["id"], book})
        text, body, at = roots.pop(book)
        self.assertEqual((text, body), ("", dict(server.project_data(data["projects"][0]), chapters=[ONE["id"]], revision=1)))
        self.assertTrue(started <= at <= time.time() * 1000)
        rain = hashlib.sha256(b"rain").hexdigest()[:32]
        for name, (text, body, at) in roots.items():
            self.assertEqual((text, body["origins"], body["ids"]), (rain, self.typed, {"0": [TWO["id"], 0]}), name)
            self.assertTrue(started <= at <= time.time() * 1000)
        self.assertEqual(roots["day." + self.today][1]["live"], {TWO["id"]: [0]})
        chapter = data["projects"][0]["chapters"][0]
        self.assertEqual(roots["chapter." + ONE["id"]][1], server.project_data(data["projects"][0])["chapters"][0])
        self.assertEqual(roots["chapter." + ONE["id"]][1]["text"], chapter["text"])
        # The journal's own copies gave up the word that yesterday's page holds.
        page = self.request("GET", "/api/entries")["body"]["entries"][0]
        [book] = self.request("GET", "/api/projects")["body"]["projects"]
        self.assertEqual((page["origins"], book["chapters"][0]["origins"]), ([[0, 4, "pasted"]],) * 2)

    def test_text_is_kept_byte_for_byte(self):
        text = "Cafe\u0301 Café\r\n🦦\u2028a\0b/\ufeff\\\"\n"
        chapters = [dict(ONE, text=text), dict(TWO, text="")]
        book = dict(id=BOOK_ID, title="Book", kind="script", archived=False, chapters=chapters)
        self.restore(version=2, entries=[dict(date=DAY, text=text, revision=7)], projects=[dict(book, revision=3)])
        roots = self.roots()
        for name, value in [("day." + DAY, text), ("chapter." + ONE["id"], text), ("chapter." + TWO["id"], "")]:
            self.assertEqual(roots[name][:1], (hashlib.sha256(value.encode()).hexdigest()[:32],))
            self.assertEqual(roots[name][1]["text"], value)
        self.assertEqual(roots["day." + DAY][1]["revision"], 7)

    def test_the_first_import_wins_and_skipped_documents_have_no_root(self):
        local = self.request("PUT", ENTRY, dict(date=DAY, text="Local", revision=0))["body"]
        book = self.book(BOOK_ID, self.today)
        self.restore(entries=[dict(date=DAY, text="Skipped")], projects=[book])
        first = self.roots()
        self.assertEqual(set(first), {"chapter." + ONE["id"], "book." + BOOK_ID})
        # Import a changed copy, both in the skipped book and in a new one.
        chapter = dict(ONE, text="Changed")
        self.restore(entries=[dict(date="2024-03-01", text="New")],
                     projects=[dict(id=key, title="", kind="book", archived=False, chapters=[chapter, dict(TWO, id=extra)])
                               for key, extra in [(BOOK_ID, BOOK_ID), (self.other, self.other)]])
        roots = self.roots()
        self.assertEqual(set(roots), {"chapter." + ONE["id"], "chapter." + self.other, "day.2024-03-01",
                                      "book." + BOOK_ID, "book." + self.other})
        for name in first:
            self.assertEqual(roots[name], first[name])
        self.assertEqual(self.request("GET", "/api/entries")["body"]["entries"][-1], local)

    def test_a_book_keeps_its_fields_and_the_order_of_its_chapters(self):
        ids = [f"{n:08x}-0000-4000-8000-000000000000" for n in range(12, 0, -1)]
        split = {"from": ids[0], "date": DAY, "at": 1, "before": 0, "words": 1}
        chapters = [dict(id=key, title=f"Chapter {i}", text="x", split=split if i == 9 else None)
                    for i, key in enumerate(ids)]
        chapters = [{k: v for k, v in chapter.items() if v is not None} for chapter in chapters]
        title = "Cafe\u0301 \"Café\" \\ 🦦\u2028"
        book = dict(id=BOOK_ID, title=title, kind="script", archived=True, revision=3, updatedAt=5, chapters=chapters,
                    target=dict(words=90_000, mode="atLeast", deadline=self.today),
                    legacyFloors={TWO["id"]: dict(date=DAY, words=4)})
        empty = dict(id=self.other, title="", kind="story", archived=False, revision=1, updatedAt=6, chapters=[])
        self.restore(version=2, projects=[book, empty])
        roots = self.roots()
        for project, order in [(book, ids), (empty, [self.other])]:  # Every project has a chapter.
            text, body, _ = roots["book." + project["id"]]
            self.assertEqual((text, body), ("", dict(server.project_data(project), chapters=order)))

    def test_a_busy_journal_fails_the_import_and_keeps_the_chance_of_roots(self):
        data = self.documents()
        before = self.request("GET", "/api/backup")["body"]
        path = self.home / "journal.sqlite3"
        with closing(sqlite3.connect(path, isolation_level=None, check_same_thread=False)) as reader:
            reader.execute("BEGIN")
            reader.execute("SELECT count(*) FROM entries").fetchall()
            # The import gives up after 15 seconds. A second attempt without
            # roots would then succeed when the reader lets go. SQLite counts
            # its short sleeps and not the time, so on a slow Mac those 15
            # seconds can take 22. The second attempt would last as long.
            release = threading.Timer(27, reader.execute, ["COMMIT"])
            release.start()
            try:
                result = self.request("POST", "/api/import", data, patience=60)
                self.assertEqual(result["status"], 500, result)
            finally:
                release.cancel()
                release.join()
        self.assertEqual(self.request("GET", "/api/backup")["body"], before)
        result = self.restore(**data)
        self.assertEqual((result["imported"], result["projectsImported"]), (1, 1))
        self.assertEqual(set(self.roots()), {"day." + self.today, "chapter." + ONE["id"], "book." + BOOK_ID})

    def test_batches_store_roots_once_published(self):
        batch = dict(id=TWO["id"], total=2, index=0)
        self.restore(entries=[dict(date=DAY, text="First")], batch=batch)
        self.assertNotIn("sync_root", self.tables())
        self.restore(entries=[dict(date="2024-03-01", text="Second")], batch=dict(batch, index=1))
        self.assertEqual({name: body["text"] for name, (_, body, _) in self.roots().items()},
                         {"day." + DAY: "First", "day.2024-03-01": "Second"})

    def test_a_failing_root_write_leaves_the_import_intact(self):
        root = "CREATE TABLE sync_root (name TEXT PRIMARY KEY, text TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL)"
        block = "CREATE TRIGGER block BEFORE INSERT ON sync_root WHEN NEW.name GLOB '{}.*' BEGIN SELECT RAISE({}, 'no'); END"
        folder = self.home.parent
        for i, cause in enumerate((
            [root, block.format("chapter", "ABORT")], [root, block.format("chapter", "FAIL")],
            [root, block.format("book", "ABORT")],
            ["CREATE TABLE sync_root (other TEXT)"], ["CREATE VIEW sync_root AS SELECT 1 AS name"],
        )):
            with self.subTest(cause=cause[-1]):
                results = []
                for name, statements in [("plain", []), ("blocked", cause)]:
                    self.home = folder / f"{name}-{i}"
                    self.request = self.launch(self.home)
                    data = dict(self.documents(), earned={"robin": DAY})
                    for statement in statements:
                        self.sql(statement)
                    results.append((self.restore(**data), self.stable(self.request("GET", "/api/backup")["body"])))
                self.assertEqual(*results)
                self.assertEqual((results[1][0]["imported"], results[1][0]["projectsImported"]), (1, 1))
                # Keep every root of an import or none of them.
                if root in cause:
                    self.assertEqual(self.roots(), {})
                    self.sql("DROP TRIGGER block")
                    self.restore(entries=[dict(date=DAY, text="Later")])
                    self.assertEqual(set(self.roots()), {"day." + DAY})

    def stable(self, value):
        if isinstance(value, dict):
            return {k: self.stable(v) for k, v in value.items() if k != "updatedAt"}
        return [self.stable(v) for v in value] if isinstance(value, list) else value

    def test_an_import_survives_losing_its_transaction(self):
        # SQLite can end the transaction itself. Writing on after that would
        # publish part of a restore, so the import starts again without roots.
        self.restore(**self.documents())
        expected = self.stable(self.request("GET", "/api/backup")["body"])
        self.home = self.home.parent / "lost"
        self.request = self.launch(self.home)
        data = self.documents()
        self.sql("CREATE TABLE sync_root (name TEXT PRIMARY KEY, text TEXT, body TEXT, at INTEGER)")
        self.sql("CREATE TRIGGER block BEFORE INSERT ON sync_root BEGIN SELECT RAISE(ROLLBACK, 'full'); END")
        result = self.restore(**data)
        self.assertEqual((result["imported"], result["projectsImported"]), (1, 1))
        self.assertEqual(self.stable(self.request("GET", "/api/backup")["body"]), expected)
        self.assertEqual(self.roots(), {})

    def test_a_full_disk_loses_the_roots_before_the_import(self):
        text = "rain " * 200_000
        data = dict(entries=[dict(date=DAY, text=text), dict(date="2024-03-01", text="Short")])

        def limited(megabytes):
            def prepare():
                signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
                resource.setrlimit(resource.RLIMIT_FSIZE, (int(megabytes * 1e6),) * 2)
            self.home = self.home.parent / str(megabytes)
            self.request = self.launch(self.home, prepare=prepare)

        limited(1.6)  # Room for the page, but not for a second copy.
        self.assertEqual(self.restore(**data)["imported"], 2)
        self.assertEqual([e["text"] for e in self.request("GET", "/api/entries")["body"]["entries"]], ["Short", text])
        self.assertNotIn("sync_root", self.tables())
        limited(0.6)  # No room for the page: keep nothing.
        self.restore(500, **data)
        self.assertEqual(self.request("GET", "/api/entries")["body"], {"entries": []})
        limited(4)
        self.assertEqual(self.restore(**data)["imported"], 2)
        self.assertEqual(len(self.roots()), 2)

    def test_a_failed_import_keeps_no_roots(self):
        note = dict(date=self.today, revision=0, text="", floor=10**7, origins=[])
        self.assertEqual(self.request("PUT", "/api/entries/" + self.today, note)["status"], 200)
        credit = dict(date=self.today, words=1)
        chapter = dict(ONE, text="rain", origins=[[0, 4, "typed", self.today]], credit=credit, frozen=0)
        book = dict(id=BOOK_ID, title="Book", kind="book", archived=False, chapters=[chapter],
                    written=1, frozen=0, credit=credit)
        self.restore(400, entries=[dict(date=DAY, text="More")], projects=[book])
        self.assertNotIn("sync_root", self.tables())

    def test_a_journal_with_roots_still_opens_in_the_python_store(self):
        self.restore(**self.documents())
        roots = self.roots()
        python = Reference(server.Journal(self.home)).request
        self.assertEqual(python("GET", "/api/backup"), self.request("GET", "/api/backup"))
        page = python("GET", "/api/entries")["body"]["entries"][0]
        saved = python("PUT", "/api/entries/" + self.today, dict(page, title="Edited"))
        self.assertEqual(saved["status"], 200)
        result = python("POST", "/api/import", dict(entries=[dict(date=DAY, text="From Python")]))
        self.assertEqual((result["status"], result["body"]["imported"]), (200, 1))
        self.assertEqual(self.roots(), roots)
        again = self.launch(self.home)
        self.assertEqual(again("GET", "/api/backup"), python("GET", "/api/backup"))
        # A backup restores without the table.
        self.assertEqual(set(again("GET", "/api/backup")["body"]) & {"sync_root", "roots"}, set())

    @unittest.skipUnless(current_build(BINARY, "Sources"), "Run desktop/build.sh --test for store parity")
    def test_the_mac_app_keeps_roots_too(self):
        self.restore(**self.documents())
        backup, roots = self.request("GET", "/api/backup")["body"], self.roots()
        # It opens a journal that has them, and adds its own.
        self.command = [BINARY, "--serve-stdio"]
        mac = self.launch(self.home)
        self.assertEqual(mac("GET", "/api/backup")["body"], backup)
        self.assertEqual(mac("POST", "/api/import", dict(entries=[dict(date=DAY, text="From the Mac")]))["body"]["imported"], 1)
        self.assertEqual(self.roots().pop("day." + DAY)[1]["text"], "From the Mac")
        self.assertEqual({name: root for name, root in self.roots().items() if name != "day." + DAY}, roots)
        # An import is the same in both.
        self.home = self.home.parent / "mac"
        self.request = self.launch(self.home)
        self.restore(**self.documents())
        self.assertEqual({name: root[:1] for name, root in self.roots().items()}, {name: root[:1] for name, root in roots.items()})
        self.assertEqual(self.stable(self.request("GET", "/api/backup")["body"]), self.stable(backup))


@unittest.skipUnless(current_build(BINARY, "Sources"), "Run desktop/build.sh --test for store parity")
class NativeStoreTest(StoreTestCase):
    def test_only_the_http_transport_needs_a_launch_header(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            python = Reference(server.Journal(home)).request
            native = self.launch(home)
            for method, path, body in [("GET", "/api/entries", None), ("PUT", ENTRY, {"text": "test", "revision": 0})]:
                self.assertEqual(python(method, path, body, headers={"X-Wordhoard-Key": ""})["status"], 403)
                self.assertEqual(native(method, path, body)["status"], 200)
            self.assertEqual(native("GET", "/api/entries"), python("GET", "/api/entries"))
            self.assertEqual(native("GET", "/api/health"), python("GET", "/api/health"))

    def test_storage_links_cannot_redirect_private_writes(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        outside = Path(root.name) / "public"
        outside.mkdir()
        home = Path(root.name) / "linked"
        home.mkdir(mode=0o700)
        target = outside / "journal.sqlite3"
        target.touch()
        (home / "journal.sqlite3").symlink_to(target)
        with self.subTest("database"):
            with self.assertRaises(OSError):
                server.Journal(home)
            result = subprocess.run([BINARY, "--serve-stdio", home], input=b"", capture_output=True, timeout=5)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(target.read_bytes(), b"")

        for name in ["python", "swift"]:
            with self.subTest(name):
                home = Path(root.name) / name
                request = self.launch(home) if name == "swift" else Reference(server.Journal(home)).request
                first = request("PUT", ENTRY, {"text": "Before", "revision": 0})["body"]
                folder = home / "backups"
                folder.symlink_to(outside)
                saved = request("PUT", ENTRY, dict(first, text="After"))["body"]
                self.assertIn("backups folder", saved.pop("backupWarning"))
                batch = {"entries": [{"date": "2024-03-01", "text": "Imported"}]}
                self.assertEqual(request("POST", "/api/import", batch)["status"], 500)
                folder.unlink()
                folder.mkdir(mode=0o700)
                for ending in (".json", ".json.gz"):
                    link = folder / (date.today().isoformat() + ending)
                    link.symlink_to(target)
                    saved = request("PUT", ENTRY, dict(saved, text="Later" + ending))["body"]
                    self.assertIn("backups folder", saved.pop("backupWarning"))
                    self.assertTrue(link.is_symlink())
                    link.unlink()
                self.assertEqual(request("GET", "/api/entries")["body"]["entries"], [saved])
                self.assertEqual(list(outside.glob("*.json*")), [])
                database = home / "journal.sqlite3"
                database.rename(home / "moved.sqlite3")
                database.symlink_to(home / "moved.sqlite3")
                self.assertEqual(request("GET", "/api/entries")["status"], 500)

    def test_spaced_revisions(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        home = Path(root.name) / "swift"
        native = self.launch(home)
        # Give both stores the same history across calendar days and autosave bursts.
        def at(days, minutes):
            midnight = datetime.combine(date.today() - timedelta(days=days), clock())
            return int((midnight + timedelta(minutes=minutes)).timestamp() * 1000)

        times = [at(31, 720), at(30, 720), at(1, 720), at(1, 721)]
        start = at(0, 720) // 600000 * 600000
        times.extend(start + minute * 60000 for minute in range(30))
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "chapters": [ONE]}
        note = {"date": DAY, "text": "Before"}
        for store, request in [(server.Journal(home), native), (server.Journal(Path(root.name) / "python"), None)]:
            if request is None:
                request = Reference(store).request
            with closing(store.connect()) as db, db:
                for i, stamp in enumerate(times, start=1):
                    version = dict(revision=i, updatedAt=stamp)
                    entry = server.dumps(dict(note, **version))
                    project = server.dumps(dict(book, **version))
                    if i < len(times):
                        db.execute("INSERT INTO revisions VALUES (?,?,?)", (DAY, i, entry))
                        db.execute("INSERT INTO project_revisions VALUES (?,?,?)", (BOOK_ID, i, project))
                    else:
                        db.execute("INSERT INTO entries VALUES (?,?)", (DAY, entry))
                        db.execute("INSERT INTO projects VALUES (?,?)", (BOOK_ID, project))
            result = request("PUT", BOOK, dict(book, revision=len(times),
                                               activity=dict(note, revision=len(times), text="After")))
            self.assertEqual(result["status"], 200)
            for path, key in [(ENTRY, "entries"), (BOOK, "projects")]:
                history = path + "/revisions"
                rows = request("GET", history)["body"][key]
                # Five recent copies, earliest in each ten-minute window today,
                # last of each prior day written, however long ago that was.
                self.assertEqual([row["revision"] for row in rows], [34, 33, 32, 31, 30, 25, 15, 5, 4, 2, 1])
                versions = [{"revision": row["revision"], "updatedAt": row["updatedAt"]} for row in rows]
                self.assertEqual(request("GET", history + "/list")["body"], {"versions": versions})
                self.assertEqual(request("GET", history + "/15")["body"], {key: [rows[6]]})
                self.assertEqual(request("GET", history + "/14")["body"], {key: []})
                self.assertEqual(request("GET", history + "/oops")["status"], 404)
            # The opening document remains recoverable after a long absence,
            # even when the last time it was saved predates the daily window.
            original = dict(book, id=TWO["id"], updatedAt=at(45, 720))
            path = "/api/projects/" + original["id"]
            request("POST", "/api/import", {"entries": [], "projects": [original]})
            for rev in range(1, 10):
                self.assertEqual(request("PUT", path, dict(original, revision=rev, title=str(rev)))["status"], 200)
            self.assertEqual(request("GET", path + "/revisions/1")["body"], {"projects": [dict(original, revision=1)]})

    def test_a_nearly_full_disk_costs_the_daily_backup_not_the_save(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        image, disk = Path(root.name) / "small.sparseimage", Path(root.name).resolve() / "disk"
        disk.mkdir()
        run = lambda *command: subprocess.run(command, check=True, capture_output=True, stdin=subprocess.DEVNULL, timeout=60)
        run("hdiutil", "create", "-size", "120m", "-type", "SPARSE", "-fs", "HFS+", "-volname", "small", image)
        run("hdiutil", "attach", image, "-nobrowse", "-noautoopen", "-mountpoint", disk)
        self.addCleanup(run, "hdiutil", "detach", disk, "-force")
        free = lambda: shutil.disk_usage(disk).free
        megabyte = 1024 * 1024

        def leave(size):
            # Bytes that don't compress, in one file the test can resize.
            ballast = disk / "ballast"
            ballast.unlink(missing_ok=True)
            with ballast.open("wb") as file:
                extra = max(0, free() - size)
                for start in range(0, extra, megabyte):
                    file.write(os.urandom(min(megabyte, extra - start)))

        home, backups = disk / "journal", disk / "journal/backups"
        request = self.launch(home)
        entry = request("PUT", ENTRY, dict(date=DAY, revision=0, text="rain " * 300_000))["body"]
        backups.mkdir(mode=0o700)
        old = server.dumps(dict(version=2, entries=[dict(date=DAY, text="rain " * 300_000)]))
        for day in range(1, 11):
            (backups / f"2026-01-{day:02}.json").write_text(f'{{"snapshotSequence":{day},' + old[1:])
        today = backups / (date.today().isoformat() + ".json.gz")

        def save(text):
            nonlocal entry
            result = request("PUT", ENTRY, dict(entry, text=text))
            self.assertEqual(result["status"], 200, result["body"])
            entry = result["body"]
            return entry.pop("backupWarning", None)

        def kept():
            return sorted(int(p.stem[-2:]) for p in backups.glob("2026-01-*.json"))

        # Hopeless: say so, keep every earlier copy and save anyway.
        leave(8 * megabyte)
        self.assertIn("isn't enough space", save("Saved on a full disk."))
        self.assertEqual((kept(), today.exists()), (list(range(1, 11)), False))
        self.assertEqual([p.name for p in backups.iterdir() if not p.name.startswith("2026")], [])
        # A little short: the oldest copies make way for today's, which is 1.5 MB
        # and must leave 32 MB free.
        entry = request("PUT", ENTRY, dict(entry, text="rain " * 300_000))["body"]
        entry.pop("backupWarning", None)
        leave(63 * megabyte // 2)
        request = self.launch(home)
        self.assertIsNone(save("After."))
        self.assertTrue(server.valid_snapshot(today))
        self.assertEqual(opened(today)["entries"][0]["text"], "rain " * 300_000)
        self.assertIn(kept(), (list(range(2, 11)), list(range(3, 11))))
        self.assertEqual(request("GET", "/api/entries")["body"]["entries"][0]["text"], "After.")

    def test_new_journal_rotates_its_own_backups_without_reopening(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        for store in ("python", "swift"):
            with self.subTest(store=store):
                home = Path(root.name) / store
                request = self.launch(home) if store == "swift" else Reference(server.Journal(home)).request
                self.assertEqual(request("PUT", ENTRY, {"text": "First", "revision": 0})["status"], 200)
                backups = home / "backups"
                today = backups / (date.today().isoformat() + ".json.gz")
                for day in range(1, 17):
                    self.assertEqual(request("PUT", ENTRY, {"text": str(day), "revision": day})["status"], 200)
                    # Date each real snapshot in sequence so the next write starts a new day.
                    today.rename(backups / f"2001-01-{day:02d}.json.gz")
                self.assertEqual(sorted(p.name for p in backups.iterdir()),
                                 [f"2001-01-{day:02d}.json.gz" for day in range(3, 17)])

    def test_schema_change_blocks_writes_in_open_stores(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        home = Path(root.name) / "shared"
        journal = server.Journal(home)
        native = self.launch(home)
        self.assertEqual(native("GET", "/api/projects")["status"], 200)
        with closing(journal.connect()) as db:
            db.executescript("DROP TABLE projects; CREATE TABLE projects (body TEXT NOT NULL, id TEXT PRIMARY KEY)")
        book = {"id": BOOK_ID, "title": "First", "kind": "story", "archived": False, "chapters": [ONE], "revision": 0}
        for request in (Reference(journal).request, native):
            self.assertEqual(request("PUT", BOOK, book)["status"], 500)
            self.assertEqual(request("PUT", "/api/settings", {"goal": 300})["status"], 500)
        self.assertEqual(journal.projects(), {"projects": []})
        self.assertEqual(journal.settings(), {})

    def test_same_requests_and_shared_file(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        home = Path(root.name) / "swift"
        native = self.launch(home)
        journal = server.Journal(Path(root.name) / "python")
        python = Reference(journal).request
        started = int(time.time() * 1000)

        # Preserve explicit timestamps in imports, including zero and the upper bound.
        def comparable(value):
            if isinstance(value, list):
                return [comparable(v) for v in value]
            if isinstance(value, dict):
                result = {k: comparable(v) for k, v in value.items()}
                if started <= result.get("updatedAt", 0) <= int(time.time() * 1000):
                    result["updatedAt"] = "<generated>"
                return result
            return value

        def check(method, path, body=None, status=200, **options):
            expected = python(method, path, body, **options)
            self.assertEqual(expected["status"], status, (method, path))
            actual = native(method, path, body, **options)
            # Python equality alone would accept an integer in place of a boolean.
            self.assertEqual(json.dumps(comparable(actual), sort_keys=True),
                             json.dumps(comparable(expected), sort_keys=True), (method, path))
            return expected["body"]

        for request in [python, native]:
            self.assertEqual(request("GET", "/api/health?test")["body"]["app"], "wordhoard")
        check("HEAD", "/api/entries")
        for path in READS:
            check("GET", path)
        for path in [ENTRY, ENTRY + "/", "/api/projects/" + BOOK_ID.upper() + "/revisions", "/api/nope"]:
            check("GET", path, status=404)
        check("OPTIONS", "/api/entries", status=404)
        check("PUT", ENTRY + "/chapters", {}, 404)
        check("POST", "/api/settings", {}, 404)
        check("GET", "/api/entries/1500-02-29/chapters", status=400)
        check("GET", "/api/entries/0000-01-01/revisions", status=400)
        check("PUT", "/api/entries/2023-02-29", {"text": "", "revision": 0}, 400)

        for goal in [1, 100000, 900]:
            check("PUT", "/api/settings", {"goal": goal})
            check("GET", "/api/settings")
        for value in [True, 0, -1, 100001, 1.5, "15", None]:
            check("PUT", "/api/settings", {"goal": value}, 400)
        for invalid in ['{"goal":2.0}', '{"goal":2,}', '{"goal":2,"other":[1, ]}']:
            check("PUT", "/api/settings", status=400, rawBody=invalid)
        check("PUT", "/api/settings", rawBody='{"goal":false,"goal":900}')
        check("PUT", "/api/settings", rawBody=r'{"goal":900,"ignore":"\",} , ]"}'.ljust(4096))
        check("PUT", ENTRY, status=400, rawBody=r'{"text":"\udfff","revision":0}')
        check("PUT", ENTRY, status=400, rawBody="{")
        check("PUT", ENTRY, {}, 415, headers={"Content-Type": "text/plain"})
        check("PUT", ENTRY, {}, 400, headers={"Transfer-Encoding": "chunked"})
        check("PUT", ENTRY, {}, 400, headers={"Content-Length": "7"})
        for method, path, limit in [
            ("PUT", "/api/badges", 32 * 1024),
            ("PUT", "/api/settings", 4096), ("PUT", ENTRY, 6 * server.TEXT_LIMIT + 256 * 1024),
            ("PUT", BOOK, server.IMPORT_LIMIT), ("POST", "/api/import", server.IMPORT_LIMIT),
        ]:
            check(method, path, {}, 413, headers={"Content-Length": str(limit + 1)})

        note = {"date": DAY, "revision": 0, "updatedAt": 1, "text": "Čtvrtek\n📝\0", "title": "é", "unused": False,
                "projectWords": 5, "timeline": [[0, 5], [server.MAX_TIMESTAMP, 10**7]], "completedAt": None,
                "timeTo750Ms": server.MAX_DURATION, "breaks": 10**9, "breaksAtGoal": 0,
                "peakWords": 10**7, "startedAt": 0}
        check("PUT", ENTRY, {"text": "no revision"}, 400)
        for changes in [
            {"date": "2024-02-28"}, {"revision": False}, {"revision": -1}, {"revision": server.MAX_REVISION + 1},
            {"text": None}, {"updatedAt": server.MAX_TIMESTAMP + 1}, {"title": "ů" * 2049},
            {"activeMs": server.MAX_DURATION + 1}, {"goal": 0}, {"breaks": None},
        ]:
            check("PUT", ENTRY, dict(note, **changes), 400)
        for changes in [
            {"timeline": [[1, True]]}, {"timeline": [[0, 0]] * 5001}, {"timeline": [[1]]}, {"timeline": None},
            {"completedAt": -1}, {"projectWords": 10**7 + 1},
            {"journalBulk": 10**7 + 1}, {"journalBulk": -1}, {"journalBulk": None},
            {"projectDeficit": 10**7 + 1}, {"projectDeficit": -1}, {"projectDeficit": False},
            {"legacyCredit": -1}, {"legacyCredit": True}, {"legacyCredit": 10**7 + 1},
            {"nonWriting": -1}, {"nonWriting": True}, {"badgePeak": 10**7 + 1}, {"badgePeak": None},
            {"projectNonWriting": 10**7 + 1}, {"projectNonWriting": False},
            {"badgeTimeline": None}, {"badgeTimeline": [[1, 2, 3]]}, {"badgeTimeline": [[0, 0]] * 5001},
            {"badgeTimeline": [[-1, 0]]}, {"badgeTimeline": [[0, 10**7 + 1]]},
            {"entered": -1}, {"entered": True}, {"projectEntered": -1}, {"projectEntered": 10**7 + 1},
            {"projectGrowth": -10**7 - 1}, {"projectGrowth": 1.5}, {"projectGrowth": 10**7 + 1},
            {"breaksAtGoal": True}, {"breaksAtGoal": -1}, {"breaksAtGoal": 10**9 + 1},
        ]:
            check("POST", "/api/import", dict(entries=[dict(note, **changes)]), 400)

        # A stale revision exercises the inclusive byte limits without storing huge histories.
        large = dict(note, revision=server.MAX_REVISION, text="ů" * (server.TEXT_LIMIT // 2),
                     title="ů" * 2048, timeline=[[1, 5]] * 5000)
        check("PUT", ENTRY, large, 409)
        check("PUT", ENTRY, dict(large, text=large["text"] + "!"), 400)
        book = {"id": BOOK_ID, "title": "Příběh", "kind": "book", "archived": False, "revision": 0, "updatedAt": 1,
                "chapters": [dict(ONE, credit={"date": DAY, "words": 1, "pasted": 2}), TWO],
                "written": 6, "credit": {"date": DAY, "words": 5, "removed": 2, "cut": 3, "pasted": 2}}
        chapters = [dict(ONE, id=f"00000000-0000-4000-8000-{i:012d}") for i in range(10001)]
        check("PUT", BOOK, dict(book, revision=1, chapters=chapters[:-1]), 409)
        check("PUT", BOOK, dict(book, chapters=chapters), 400)
        large = dict(ONE, text="x" * (server.PROJECT_LIMIT - len(TWO["text"].encode())))
        check("PUT", BOOK, dict(book, revision=1, chapters=[large, TWO]), 409)
        check("PUT", BOOK, dict(book, chapters=[large, dict(TWO, text="二!")]), 400)
        del large, chapters
        for changes in [
            {"id": BOOK_ID.upper()}, {"id": ONE["id"]}, {"archived": 1}, {"kind": "novel"}, {"title": None},
            {"chapters": [ONE, ONE]}, {"chapters": [dict(ONE, text=False)]}, {"chapters": [dict(ONE, id="x")]},
            {"activity": None}, {"activity": {"text": "", "date": DAY}}, {"editedChapter": ONE["id"]},
            {"activity": note, "editedChapter": BOOK_ID},
            {"editedChapters": [ONE["id"]]}, {"activity": note, "editedChapters": ONE["id"]},
            {"activity": note, "editedChapters": []}, {"activity": note, "editedChapters": [ONE["id"], BOOK_ID]},
            {"activity": note, "editedChapters": [ONE["id"], ONE["id"]]},
            {"activity": note, "editedChapter": ONE["id"], "editedChapters": [TWO["id"]]},
        ]:
            check("PUT", BOOK, dict(book, **changes), 400)
        for changes in [
            {"credit": None}, {"credit": {"date": DAY, "words": True}},
            {"credit": {"date": DAY, "words": 0, "marks": "013"}},
            {"credit": {"date": DAY, "words": 0, "marks": 1}},
            {"credit": {"date": DAY, "words": 0, "clipboard": "abcdef:012"}},
            {"credit": {"date": DAY, "words": 0, "clipboard": "0123456789abcdef:012z"}},
            {"credit": {"date": DAY, "words": 1, "removed": -1}},
            {"credit": {"date": DAY, "words": 1, "entered": -1}},
            {"credit": {"date": DAY, "words": 1, "nonWriting": True}},
            {"credit": {"date": DAY, "words": 1, "pastNonWriting": 10**7 + 1}},
            {"credit": {"date": DAY, "words": 1, "growth": -10**7 - 1}},
            {"credit": {"date": DAY, "words": 1, "cut": 10**7 + 1}},
            {"chapters": [dict(ONE, credit={"date": DAY, "words": False})]},
            {"chapters": [dict(ONE, credit={"date": DAY, "words": 0, "pasted": -1})]},
        ]:
            check("POST", "/api/import", dict(entries=[], projects=[dict(book, **changes)]), 400)

        target = {"words": 10**7, "mode": "atMost", "deadline": DAY}
        for invalid in [
            None, [], {}, {"words": 1}, {"mode": "atMost"}, dict(target, mode="exact"),
            dict(target, deadline=None), dict(target, deadline="2025-02-29"), dict(target, deadline="0000-01-01"),
            *(dict(target, words=n) for n in [0, -1, 10**7 + 1, 1.5, True, "20", None]),
        ]:
            check("PUT", BOOK, dict(book, target=invalid), 400)
            check("POST", "/api/import", {"entries": [], "projects": [dict(book, target=invalid)]}, 400)

        cast = [["Carver", "Old Man Carver"], ["Kid", ""], ["Ox", "Ox"], ["é" * 120, "🌲" * 60]]
        for invalid in [None, {}, "Kid", [["Kid"]], [["", "Kid"]], [["Kid", None]], [["Kid", "", ""]],
                        [["k" * 121, ""]], [["Kid", "🌲" * 61]], [["Kid", ""]] * 201]:
            check("PUT", BOOK, dict(book, cast=invalid), 400)
            check("POST", "/api/import", {"entries": [], "projects": [dict(book, cast=invalid)]}, 400)

        first = check("PUT", BOOK, dict(book, activity=note, editedChapter=ONE["id"], target=target, cast=cast))
        self.assertEqual(first["target"], target)
        self.assertEqual(first["cast"], cast)
        self.assertNotIn("written", check("GET", ENTRY + "/chapters")["chapters"][0])
        entry = first.pop("activity")
        self.assertEqual(first["chapters"][0]["written"], 1)
        self.assertNotIn("written", check("GET", "/api/day-drafts")["dayDrafts"][0])
        self.assertEqual(entry["breaksAtGoal"], 0)
        self.assertEqual(first["credit"], book["credit"])
        self.assertEqual(first["chapters"], book["chapters"])
        # Only a successful change to a nonempty journal should create today's copy.
        for folder in [journal.home / "backups", home / "backups"]:
            folder.mkdir(mode=0o700)
            for i in range(1, 17):
                (folder / f"2001-01-{i:02d}.json").write_text('{"entries":[{"date":"2000-01-01","text":"First"}],"projects":[]}')
            (folder / "other.json").write_text("{}")
        check("PUT", BOOK, dict(first, activity=note), 409)
        check("PUT", BOOK, dict(book, activity=entry), 409)
        check("PUT", BOOK, book, 409)
        check("PUT", ENTRY, note, 409)
        check("PUT", "/api/settings", {"goal": 300})
        self.assertEqual(len(list((home / "backups").iterdir())), 17)
        entry = check("PUT", ENTRY, dict(entry, goal=300))
        copies = sorted(p.name for p in (home / "backups").iterdir())
        self.assertEqual(copies, sorted(p.name for p in (journal.home / "backups").iterdir()))
        self.assertEqual(len(copies), 15)  # 14 dated backups plus other.json.
        check("GET", ENTRY + "/revisions")
        entry = check("PUT", ENTRY, dict(entry, title="e\u0301"))
        check("GET", ENTRY + "/revisions")
        second = check("PUT", BOOK, dict(first, chapters=[dict(ONE, text="New"), TWO],
                                         activity=entry, editedChapter=ONE["id"]))
        time.sleep(0.002)  # Give both stores a distinct millisecond for ordering the second draft.
        saved = check("PUT", BOOK, dict(second, editedChapter=TWO["id"]))
        entry = saved.pop("activity")
        for path in READS:
            check("GET", path)

        # A split saves two dated copies with an empty daily activity record.
        split = {"from": ONE["id"], "date": "2024-03-02", "at": 42, "before": 1, "words": 1, "midWord": True}
        right = dict(TWO, id="3659a476-60ae-45c5-8ac1-da3a80c718e8", text="ew", split=split)
        left = dict(ONE, text="N", startedHere=False, written=1, firstPaste={"date": DAY, "words": 0})
        changed = dict(saved, chapters=[left, right, TWO], editedChapters=[left["id"], right["id"]],
                       activity={"date": split["date"], "revision": 0, "text": ""})
        for bad in [dict(left, startedHere=1), dict(left, firstPaste={"date": DAY, "words": -1})]:
            check("POST", "/api/import", dict(entries=[], projects=[dict(changed, chapters=[bad, right, TWO])]), 400)
        for bad in [None, dict(split, date="2024-02-30"), dict(split, at=False), dict(split, before=-1),
                    dict(split, words=-1), dict(split, midWord=1)]:
            check("PUT", BOOK, dict(changed, chapters=[left, dict(right, split=bad), TWO]), 400)
        saved = check("PUT", BOOK, changed)
        placeholder = saved.pop("activity")
        self.assertEqual(saved["chapters"], changed["chapters"])
        check("PUT", BOOK, changed, 409)
        copies = check("GET", "/api/entries/2024-03-02/chapters")["chapters"]
        self.assertTrue(all("split" not in c and "splitIds" not in c for c in copies))
        self.assertCountEqual([(c["chapterId"], c["text"]) for c in copies],
                              [(left["id"], left["text"]), (right["id"], right["text"])])
        self.assertEqual(check("GET", "/api/entries")["entries"], [placeholder, entry])

        # Legacy draft links still survive backup and import in both directions.
        legacy = [dict(c, date=split["date"], projectId=ONE["id"], updatedAt=1) for c in copies]
        legacy[0]["splitIds"] = [right["id"]]
        legacy[1]["split"] = split
        check("POST", "/api/import", {"entries": [], "dayDrafts": legacy})
        self.assertEqual([d for d in check("GET", "/api/backup")["dayDrafts"] if d["projectId"] == ONE["id"]],
                         legacy)

        incoming = {"date": "2024-03-01", "text": "Nový", "updatedAt": 0, "revision": 17}
        story = dict(book, id=ONE["id"], kind="story", revision=77, updatedAt=123, chapters=[right, left],
                     target={"mode": "atLeast", "words": 1})
        draft = {"date": DAY, "projectId": TWO["id"], "chapterId": ONE["id"], "title": "Detached",
                 "projectTitle": "Old", "text": "稿", "updatedAt": server.MAX_TIMESTAMP}
        for data in [
            {}, {"entries": None}, {"entries": [incoming, dict(incoming, date="2024-02-30")]},
            {"entries": [incoming], "projects": False}, {"entries": [incoming], "dayDrafts": {}},
            {"entries": [incoming], "projects": [story, dict(story, chapters=None)]},
            {"entries": [incoming], "projects": [dict(story, chapters=[right])]},
        ]:
            check("POST", "/api/import", data, 400)
        for change in [{"date": "bad"}, {"title": False}, {"projectTitle": "z" * 4097}, {"chapterId": "bad"},
                       {"text": None}, {"updatedAt": True}, {"chapterWords": -1}, {"projectWords": 10**7 + 1},
                       {"chapterWords": True}, {"projectWords": None}]:
            check("POST", "/api/import", {"entries": [incoming], "projects": [story],
                                         "dayDrafts": [draft, dict(draft, **change)]}, 400)
        check("POST", "/api/import", {"entries": []})
        batch = {"entries": [note, incoming, dict(incoming, text="duplicate")],
                 "projects": [story, book, story], "dayDrafts": [draft, dict(draft, text="duplicate")]}
        for _ in range(2):
            check("POST", "/api/import", batch)
        self.assertEqual(check("GET", "/api/projects")["projects"][1]["target"], story["target"])
        saved = check("PUT", BOOK, dict(book, revision=saved["revision"]))
        self.assertNotIn("target", saved)
        self.assertNotIn("cast", saved)
        self.assertEqual(check("GET", BOOK + "/revisions")["projects"][0]["cast"], cast)
        self.assertEqual(check("GET", BOOK + "/revisions")["projects"][0]["target"], target)
        oversized = dict(draft, text="x" * (server.PROJECT_LIMIT + 1))
        check("POST", "/api/import", {"entries": [], "dayDrafts": [oversized]}, 400)
        del oversized
        # Keep enough versions to exercise both history limits.
        for i in range(23):
            entry = check("PUT", ENTRY, {"revision": entry["revision"], "text": str(i)})
            saved = check("PUT", BOOK, dict(book, revision=saved["revision"], archived=True, title=str(i)))
        for path in READS:
            check("GET", path)

        backup = Path("backups") / (date.today().isoformat() + ".json.gz")
        self.assertEqual(comparable(opened(home / backup)),
                         comparable(opened(journal.home / backup)))
        self.assertEqual((home / backup).stat().st_mode & 0o777, 0o600)
        self.assertEqual(home.stat().st_mode & 0o777, 0o700)
        self.assertEqual((home / "journal.sqlite3").stat().st_mode & 0o777, 0o600)

        shared = server.Journal(home)
        # A failure on the last write must roll back both updates and their revisions.
        for store in (journal, shared):
            with closing(store.connect()) as db, db:
                db.execute("""
                    CREATE TRIGGER block_draft BEFORE INSERT ON day_drafts BEGIN
                        SELECT RAISE(ABORT, 'writing chapter copy failed');
                    END
                """)
        check("PUT", BOOK, dict(saved, activity=dict(entry, text="lost"), editedChapter=ONE["id"]), 500)
        for path in READS:
            check("GET", path)

        # Read both databases in the other implementation. Timestamps must now match exactly.
        read_swift = Reference(shared).request
        read_python = self.launch(journal.home)
        with closing(journal.connect()) as db, db:
            old = {"date": "2001-01-01", "revision": 1, "text": "Legacy", "updatedAt": 42}
            db.execute("INSERT INTO entries VALUES (?, ?)", (old["date"], server.dumps(old)))
        for path in READS:
            self.assertEqual(read_swift("GET", path), native("GET", path))
            self.assertEqual(read_python("GET", path), python("GET", path))

        # Race two writers on one file. The losing writer must see the winner's entire document.
        day = "2025-01-01"
        with ThreadPoolExecutor(max_workers=1) as pool:
            writer = pool.submit(shared.save, day, {"revision": 0, "text": "browser"})
            app = native("PUT", "/api/entries/" + day, {"revision": 0, "text": "app"})
            success, conflict = sorted([writer.result(), (app["status"], app["body"])], key=lambda pair: pair[0])
        self.assertEqual((success[0], conflict[0]), (200, 409))
        self.assertEqual(conflict[1], {"entry": success[1]})
        self.assertEqual(shared.read(), native("GET", "/api/entries")["body"])


@unittest.skipUnless(current_build(DESKTOP_TESTS, "Sources", "Tests"), "Run desktop/build.sh --test for sync tables")
class SyncTablesTest(StoreTestCase):
    """A journal that has synced opens in every version, and the tables go unnoticed."""
    command = [DESKTOP_TESTS, "--serve-stdio"]

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name).resolve()
        self.home, self.cloud = self.folder / "mac", self.folder / "cloud"
        self.cloud.mkdir()
        (self.cloud / "cloud.json").write_text(json.dumps(dict(format=1, seq=0, account="a1", zone=None, records={})))
        now = datetime.combine(date.fromisoformat(DAY), clock(12), timezone.utc)
        (self.folder / "clock.json").write_text(json.dumps(dict(now=now.timestamp() * 1000, zone="UTC")))

    def device(self):
        process = subprocess.Popen([*self.command, self.home, "--clock", self.folder / "clock.json", "--fake-cloud", self.cloud],
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)

        def ask(**request):
            process.stdin.write(server.dumps(request) + "\n")
            process.stdin.flush()
            reply = json.loads(process.stdout.readline())
            self.assertEqual(reply["status"], 200, reply)
            return reply["body"]

        def end():
            process.stdin.close()
            self.assertEqual(process.wait(timeout=10), 0)
            process.stdout.close()
        return ask, end

    def rows(self):
        with closing(sqlite3.connect(self.home / "journal.sqlite3")) as db:
            names = [name for name, in db.execute("SELECT name FROM sqlite_master WHERE name LIKE 'sync_%' AND type='table' ORDER BY name")]
            return {name: db.execute(f"SELECT * FROM {name} ORDER BY 1,2").fetchall() for name in names}

    def test_other_versions_read_write_and_restore_it(self):
        ask, end = self.device()
        entry = dict(date=DAY, text="Rain on Tuesday", revision=0, goal=750)
        ask(method="PUT", path=ENTRY, body=entry)
        ask(method="PUT", path=BOOK, body=dict(id=BOOK_ID, title="Book", kind="book", archived=False, revision=0, chapters=[ONE, TWO]))
        ask(sync="turnOn", writer=TWO["id"])
        self.assertEqual(ask(sync="run")["state"], "idle")
        self.assertEqual(ask(method="GET", path="/api/sync/status")["waiting"], 0)
        end()
        before = self.rows()
        self.assertTrue({"sync_base", "sync_copy", "sync_file", "sync_gone", "sync_inbox", "sync_note", "sync_pair", "sync_part",
                         "sync_past", "sync_sent", "sync_state", "sync_was"} <= set(before))
        self.assertTrue(before["sync_base"])
        stores = [Reference(server.Journal(self.home)).request]
        if current_build(BINARY, "Sources"):
            old, self.command = self.command, StoreTestCase.command
            stores.append(self.launch(self.home))
            self.command = old
        for number, request in enumerate(stores):
            [page] = request("GET", "/api/entries")["body"]["entries"]
            [book] = request("GET", "/api/projects")["body"]["projects"]
            # Neither has the addresses, and neither says a word about the tables.
            for path in ("/api/sync/status", "/api/sync/work", "/api/sync/copies"):
                self.assertEqual(request("GET", path)["status"], 404)
            for method, path in (("PUT", "/api/sync/apply"), ("PUT", "/api/sync/notes/" + BOOK_ID)):
                self.assertEqual(request(method, path, {})["status"], 404)
            text = page["text"] + "."
            self.assertEqual(request("PUT", ENTRY, dict(page, text=text))["status"], 200)
            self.assertEqual(request("PUT", BOOK, dict(book, title=f"Book {number}"))["status"], 200)
            backup = request("GET", "/api/backup")["body"]
            self.assertNotIn("sync", server.dumps(backup))
            self.assertEqual(self.rows(), before)
            # The backup goes into a new journal that knows nothing of sync.
            fresh = Reference(server.Journal(self.folder / f"restored-{number}")).request
            self.assertEqual(fresh("POST", "/api/import", backup)["status"], 200)
            self.assertEqual(fresh("GET", "/api/entries")["body"]["entries"][0]["text"], text)
        # What they changed is found and sent, without a trigger or a flag.
        ask, end = self.device()
        self.assertEqual(ask(sync="run")["state"], "idle")
        end()
        [day] = [record for name, record in json.loads((self.cloud / "cloud.json").read_text())["records"].items() if name == "day." + DAY]
        self.assertEqual(json.loads(day["envelope"])["body"]["text"], "Rain on Tuesday" + "." * len(stores))
