#!/usr/bin/env python3
"""Wordhoard: a local-only writing desk. Use npm start to build and run with Python 3.9+.

Storage defaults to ~/Library/Application Support/Wordhoard. The first
change to a nonempty journal each day makes a JSON snapshot in backups/ (14
days retained). Append /revisions/list to an entry or project URL for the
saved times and /revisions/<number> to read one archived version.
To restore one, PUT its contents with the *current*
revision. Import skips existing manuscripts and dates with writing or activity.

A project PUT can include an activity entry. Both revision checks and both
writes run inside one transaction, so retrying the same request after a
network failure cannot add its words twice. Including editedChapter or
editedChapters keeps end-of-day copies independent of word totals.
"""
import argparse
from contextlib import closing, contextmanager
from datetime import date
import errno
import fcntl
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import secrets
import sqlite3
import stat
import sys
import tempfile
import threading
import time
from urllib.parse import unquote, urlsplit
from uuid import uuid4

PUBLIC = Path(__file__).resolve().parent / "public"
LEGACY_FOLDER = "750 Words Local"
RENAME_SWAP = 0x00000002  # Darwin <sys/stdio.h>
DAY = r"[0-9]{4}-[0-9]{2}-[0-9]{2}"
ENTRY_PATH = re.compile(r"/api/entries/(" + DAY + r")")
HISTORY = r"/revisions(?:/(list|[0-9]{1,16}))?"
HISTORY_PATH = re.compile(ENTRY_PATH.pattern + HISTORY)
CHAPTERS_PATH = re.compile(ENTRY_PATH.pattern + r"/chapters")
UUID4 = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
PROJECT_PATH = re.compile(r"/api/projects/(" + UUID4.pattern + r")")
PROJECT_HISTORY_PATH = re.compile(PROJECT_PATH.pattern + HISTORY)
TEXT_LIMIT = 2 * 1024 * 1024
PROJECT_LIMIT = 16 * 1024 * 1024
IMPORT_LIMIT = 64 * 1024 * 1024
MAX_TIMESTAMP = 253402300799999  # final millisecond of year 9999
MAX_DURATION = 366 * 86400000
MAX_REVISION = 2**53 - 2


