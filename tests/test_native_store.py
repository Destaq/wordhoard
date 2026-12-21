"""Build with desktop/build.sh --test before running this compatibility test."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from datetime import date, datetime, time as clock, timedelta
from email.message import Message
from io import BytesIO
import json
import os
from pathlib import Path
import select
import sqlite3
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import server


DESKTOP = Path(__file__).resolve().parents[1] / "desktop"
BINARY = DESKTOP / "build/Wordhoard.app/Contents/MacOS/Wordhoard"
DESKTOP_TESTS = DESKTOP / "build/tests"
requires_swap = unittest.skipUnless(sys.platform == "darwin", "Requires macOS renamex_np")
DAY = "2024-02-29"
ENTRY = "/api/entries/" + DAY
BOOK_ID = "64f81d73-dff9-4442-8ab3-60913d25cb5d"
BOOK = "/api/projects/" + BOOK_ID
ONE = {"id": "a35466c2-8db4-48ef-bcdb-c825017b8648", "title": "Úvod", "text": "Řeka 🦦", "written": 1}
TWO = {"id": "4a7b315f-70de-4b87-912d-46ea36520370", "title": "", "text": "二"}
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
        support = self.user / "Library/Application Support"
        self.old = support / server.LEGACY_FOLDER
        self.home = support / "Wordhoard"
        self.db = "journal.sqlite3"

    def command(self):
        # A running application can keep a real SQLite transaction open in the parent process.
        return [sys.executable, "-B", "-c", """
import errno, os, server
from pathlib import Path
server.PUBLIC = Path.home() / "public"
if os.environ.get("RACE_LEGACY"):
    symlink = os.symlink
    def race(target, path):
        path.mkdir(mode=0o700)
        symlink(target, path)
    os.symlink = race
if os.environ.get("PAUSE_SWAP"):
    swap = server.swap_folders
    def paused_swap(old, home):
        print("pending", flush=True)
        if input() != "swap":
            raise OSError(errno.ENOTSUP, "Swap unsupported")
        swap(old, home)
        print("swapped", flush=True)
        input()
    server.swap_folders = paused_swap
journal = server.open_journal()
print(server.dumps([str(journal.home), journal.settings(),
                    journal.settings(include_notice=True), journal.settings(include_notice=True)]))
