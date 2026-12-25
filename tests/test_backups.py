"""Recovery and validation checks against the browser and native stores."""
from contextlib import closing
from datetime import date
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import server
from tests.test_native_store import BINARY, BOOK, BOOK_ID, DAY, ENTRY, ONE, TWO, StoreTestCase, Reference, current_build


TODAY = date.today().isoformat() + ".json"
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
                for label, copy in (("full", full["body"]), ("auto", json.loads(target.read_bytes()))):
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
                target = home / "backups" / TODAY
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

    def test_damaged_draft_keeps_good_backups_and_does_not_block_saves(self):
        for home, request in self.stores():
            with self.subTest(store=home.name):
                book = request("PUT", BOOK, dict(BOOK_DATA, editedChapter=ONE["id"],
                               activity=dict(date=DAY, revision=0, text="Private text")))["body"]
                entry = request("PUT", ENTRY, dict(book["activity"], text="second"))["body"]
                folder = home / "backups"
                good = folder / "2000-01-01.json"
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
                        (folder / TODAY).rename(folder / f"2001-01-{i+1:02d}.json")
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
                self.assertEqual(json.loads((folder / TODAY).read_text())["entries"], [first])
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
                previous = today.rename(folder / "2000-01-01.json")
                request = self.reopen(home)
                self.assertEqual(request("PUT", ENTRY, dict(second, text="third"))["status"], 200)
                self.assertTrue(previous.is_file())
                for copy, entry, sequence in ((previous, first, 1), (today, second, 2)):
                    contents = json.loads(copy.read_bytes())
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
                self.assertEqual(json.loads((folder / TODAY).read_bytes())["entries"], [first])
                self.assertTrue(old.is_file())
                self.assertFalse((folder / "2000-01-01.json").exists())

    def test_invalid_daily_target_is_preserved_and_replaced(self):
        for damage in ("empty", "no writing", "bad field", "directory"):
            for home, request in self.stores():
                with self.subTest(store=home.name, damage=damage):
                    entry = request("PUT", ENTRY, dict(text="before", revision=0))["body"]
                    folder = home / "backups"
                    folder.mkdir(mode=0o700)
                    target = folder / TODAY
                    if damage == "directory":
                        target.mkdir()
                    elif damage == "no writing":
                        target.write_text('{"entries":[],"projects":[]}')
                    else:
                        target.write_bytes(b"" if damage == "empty" else b'{"entries":[{"text":"Private"}],"projects":[]}')
                    inode = target.stat().st_ino
                    reply = request("PUT", ENTRY, dict(entry, text="after"))
                    self.assertEqual(reply["status"], 200)
                    self.assertIn("automatic backup", reply["body"].get("backupWarning", ""))
                    self.assertTrue(any(p.stat().st_ino == inode for p in folder.iterdir() if p != target))
                    self.assertEqual(json.loads(target.read_text())["entries"], [entry])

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
                copy = json.loads((home / "backups" / TODAY).read_bytes())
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
                damaged = target.read_bytes().replace(b'"text":', b'"xxxx":')
                target.write_bytes(damaged)
                result = request("PUT", ENTRY, dict(second, text="after"))
                self.assertEqual(result["status"], 200)
                self.assertIn("automatic backup", result["body"]["backupWarning"])
                self.assertEqual(json.loads(target.read_bytes())["entries"], [second])
                [aside] = [p for p in target.parent.iterdir() if p != target]
                self.assertEqual(aside.read_bytes(), damaged)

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
                self.assertEqual(json.loads((folder / TODAY).read_text())["entries"], [first])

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