def dumps(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def checked_day(value):
    if not isinstance(value, str) or not re.fullmatch(DAY, value):
        raise ValueError("Invalid date")
    date.fromisoformat(value)
    return value


def integer(value, maximum, minimum=0):
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError("Invalid integer")
    return value


def metadata(raw):
    return {
        "revision": integer(raw.get("revision", 0), MAX_REVISION),
        "updatedAt": integer(raw.get("updatedAt", int(time.time() * 1000)), MAX_TIMESTAMP),
    }


def entry_data(raw, day=None):
    """Keep only the supported fields and reject ambiguous or lossy inputs."""
    if not isinstance(raw, dict):
        raise ValueError("An entry must be an object")
    day = checked_day(day if day is not None else raw.get("date"))
    if raw.get("date", day) != day:
        raise ValueError("Date does not match URL")
    text = raw.get("text")
    if not isinstance(text, str) or len(text.encode("utf-8")) > TEXT_LIMIT:
        raise ValueError("Invalid or oversized text")

    def number(key, maximum, default=0):
        value = raw.get(key, default)
        if value is None and default is None:
            return None
        return integer(value, maximum)

    timeline = raw.get("timeline", [])
    if not isinstance(timeline, list) or len(timeline) > 5000:
        raise ValueError("Invalid timeline")
    for pair in timeline:
        if not isinstance(pair, list) or len(pair) != 2:
            raise ValueError("Expected a time and word count")
        integer(pair[0], MAX_TIMESTAMP)
        integer(pair[1], 10**7)

    entry = {
        "date": day, "text": text, **metadata(raw),
        "goal": integer(raw.get("goal", 750), 100000, 1),
        "projectWords": number("projectWords", 10**7),
        "timeline": timeline,
        "activeMs": number("activeMs", MAX_DURATION),
        "breaks": number("breaks", 10**9),
        "completedAt": number("completedAt", MAX_TIMESTAMP, None),
        "timeTo750Ms": number("timeTo750Ms", MAX_DURATION, None),
        "startedAt": number("startedAt", MAX_TIMESTAMP, None),
        "peakWords": number("peakWords", 10**7),
    }
    if "title" in raw:
        entry["title"] = title(raw)
    if "breaksAtGoal" in raw:
        entry["breaksAtGoal"] = number("breaksAtGoal", 10**9)
    for key in ("journalBulk", "projectDeficit", "legacyCredit", "entered", "projectEntered"):
        if key in raw:
            entry[key] = number(key, 10**7)
    if "projectGrowth" in raw:
        entry["projectGrowth"] = integer(raw["projectGrowth"], 10**7, -10**7)
    return entry


def checked_id(value):
    if not isinstance(value, str) or not UUID4.fullmatch(value):
        raise ValueError("Invalid ID")
    return value


def title(raw, key="title"):
    value = raw.get(key)
    if not isinstance(value, str) or len(value.encode("utf-8")) > 4096:
        raise ValueError("Invalid title")
    return value


def credit_data(raw):
    if not isinstance(raw, dict):
        raise ValueError("Invalid manuscript credit")
    credit = {"date": checked_day(raw.get("date")), "words": integer(raw.get("words"), 10**7)}
    for key in ("removed", "pasted", "cut", "entered"):
        if key in raw:
            credit[key] = integer(raw[key], 10**7)
    if "growth" in raw:
        credit["growth"] = integer(raw["growth"], 10**7, -10**7)
    for key, prefix, length in (("marks", "", 0), ("clipboard", "[0-9a-f]{16}:", 17)):
        if key in raw:
            value = raw[key]
            if not isinstance(value, str) or len(value) > 10**7 + length or not re.fullmatch(prefix + "[012]*", value):
                raise ValueError("Invalid credit marks")
            credit[key] = value
    return credit


def project_data(raw, project_id=None):
    if not isinstance(raw, dict):
        raise ValueError("Expected project")
    key = checked_id(raw.get("id"))
    if project_id is not None and key != project_id:
        raise ValueError("ID does not match URL")
    if raw.get("kind") not in ("story", "book") or type(raw.get("archived")) is not bool:
        raise ValueError("Invalid project properties")
    chapters = raw.get("chapters")
    if not isinstance(chapters, list) or len(chapters) > 10000:
        raise ValueError("Invalid chapters")
    seen = set()
    clean = []
    size = 0
    for chapter in chapters:
        if not isinstance(chapter, dict) or not isinstance(chapter.get("text"), str):
            raise ValueError("Invalid chapter")
        chapter_id = checked_id(chapter.get("id"))
        if chapter_id in seen:
            raise ValueError("Duplicate chapter ID")
        seen.add(chapter_id)
        size += len(chapter["text"].encode("utf-8"))
        if size > PROJECT_LIMIT:
            raise ValueError("Manuscript too long")
        clean_chapter = {"id": chapter_id, "title": title(chapter), "text": chapter["text"]}
        if "written" in chapter:
            # Preserve legacy chapters with negative balances when reading backups.
            clean_chapter["written"] = integer(chapter["written"], 10**7, -10**7)
        if "credit" in chapter:
            clean_chapter["credit"] = credit_data(chapter["credit"])
        clean.append(clean_chapter)
    project = {
        "id": key, "title": title(raw), "kind": raw["kind"], **metadata(raw),
        "chapters": clean, "archived": raw["archived"],
    }
    if "removedChapters" in raw:
        removed = raw["removedChapters"]
        if not isinstance(removed, list) or len(removed) > 10000:
            raise ValueError("Invalid removed chapters")
        project["removedChapters"] = []
        for chapter in removed:
            if not isinstance(chapter, dict):
                raise ValueError("Invalid removed chapter")
            chapter_id = checked_id(chapter.get("id"))
            if chapter_id in seen:
                raise ValueError("Duplicate chapter ID")
            seen.add(chapter_id)
            project["removedChapters"].append({
                "id": chapter_id, "written": integer(chapter.get("written"), 10**7),
                "credit": credit_data(chapter.get("credit")),
            })
    if "credit" in raw:
        project["credit"] = credit_data(raw["credit"])
    if "written" in raw:
        project["written"] = integer(raw["written"], 10**7)
    return project


def day_draft_data(raw):
    # A historical chapter may have since been renamed, split or removed.
    # Its backup contains the catalogue data needed to read it independently.
    if not isinstance(raw, dict):
        raise ValueError("Expected historical chapter")
    text = raw.get("text")
    if not isinstance(text, str) or len(text.encode("utf-8")) > PROJECT_LIMIT:
        raise ValueError("Invalid chapter text")
    return {
        "date": checked_day(raw.get("date")),
        "projectId": checked_id(raw.get("projectId")),
        "chapterId": checked_id(raw.get("chapterId")),
        "projectTitle": title(raw, "projectTitle"),
        "title": title(raw),
        "text": text,
        "updatedAt": integer(raw.get("updatedAt"), MAX_TIMESTAMP),
    }


def saved_version(document):
    document["updatedAt"] = int(time.time() * 1000)
    document["revision"] += 1
    return dumps(document)


def stale(document, current):
    return document["revision"] != (current["revision"] if current else 0)


class GoalChanged(ValueError):
    pass


class DifferentJournal(Exception):
    pass


def placeholder(entry):
    empty = ("text", "title", "projectWords", "journalBulk", "projectDeficit", "timeline", "activeMs",
             "breaks", "peakWords", "legacyCredit", "entered", "projectEntered", "projectGrowth")
    absent = ("startedAt", "completedAt", "timeTo750Ms", "breaksAtGoal")
    return not any(entry.get(k) for k in empty) and all(entry.get(k) is None for k in absent)


def file_info(path, *, follow=False):
    # Path.exists() can hide permission errors. Only ENOENT means absent.
    try:
        return path.stat() if follow else path.lstat()
    except FileNotFoundError:
        return None


def backup_files(folder):
    if file_info(folder) is None:
        return []
    return sorted(p for p in folder.iterdir() if re.fullmatch(DAY + r"\.json", p.name))


def existing_journal(path):
    info = file_info(path)
    if info is None:
        copies = backup_files(path.parent / "backups")
        sidecars = ("-wal", "-shm", "-journal")
        if not copies and not any(file_info(path.with_name(path.name + suffix)) for suffix in sidecars):
            return False
        # Another launch may have published the journal and started a write.
        info = file_info(path)
        if info is None:
            hint = f"Newest backup is backups/{copies[-1].name}." if copies else "Keep the SQLite temporary files."
            raise ValueError(f"Missing journal.sqlite3 in {path.parent}. {hint} Restore the journal before restarting.")
    if stat.S_ISLNK(info.st_mode):
        raise PermissionError("The journal database cannot be a symbolic link")
    if not stat.S_ISREG(info.st_mode) or not info.st_size:
        raise ValueError(f"The journal at {path} is empty or is not a regular file.")
    return True


def inside_public(directory, public):
    # The same directory can have several spellings on a case-insensitive volume.
    for ancestor in (directory, *directory.parents):
        try:
            if os.path.samefile(ancestor, public):
                return True
        except FileNotFoundError:
            continue
    return False


def check_outside_public(home, public=None):
    if inside_public(home, public or PUBLIC):
        raise ValueError("Choose a private WORDS_HOME outside public/")


def check_journal_schema(db, path, *, opening=True):
    # Column name, declared type and position in the primary key (0 for non-keys).
    tables = {
        "entries": ["day TEXT 1", "body TEXT 0"],
        "revisions": ["day TEXT 1", "revision INTEGER 2", "body TEXT 0"],
        "settings": ["name TEXT 1", "value INTEGER 0"],
        "projects": ["id TEXT 1", "body TEXT 0"],
        "day_drafts": ["day TEXT 1", "projectId TEXT 2", "chapterId TEXT 3", "body TEXT 0"],
        "project_revisions": ["id TEXT 1", "revision INTEGER 2", "body TEXT 0"],
    }
    error = sqlite3.DatabaseError(f"Unrecognized journal database at {path}.")
    for table, expected in tables.items():
        rows = db.execute("SELECT name,type,pk,hidden FROM pragma_table_xinfo(?) ORDER BY cid", (table,))
        columns = [f"{name} {kind} {pk}" if not hidden else None for name, kind, pk, hidden in rows]
        if opening and not columns and table != "entries":
            continue  # Older journals may only have entries.
        if columns != expected:
            raise error
    if opening:
        for day, body in db.execute("SELECT day,body FROM entries"):
            try:
                if not isinstance(body, str) or entry_data(json.loads(body))["date"] != day:
                    raise error
            except (ValueError, RecursionError):
                raise error from None


class Journal:
    def __init__(self, home, moved=False, *, public=None):
        self.imports = {}
        self.import_lock = threading.Lock()
        self._moved = moved
        self._notice_lock = threading.Lock()
        # A dangling link, even above a new directory, is not a fresh install.
        ancestor = home
        while file_info(ancestor) is None:
            ancestor = ancestor.parent
        if file_info(ancestor, follow=True) is None:
            raise ValueError(f"The journal link at {ancestor} has no target.")
        check_outside_public(home.resolve(), public)
        home.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.home = home.resolve(strict=True)
        check_outside_public(self.home, public)
        if self.home.stat().st_mode & 0o077:
            raise PermissionError("The journal directory must be private (mode 700)")
        self.path = self.home / "journal.sqlite3"
        if not existing_journal(self.path):
            # Publish only a complete, closed database. link() cannot replace a
            # journal that another launch has just published in this WORDS_HOME.
            fd, temporary = tempfile.mkstemp(dir=self.home)
            os.close(fd)
            try:
                self._create_schema(Path(temporary))
                # Keep any backups that appeared during initialization out of rotation.
                protected = set(backup_files(self.home / "backups"))
                try:
                    os.link(temporary, self.path)
                    self._protected_backups = protected
                    return
                except FileExistsError:
                    if not existing_journal(self.path):
                        raise
            finally:
                os.unlink(temporary)
        self._protected_backups = set()
        self._create_schema(self.path, existing=True)

    def _create_schema(self, path, *, existing=False):
        with closing(self.connect(path)) as db:
            if existing:
                check_journal_schema(db, path)
                path.chmod(0o600)
            db.executescript("""
                CREATE TABLE IF NOT EXISTS entries (
                    day TEXT PRIMARY KEY, body TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS revisions (
                    day TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL,
                    PRIMARY KEY (day,revision)
                );
                CREATE TABLE IF NOT EXISTS settings (
                    name TEXT PRIMARY KEY, value INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS projects (
                    id TEXT PRIMARY KEY, body TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS day_drafts (
                    day TEXT NOT NULL, projectId TEXT NOT NULL, chapterId TEXT NOT NULL,
                    body TEXT NOT NULL, PRIMARY KEY (day,projectId,chapterId)
                );
                CREATE TABLE IF NOT EXISTS project_revisions (
                    id TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL,
                    PRIMARY KEY (id,revision)
                );
                CREATE INDEX IF NOT EXISTS revisions_time
                    ON revisions(day,revision,json_extract(body,'$.updatedAt'));
                CREATE INDEX IF NOT EXISTS project_revisions_time
                    ON project_revisions(id,revision,json_extract(body,'$.updatedAt'));
            """)
            # SQLite stores a hyphenated UUID as text even with INTEGER affinity.
            # Concurrent first launches must both adopt the winning insert.
            identity = self.stored_id(db)
            if identity is None:
                with db:
                    db.execute("INSERT OR IGNORE INTO settings (name,value) VALUES ('journalId',?)", (str(uuid4()),))
                identity = self.stored_id(db)
            if not isinstance(identity, str) or not UUID4.fullmatch(identity):
                raise sqlite3.DatabaseError("Invalid journal ID")
            self.journal_id = identity

    @staticmethod
    def stored_id(db):
        row = db.execute("SELECT value FROM settings WHERE name='journalId'").fetchone()
        return row[0] if row else None

    def check_identity(self, db):
        if self.stored_id(db) != self.journal_id:
            raise DifferentJournal()

    def health(self):
        with self.reader():
            return {"app": "wordhoard", "journalId": self.journal_id}

    def connect(self, path=None, *, check_same_thread=True):
        # A missing path during a later save must never create another database.
        path = path or self.path
        if path.is_symlink():
            raise PermissionError("The journal database cannot be a symbolic link")
        return sqlite3.connect(path.as_uri() + "?mode=rw", uri=True, timeout=15, check_same_thread=check_same_thread)

    @staticmethod
    def configured_goal(db):
        row = db.execute("SELECT value FROM settings WHERE name='goal'").fetchone()
        return row[0] if row else None

    @contextmanager
    def reader(self):
        # The identity and the requested data must come from one SQLite snapshot.
        with closing(self.connect()) as db, db:
            db.execute("BEGIN")
            self.check_identity(db)
            yield db

    @contextmanager
    def writer(self):
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            check_journal_schema(db, self.path, opening=False)
            self.check_identity(db)
            yield db

    def settings(self, include_notice=False):
        with self.reader() as db:
            goal = self.configured_goal(db)
        result = {"goal": goal} if goal is not None else {}
        if include_notice:
            with self._notice_lock:
                if self._moved:
                    result["moved"] = True
                    self._moved = False
        return result

    def changed_goal(self, db, raw, entry, current):
        # A blank day has no revision to invalidate when another window sets a goal.
        if raw.get("checkGoal") is True and entry and not current and entry["date"] == date.today().isoformat():
            goal = self.configured_goal(db) or 750
            if goal != entry["goal"]:
                return goal
        return None

    def set_goal(self, raw):
        if not isinstance(raw, dict):
            raise ValueError("Expected settings")
        goal = integer(raw.get("goal"), 100000, 1)
        dated = "date" in raw or "revision" in raw
        day = checked_day(raw.get("date")) if dated else date.today().isoformat()
        revision = integer(raw.get("revision"), MAX_REVISION) if dated else 0
        with self.writer() as db:
            entry = self.current_entry(db, day)
            if revision != (entry["revision"] if entry else 0):
                return 409, {"entry": entry}
            if entry and entry["goal"] != goal:
                self.snapshot(db)
                # A peak may still earn the new goal, but its timing is unknown.
                previous = entry
                entry = dict(entry, goal=goal, completedAt=None, timeTo750Ms=None)
                entry.pop("breaksAtGoal", None)
                self.write_entry(db, entry, previous)
            db.execute("INSERT OR REPLACE INTO settings (name,value) VALUES ('goal',?)", (goal,))
        return 200, {"goal": goal, "entry": entry} if dated else {"goal": goal}

    def history(self, key, selection, project=False):
        table, column = ("project_revisions", "id") if project else ("revisions", "day")
        with self.reader() as db:
            if selection == "list":
                rows = db.execute(f"""
                    SELECT revision, json_extract(body,'$.updatedAt') FROM {table} INDEXED BY {table}_time
                    WHERE {column}=? ORDER BY revision DESC
                """, (key,))
                return {"versions": [{"revision": rev, "updatedAt": stamp or 0} for rev, stamp in rows]}
            sql = f"SELECT body FROM {table} WHERE {column}=?"
            rows = db.execute(sql + " AND revision=?", (key, selection)) if selection else db.execute(
                sql + " ORDER BY revision DESC", (key,))
            if project:
                return {"projects": [json.loads(body) for (body,) in rows]}
            return {"entries": [entry_data(json.loads(body)) for (body,) in rows]}

    def read(self, day=None, selection=None):
        if day is not None:
            return self.history(checked_day(day), selection)
        with self.reader() as db:
            return {"entries": self.all_entries(db)}

    @staticmethod
    def all_entries(db):
        rows = db.execute("SELECT body FROM entries ORDER BY day DESC")
        # Older journals have no timeline, project credit or custom goal.
        return [entry_data(json.loads(body)) for (body,) in rows]

    def projects(self, project_id=None, selection=None):
        if project_id is not None:
            return self.history(checked_id(project_id), selection, project=True)
        with self.reader() as db:
            return {"projects": self.all_projects(db)}

    @staticmethod
    def all_projects(db):
        projects = [json.loads(body) for (body,) in db.execute("SELECT body FROM projects")]
        projects.sort(key=lambda project: project["updatedAt"], reverse=True)
        return projects

    @staticmethod
    def all_drafts(db):
        # A save inserts drafts in manuscript order. Keep that order for ties
        # in history and in backups, which import replays in array order.
        rows = db.execute("SELECT body FROM day_drafts ORDER BY day,projectId,rowid")
        return [json.loads(body) for (body,) in rows]

    def backup(self):
        # A concurrent save must appear in every section or in none of them.
        with self.reader() as db:
            return {"entries": self.all_entries(db), "projects": self.all_projects(db),
                    "dayDrafts": self.all_drafts(db)}

    def day_drafts(self, day=None):
        with self.reader() as db:
            if day is None:
                return {"dayDrafts": self.all_drafts(db)}
            rows = db.execute(
                "SELECT body FROM day_drafts WHERE day=? ORDER BY projectId,rowid",
                (checked_day(day),),
            )
            chapters = [json.loads(body) for (body,) in rows]
            for chapter in chapters:
                del chapter["date"]
            chapters.sort(key=lambda c: c["updatedAt"])
            return {"chapters": chapters}

    @staticmethod
    def write_day_draft(db, draft):
        db.execute(
            "INSERT OR REPLACE INTO day_drafts (day,projectId,chapterId,body) VALUES (?,?,?,?)",
            (draft["date"], draft["projectId"], draft["chapterId"], dumps(draft)),
        )

    def snapshot(self, db):
        """Called inside the write transaction, before the first change."""
        folder = self.home / "backups"
        target = folder / (date.today().isoformat() + ".json")
        if folder.is_symlink() or target.is_symlink():
            raise PermissionError("Journal backups cannot be symbolic links")
        if target.exists() or not db.execute(
            "SELECT 1 FROM entries UNION ALL SELECT 1 FROM projects UNION ALL SELECT 1 FROM day_drafts LIMIT 1"
        ).fetchone():
            return
        folder.mkdir(mode=0o700, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=folder)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as file:
                sections = [
                    ('{"entries":[', "SELECT body FROM entries ORDER BY day"),
                    ('],"projects":[', "SELECT body FROM projects ORDER BY id"),
                ]
                if db.execute("SELECT 1 FROM day_drafts LIMIT 1").fetchone():
                    sections.append(('],"dayDrafts":[', "SELECT body FROM day_drafts ORDER BY day,projectId,rowid"))
                for prefix, query in sections:
                    file.write(prefix)
                    for i, (body,) in enumerate(db.execute(query)):
                        if i:
                            file.write(",")
                        file.write(body)
                file.write("]}\n")
                file.flush()
                os.fsync(file.fileno())
            os.replace(tmp, target)
        finally:
            Path(tmp).unlink(missing_ok=True)
        copies = [p for p in backup_files(folder) if p not in self._protected_backups]
        for old in copies[:-14]:
            old.unlink()

    @staticmethod
    def current_entry(db, day):
        row = db.execute("SELECT body FROM entries WHERE day=?", (day,)).fetchone()
        return entry_data(json.loads(row[0])) if row else None

    @staticmethod
    def archive(db, key, revision, body, project=False):
        table, column = ("project_revisions", "id") if project else ("revisions", "day")
        db.execute(f"INSERT INTO {table} ({column},revision,body) VALUES (?,?,?)", (key, revision, body))
        # Use the time index so autosave never parses every previous manuscript.
        # Keep the opening copy even when work resumes after a long gap.
        # Group days locally but use elapsed time for ten-minute intervals
        # so both occurrences of an hour survive when clocks go back.
        db.execute(f"""
            WITH versions AS (
                SELECT revision, json_extract(body,'$.updatedAt') / 1000 AS stamp
                FROM {table} INDEXED BY {table}_time WHERE {column}=?
            ), recent AS (SELECT revision FROM versions ORDER BY revision DESC LIMIT 5),
            dated AS (SELECT revision, date(stamp,'unixepoch','localtime') AS saved, stamp/600 AS slot FROM versions)
            DELETE FROM {table} WHERE {column}=? AND revision IN (
                SELECT revision FROM versions
                EXCEPT SELECT revision FROM recent
                EXCEPT SELECT min(revision) FROM dated WHERE saved=date('now','localtime') GROUP BY slot
                EXCEPT SELECT max(revision) FROM dated WHERE saved BETWEEN
                    date('now','localtime','-30 days') AND date('now','localtime','-1 day') GROUP BY saved
                EXCEPT SELECT max(revision) FROM dated WHERE saved<date('now','localtime')
            )
        """, (key, key))

    @staticmethod
    def write_entry(db, entry, current):
        day = entry["date"]
        if current and (current["text"] != entry["text"] or current.get("title") != entry.get("title")):
            Journal.archive(db, day, current["revision"], dumps(current))
        db.execute("INSERT OR REPLACE INTO entries (day,body) VALUES (?,?)", (day, saved_version(entry)))

    def save(self, day, raw):
        entry = entry_data(raw, day)
        if "revision" not in raw:
            raise ValueError("Missing revision")
        with self.writer() as db:
            current = self.current_entry(db, day)
            if stale(entry, current):
                return 409, {"entry": current}
            goal = self.changed_goal(db, raw, entry, current)
            if goal is not None:
                return 412, {"goal": goal}
            self.snapshot(db)
            self.write_entry(db, entry, current)
        return 200, entry

    def save_project(self, project_id, raw):
        project = project_data(raw, project_id)
        activity = entry_data(raw["activity"]) if "activity" in raw else None
        edited = []
        if "editedChapter" in raw or "editedChapters" in raw:
            if "editedChapter" in raw and "editedChapters" in raw:
                raise ValueError("Ambiguous edited chapters")
            ids = raw.get("editedChapters", [raw.get("editedChapter")])
            if activity is None or not isinstance(ids, list) or not 1 <= len(ids) <= len(project["chapters"]):
                raise ValueError("Expected edited chapters and daily activity")
            selected = {checked_id(key) for key in ids}
            edited = [c for c in project["chapters"] if c["id"] in selected]
            if len(edited) != len(ids):
                raise ValueError("Invalid or duplicate edited chapter")
        if "revision" not in raw or (activity and "revision" not in raw["activity"]):
            raise ValueError("Missing revision")
        with self.writer() as db:
            row = db.execute("SELECT body FROM projects WHERE id=?", (project_id,)).fetchone()
            current = json.loads(row[0]) if row else None
            previous = self.current_entry(db, activity["date"]) if activity else None
            if stale(project, current) or (activity and stale(activity, previous)):
                conflict = {"project": current}
                if activity:
                    conflict["entry"] = previous
                return 409, conflict
            goal = self.changed_goal(db, raw, activity, previous)
            if goal is not None:
                return 412, {"goal": goal}
            self.snapshot(db)
            if current:
                self.archive(db, project_id, current["revision"], row[0], project=True)
            db.execute("INSERT OR REPLACE INTO projects (id,body) VALUES (?,?)", (project_id, saved_version(project)))
            if activity:
                self.write_entry(db, activity, previous)
                # Restores replace the affected drafts together. A chapter
                # deletion sends only activity and keeps the last dated copy.
                if current and "editedChapters" in raw:
                    removed = {c["id"] for c in current["chapters"]} - {c["id"] for c in project["chapters"]}
                    db.executemany("DELETE FROM day_drafts WHERE day=? AND projectId=? AND chapterId=?",
                                   ((activity["date"], project_id, key) for key in removed))
                for chapter in edited:
                    self.write_day_draft(db, {
                        "date": activity["date"], "projectId": project_id, "chapterId": chapter["id"],
                        "projectTitle": project["title"], "title": chapter["title"],
                        "text": chapter["text"], "updatedAt": project["updatedAt"],
                    })
                project["activity"] = activity  # Response only. Never copy journal text into a manuscript.
        return 200, project

    def import_connection(self, key, index, total):
        # One request at a time owns each connection. Its private TEMP tables
        # survive between batches without leaving a transaction or lock open.
        with self.import_lock:
            prior = self.imports.pop(key, None)
        if prior:
            db, next_index, expected, timer = prior
            timer.cancel()
            if index and (index, total) == (next_index, expected):
                return db
            db.close()
        if index:
            raise ValueError("Missing or out-of-order import batch")
        db = self.connect(check_same_thread=False)
        try:
            for table in ("entries", "projects", "day_drafts"):
                db.execute(f"CREATE TEMP TABLE incoming_{table} AS SELECT * FROM {table} LIMIT 0")
            db.execute("CREATE INDEX temp.incoming_days ON incoming_entries(day)")
            return db
        except sqlite3.Error:
            db.close()
            raise

    def keep_import(self, key, db, index, total):
        def expire():
            with self.import_lock:
                pending = self.imports.get(key)
                if pending and pending[3] is timer:
                    del self.imports[key]
                    db.close()

        timer = threading.Timer(60, expire)
        timer.daemon = True
        with self.import_lock:
            if key in self.imports:
                raise ValueError("Duplicate import batch")
            self.imports[key] = db, index + 1, total, timer
            timer.start()

    def import_entries(self, data):
        if not isinstance(data, dict) or not isinstance(data.get("entries"), list):
            raise ValueError("Expected entries array")
        if not isinstance(data.get("projects", []), list):
            raise ValueError("Expected projects array")
        if not isinstance(data.get("dayDrafts", []), list):
            raise ValueError("Expected dayDrafts array")
        key, index, total = None, 0, 1
        if "batch" in data:
            batch = data["batch"]
            if not isinstance(batch, dict):
                raise ValueError("Expected batch information")
            key = checked_id(batch.get("id"))
            total = integer(batch.get("total"), MAX_REVISION, 1)
            index = integer(batch.get("index"), total - 1)

        db = self.import_connection(key, index, total)
        try:
            with db:
                for raw in data["entries"]:
                    entry = entry_data(raw)
                    entry["revision"] = 1
                    # An inferred goal must still match at publication. An
                    # explicit goal from a backup always belongs to that day.
                    if "goal" not in raw:
                        del entry["goal"]
                    elif raw.get("plainText") is True:
                        entry["expectedGoal"] = entry.pop("goal")
                    db.execute("INSERT INTO incoming_entries (day,body) VALUES (?,?)", (entry["date"], dumps(entry)))
                for raw in data.get("projects", []):
                    project = project_data(raw)
                    project["revision"] = 1
                    db.execute("INSERT INTO incoming_projects (id,body) VALUES (?,?)", (project["id"], dumps(project)))
                for raw in data.get("dayDrafts", []):
                    draft = day_draft_data(raw)
                    db.execute("INSERT INTO incoming_day_drafts (day,projectId,chapterId,body) VALUES (?,?,?,?)",
                               (draft["date"], draft["projectId"], draft["chapterId"], dumps(draft)))
            if index + 1 < total:
                self.keep_import(key, db, index, total)
                db = None
                return dict(imported=0, skipped=0, projectsImported=0, projectsSkipped=0,
                            dayDraftsImported=0, dayDraftsSkipped=0)

            return self.publish_import(db, "projects" in data or bool(key), "dayDrafts" in data or bool(key))
        finally:
            if db is not None:
                db.close()

    def publish_import(self, db, projects, drafts):
        # Recheck duplicates under the writer lock, including any changes
        # made while uploading. Snapshot once, before the first new row.
        changed = False

        def publish(table, keys):
            nonlocal changed
            count = db.execute(f"SELECT count(*) FROM incoming_{table}").fetchone()[0]
            if not count:
                return 0, 0
            if not changed:
                unseen = f"""
                    SELECT 1 FROM incoming_{table} LEFT JOIN {table} USING ({keys})
                    WHERE {table}.rowid IS NULL LIMIT 1
                """
                if not db.execute(unseen).fetchone():
                    return 0, count
                self.snapshot(db)
                changed = True
            added = db.execute(f"""
                INSERT INTO {table} ({keys},body) SELECT {keys},body FROM incoming_{table} ORDER BY rowid
                ON CONFLICT ({keys}) DO NOTHING
            """).rowcount
            return added, count - added

        with db:
            db.execute("BEGIN IMMEDIATE")
            check_journal_schema(db, self.path, opening=False)
            self.check_identity(db)
            replacements = self.import_days(db)
            if replacements:
                self.snapshot(db)
                changed = True
                for day, revision, goal in replacements:
                    db.execute("""
                        UPDATE incoming_entries
                        SET body=json_remove(json_set(body,'$.revision',?,'$.goal',?),'$.expectedGoal')
                        WHERE day=?
                    """, (revision + 1, goal, day))
                    db.execute("DELETE FROM entries WHERE day=?", (day,))
            imported, skipped = publish("entries", "day")
            report = dict(imported=imported, skipped=skipped)
            if projects:
                report["projectsImported"], report["projectsSkipped"] = publish("projects", "id")
            if drafts:
                report["dayDraftsImported"], report["dayDraftsSkipped"] = publish("day_drafts", "day,projectId,chapterId")
            return report

    def import_days(self, db):
        # Resolve inferred goals and fill structural placeholders under the
        # writer lock. The first occurrence of each date wins, as in publish().
        rows = db.execute("""
            SELECT i.body FROM incoming_entries i LEFT JOIN entries e USING(day)
            WHERE (json_extract(e.body,'$.text')='' OR (e.day IS NULL AND json_type(i.body,'$.goal') IS NULL))
              AND i.rowid IN (SELECT min(rowid) FROM incoming_entries GROUP BY day)
        """)
        replacements = []
        today = date.today().isoformat()
        for (body,) in rows:
            incoming = json.loads(body)
            day = incoming["date"]
            current = self.current_entry(db, day)
            if current and (not placeholder(current) or placeholder(incoming)):
                continue
            goal = incoming.get("goal")
            if goal is None:
                goal = current["goal"] if current else 750
                if not current and day == today:
                    goal = self.configured_goal(db) or 750
                if incoming.get("expectedGoal", goal) != goal:
                    raise GoalChanged("The daily goal changed. Try again to use the new goal.")
            replacements.append((day, current["revision"] if current else 0, goal))
        return replacements


class LocalServer(ThreadingHTTPServer):
    def __init__(self, port, home=None, public=PUBLIC):
        self.public = public.resolve()
        self.home = home if home is not None else launch_home()
        self._default_home = home is None
        self._journal = None
        self._open_lock = threading.Lock()
        self.key = secrets.token_hex(32)
        # An older server may still own the port. Bind before touching the journal.
        super().__init__(("127.0.0.1", port), Handler)
        try:
            if self._default_home:
                # Finish migration before publishing the launch key. A folder
                # conflict must still reach the launcher with both paths.
                self._journal = open_journal(self.public)
            else:
                check_outside_public(home.resolve(), self.public)
        except PermissionError:
            pass  # The recovery page can retry after permissions are repaired.
        except BaseException:
            self.server_close()
            raise

    @property
    def journal(self):
        # Serve the recovery page even when storage is unavailable. Startup
        # reads run concurrently, and only a successful open is shared.
        with self._open_lock:
            if self._journal is None:
                self._journal = (open_journal(self.public) if self._default_home
                                 else Journal(self.home, public=self.public))
            return self._journal


class Handler(BaseHTTPRequestHandler):
    server_version = "Wordhoard"
    sys_version = ""
    timeout = 20

    def log_request(self, *args):
        pass  # Keep journal dates and search strings out of access logs.

    def trusted(self):
        hosts = self.headers.get_all("Host", [])
        port = self.server.server_port
        if hosts not in ([f"127.0.0.1:{port}"], [f"localhost:{port}"]):
            return False
        # A link from a chat or browser extension is a cross-site navigation.
        # Only the public HTML shell can be opened this way. Journal API calls
        # and all writes must still originate from this exact loopback origin.
        if self.command == "GET" and self.path.split("?", 1)[0] in ("/", "/index.html"):
            return True
        origins = self.headers.get_all("Origin", [])
        if origins and origins != ["http://" + hosts[0]]:
            return False
        return self.headers.get("Sec-Fetch-Site", "none") in ("same-origin", "none")

    def authorized(self):
        keys = self.headers.get_all("X-Wordhoard-Key", [])
        return len(keys) == 1 and secrets.compare_digest(
            keys[0].strip(" \t").encode("latin1"), self.server.key.encode("ascii"))

    def reply(self, status, body, mime=None, headers=None):
        if mime is None:
            mime = "application/json; charset=utf-8"
            body = dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", (
            "default-src 'self'; connect-src 'self'; base-uri 'none'; "
            "frame-ancestors 'none'; form-action 'none'; object-src 'none'; "
            "style-src 'self' 'unsafe-inline'; font-src 'self' data:; "
            "img-src 'self' data: blob:; media-src 'self' blob: data:; worker-src 'self' blob:"
        ))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_asset(self, body, mime):
        # Audio needs byte ranges: WebKit won't play or seek media without them.
        size = len(body)
        match = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers.get("Range", "").strip())
        if not match or not (match[1] or match[2]):
            return self.reply(200, body, mime, {"Accept-Ranges": "bytes"})
        if match[1]:
            start = int(match[1])
            end = min(int(match[2]), size - 1) if match[2] else size - 1
        else:
            start, end = max(0, size - int(match[2])), size - 1
        if start >= size or start > end:
            return self.reply(416, b"", "text/plain; charset=utf-8", {"Content-Range": f"bytes */{size}"})
        return self.reply(206, body[start:end + 1], mime,
                          {"Accept-Ranges": "bytes", "Content-Range": f"bytes {start}-{end}/{size}"})

    def asset(self, path):
        name = "index.html" if path == "/" else unquote(path[1:], errors="strict")
        if (not name or name.startswith("/") or "\0" in name or "\\" in name or
                any(part.startswith(".") for part in name.split("/"))):
            return None
        try:
            file = (self.server.public / name).resolve(strict=True)
            parts = file.relative_to(self.server.public).parts
        except (OSError, ValueError, RuntimeError):  # Missing, outside public, or a symlink cycle.
            return None
        if (any(part.startswith(".") for part in parts) or not file.is_file()
                or not inside_public(file.parent, self.server.public)):
            return None
        mime = mimetypes.guess_type(str(file))[0] or "application/octet-stream"
        if file.suffix in (".js", ".mjs"):
            mime = "text/javascript; charset=utf-8"
        return file.read_bytes(), mime

    def dispatch(self):
        if not self.trusted():
            return self.reply(403, {"error": "Only same-origin local access is allowed."})
        try:
            path = urlsplit(self.path).path
            if path.startswith("/api/") and not self.authorized():
                return self.reply(403, {"error": "Reopen Wordhoard using the current launch link."})
            if path.startswith("/api/") and path != "/api/health":
                expected = self.headers.get_all("X-Wordhoard-Journal", [])
                if expected and expected != [self.server.journal.journal_id]:
                    raise DifferentJournal()
            if self.command in ("GET", "HEAD"):
                if path == "/api/health":
                    return self.reply(200, self.server.journal.health())
                if path == "/api/settings":
                    return self.reply(200, self.server.journal.settings(include_notice=self.command == "GET"))
                if path == "/api/backup":
                    return self.reply(200, self.server.journal.backup())
                if path == "/api/entries":
                    return self.reply(200, self.server.journal.read())
                if path == "/api/day-drafts":
                    return self.reply(200, self.server.journal.day_drafts())
                chapters = CHAPTERS_PATH.fullmatch(path)
                if chapters:
                    return self.reply(200, self.server.journal.day_drafts(chapters[1]))
                history = HISTORY_PATH.fullmatch(path)
                if history:
                    return self.reply(200, self.server.journal.read(history[1], history[2]))
                if path == "/api/projects":
                    return self.reply(200, self.server.journal.projects())
                history = PROJECT_HISTORY_PATH.fullmatch(path)
                if history:
                    return self.reply(200, self.server.journal.projects(history[1], history[2]))
                if not path.startswith("/api/"):
                    asset = self.asset(path)
                    if asset:
                        return self.send_asset(*asset)
            else:
                save = ENTRY_PATH.fullmatch(path) if self.command == "PUT" else None
                manuscript = PROJECT_PATH.fullmatch(path) if self.command == "PUT" else None
                importing = self.command == "POST" and path == "/api/import"
                settings = self.command == "PUT" and path == "/api/settings"
                if save or manuscript or importing or settings:
                    if self.headers.get_content_type() != "application/json":
                        return self.reply(415, {"error": "Send application/json."})
                    if "Transfer-Encoding" in self.headers or len(self.headers.get_all("Content-Length", [])) != 1:
                        return self.reply(400, {"error": "Expected one Content-Length."})
                    size = int(self.headers["Content-Length"])
                    limit = 6 * TEXT_LIMIT + 256 * 1024 if save else IMPORT_LIMIT
                    if size < 0 or size > (4096 if settings else limit):
                        return self.reply(413, {"error": "Request too large."})
                    raw = self.rfile.read(size)
                    if len(raw) != size:
                        raise ValueError("Truncated request")
                    data = json.loads(raw.decode("utf-8"))
                    if settings:
                        return self.reply(*self.server.journal.set_goal(data))
                    if save:
                        return self.reply(*self.server.journal.save(save[1], data))
                    if manuscript:
                        return self.reply(*self.server.journal.save_project(manuscript[1], data))
                    return self.reply(200, self.server.journal.import_entries(data))
            self.reply(404, {"error": "Not found."})
        except DifferentJournal:
            self.reply(403, {"error": "This is a different journal", "differentJournal": True})
        except GoalChanged as error:
            self.reply(400, {"error": str(error)})
        except (ValueError, RecursionError):
            self.reply(400, {"error": "Invalid JSON, date or field values."})
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except (OSError, sqlite3.Error):
            self.reply(500, {"error": "Could not read or write the local files."})

    do_GET = do_HEAD = do_PUT = do_POST = do_OPTIONS = dispatch