"""]

    def run_command(self, command):
        return subprocess.run(command, cwd=DESKTOP.parent, env=self.env, capture_output=True, text=True, timeout=20)

    def opened(self, result):
        self.assertEqual(result.returncode, 0, result.stderr)
        home, plain, first, second = json.loads(result.stdout)
        self.assertNotIn("moved", plain)
        moved = "moved" in first
        if moved:
            self.assertIs(first.pop("moved"), True)
        self.assertEqual(first, plain)
        self.assertEqual(second, plain)
        # Foundation can return /var for the same temporary directory Python sees as /private/var.
        return Path(home).resolve(strict=True), moved

    def launch(self, *, fails=False, moved=False):
        result = self.run_command(self.command())
        self.log = result.stderr
        if fails:
            self.assertEqual(result.returncode, 1, self.log)
            self.assertEqual(result.stdout, "")
            return
        home, notice = self.opened(result)
        self.assertEqual(notice, moved)
        return home

    def test_fresh_install(self):
        self.assertEqual(self.launch(), self.home)
        self.assertTrue((self.home / self.db).is_file())
        self.assertTrue(self.old.is_symlink())
        self.assertEqual(os.readlink(self.old), self.home.name)
        self.assertTrue((self.old / self.db).samefile(self.home / self.db))
        self.assertEqual(server.Journal(self.old).save(DAY, {"text": "Old", "revision": 0})[0], 200)
        self.assertEqual(server.Journal(self.home).save(DAY, {"text": "New", "revision": 0})[0], 409)

    def test_legacy_directory_appears_during_fresh_install(self):
        self.env["RACE_LEGACY"] = "1"
        self.launch(fails=True)
        for folder in (self.old, self.home):
            self.assertIn(str(folder), self.log)
            self.assertFalse(folder.is_symlink())
            self.assertEqual(list(folder.iterdir()), [])

    def test_interrupted_fresh_install_reserves_legacy_name(self):
        self.home.mkdir(mode=0o700, parents=True)
        self.assertEqual(self.launch(), self.home)
        self.assertTrue(self.old.is_symlink())
        self.assertTrue(self.old.samefile(self.home))

    def test_restored_journal_reserves_legacy_name(self):
        restored = server.Journal(self.home)
        restored.save(DAY, {"text": "Restored", "revision": 0})
        self.assertEqual(self.launch(), self.home)
        self.assertEqual(os.readlink(self.old), self.home.name)
        status, conflict = server.Journal(self.old).save(DAY, {"text": "Stale", "revision": 0})
        self.assertEqual(status, 409)
        self.assertEqual(conflict["entry"]["text"], "Restored")

    def test_legacy_directory_appears_during_restore(self):
        restored = server.Journal(self.home)
        before = restored.path.stat()
        self.env["RACE_LEGACY"] = "1"
        self.launch(fails=True)
        self.assertIn("two journal folders", self.log)
        self.assertEqual(list(self.old.iterdir()), [])
        self.assertTrue(os.path.samestat(before, restored.path.stat()))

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

    def check_unrelated_sqlite(self, folder, schema):
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        path = folder / self.db
        with closing(sqlite3.connect(path)) as db:
            db.executescript(schema)
        path.chmod(0o640)
        original = path.read_bytes()
        self.launch(fails=True)
        self.assertEqual(path.stat().st_mode & 0o777, 0o640)
        self.assertEqual(path.read_bytes(), original)
        other = self.home if folder == self.old else self.old
        self.assertFalse(os.path.lexists(other))

    def test_unrelated_sqlite_is_untouched(self):
        self.check_unrelated_sqlite(self.home, "CREATE TABLE notes (text TEXT)")

    def test_unrelated_entries_table_is_not_migrated(self):
        self.check_unrelated_sqlite(self.old, "CREATE TABLE entries (text TEXT)")

    def test_incompatible_managed_table_is_not_migrated(self):
        for table in (
            "projects (body TEXT NOT NULL, id TEXT PRIMARY KEY)",
            "projects (id TEXT PRIMARY KEY, body TEXT GENERATED ALWAYS AS (id))",
            "settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)",
            "revisions (day TEXT, revision INTEGER, body TEXT, PRIMARY KEY (revision,day))",
            "project_revisions (id TEXT, revision INTEGER, body TEXT)",
            "day_drafts (day TEXT, projectId TEXT, chapterId TEXT, PRIMARY KEY (day,projectId,chapterId))",
        ):
            with self.subTest(table=table):
                self.check_unrelated_sqlite(self.old, f"""
                    CREATE TABLE entries (day TEXT PRIMARY KEY, body TEXT NOT NULL);
                    CREATE TABLE {table};
                """)
                (self.old / self.db).unlink()

    def test_invalid_legacy_bodies_are_untouched(self):
        for body in ("Plain text", '{"date":"2024-01-01","text":"Wrong day"}',
                     '{"date":"2024-02-29","text":9}', '{"date":"2024-02-29","text":"Bad JSON",}'):
            with self.subTest(body=body):
                self.check_unrelated_sqlite(self.home, f"""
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

    def test_concurrent_fresh_override(self):
        shared = self.user / "shared"
        self.env["WORDS_HOME"] = str(shared)
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(self.run_command, [self.command()] * 4))
        for result in results:
            self.assertEqual(self.opened(result), (shared, False))
        self.assertEqual(list(shared.iterdir()), [shared / self.db])
        self.assertEqual((shared / self.db).stat().st_mode & 0o777, 0o600)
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

    @requires_swap
    def test_previous_folder_without_database(self):
        self.old.mkdir(mode=0o700, parents=True)
        (self.old / ".extra").write_bytes(b"other data")
        self.assertEqual(self.launch(moved=True), self.home)
        self.assertTrue(self.old.is_symlink())
        self.assertEqual((self.home / ".extra").read_bytes(), b"other data")

    @requires_swap
    def test_move_whole_folder_and_launch_again(self):
        old = server.Journal(self.old)
        old.save(DAY, {"text": "First", "revision": 0})
        old.save(DAY, {"text": "Second", "revision": 1})
        with closing(old.connect()) as writer:
            writer.execute("PRAGMA journal_mode=WAL")
        (self.old / ".extra").write_bytes(b"other data")
        backup = next((self.old / "backups").glob("*.json"))
        paths = [self.old, old.path, self.old / ".extra", backup]
        before = [path.stat() for path in paths]
        self.assertEqual(self.launch(moved=True), self.home)
        self.assertTrue(self.old.is_symlink())
        self.assertTrue(self.old.samefile(self.home))
        self.assertEqual(os.readlink(self.old), self.home.name)
        for path, original in zip(paths, before):
            self.assertTrue(os.path.samestat(path.stat(), original), path)
        self.assertEqual(old.save(DAY, {"text": "Through the link", "revision": 2})[0], 200)
        self.assertEqual(self.launch(), self.home)
        self.assertEqual(server.Journal(self.home).read()["entries"][0]["text"], "Through the link")

    def wait_for_swap(self, process, step):
        ready, _, _ = select.select([process.stdout], [], [], 20)
        self.assertTrue(ready, f"Timed out waiting for {step}")
        self.assertEqual(process.stdout.readline().strip(), step)

    @contextmanager
    def pending_swap(self):
        # Pause only in the test drivers, immediately around the real swap.
        with subprocess.Popen(self.command(), cwd=DESKTOP.parent, env=dict(self.env, PAUSE_SWAP="1"),
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              text=True) as process:
            try:
                self.wait_for_swap(process, "pending")
                self.assertEqual(os.readlink(self.home), self.home.name)
                self.assertFalse(self.old.is_symlink())
                self.assertTrue(self.old.is_dir())
                yield process
            finally:
                if process.poll() is None:
                    process.kill()

    def swap(self, process):
        process.stdin.write("swap\n")
        process.stdin.flush()
        self.wait_for_swap(process, "swapped")
        self.assertEqual(os.readlink(self.old), self.home.name)
        self.assertTrue(self.old.samefile(self.home))
        self.assertFalse(self.home.is_symlink())

    def finish(self, process, *, fail=False):
        out, err = process.communicate("fail\n" if fail else "finish\n", timeout=20)
        result = subprocess.CompletedProcess(process.args, process.returncode, out, err)
        self.assertEqual(self.opened(result), (self.old, False) if fail else (self.home, True))
        if fail:
            self.assertIn("Using the previous folder", err)

    @requires_swap
    def test_crash_before_swap(self):
        old = server.Journal(self.old)
        old.set_goal({"goal": 400})
        with self.pending_swap() as process:
            process.kill()
        self.assertEqual(os.readlink(self.home), self.home.name)
        self.assertEqual(self.launch(moved=True), self.home)
        self.assertTrue(self.old.samefile(self.home))
        self.assertEqual(old.settings(), {"goal": 400})
        self.assertEqual(self.launch(), self.home)

    def test_swap_failure_keeps_only_previous_directory(self):
        old = server.Journal(self.old)
        before = old.path.stat()
        with self.pending_swap() as process:
            self.finish(process, fail=True)
        self.assertEqual(list(self.old.parent.iterdir()), [self.old])
        self.assertFalse(self.old.is_symlink())
        self.assertEqual(list(self.old.iterdir()), [old.path])
        self.assertTrue(os.path.samestat(before, old.path.stat()))
        old.set_goal({"goal": 400})
        if sys.platform != "darwin":
            self.assertEqual(self.launch(), self.old)
            self.assertIn("Using the previous folder", self.log)
            self.assertEqual(list(self.old.parent.iterdir()), [self.old])
            return
        self.assertEqual(self.launch(moved=True), self.home)
        self.assertEqual(server.Journal(self.home).settings(), {"goal": 400})

    @requires_swap
    def test_older_store_launches_on_each_side_of_swap(self):
        # Pin main's pre-migration server so this still tests an older copy after merge.
        source = subprocess.run(["git", "show", "61f5bec904d67b1f236721fb934c24ff882dd19e:server.py"],
                                cwd=DESKTOP.parent, capture_output=True)
        if source.returncode:
            self.skipTest("Requires the pre-migration server from git history")
        (self.user / "legacy.py").write_bytes(source.stdout)

        def save(revision, text):
            command = [sys.executable, "-B", "-c", """
import legacy, sys
assert str(legacy.DEFAULT_HOME) == sys.argv[1]
journal = legacy.Journal(legacy.DEFAULT_HOME)
print(legacy.dumps(journal.save(sys.argv[2], {"revision": int(sys.argv[3]), "text": sys.argv[4]})))
""", self.old, DAY, str(revision), text]
            result = subprocess.run(command, cwd=self.user, env=self.env, capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr)
            status, entry = json.loads(result.stdout)
            self.assertEqual((status, entry["revision"]), (200, revision + 1))

        old = server.Journal(self.old)
        before = old.path.stat()
        with self.pending_swap() as process:
            save(0, "While pending")
            self.swap(process)
            save(1, "After swap")
            self.finish(process)
        self.assertTrue(os.path.samestat(before, (self.home / self.db).stat()))
        new = server.Journal(self.home)
        self.assertEqual(new.read()["entries"][0]["text"], "After swap")
        self.assertEqual(new.read(DAY)["entries"][0]["text"], "While pending")

    @requires_swap
    def test_open_rollback_transaction_survives_move(self):
        self.check_open_transaction("DELETE", "-journal")

    @requires_swap
    def test_open_wal_transaction_survives_move(self):
        self.check_open_transaction("WAL", "-wal")

    def check_open_transaction(self, mode, suffix):
        old = server.Journal(self.old)
        with closing(old.connect()) as writer:
            writer.execute("PRAGMA journal_mode=" + mode)
            writer.execute("INSERT INTO settings VALUES ('goal', 400)")
            with self.pending_swap() as process:
                writer.commit()  # Includes deleting the rollback journal through the old name.
                self.assertEqual(old.settings(), {"goal": 400})
                entry = {"date": DAY, "revision": 1, "text": "Written across the swap"}
                writer.execute("INSERT INTO entries VALUES (?, ?)", (DAY, server.dumps(entry)))
                sidecar = self.db + suffix
                before = (self.old / sidecar).stat()
                self.swap(process)
                self.assertTrue(os.path.samestat(before, (self.home / sidecar).stat()))
                writer.commit()  # Still inside migration, before the new store opens.
                self.assertEqual(old.read()["entries"][0]["text"], entry["text"])
                self.finish(process)
        new = server.Journal(self.home)
        self.assertEqual(new.settings(), {"goal": 400})
        self.assertEqual(new.read()["entries"][0]["text"], entry["text"])

    @requires_swap
    @unittest.skipIf(os.geteuid() == 0, "Root bypasses directory permissions")
    def test_link_creation_failure_then_retry_with_previous_store_open(self):
        server.Journal(self.old)
        self.old.parent.chmod(0o500)
        try:
            self.assertEqual(self.launch(), self.old)
            self.assertIn("Using the previous folder", self.log)
            self.assertFalse(self.home.exists())
            self.assertFalse(self.old.is_symlink())
            self.assertFalse(self.home.is_symlink())
            previous = server.Journal(self.old)
            previous.save(DAY, {"text": "First", "revision": 0})
        finally:
            self.old.parent.chmod(0o700)
        self.assertEqual(self.launch(moved=True), self.home)
        self.assertEqual(previous.save(DAY, {"text": "Second", "revision": 1})[0], 200)
        status, conflict = server.Journal(self.home).save(DAY, {"text": "Stale", "revision": 1})
        self.assertEqual(status, 409)
        self.assertEqual(conflict["entry"]["text"], "Second")

    def test_both_present(self):
        old = server.Journal(self.old)
        old.set_goal({"goal": 400})
        self.home.mkdir(mode=0o700)
        self.launch(fails=True)
        self.assertFalse((self.home / self.db).exists())
        new = server.Journal(self.home)
        new.set_goal({"goal": 900})
        self.launch(fails=True)
        self.assertIn(str(self.old), self.log)
        self.assertIn(str(self.home), self.log)
        self.assertEqual(old.settings(), {"goal": 400})
        self.assertEqual(new.settings(), {"goal": 900})

    def test_new_name_links_to_original_directory(self):
        original = server.Journal(self.old)
        self.home.symlink_to(self.old.name)
        self.assertEqual(self.launch(), self.old)
        self.assertFalse(self.old.is_symlink())
        self.assertEqual(os.readlink(self.home), self.old.name)
        self.assertTrue((self.home / self.db).samefile(original.path))

    @unittest.skipIf(os.geteuid() == 0, "Root bypasses directory permissions")
    def test_inaccessible_destination(self):
        server.Journal(self.home)
        self.old.symlink_to(self.home.name)
        self.home.chmod(0o600)
        try:
            self.launch(fails=True)
            self.assertNotIn("Using the previous folder", self.log)
            # An earlier release could also have left a writable, stale journal here.
            self.old.unlink()
            server.Journal(self.old)
            self.launch(fails=True)
            self.assertNotIn("Using the previous folder", self.log)
        finally:
            self.home.chmod(0o700)

    def test_dangling_link_does_not_start_a_new_journal(self):
        self.old.parent.mkdir(parents=True)
        self.old.symlink_to(self.home.name)
        self.launch(fails=True)
        self.assertFalse(self.home.exists())
        self.assertFalse(self.home.is_symlink())

    def test_relocated_journal_gets_a_second_link(self):
        relocated = server.Journal(self.user / "elsewhere")
        relocated.set_goal({"goal": 400})
        self.old.parent.mkdir(parents=True)
        (self.old.parent / "alias").symlink_to(relocated.home)
        self.old.symlink_to("alias")
        original = relocated.path.stat()
        self.assertEqual(self.launch(), relocated.home)
        self.assertEqual(os.readlink(self.old), "alias")
        self.assertEqual(Path(os.readlink(self.home)).name, relocated.home.name)
        self.assertTrue(os.path.samestat(original, (self.home / self.db).stat()))
        self.assertTrue(self.old.samefile(self.home))
        self.assertEqual(self.launch(), relocated.home)
        self.assertEqual(server.Journal(self.home).settings(), {"goal": 400})
        self.old.unlink()
        self.assertEqual(self.launch(), relocated.home)
        self.assertTrue(os.path.samestat(original, (self.home / self.db).stat()))
        self.assertEqual(os.readlink(self.old), self.home.name)
        self.assertTrue(self.old.samefile(relocated.home))
        self.old.unlink()
        self.old.symlink_to(server.Journal(self.user / "other").home)
        self.launch(fails=True)
        self.assertTrue(self.home.samefile(relocated.home))

    def test_invalid_relocated_journal_does_not_get_a_link(self):
        self.old.parent.mkdir(parents=True)
        target = self.user / "elsewhere"
        target.mkdir()
        target.chmod(0o755)
        self.old.symlink_to(target)
        self.launch(fails=True)
        self.assertFalse(self.home.is_symlink())
        self.assertEqual(list(target.iterdir()), [])
        target.chmod(0o700)
        (target / self.db).write_bytes(b"broken journal")
        self.launch(fails=True)
        self.assertFalse(self.home.is_symlink())
        self.assertEqual((target / self.db).read_bytes(), b"broken journal")
        self.old.unlink()
        public = self.user / "public"
        public.mkdir(mode=0o700)
        self.old.symlink_to(public)
        self.launch(fails=True)
        self.assertFalse(self.home.is_symlink())
        self.assertEqual(list(public.iterdir()), [])

    def test_public_alias_by_case(self):
        public = self.user / "public"
        public.mkdir(mode=0o700)
        alias = self.user / "PUBLIC"
        if not alias.exists():
            self.skipTest("Requires a case-insensitive filesystem")
        notes = public / "notes"
        notes.mkdir(mode=0o700)
        self.old.parent.mkdir(parents=True)
        self.old.symlink_to(alias / "notes")
        self.launch(fails=True)
        self.assertIn("public/", self.log)
        self.assertFalse(self.home.is_symlink())
        self.assertEqual(list(notes.iterdir()), [])
        self.env["WORDS_HOME"] = str(alias / "new/home")
        self.launch(fails=True)
        self.assertFalse((public / "new").exists())

    def test_unrelated_destination_link_is_preserved(self):
        server.Journal(self.old)
        self.home.symlink_to("missing")
        self.launch(fails=True)
        self.assertEqual(os.readlink(self.home), "missing")
        self.assertFalse(self.old.is_symlink())

    def test_link_to_another_journal_is_a_conflict(self):
        server.Journal(self.home)
        other = server.Journal(self.user / "other")
        self.old.symlink_to(other.home)
        self.launch(fails=True)
        self.assertTrue(self.old.samefile(other.home))

    def test_corrupt_journal(self):
        self.old.mkdir(mode=0o700, parents=True)
        for data in (b"broken journal", b""):
            with self.subTest(data=data):
                (self.old / self.db).write_bytes(data)
                self.launch(fails=True)
                self.assertEqual((self.old / self.db).read_bytes(), data)
                self.assertFalse(self.home.exists())

    def test_orphaned_sidecars_do_not_start_an_empty_journal(self):
        self.old.mkdir(mode=0o700, parents=True)
        for suffix in ("-wal", "-shm", "-journal"):
            with self.subTest(suffix=suffix):
                log = self.old / (self.db + suffix)
                log.write_bytes(b"unrecovered")
                self.launch(fails=True)
                self.assertIn("restore", self.log.lower())
                self.assertEqual(log.read_bytes(), b"unrecovered")
                self.assertFalse((self.old / self.db).exists())
                self.assertFalse(self.home.exists())
                log.unlink()

    def check_backups_without_database(self, folder):
        folder.mkdir(mode=0o700, parents=True)
        backups = folder / "backups"
        backups.mkdir()
        copies = {"2001-01-14.json": b"newer", "2001-01-01.json": b"older", "other.json": b"extra"}
        for name, data in copies.items():
            (backups / name).write_bytes(data)
        self.launch(fails=True)
        self.assertIn(str(folder.relative_to(self.user.parent)), self.log)
        self.assertIn("2001-01-14.json", self.log)
        self.assertIn("restore", self.log.lower())
        self.assertFalse(folder.is_symlink())
        self.assertEqual(list(folder.iterdir()), [backups])
        self.assertEqual({p.name: p.read_bytes() for p in backups.iterdir()}, copies)

    def test_previous_backups_without_database(self):
        self.check_backups_without_database(self.old)
        self.assertFalse(self.home.exists())

    def test_destination_backups_without_database(self):
        self.check_backups_without_database(self.home)
        self.assertFalse(self.old.exists())

    def test_override_backups_without_database(self):
        folder = self.user / "override"
        self.env["WORDS_HOME"] = str(folder)
        self.check_backups_without_database(folder)

    def test_failed_integrity_check_prevents_switch(self):
        old = server.Journal(self.old)
        with closing(old.connect()) as db:
            db.executescript("""
                CREATE TABLE extra (n INTEGER CHECK(n > 0));
                PRAGMA ignore_check_constraints=ON;
                INSERT INTO extra VALUES (0);
            """)
        self.launch(fails=True)
        self.assertIn("integrity check failed", self.log)
        self.assertFalse(self.home.exists())

    def test_override(self):
        server.Journal(self.old)
        self.env["WORDS_HOME"] = ""
        self.launch(fails=True)
        self.assertIn("WORDS_HOME", self.log)
        self.env["WORDS_HOME"] = "~/isolated"
        self.assertEqual(self.launch(), self.user / "isolated")
        self.assertFalse(self.home.exists())
        self.home.mkdir(mode=0o700)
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
        old = server.Journal(self.old)
        old.set_goal({"goal": 400})
        before = old.path.stat()
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = pool.map(self.run_command, [super().command(), self.command()])
        self.assertCountEqual([self.opened(result) for result in results], [(self.home, True), (self.home, False)])
        self.assertTrue(self.old.samefile(self.home))
        self.assertTrue(os.path.samestat(before, (self.home / self.db).stat()))
        self.assertEqual(server.Journal(self.home).settings(), {"goal": 400})


