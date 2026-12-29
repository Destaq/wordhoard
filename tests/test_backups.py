"""Recovery and validation checks against the browser and native stores."""
from contextlib import closing
from datetime import date, datetime
import errno
import gzip
from itertools import product
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch
import zlib

import server
from tests.test_native_store import BINARY, BOOK, BOOK_ID, DAY, ENTRY, ONE, TWO, StoreTestCase, Reference, current_build, opened


TODAY = date.today().isoformat() + ".json.gz"
PLAIN = TODAY[:-3]  # Earlier versions made these.
BOOK_DATA = dict(id=BOOK_ID, title="Book", kind="book", revision=0, archived=False, chapters=[ONE])
READ_ONLY = "journal.sqlite3 is read-only. Allow writing to this file before restarting Wordhoard."


class BackupTest(StoreTestCase):
    def reopen(self, home):
        return self.launch(home) if home.name == "swift" else Reference(server.Journal(home)).request

    def test_mismatched_manuscript_cannot_redirect_edits(self):
        other = "/api/projects/" + TWO["id"]
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", BOOK, BOOK_DATA)["body"]
                second = request("PUT", other, dict(BOOK_DATA, id=TWO["id"], chapters=[TWO]))["body"]
                with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                    db.execute("UPDATE projects SET body=json_set(body,'$.id',?) WHERE id=?", (TWO["id"], BOOK_ID))
                request = self.reopen(home)
                library = request("GET", "/api/projects")["body"]
                self.assertEqual(library["projects"], [second])
                self.assertIn("manuscript", library["backupWarning"])
                self.assertEqual(request("PUT", BOOK, first)["status"], 400)
                self.assertEqual(request("PUT", other, dict(second, title="Updated"))["status"], 200)
                self.assertEqual(request("PUT", ENTRY, dict(revision=0, text="Still writing"))["status"], 200)
                self.assertEqual(request("GET", "/api/backup")["status"], 500)
                with closing(sqlite3.connect(home / "journal.sqlite3")) as db:
                    books = {key: json.loads(body) for key, body in db.execute("SELECT id,body FROM projects")}
                self.assertEqual(books[BOOK_ID]["chapters"], [ONE])
                self.assertEqual(books[TWO["id"]]["chapters"], [TWO])

    def test_both_backups_repair_stored_credit_without_exporting_save_ids(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                book, entry = BOOK_DATA, dict(date=DAY, revision=0)
                for text in ("First", "Second"):
                    change = dict(book, chapters=[dict(ONE, text=text)], editedChapter=ONE["id"],
                                  activity=dict(entry, text=text), saveId=TWO["id"])
                    book = request("PUT", BOOK, change)["body"]
                    entry = book.pop("activity")
                target = home / "backups" / TODAY
                target.unlink()
                with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                    for table in ("entries", "revisions", "projects", "project_revisions", "day_drafts"):
                        path = "$.chapters[0]" if "project" in table else "$"
                        db.execute(f"UPDATE {table} SET body=json_set(body,?,'bad','$.saveId',?)",
                                   (path + ".origins", TWO["id"]))
                    db.execute("""UPDATE entries SET body=json_set(body,'$.ids',json('{"0":[]}'))""")
                request = self.reopen(home)
                full = request("GET", "/api/backup")
                self.assertEqual(full["status"], 200, full)
                saved = request("PUT", "/api/entries/2024-03-02",
                                dict(revision=0, text="Third", tokens="bad", saveId=ONE["id"]))
                self.assertEqual(saved["status"], 200, saved)
                self.assertTrue(saved["body"]["settled"])
                self.assertNotIn("backupWarning", saved["body"])
                self.assertEqual(saved["body"]["text"], "Third")
                for label, copy in (("full", full["body"]), ("auto", opened(target))):
                    self.assertNotIn("saveId", server.dumps(copy))
                    self.assertNotIn("settled", server.dumps(copy))
                    for key, text in (("entries", "Second"), ("projects", "Second"), ("dayDrafts", "Second"),
                                      ("revisions", "First"), ("projectRevisions", "First")):
                        if label == "auto" and key in ("revisions", "projectRevisions"):
                            continue
                        [doc] = copy[key]
                        if "chapters" in doc:
                            [doc] = doc["chapters"]
                        self.assertEqual(doc["text"], text)
                        self.assertEqual(doc["origins"], [[0, len(text), "pasted"]])
                    restore = self.reopen(home.parent / label / home.name)
                    self.assertEqual(restore("POST", "/api/import", copy)["status"], 200)
                    self.assertEqual(restore("GET", "/api/entries")["body"]["entries"][0]["text"], "Second")

    def test_repair_and_backup_warning_reach_the_same_save_reply(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                book = dict(BOOK_DATA, editedChapter=ONE["id"], activity=dict(date=DAY, revision=0, text="First"))
                self.assertEqual(request("PUT", BOOK, book)["status"], 200)
                with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                    db.execute("UPDATE day_drafts SET body='{'")
                for path, change in ((ENTRY, dict(revision=1, text="Second", ids=False)),
                                     (BOOK, dict(BOOK_DATA, revision=1, bank=False))):
                    reply = request("PUT", path, dict(change, saveId=TWO["id"]))
                    self.assertEqual(reply["status"], 200, reply)
                    self.assertTrue(reply["body"]["settled"])
                    self.assertIn("dated manuscript draft", reply["body"]["backupWarning"])
                    current = request("GET", "/api/" + path.split("/")[2])["body"]
                    for key in ("saveId", "settled", "backupWarning"):
                        self.assertNotIn(key, server.dumps(current))

    def test_automatic_file_accepts_import_defaults_and_optional_sections(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                entry = request("PUT", ENTRY, dict(text="before", revision=0))["body"]
                target = home / "backups" / PLAIN
                target.parent.mkdir(mode=0o700)
                for copy in (dict(entries=[dict(date=DAY, text="old")]),
                             dict(entries=[], projects=[BOOK_DATA]),
                             dict(version=2, entries=[entry], revisions=[dict(entry, revision=0)])):
                    restore = self.reopen(home.parent / str(entry["revision"]) / home.name)
                    self.assertEqual(restore("POST", "/api/import", copy)["status"], 200)
                    target.write_text(server.dumps(copy))
                    entry = request("PUT", ENTRY, dict(entry, text="after"))["body"]
                    self.assertNotIn("backupWarning", entry)
                    self.assertEqual(json.loads(target.read_text()), copy)
                    self.assertEqual(list(target.parent.iterdir()), [target])

    def test_damaged_draft_keeps_good_backups_and_does_not_block_saves(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                book = request("PUT", BOOK, dict(BOOK_DATA, editedChapter=ONE["id"],
                               activity=dict(date=DAY, revision=0, text="Private text")))["body"]
                entry = request("PUT", ENTRY, dict(book["activity"], text="second"))["body"]
                folder = home / "backups"
                good = folder / "2000-01-01.json.gz"
                (folder / TODAY).rename(good)
                original = good.read_bytes()
                with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                    db.execute("UPDATE day_drafts SET body=substr(body,1,length(body)-1)")
                    self.assertEqual(db.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
                request = self.reopen(home)
                for i in range(14):
                    reply = request("PUT", ENTRY, dict(entry, text=str(i)))
                    self.assertEqual(reply["status"], 200)
                    entry = reply["body"]
                    if (folder / TODAY).exists():
                        (folder / TODAY).rename(folder / f"2001-01-{i+1:02d}.json.gz")
                self.assertEqual(list(folder.iterdir()), [good])
                self.assertEqual(good.read_bytes(), original)
                self.assertIn("dated manuscript draft", entry["backupWarning"])
                self.assertNotIn(ONE["text"], entry["backupWarning"])
                self.assertEqual(request("GET", "/api/entries")["body"]["entries"][0]["text"], "13")

    def test_damaged_page_in_an_old_draft_does_not_block_saves(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                book = request("PUT", BOOK, BOOK_DATA)["body"]
                path = home / "journal.sqlite3"
                with closing(sqlite3.connect(path)) as db, db:
                    db.execute("INSERT INTO day_drafts VALUES (?,?,?,?)", (DAY, BOOK_ID, ONE["id"], "x" * 20000))
                raw = bytearray(path.read_bytes())
                page = raw.index(b"x" * 4092) // 4096 * 4096
                raw[page:page + 512] = bytes(512)
                path.write_bytes(raw)
                reply = self.reopen(home)("PUT", BOOK, dict(book, chapters=[TWO]))
                self.assertEqual(reply["status"], 200, reply)
                self.assertIn("dated manuscript draft", reply["body"]["backupWarning"])

    def test_rollback_protects_new_snapshot_and_prunes_by_creation_order(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", ENTRY, dict(text="start", revision=0))["body"]
                folder = home / "backups"
                folder.mkdir(mode=0o700)
                for day in range(14, 0, -1):
                    copy = folder / f"2099-12-{day:02d}.json"
                    copy.write_text(server.dumps(dict(entries=[first], projects=[])))
                    os.utime(copy, (100-day, 100-day))
                saved = request("PUT", ENTRY, dict(first, text="second"))["body"]
                self.assertEqual(request("PUT", ENTRY, dict(saved, text="third"))["status"], 200)
                self.assertTrue((folder / TODAY).is_file())
                self.assertEqual(opened(folder / TODAY)["entries"], [first])
                self.assertFalse((folder / "2099-12-14.json").exists())
                self.assertEqual(len(list(folder.iterdir())), 14)

    def test_consecutive_rotations_after_clock_rollback(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", ENTRY, dict(text="before", revision=0))["body"]
                folder = home / "backups"
                folder.mkdir(mode=0o700)
                for day in range(1, 15):
                    old = folder / f"2099-12-{day:02d}.json"
                    old.write_text(server.dumps(dict(entries=[first])))
                    os.utime(old, (4100000000 + day,) * 2)
                today = folder / TODAY
                second = request("PUT", ENTRY, dict(first, text="second"))["body"]
                previous = today.rename(folder / "2000-01-01.json.gz")
                request = self.reopen(home)
                self.assertEqual(request("PUT", ENTRY, dict(second, text="third"))["status"], 200)
                self.assertTrue(previous.is_file())
                for copy, entry, sequence in ((previous, first, 1), (today, second, 2)):
                    contents = opened(copy)
                    self.assertEqual(contents["entries"], [entry])
                    self.assertEqual(contents["snapshotSequence"], sequence)
                self.assertEqual(len(list(folder.iterdir())), 14)

    def test_unreadable_old_marker_does_not_block_todays_copy(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", ENTRY, dict(text="before", revision=0))["body"]
                folder = home / "backups"
                folder.mkdir(mode=0o700)
                for day in range(1, 16):
                    copy = folder / f"2000-01-{day:02d}.json"
                    copy.write_text(server.dumps(dict(snapshotSequence=day, entries=[first])))
                old = folder / "2000-01-10.json"
                old.chmod(0)
                self.assertEqual(request("PUT", ENTRY, dict(first, text="after"))["status"], 200)
                self.assertEqual(opened(folder / TODAY)["entries"], [first])
                self.assertTrue(old.is_file())
                self.assertFalse((folder / "2000-01-01.json").exists())

    def test_invalid_daily_target_is_preserved_and_replaced(self):
        for damage, name in product(("empty", "no writing", "bad field", "directory"), (TODAY, PLAIN)):
            for home, request in self.stores():
                with self.subTest(store=home.name, damage=damage, name=name):
                    entry = request("PUT", ENTRY, dict(text="before", revision=0))["body"]
                    folder = home / "backups"
                    folder.mkdir(mode=0o700)
                    target = folder / name
                    pack = gzip.compress if target.suffix == ".gz" else bytes
                    if damage == "directory":
                        target.mkdir()
                    elif damage == "no writing":
                        target.write_bytes(pack(b'{"entries":[],"projects":[]}'))
                    else:
                        target.write_bytes(b"" if damage == "empty" else pack(b'{"entries":[{"text":"Private"}],"projects":[]}'))
                    inode = target.stat().st_ino
                    reply = request("PUT", ENTRY, dict(entry, text="after"))
                    self.assertEqual(reply["status"], 200)
                    self.assertIn("automatic backup", reply["body"].get("backupWarning", ""))
                    self.assertTrue(any(p.stat().st_ino == inode for p in folder.iterdir() if p != target))
                    self.assertEqual(opened(folder / TODAY)["entries"], [entry])
                    self.assertEqual(len(list(folder.iterdir())), 2)

    def test_backup_preserves_both_histories_and_unset_goal_only(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                request("PUT", "/api/settings", {"goal": 1234})
                book, entry = BOOK_DATA, dict(date=DAY, revision=0)
                for text in ("one", "two", "three"):
                    book = request("PUT", BOOK, dict(book, title=text, activity=dict(entry, text=text)))["body"]
                    entry = book.pop("activity")
                backup = request("GET", "/api/backup")["body"]
                self.assertEqual(backup.get("version"), 2)
                self.assertEqual(backup["goal"], 1234)
                self.assertEqual(len(backup["revisions"]), 2)
                self.assertEqual(len(backup["projectRevisions"]), 2)
                target = self.reopen(home.parent / "target" / home.name)
                self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                self.assertEqual(target("GET", "/api/backup")["body"], backup)
                self.assertEqual(target("PUT", "/api/settings", {"goal": 500})["status"], 200)
                self.assertEqual(target("PUT", BOOK, dict(book, title="new", activity=dict(entry, text="new")))["status"], 200)
                newer = target("GET", "/api/backup")["body"]
                backup["revisions"][0]["text"] = "other"
                backup["projectRevisions"][0]["title"] = "other"
                self.assertEqual(target("POST", "/api/import", backup)["status"], 200)
                self.assertEqual(target("GET", "/api/backup")["body"], newer)
                self.assertEqual(newer["goal"], 500)

    def test_empty_book_gets_a_stable_blank_chapter(self):
        for mode in ("save", "import", "load"):
            for home, request in self.stores():
                with self.subTest(store=home.name, mode=mode):
                    empty = dict(BOOK_DATA, chapters=[], updatedAt=1)
                    if mode == "load":
                        request("GET", "/api/health")
                        with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                            db.execute("INSERT INTO projects VALUES (?,?)", (BOOK_ID, server.dumps(dict(empty, revision=1))))
                        request = self.reopen(home)
                    elif mode == "save":
                        self.assertEqual(request("PUT", BOOK, empty)["status"], 200)
                    else:
                        self.assertEqual(request("POST", "/api/import", dict(version=1, entries=[], projects=[empty]))["status"], 200)
                    for path in ("/api/projects", "/api/backup"):
                        [book] = request("GET", path)["body"]["projects"]
                        self.assertEqual(book["chapters"], [dict(id=BOOK_ID, title="", text="")])

    def test_credit_repair_does_not_reuse_a_retired_chapter_id(self):
        retired = dict(id=BOOK_ID, written=0, credit=dict(date=DAY, words=0))
        empty = dict(BOOK_DATA, chapters=[], removedChapters=[retired], bank=False)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                request("GET", "/api/health")
                with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                    stored = dict(empty, revision=1, updatedAt=1)
                    db.execute("INSERT INTO projects VALUES (?,?)", (BOOK_ID, server.dumps(stored)))
                [book] = request("GET", "/api/backup")["body"]["projects"]
                [blank] = book["chapters"]
                self.assertNotEqual(blank["id"], BOOK_ID)
                saved = request("PUT", BOOK, stored)["body"]
                self.assertTrue(saved["settled"])
                self.assertNotIn("backupWarning", saved)
                self.assertEqual(saved["chapters"], [blank])
                copy = opened(home / "backups" / TODAY)
                self.assertEqual(copy["projects"], [book])

    def test_read_only_database_has_clear_startup_error(self):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root)
            journal = server.Journal(home)
            journal.save(DAY, dict(text="before", revision=0))
            journal.path.chmod(0o400)
            if current_build(BINARY, "Sources"):
                with self.subTest(store="swift"):
                    result = subprocess.run([BINARY, "--serve-stdio", home], input=b"", capture_output=True, timeout=5)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(READ_ONLY, result.stderr.decode())
                    self.assertEqual(journal.path.stat().st_mode & 0o777, 0o400)
            with self.subTest(store="python"):
                with self.assertRaisesRegex(PermissionError, READ_ONLY):
                    server.Journal(home)
                self.assertEqual(journal.path.stat().st_mode & 0o777, 0o400)

    def test_bad_utf8_page_warning_does_not_quote_prose(self):
        with tempfile.TemporaryDirectory() as root:
            journal = server.Journal(Path(root))
            journal.save(DAY, dict(text="Private winter novel. Café.", revision=0))
            with closing(journal.connect()) as db, db:
                body = db.execute("SELECT CAST(body AS BLOB) FROM entries").fetchone()[0]
                db.execute("UPDATE entries SET body=CAST(? AS TEXT)", (body.replace(b"\xc3\xa9", b"\xc3"),))
            self.assertEqual(server.Journal(journal.home).read(), {
                "entries": [], "backupWarning": f"The journal page for {DAY} is damaged. Wordhoard left it unopened."})

    def test_a_lost_index_block_leaves_manuscripts_open(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                book = request("PUT", BOOK, BOOK_DATA)["body"]
                path = home / "journal.sqlite3"
                with closing(sqlite3.connect(path)) as db:
                    page, = db.execute("SELECT rootpage FROM sqlite_schema WHERE name='sqlite_autoindex_projects_1'").fetchone()
                    size, = db.execute("PRAGMA page_size").fetchone()
                with path.open("r+b") as file:
                    file.seek((page - 1) * size)
                    file.write(bytes(512))
                self.assertEqual(self.reopen(home)("GET", "/api/projects")["body"]["projects"], [book])

    def test_one_damaged_record_leaves_the_others_open(self):
        def typed(text, day):
            return dict(revision=0, text=text, tokens="", origins=[[0, len(text), "typed", day]], ids={})

        for home, request in self.stores():
            with self.subTest(store=home.name):
                book = request("PUT", BOOK, BOOK_DATA)["body"]
                notes = dict(BOOK_DATA, id=TWO["id"], chapters=[dict(ONE, text="Old notes " * 1500)])
                request("PUT", "/api/projects/" + TWO["id"], notes)
                page = request("PUT", ENTRY, dict(revision=0, text="Healthy page"))["body"]
                for day, text in (("2024-01-05", "Old diary"), ("2024-01-06", "Old sector " * 1500)):
                    request("PUT", "/api/entries/" + day, typed(text, day))
                badges = {"earned": {"first-words": DAY, "night-owl": DAY}}
                request("PUT", "/api/badges", badges)
                path = home / "journal.sqlite3"
                with closing(sqlite3.connect(path)) as db, db:  # Damage can reach a record's key.
                    for table in ("entries", "projects"):
                        db.execute(f"INSERT INTO {table} VALUES (NULL,'{{}}'),(CAST(x'c3' AS TEXT),'{{}}')")
                raw = bytearray(path.read_bytes().replace(b"Old diary", b"Old\0diary")
                                .replace(b"badge:night-owl2024-02", b"badge:night-owl2024-92"))
                for text in (b"Old sector", b"Old notes"):  # Lose a block of the prose.
                    at = raw.find(text, raw.find(text) // 4096 * 4096 + 4096) // 4096 * 4096
                    raw[at:at + 4096] = bytes(4096)
                path.write_bytes(raw)
                request = self.reopen(home)
                for name, healthy in (("projects", [book]), ("entries", [page])):
                    reply = request("GET", "/api/" + name)["body"]
                    self.assertEqual(reply[name], healthy)
                    self.assertIn("damaged", reply["backupWarning"])
                self.assertEqual(request("GET", "/api/settings")["body"], {"earned": {"first-words": DAY}})
                for day in ("2024-01-05", "2024-01-06"):
                    reply = request("PUT", "/api/entries/" + day, dict(revision=0, text="Over a damaged page"))
                    self.assertEqual(reply["status"], 500)
                    self.assertIn(day, reply["body"]["error"])
                reply = request("PUT", "/api/entries/" + TODAY[:10], typed("Today", TODAY[:10]))
                self.assertEqual(reply["status"], 200, reply)
                plain = {"entries": [dict(date=day, text="Imported") for day in ("2024-01-05", "2024-03-02")]}
                self.assertEqual(request("POST", "/api/import", plain)["body"]["imported"], 1)
                self.assertEqual(request("PUT", "/api/badges", badges)["body"], badges)

    def test_unreadable_prose_warns_without_blocking_a_different_pages_save(self):
        for table in ("entries", "projects"):
            for home, request in self.stores():
                with self.subTest(store=home.name, table=table):
                    text = "Private café"
                    page = dict(date=DAY, revision=0, text=text, tokens="", origins=[[0, len(text), "pasted"]])
                    book = dict(BOOK_DATA, chapters=[dict(ONE, text=text)], activity=page)
                    self.assertEqual(request("PUT", BOOK, book)["status"], 200)
                    with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                        db.execute(f"UPDATE {table} SET body=replace(body,'é',CAST(x'C3' AS TEXT))")
                    saved = request("PUT", "/api/entries/2024-03-02", dict(text="", revision=0, tokens="", origins=[]))
                    self.assertEqual(saved["status"], 200, saved)
                    self.assertIn("damaged", saved["body"]["backupWarning"])
                    self.assertNotIn("Private", saved["body"]["backupWarning"])
                    self.assertEqual(request("GET", "/api/backup")["status"], 500)

    def test_invalid_length_or_nonstandard_json_cannot_change_goal(self):
        for home, request in self.stores():
            for length in ("1_0", "+10", "١٠"):
                with self.subTest(store=home.name, length=length):
                    result = request("PUT", "/api/settings", {"goal": 9}, headers={"Content-Length": length})
                    self.assertEqual(result["status"], 400)
            for value in ("NaN", "Infinity", "-Infinity"):
                with self.subTest(store=home.name, value=value):
                    result = request("PUT", "/api/settings", rawBody='{"goal":7,"extra":' + value + '}')
                    self.assertEqual(result["status"], 400)
            with self.subTest(store=home.name):
                self.assertEqual(request("GET", "/api/settings")["body"], {})

    def test_live_read_only_database_refuses_writes(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", ENTRY, dict(text="before", revision=0))["body"]
                db = home / "journal.sqlite3"
                db.chmod(0o400)
                reply = request("PUT", ENTRY, dict(first, text="after"))
                self.assertEqual(reply, {"status": 500, "body": {"error": READ_ONLY}})
                self.assertEqual(db.stat().st_mode & 0o777, 0o400)
                db.chmod(0o600)
                self.assertEqual(request("GET", "/api/entries")["body"]["entries"], [first])

    def test_snapshot_rechecks_todays_file_when_its_contents_change(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", ENTRY, dict(text="before", revision=0))["body"]
                second = request("PUT", ENTRY, dict(first, text="current"))["body"]
                target = home / "backups" / TODAY
                damaged = gzip.compress(gzip.decompress(target.read_bytes()).replace(b'"text":', b'"xxxx":'))
                target.write_bytes(damaged)
                result = request("PUT", ENTRY, dict(second, text="after"))
                self.assertEqual(result["status"], 200)
                self.assertIn("automatic backup", result["body"]["backupWarning"])
                self.assertEqual(opened(target)["entries"], [second])
                [aside] = [p for p in target.parent.iterdir() if p != target]
                self.assertEqual(aside.read_bytes(), damaged)

    def test_a_cut_off_or_changed_compressed_copy_never_counts(self):
        def flip(data, at):
            return data[:at] + bytes([data[at] ^ 1]) + data[at + 1:]

        damages = {
            "cut in the middle": lambda data: data[:len(data) // 2],
            "cut before the checksum": lambda data: data[:-8],
            "last byte missing": lambda data: data[:-1],
            "another checksum": lambda data: flip(data, len(data) - 6),
            "another length": lambda data: flip(data, len(data) - 1),
            "changed inside": lambda data: flip(data, len(data) // 2),
            "something after the end": lambda data: data + bytes(100),
            "a second file after it": lambda data: data + data,
            "plain text": gzip.decompress,
        }
        for damage, change in damages.items():
            for home, request in self.stores():
                with self.subTest(store=home.name, damage=damage):
                    first = request("PUT", ENTRY, dict(text="before " * 200, revision=0))["body"]
                    second = request("PUT", ENTRY, dict(first, text="second"))["body"]
                    folder = home / "backups"
                    damaged = change((folder / TODAY).read_bytes())
                    (folder / TODAY).write_bytes(damaged)
                    reply = self.reopen(home)("PUT", ENTRY, dict(second, text="third"))
                    self.assertEqual(reply["status"], 200, reply)
                    self.assertIn("kept the damaged file and made a new copy", reply["body"]["backupWarning"])
                    self.assertEqual(opened(folder / TODAY)["entries"], [second])
                    [aside] = [path for path in folder.iterdir() if path.name != TODAY]
                    self.assertTrue(aside.name.startswith(TODAY + ".damaged-"))
                    self.assertEqual(aside.read_bytes(), damaged)

    def test_a_new_copy_is_an_ordinary_private_gz_file(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", ENTRY, dict(text="Řeka teče. " * 400, revision=0))["body"]
                request("PUT", ENTRY, dict(first, text="after"))
                [copy] = (home / "backups").iterdir()
                self.assertEqual(copy.name, TODAY)
                self.assertEqual(copy.stat().st_mode & 0o777, 0o600)
                # The header has no name and no date, so an unpacked copy keeps its own.
                self.assertEqual(copy.read_bytes()[:8], b"\x1f\x8b\x08" + bytes(5))
                text = subprocess.run(["/usr/bin/gunzip", "-c", copy], capture_output=True, check=True).stdout
                self.assertLess(copy.stat().st_size, len(text) / 3)
                contents = json.loads(text)
                self.assertEqual(contents["entries"], [first])
                self.assertTrue(text.startswith(b'{"snapshotSequence":1,'))
                restored = self.reopen(home.parent / "restored" / home.name)
                self.assertEqual(restored("POST", "/api/import", contents)["body"]["imported"], 1)
                self.assertEqual(restored("GET", "/api/entries")["body"]["entries"][0]["text"], first["text"])

    def test_plain_copies_stay_as_they_are_and_leave_by_age_with_compressed_ones(self):
        # The first nine days come from an earlier version. The writer has
        # unpacked the copy of the tenth, so that day has two, which count as one.
        names = [f"2000-01-{day:02d}.json" for day in range(1, 11)] + [f"2000-01-{day:02d}.json.gz" for day in range(10, 15)]
        for home, request in self.stores():
            with self.subTest(store=home.name):
                entry = request("PUT", ENTRY, dict(text="before", revision=0))["body"]
                folder = home / "backups"
                folder.mkdir(mode=0o700)
                ages = {}
                for name in names:
                    data = server.dumps(dict(snapshotSequence=int(name[8:10]), entries=[entry])).encode()
                    ages[name] = gzip.compress(data) if name.endswith(".gz") else data
                    (folder / name).write_bytes(ages[name])
                for day in range(1, 14):
                    request = self.reopen(home)
                    entry = request("PUT", ENTRY, dict(entry, text=str(day)))["body"]
                    self.assertNotIn("backupWarning", entry)
                    kept = {path.name: path.read_bytes() for path in folder.iterdir()}
                    today = kept.pop(TODAY)
                    dates = list(dict.fromkeys(name[:10] for name in ages))[-13:]
                    self.assertEqual(kept, {name: data for name, data in ages.items() if name[:10] in dates})
                    # An older date, so only the number inside tells the age.
                    ages[f"1999-01-{day:02d}.json.gz"] = today
                    (folder / TODAY).rename(folder / f"1999-01-{day:02d}.json.gz")

    def test_unpacking_a_copy_never_costs_an_older_day(self):
        names = [f"2000-01-{day:02d}.json.gz" for day in range(1, 15)]
        for home, request in self.stores():
            with self.subTest(store=home.name):
                entry = request("PUT", ENTRY, dict(text="before", revision=0))["body"]
                folder = home / "backups"
                folder.mkdir(mode=0o700)
                for number, name in enumerate(names[:13], 1):
                    self.put_copy(folder, name, number, entry)
                # Finder dates an unpacked copy from now, gunzip like the original.
                for number, name in enumerate(names[:13], 1):
                    if number in (1, 2) or number > 6:
                        self.put_copy(folder, name[:-3], number, entry, time.time() if number % 2 else None)
                before = {path.name for path in folder.iterdir()}
                entry = request("PUT", ENTRY, dict(entry, text="1"))["body"]
                self.assertNotIn("backupWarning", entry)
                self.assertEqual({path.name for path in folder.iterdir()}, before | {TODAY})
                # The next day only the oldest one goes, with its unpacked copy.
                os.utime((folder / TODAY).rename(folder / names[13]), (datetime(2000, 1, 14, 12).timestamp(),) * 2)
                entry = self.reopen(home)("PUT", ENTRY, dict(entry, text="2"))["body"]
                self.assertNotIn("backupWarning", entry)
                self.assertEqual({path.name for path in folder.iterdir()},
                                 (before | {TODAY, names[13]}) - {names[0], names[0][:-3]})

    def test_a_day_with_one_damaged_copy_still_counts_as_the_good_one(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                entry = request("PUT", ENTRY, dict(text="before", revision=0))["body"]
                folder = home / "backups"
                folder.mkdir(mode=0o700)
                good = self.put_copy(folder, "2000-01-01.json", 1, entry)
                (folder / "2000-01-01.json.gz").write_bytes(b"cut off")
                for day in range(2, 16):
                    (folder / f"2000-01-{day:02d}.json").write_bytes(b"bad")
                entry = request("PUT", ENTRY, dict(entry, text="after"))["body"]
                self.assertIn("automatic backup", entry["backupWarning"])
                self.assertTrue(good.is_file())
                self.assertEqual(opened(folder / TODAY)["snapshotSequence"], 2)
                self.assertEqual(sum(path.read_bytes() in (b"bad", b"cut off") for path in folder.iterdir()), 15)

    def test_a_good_plain_copy_of_today_is_enough(self):
        # From the version before an update on the same day, or unpacked here.
        for beside in (None, b"", b"cut off"):
            for home, request in self.stores():
                with self.subTest(store=home.name, beside=beside):
                    first = request("PUT", ENTRY, dict(text="before", revision=0))["body"]
                    second = request("PUT", ENTRY, dict(first, text="second"))["body"]
                    folder = home / "backups"
                    plain = gzip.decompress((folder / TODAY).read_bytes())
                    (folder / TODAY).unlink()
                    (folder / PLAIN).write_bytes(plain)
                    if beside is not None:
                        (folder / TODAY).write_bytes(beside)
                    before = {path: path.read_bytes() for path in folder.iterdir()}
                    reply = self.reopen(home)("PUT", ENTRY, dict(second, text="third"))["body"]
                    self.assertNotIn("backupWarning", reply)
                    self.assertEqual({path: path.read_bytes() for path in folder.iterdir()}, before)

    def test_copies_that_never_leave(self):
        """Those from before iCloud and before an update, the damaged ones, and what a crash left."""
        for home, request in self.stores():
            with self.subTest(store=home.name):
                entry = request("PUT", ENTRY, dict(text="before", revision=0))["body"]
                folder = home / "backups"
                folder.mkdir(mode=0o700)
                others = ["before-icloud-2000-01-01.json", "before-icloud-2000-01-01-2.json.gz", "before-file-2000-01-01.json.gz",
                          "before-1.0.8.sqlite3", "2000-01-01.json.gz.damaged-1", "2000-01-01.json.damaged-1", "notes.json.gz"]
                for name in others:
                    (folder / name).write_text("mine")
                for day in range(1, 18):
                    entry = request("PUT", ENTRY, dict(entry, text=str(day)))["body"]
                    self.assertNotIn("backupWarning", entry)
                    (folder / TODAY).rename(folder / f"2001-01-{day:02d}.json.gz")
                names = {path.name for path in folder.iterdir()}
                self.assertLessEqual(set(others), names)
                self.assertEqual(len(names - set(others)), 14)
                self.assertEqual({(folder / name).read_text() for name in others}, {"mine"})

    def put_copy(self, folder, name, number, entry, at=None):
        data = server.dumps(dict(snapshotSequence=number, entries=[entry])).encode()
        copy = folder / name
        copy.write_bytes(gzip.compress(data) if name.endswith(".gz") else data)
        # By default, from noon on the day in its name.
        at = datetime.fromisoformat(name[:10] + "T12:00").timestamp() if at is None else at
        os.utime(copy, (at, at))
        return copy

    def test_copies_made_after_going_back_to_an_earlier_version_are_the_newest(self):
        """1.2.1 doesn't see compressed copies, so it counts from the last plain one, or from 1."""
        def dates(first, last):
            return [f"2001-01-{day:02d}" for day in range(first, last + 1)]

        for plain_before in (0, 3):
            compressed = [(date + ".json.gz", 101 + i) for i, date in enumerate(dates(2 + plain_before, 15))]
            before = [(date + ".json", 101 - plain_before + i) for i, date in enumerate(dates(2, 1 + plain_before))]
            back = [(date + ".json", (100 if before else 0) + 1 + i) for i, date in enumerate(dates(16, 21))]
            for home, request in self.stores():
                with self.subTest(store=home.name, plain_before=plain_before):
                    entry = request("PUT", ENTRY, dict(text="before", revision=0))["body"]
                    folder = home / "backups"
                    folder.mkdir(mode=0o700)
                    order = before + compressed + back
                    for name, number in order:
                        self.put_copy(folder, name, number, entry)
                    names = [name for name, _ in order]
                    for day in range(22, 31):
                        request = self.reopen(home)
                        entry = request("PUT", ENTRY, dict(entry, text=str(day)))["body"]
                        self.assertNotIn("backupWarning", entry)
                        self.assertEqual({path.name for path in folder.iterdir()}, {*names[-13:], TODAY})
                        self.assertEqual(opened(folder / TODAY)["snapshotSequence"], compressed[-1][1] + day - 21)
                        name = f"2001-01-{day:02d}.json.gz"
                        os.utime((folder / TODAY).rename(folder / name), (datetime(2001, 1, day, 12).timestamp(),) * 2)
                        names.append(name)

    def test_no_day_is_lost_when_an_earlier_version_reaches_the_same_number(self):
        """Eleven days in 1.2.1, some in this version, back on the last evening for five, then this one again."""
        for days in (1, 2, 3, 5):
            last = 11 + days
            compressed = [(f"2001-01-{day:02d}.json.gz", day) for day in range(12, last + 1)]
            # 1.2.1 goes on from its own last number, on the very day of the last compressed copy.
            back = [(f"2001-01-{last + i:02d}.json", 12 + i) for i in range(5)]
            for home, request in self.stores():
                with self.subTest(store=home.name, days=days):
                    entry = request("PUT", ENTRY, dict(text="before", revision=0))["body"]
                    folder = home / "backups"
                    folder.mkdir(mode=0o700)
                    order = [(f"2001-01-{day:02d}.json", day) for day in range(1, 12)] + compressed + back
                    for name, number in order:
                        at = datetime.fromisoformat(name[:10] + "T12:00").timestamp()
                        self.put_copy(folder, name, number, entry, at + 3600 * name.endswith(".json"))
                        self.assertEqual(server.latest_backup(folder)[1].name[:10], name[:10])
                    names = [name for name, _ in order]
                    for day in range(last + 5, 31):
                        entry = self.reopen(home)("PUT", ENTRY, dict(entry, text=str(day)))["body"]
                        self.assertNotIn("backupWarning", entry)
                        kept = sorted({name[:10] for name in names})[-13:]
                        self.assertEqual({path.name for path in folder.iterdir()},
                                         {name for name in names if name[:10] in kept} | {TODAY})
                        name = f"2001-01-{day:02d}.json.gz"
                        os.utime((folder / TODAY).rename(folder / name), (datetime(2001, 1, day, 12).timestamp(),) * 2)
                        names.append(name)

    def test_a_missing_journal_names_the_newest_copy_of_either_kind(self):
        # The number inside counts, not the date, unless an earlier version made
        # the plain copy after the compressed one. DataFolderTest asks the Mac app too.
        future = 4100000000
        for newest, number, other, lower in (
            ("2000-01-05.json.gz", 7, "2000-01-04.json", 6), ("2000-01-09.json", 7, "2000-01-09.json.gz", 6),
            ("2000-01-05.json.gz", 7, "2000-01-05.json", 7), ("2000-01-06.json", 1, "2000-01-05.json.gz", 7),
            ("2000-01-05.json", 1, "2000-01-05.json.gz", 7), ("2000-01-05.json.gz", 7, "2099-01-01.json", 6),
        ):
            with self.subTest(newest=newest, other=other), tempfile.TemporaryDirectory() as root:
                folder = Path(root) / "backups"
                folder.mkdir()
                entry = dict(date=DAY, text="old")
                hour = datetime(2000, 1, 5, 12).timestamp()
                self.put_copy(folder, newest, number, entry, hour + 60 * newest.endswith(".json"))
                self.put_copy(folder, other, lower, entry, future if other.startswith("2099") else hour)
                with self.assertRaisesRegex(ValueError, f"Newest backup is backups/{newest}\\. "):
                    server.Journal(Path(root))

    def test_a_failure_to_compress_leaves_the_save_and_the_older_copies(self):
        with tempfile.TemporaryDirectory() as root:
            journal = server.Journal(Path(root))
            _, first = journal.save(DAY, dict(text="before", revision=0))
            folder = journal.home / "backups"
            folder.mkdir(mode=0o700)
            (folder / "2000-01-01.json").write_text(server.dumps(dict(entries=[first])))
            for failure in (OSError(errno.ENOSPC, "No space"), zlib.error("Compressor")):
                with patch("server.zlib.compressobj", side_effect=failure):
                    journal._snapshot_failure = None
                    status, saved = journal.save(DAY, dict(first, text=first["text"] + " more"))
                self.assertEqual(status, 200)
                self.assertIn("Your writing is still being saved", saved.pop("backupWarning"))
                self.assertEqual([path.name for path in folder.iterdir()], ["2000-01-01.json"])
                first = saved

    def test_pruning_keeps_the_only_previous_good_copy_among_bad_ones(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                first = request("PUT", ENTRY, dict(text="before", revision=0))["body"]
                folder = home / "backups"
                folder.mkdir(mode=0o700)
                good = folder / "2000-01-01.json"
                original = server.dumps(dict(entries=[first], projects=[]))
                good.write_text(original)
                for day in range(2, 16):
                    (folder / f"2000-01-{day:02d}.json").write_bytes(b"bad")
                reply = request("PUT", ENTRY, dict(first, text="after"))
                self.assertEqual(reply["status"], 200)
                self.assertEqual(good.read_text(), original)
                self.assertEqual(sum(p.read_bytes() == b"bad" for p in folder.iterdir()), 14)
                self.assertEqual(opened(folder / TODAY)["entries"], [first])

    def test_readback_failure_cannot_publish_or_prune(self):
        with tempfile.TemporaryDirectory() as root:
            journal = server.Journal(Path(root))
            _, first = journal.save(DAY, dict(text="before", revision=0))
            folder = journal.home / "backups"
            folder.mkdir(mode=0o700)
            for day in range(1, 15):
                (folder / f"2000-01-{day:02d}.json").write_text(server.dumps(dict(entries=[first], projects=[])))
            original = set(folder.iterdir())
            with patch("server.os.fsync", side_effect=lambda fd: os.ftruncate(fd, 10)):
                status, saved = journal.save(DAY, dict(first, text="after"))
            self.assertEqual(status, 200)
            self.assertIn("automatic backup", saved["backupWarning"])
            self.assertEqual(set(folder.iterdir()), original)
            self.assertEqual(journal.read()["entries"][0]["text"], "after")

    def test_valid_json_with_wrong_keys_or_missing_fields_cannot_be_published(self):
        for table, edit, label in (
            ("day_drafts", "json_set(body,'$.chapterId',?)", "dated manuscript draft"),
            ("day_drafts", "json_remove(body,'$.projectTitle')", "dated manuscript draft"),
            ("day_drafts", "json_remove(body,'$.projectId')", "dated manuscript draft"),
            ("projects", "json_set(body,'$.id',?)", "manuscript"),
            ("projects", "json_remove(body,'$.updatedAt')", "manuscript"),
            ("projects", "json_remove(body,'$.chapters[0].id')", "manuscript"),
            ("projects", "json_set(body,'$.chapters[0].text',42)", "manuscript"),
            ("entries", "json_set(body,'$.date','2020-11-01')", "journal entry"),
            ("entries", "json_remove(body,'$.revision')", "journal entry"),
            ("entries", "json_remove(body,'$.text')", "journal entry"),
        ):
            for home, request in self.stores():
                with self.subTest(store=home.name, table=table, edit=edit):
                    book = dict(BOOK_DATA, editedChapter=ONE["id"], activity=dict(date=DAY, revision=0, text="Private"))
                    self.assertEqual(request("PUT", BOOK, book)["status"], 200)
                    with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                        db.execute(f"UPDATE {table} SET body={edit}", (TWO["id"],) if "?" in edit else ())
                    reply = request("PUT", "/api/entries/2024-03-02", dict(text="new", revision=0))
                    self.assertEqual(reply["status"], 200)
                    self.assertIn(label, reply["body"]["backupWarning"])
                    self.assertNotIn("Private", reply["body"]["backupWarning"])
                    self.assertFalse((home / "backups" / TODAY).exists())
                    full = request("GET", "/api/backup")
                    self.assertEqual(full["status"], 500)
                    self.assertIn(label, full["body"]["error"])
                    self.assertNotIn("Private", full["body"]["error"])

    def test_history_validation_and_goal_are_atomic_across_batches(self):
        current = dict(date=DAY, revision=3, updatedAt=3, text="latest")
        old = dict(current, text="old", revision=1, updatedAt=1)
        part = dict(id=TWO["id"], index=0, total=2)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                start = dict(version=2, entries=[current], goal=1234, batch=part)
                end = dict(version=2, entries=[], batch=dict(part, index=1))
                for bad in (dict(revisions=[dict(old, date="2020-01-01")]), dict(revisions=[old, old]),
                            dict(revisions=[dict(old, revision=3)]), dict(revisions=[dict(old, revision=-1)]),
                            dict(revisions=[dict(old, updatedAt=None)]), dict(goal=500), dict(version=1)):
                    self.assertEqual(request("POST", "/api/import", start)["status"], 200)
                    self.assertEqual(request("POST", "/api/import", dict(end, **bad))["status"], 400)
                    self.assertEqual(request("GET", "/api/settings")["body"], {})
                    self.assertEqual(request("GET", "/api/entries")["body"]["entries"], [])
                self.assertEqual(request("POST", "/api/import", start)["status"], 200)
                self.assertEqual(request("GET", "/api/settings")["body"], {})
                self.assertEqual(request("POST", "/api/import", dict(end, revisions=[old]))["status"], 200)
                self.assertEqual(request("GET", "/api/settings")["body"], {"goal": 1234})
                [version] = request("GET", ENTRY + "/revisions")["body"]["entries"]
                self.assertEqual(version["text"], "old")
                self.assertEqual(request("PUT", ENTRY, dict(current, text="newer"))["status"], 200)

    def test_restore_does_not_attach_unrelated_history_to_a_concurrent_save(self):
        part = dict(id=TWO["id"], index=0, total=2)
        for home, request in self.stores():
            with self.subTest(store=home.name):
                book = dict(BOOK_DATA, revision=8, updatedAt=50)
                first = dict(version=2, entries=[], projects=[book], goal=500, batch=part)
                self.assertEqual(request("POST", "/api/import", first)["status"], 200)
                request("PUT", "/api/settings", {"goal": 600})
                saved = request("PUT", BOOK, dict(BOOK_DATA, title="local"))["body"]
                last = dict(version=2, entries=[], projectRevisions=[dict(book, revision=7)], batch=dict(part, index=1))
                self.assertEqual(request("POST", "/api/import", last)["status"], 200)
                backup = request("GET", "/api/backup")["body"]
                self.assertEqual(backup["projects"], [saved])
                self.assertEqual(backup["projectRevisions"], [])
                self.assertEqual(backup["goal"], 600)

    def test_legacy_entry_without_stamps_can_be_edited_then_fully_restored(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                request("GET", "/api/health")
                with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                    db.execute("INSERT INTO entries VALUES (?,?)", (DAY, server.dumps(dict(date=DAY, text="first"))))
                first = request("GET", "/api/entries")["body"]["entries"][0]
                self.assertEqual(request("PUT", ENTRY, dict(first, text="newer"))["status"], 200)
                reply = request("GET", "/api/backup")
                self.assertEqual(reply["status"], 200, reply)
                target = self.reopen(home.parent / "restored" / home.name)
                self.assertEqual(target("POST", "/api/import", reply["body"])["status"], 200)
                [old] = target("GET", ENTRY + "/revisions/0")["body"]["entries"]
                self.assertEqual(old["text"], "first")

    def test_no_repeat_work_on_ordinary_saves_after_damaged_draft(self):
        with tempfile.TemporaryDirectory() as root:
            journal = server.Journal(Path(root))
            with closing(journal.connect()) as db, db:
                db.execute("INSERT INTO day_drafts VALUES (?,?,?,?)", (DAY, BOOK_ID, ONE["id"], "{"))
            with patch.object(journal, "write_snapshot", wraps=journal.write_snapshot) as write:
                for revision in range(3):
                    status, saved = journal.save(DAY, dict(text=str(revision), revision=revision))
                    self.assertEqual(status, 200)
                    self.assertIn("dated manuscript draft", saved["backupWarning"])
                self.assertEqual(write.call_count, 1)
                with closing(journal.connect()) as db, db:
                    db.execute("DELETE FROM day_drafts")
                with patch("server.time.monotonic", return_value=10**12):
                    journal.save(DAY, dict(text="retry", revision=3))
                self.assertEqual(write.call_count, 2)
                self.assertTrue((journal.home / "backups" / TODAY).is_file())

    def test_rollover_can_save_the_same_manuscript_without_modifying_corrupt_history(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                credit = dict(date=DAY, words=1)
                book = dict(BOOK_DATA, credit=credit, chapters=[dict(ONE, credit=credit)], editedChapter=ONE["id"],
                            activity=dict(date=DAY, revision=0, text="", projectWords=1))
                self.assertEqual(request("PUT", BOOK, book)["status"], 200)
                with closing(sqlite3.connect(home / "journal.sqlite3")) as db, db:
                    db.execute("UPDATE day_drafts SET body=substr(body,1,length(body)-1)")
                    damaged = db.execute("SELECT body FROM day_drafts").fetchone()[0]
                credit = dict(date="2024-03-01", words=2)
                changed = dict(book, revision=1, credit=credit, chapters=[dict(ONE, credit=credit, text="New chapter")],
                               activity=dict(date=credit["date"], revision=0, text="", projectWords=2))
                reply = request("PUT", BOOK, changed)
                self.assertEqual(reply["status"], 200, reply)
                self.assertIn("dated manuscript draft", reply["body"]["backupWarning"])
                history = request("GET", "/api/day-drafts")
                self.assertEqual(history["status"], 500)
                self.assertEqual(history["body"]["error"], reply["body"]["backupWarning"])
                with closing(sqlite3.connect(home / "journal.sqlite3")) as db:
                    old, new = db.execute("SELECT body FROM day_drafts ORDER BY day")
                    self.assertEqual(old[0], damaged)
                    self.assertEqual(json.loads(new[0])["text"], "New chapter")