def check_previous_journal(old):
    path = old / "journal.sqlite3"
    if not existing_journal(path):
        return
    # Read the live WAL, too. SQLite can skip CHECK constraints in read-only
    # mode, so open without CREATE and restrict this connection to queries.
    with closing(sqlite3.connect(path.as_uri() + "?mode=rw", uri=True, timeout=15)) as db:
        db.execute("PRAGMA query_only=ON")
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise sqlite3.DatabaseError(f"Journal integrity check failed at {path}.")
        check_journal_schema(db, path)


def swap_folders(old, home):
    try:
        import ctypes
        renamex_np = ctypes.CDLL(None, use_errno=True).renamex_np
    except (ImportError, AttributeError):
        raise OSError(errno.ENOTSUP, "renamex_np is unavailable") from None
    renamex_np.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint)
    renamex_np.restype = ctypes.c_int
    if renamex_np(os.fsencode(old), os.fsencode(home), RENAME_SWAP) != 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))


def is_self_link(home, info):
    return info is not None and stat.S_ISLNK(info.st_mode) and os.readlink(home) == home.name


def checked_folder(folder, public):
    directory = folder.stat()
    if not stat.S_ISDIR(directory.st_mode):
        raise ValueError(f"Expected a journal folder at {folder}.")
    if directory.st_mode & 0o077:
        raise PermissionError("The journal directory must be private (mode 700)")
    target = folder.resolve(strict=True)
    check_outside_public(target, public)
    check_previous_journal(target)
    return target