class StoreTestCase(unittest.TestCase):
    def launch(self, home):
        process = subprocess.Popen([BINARY, "--serve-stdio", home], stdin=subprocess.PIPE, stdout=subprocess.PIPE)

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

        def request(method, path, body=None, **options):
            line = server.dumps(dict(method=method, path=path, body=body, **options))
            process.stdin.write((line + "\n").encode())
            process.stdin.flush()
            # A build without --serve-stdio opens its window instead of answering.
            ready, _, _ = select.select([process.stdout], [], [], 20)
            self.assertTrue(ready, f"Wordhoard did not answer {method} {path}; is the build current?")
            response = process.stdout.readline()
            self.assertTrue(response, f"Wordhoard exited during {method} {path}")
            return json.loads(response)

        return request

    def stores(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        home = Path(folder.name)
        yield home / "python", Reference(server.Journal(home / "python")).request
        if current_build(BINARY, "Sources"):
            yield home / "swift", self.launch(home / "swift")


class JournalTest(StoreTestCase):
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
                self.assertEqual(request("GET", "/api/backup")["body"], {"entries": [], "projects": [], "dayDrafts": []})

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
                                           ("POST", "/api/import", {"entries": [dict(entry, date=DAY)]})]:
                    self.assertEqual(request(method, path, body, headers=different),
                                     {"status": 403, "body": {"error": "This is a different journal", "differentJournal": True}})
                self.assertEqual(request("GET", "/api/backup")["body"], {"entries": [], "projects": [], "dayDrafts": []})
                self.assertEqual(journal.settings(), {})
                self.assertEqual(request("PUT", ENTRY, entry, headers={"X-Wordhoard-Journal": identity})["status"], 200)

    def test_simultaneous_dated_chapters_keep_manuscript_order_through_backup_and_restore(self):
        # UUID order and the request's selection order both disagree with reading order.
        ids = [ONE["id"], TWO["id"]]
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "activity": {"date": DAY, "revision": 0, "text": ""},
                "chapters": [ONE, TWO], "editedChapters": ids[::-1]}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                saved = request("PUT", BOOK, book)["body"]
                drafts = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual([c["chapterId"] for c in drafts], ids)
                self.assertEqual([c["updatedAt"] for c in drafts], [saved["updatedAt"]] * 2)
                backup = request("GET", "/api/backup")["body"]
                self.assertEqual([c["chapterId"] for c in backup["dayDrafts"]], ids)
                self.assertEqual(request("GET", "/api/day-drafts")["body"]["dayDrafts"], backup["dayDrafts"])
                # A later reorder must leave the dated copies in their original order.
                saved.pop("activity")
                request("PUT", BOOK, dict(saved, chapters=[TWO, ONE]))
                self.assertEqual(request("GET", ENTRY + "/chapters")["body"]["chapters"], drafts)
                automatic = json.loads(next((home / "backups").glob("*.json")).read_text())
                self.assertEqual(automatic["dayDrafts"], backup["dayDrafts"])
                restored = home / "restored"
                target = self.launch(restored) if home.name == "swift" else Reference(server.Journal(restored)).request
                self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                self.assertEqual(target("GET", ENTRY + "/chapters")["body"]["chapters"], drafts)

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
                self.assertEqual(request("GET", "/api/backup")["body"], {"entries": [], "projects": [], "dayDrafts": []})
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
                self.assertEqual(latest, {**journal.read(), **journal.projects(), **journal.day_drafts()})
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
                self.assertEqual(request("GET", "/api/backup")["body"], {"entries": [], "projects": [], "dayDrafts": []})
                self.assertEqual(request("PUT", BOOK, dict(book, revision=1))["status"], 409)
                self.assertEqual(request("PUT", ENTRY, dict(entry, date=DAY, checkGoal=True))["status"], 200)
                saved = request("PUT", BOOK, dict(book, activity=dict(entry, goal=50)))["body"]
                self.assertEqual(saved["activity"]["goal"], 50)
                self.assertNotIn("checkGoal", saved)
                self.assertEqual(request("PUT", path, dict(entry, checkGoal=True))["status"], 409)
                self.assertEqual(request("PUT", BOOK, book)["status"], 409)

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
                backup = home / "backups" / (date.today().isoformat() + ".json")
                self.assertFalse(backup.exists())
                self.assertEqual(request("PUT", ENTRY, {"revision": 0, "text": "After"})["status"], 200)
                restored = json.loads(backup.read_text())["projects"]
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
                backup = home / "backups" / (date.today().isoformat() + ".json")
                self.assertFalse(backup.exists())
                result = request("POST", "/api/import", dict(last, entries=more["entries"]))["body"]
                self.assertEqual((result["imported"], result["skipped"]), (1, 3))
                self.assertEqual(json.loads(backup.read_text()), {"entries": [saved], "projects": []})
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
                self.assertEqual(request("GET", ENTRY + "/chapters")["body"]["chapters"], before)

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
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "activity": {"date": DAY, "revision": 0, "text": "", "projectWords": 2},
                "chapters": [dict(ONE, text="alpha beta")], "editedChapter": ONE["id"]}
        prior = {"date": "2024-02-28", "projectId": BOOK_ID, "chapterId": TWO["id"], "title": "",
                 "projectTitle": "Title", "text": "Yesterday", "updatedAt": 2}
        other = dict(prior, date=DAY, projectId=ONE["id"], text="Another manuscript")
        for home, request in self.stores():
            with self.subTest(store=home.name):
                request("POST", "/api/import", {"entries": [], "dayDrafts": [prior, other]})
                original = request("PUT", BOOK, book)["body"]
                halves = [dict(ONE, text="alpha "), dict(TWO, text="beta")]
                payload = dict(original, chapters=halves, editedChapters=[ONE["id"], TWO["id"]])
                split = request("PUT", BOOK, payload)["body"]
                restore = dict(split, chapters=book["chapters"], editedChapters=[ONE["id"]])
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
                self.assertEqual([d["text"] for d in drafts if d not in [prior, other]], ["alpha beta"])
                after = dict(restored, chapters=[dict(ONE, text="alpha beta!")], editedChapter=ONE["id"])
                self.assertEqual(request("PUT", BOOK, after)["status"], 200)
                drafts = request("GET", ENTRY + "/chapters")["body"]["chapters"]
                self.assertEqual([d["text"] for d in drafts if d["projectId"] == BOOK_ID], ["alpha beta!"])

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
                   {"legacyCredit": 1}, {"projectEntered": 1}, {"projectGrowth": -1}, {"breaksAtGoal": 0}]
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
                    self.assertEqual(request("PUT", BOOK, dict(book, removedChapters=invalid))["status"], 400)
                saved = request("PUT", BOOK, dict(book, removedChapters=[dict(removed, text="Old prose")]))["body"]
                self.assertEqual(saved["removedChapters"], [removed])
                backup = request("GET", "/api/backup")["body"]
                self.assertEqual(backup["projects"], [saved])
                restored = server.Journal(home / "restored")
                restored.import_entries(backup)
                self.assertEqual(restored.projects()["projects"], [saved])

    def test_legacy_credit_survives_a_backup(self):
        credit = {"date": DAY, "words": 1}
        chapter = dict(ONE, credit=dict(credit, marks="012"), text="one two three")
        book = {"id": BOOK_ID, "title": "Title", "kind": "book", "archived": False, "revision": 0,
                "chapters": [chapter], "credit": dict(credit, clipboard="0123456789abcdef:220")}
        for home, request in self.stores():
            with self.subTest(store=home.name):
                self.assertEqual(request("POST", "/api/import", {"entries": [], "projects": [book]})["status"], 200)
                self.assertEqual(request("PUT", ENTRY, {"revision": 0, "text": "After"})["status"], 200)
                backup = home / "backups" / (date.today().isoformat() + ".json")
                [saved] = json.loads(backup.read_text())["projects"]
                self.assertEqual(saved["chapters"], [chapter])
                self.assertEqual(saved["credit"], book["credit"])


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
                self.assertEqual(request("PUT", ENTRY, dict(first, text="After"))["status"], 500)
                folder.unlink()
                folder.mkdir(mode=0o700)
                (folder / (date.today().isoformat() + ".json")).symlink_to(target)
                self.assertEqual(request("PUT", ENTRY, dict(first, text="After"))["status"], 500)
                self.assertEqual(request("GET", "/api/entries")["body"]["entries"], [first])
                self.assertEqual(list(outside.glob("*.json")), [])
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
                # last of each prior day up to and including 30 days ago.
                self.assertEqual([row["revision"] for row in rows], [34, 33, 32, 31, 30, 25, 15, 5, 4, 2])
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

    def test_new_journal_rotates_its_own_backups_without_reopening(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        for store in ("python", "swift"):
            with self.subTest(store=store):
                home = Path(root.name) / store
                request = self.launch(home) if store == "swift" else Reference(server.Journal(home)).request
                self.assertEqual(request("PUT", ENTRY, {"text": "First", "revision": 0})["status"], 200)
                backups = home / "backups"
                today = backups / (date.today().isoformat() + ".json")
                for day in range(1, 17):
                    self.assertEqual(request("PUT", ENTRY, {"text": str(day), "revision": day})["status"], 200)
                    # Date each real snapshot in sequence so the next write starts a new day.
                    today.rename(backups / f"2001-01-{day:02d}.json")
                self.assertEqual(sorted(p.name for p in backups.iterdir()),
                                 [f"2001-01-{day:02d}.json" for day in range(3, 17)])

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
            {"text": None}, {"updatedAt": server.MAX_TIMESTAMP + 1}, {"completedAt": -1}, {"title": "ů" * 2049},
            {"projectWords": 10**7 + 1}, {"activeMs": server.MAX_DURATION + 1}, {"goal": 0}, {"breaks": None},
            {"journalBulk": 10**7 + 1}, {"journalBulk": -1}, {"journalBulk": None},
            {"projectDeficit": 10**7 + 1}, {"projectDeficit": -1}, {"projectDeficit": False},
            {"legacyCredit": -1}, {"legacyCredit": True}, {"legacyCredit": 10**7 + 1},
            {"entered": -1}, {"entered": True}, {"projectEntered": -1}, {"projectEntered": 10**7 + 1},
            {"projectGrowth": -10**7 - 1}, {"projectGrowth": 1.5}, {"projectGrowth": 10**7 + 1},
            {"breaksAtGoal": True}, {"breaksAtGoal": -1}, {"breaksAtGoal": 10**9 + 1},
            {"timeline": [[1, True]]}, {"timeline": [[0, 0]] * 5001}, {"timeline": [[1]]}, {"timeline": None},
        ]:
            check("PUT", ENTRY, dict(note, **changes), 400)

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
            {"activity": note, "editedChapter": BOOK_ID}, {"credit": None}, {"credit": {"date": DAY, "words": True}},
            {"editedChapters": [ONE["id"]]}, {"activity": note, "editedChapters": ONE["id"]},
            {"activity": note, "editedChapters": []}, {"activity": note, "editedChapters": [ONE["id"], BOOK_ID]},
            {"activity": note, "editedChapters": [ONE["id"], ONE["id"]]},
            {"activity": note, "editedChapter": ONE["id"], "editedChapters": [TWO["id"]]},
            {"credit": {"date": DAY, "words": 0, "marks": "013"}},
            {"credit": {"date": DAY, "words": 0, "marks": 1}},
            {"credit": {"date": DAY, "words": 0, "clipboard": "abcdef:012"}},
            {"credit": {"date": DAY, "words": 0, "clipboard": "0123456789abcdef:012z"}},
            {"credit": {"date": DAY, "words": 1, "removed": -1}},
            {"credit": {"date": DAY, "words": 1, "entered": -1}},
            {"credit": {"date": DAY, "words": 1, "growth": -10**7 - 1}},
            {"credit": {"date": DAY, "words": 1, "cut": 10**7 + 1}},
            {"chapters": [dict(ONE, credit={"date": DAY, "words": False})]},
            {"chapters": [dict(ONE, credit={"date": DAY, "words": 0, "pasted": -1})]},
        ]:
            check("PUT", BOOK, dict(book, **changes), 400)

        first = check("PUT", BOOK, dict(book, activity=note, editedChapter=ONE["id"]))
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
                (folder / f"2001-01-{i:02d}.json").write_text("{}")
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

        incoming = {"date": "2024-03-01", "text": "Nový", "updatedAt": 0, "revision": 17}
        story = dict(book, id=ONE["id"], kind="story", revision=77, updatedAt=123)
        draft = {"date": DAY, "projectId": TWO["id"], "chapterId": ONE["id"], "title": "Detached",
                 "projectTitle": "Old", "text": "稿", "updatedAt": server.MAX_TIMESTAMP}
        for data in [
            {}, {"entries": None}, {"entries": [incoming, dict(incoming, date="2024-02-30")]},
            {"entries": [incoming], "projects": False}, {"entries": [incoming], "dayDrafts": {}},
            {"entries": [incoming], "projects": [story, dict(story, chapters=None)]},
        ]:
            check("POST", "/api/import", data, 400)
        for change in [{"date": "bad"}, {"title": False}, {"projectTitle": "z" * 4097}, {"chapterId": "bad"},
                       {"text": None}, {"updatedAt": True}]:
            check("POST", "/api/import", {"entries": [incoming], "projects": [story],
                                         "dayDrafts": [draft, dict(draft, **change)]}, 400)
        check("POST", "/api/import", {"entries": []})
        batch = {"entries": [note, incoming, dict(incoming, text="duplicate")],
                 "projects": [story, book, story], "dayDrafts": [draft, dict(draft, text="duplicate")]}
        for _ in range(2):
            check("POST", "/api/import", batch)
        oversized = dict(draft, text="x" * (server.PROJECT_LIMIT + 1))
        check("POST", "/api/import", {"entries": [], "dayDrafts": [oversized]}, 400)
        del oversized
        # Keep enough versions to exercise both history limits.
        for i in range(23):
            entry = check("PUT", ENTRY, {"revision": entry["revision"], "text": str(i)})
            saved = check("PUT", BOOK, dict(book, revision=saved["revision"], archived=True, title=str(i)))
        for path in READS:
            check("GET", path)

        backup = Path("backups") / (date.today().isoformat() + ".json")
        self.assertEqual(comparable(json.loads((home / backup).read_text())),
                         comparable(json.loads((journal.home / backup).read_text())))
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