def move_folder(old, home, public=None):
    conflict = ("Found two journal folders. Wordhoard opened neither. "
                f"Check both paths before restarting.\n{old}\n{home}")
    previous, current = file_info(old), file_info(home)
    if previous is not None and stat.S_ISDIR(previous.st_mode) and is_self_link(home, current):
        home.unlink()  # A crash left the swap unperformed. Start over under the lock.
        current = None
    if current is not None and previous is not None:
        target = file_info(old, follow=True)
        current = file_info(home, follow=True)
        if (target is None or current is None or not stat.S_ISDIR(current.st_mode)
                or not os.path.samestat(current, target)):
            raise ValueError(conflict)
        return home, False
    if previous is None:
        # An older app ignores our lock. Reserve its name before publishing a database.
        if current is None:
            check_outside_public(home.parent.resolve(strict=True), public)
            home.mkdir(mode=0o700)
        else:
            checked_folder(home, public)
        try:
            os.symlink(home.name, old)
        except FileExistsError:
            raise ValueError(conflict) from None
        return home, False

    linked = stat.S_ISLNK(previous.st_mode)
    target = checked_folder(old, public)

    def fallback(error):
        if file_info(home) is not None or not os.path.samestat(previous, old.lstat()):
            raise error
        print(f"Wordhoard could not rename the journal folder. Using the previous folder. {error}", file=sys.stderr)
        return old, False

    # Older copies ignore our lock. A gap at the old name could break SQLite
    # journal deletion or let a fresh launch create a second database. Prepare
    # the relative link at the unused new name, where it points to itself.
    # One atomic swap keeps the old name working for open files and new connections.
    try:
        os.symlink(target if linked else home.name, home)
    except OSError as error:
        return fallback(error)
    if linked:  # Both links now point to the writer's chosen location.
        return home, False
    try:
        swap_folders(old, home)
    except OSError as error:
        if is_self_link(home, file_info(home)):
            home.unlink()
        return fallback(error)
    return home, True


def launch_home():
    # Discover the launch key without opening or migrating a journal.
    if "WORDS_HOME" in os.environ:
        if not os.environ["WORDS_HOME"]:
            raise ValueError("Set WORDS_HOME to a private folder or unset it.")
        return Path(os.environ["WORDS_HOME"]).expanduser()
    return Path.home() / "Library/Application Support/Wordhoard"


def open_journal(public=None):
    home = launch_home()
    if "WORDS_HOME" in os.environ:
        return Journal(home, public=public)

    support = home.parent
    support.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Both versions lock the same parent through initialization. A retry cannot
    # rename the folder between a failed attempt and opening the previous path.
    fd = os.open(support, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        home, moved = move_folder(support / LEGACY_FOLDER, home, public)
        return Journal(home, moved=moved, public=public)
    finally:
        os.close(fd)


def launch_url(port, key):
    return f"http://127.0.0.1:{port}/#key={key}"


def launch_files(home, port, create=False):
    # A broken journal directory must never hold a launch key. The fallback
    # stays discoverable after permissions change, even before the next read.
    uid = os.getuid()
    runtime = Path(tempfile.gettempdir()) / f".wordhoard-{uid}"
    name = hashlib.sha256(os.fsencode(home.absolute())).hexdigest()
    for token in (home / f".launch-{port}", runtime / f"{name}-{port}"):
        folder = token.parent
        try:
            if create:
                if inside_public(folder.resolve(), PUBLIC):
                    continue
                # Never create the new journal name after a failed swap.
                if folder == runtime:
                    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
            info = folder.lstat()
        except (OSError, RuntimeError):
            continue
        if stat.S_ISDIR(info.st_mode) and info.st_uid == uid and stat.S_IMODE(info.st_mode) == 0o700:
            yield token


@contextmanager
def published_url(server):
    # Replace a stale token atomically. Never truncate a file reached through
    # a link, and never let a second invocation read a partially written URL.
    for token in launch_files(server.home, server.server_port, create=True):
        try:
            file = tempfile.NamedTemporaryFile(mode="w", dir=token.parent, delete=False)
            break
        except OSError:
            continue
    else:
        raise PermissionError("Could not store the private launch key")
    with file:
        path = Path(file.name)
        try:
            fcntl.flock(file, fcntl.LOCK_EX)
            file.write(server.key)
            file.flush()
            path = path.replace(token)
            yield launch_url(server.server_port, server.key)
        finally:
            path.unlink(missing_ok=True)


def running_url(home, port):
    # The launcher can reopen a running server without asking any process
    # listening on the port for a URL. An unlocked file is a stale launch.
    for token in launch_files(home, port):
        try:
            fd = os.open(token, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(fd, "rb") as file:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                    continue
                try:
                    fcntl.flock(file, fcntl.LOCK_SH | fcntl.LOCK_NB)
                except BlockingIOError:
                    key = file.read(65)
                    if re.fullmatch(b"[0-9a-f]{64}", key):
                        return launch_url(port, key.decode("ascii"))
        except OSError:
            continue
    return None


def main():
    parser = argparse.ArgumentParser(description="Start Wordhoard on this computer.")
    parser.add_argument("--port", type=int, default=7500)
    parser.add_argument("--launch-url", action="store_true", help="Print the running server's private launch URL.")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        if args.launch_url:
            url = running_url(launch_home(), args.port)
            if not url:
                raise SystemExit(1)
            print(url)
            return
        server = LocalServer(args.port)
    except (OSError, ValueError, sqlite3.Error) as error:
        code = os.EX_TEMPFAIL if isinstance(error, OSError) and error.errno == errno.EADDRINUSE else 1
        parser.exit(code, f"Wordhoard couldn’t start. {error}\n")
    with server, published_url(server) as url:
        print(f"Wordhoard is ready at {url}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
