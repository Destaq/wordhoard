#!/usr/bin/env python3
"""Wordhoard: a local-only writing desk. Use npm start to build and run with Python 3.9+.

Storage defaults to ~/Library/Application Support/Wordhoard. The first
change to a nonempty journal each day makes a compressed JSON snapshot in
backups/ (14 days retained). Append /revisions/list to an entry or project URL
for the saved times and /revisions/<number> to read one archived version.
To restore one, PUT its contents with the *current*
revision. Import skips existing manuscripts and dates with writing or activity.

A project PUT can include an activity entry. Both revision checks and both
writes run inside one transaction, so retrying the same request after a
network failure cannot add its words twice. Including editedChapter or
editedChapters keeps end-of-day copies independent of word totals.
"""
import argparse
from bisect import bisect_left
from contextlib import closing, contextmanager, suppress
from datetime import date, timedelta
import errno
import fcntl
from functools import lru_cache
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import secrets
from socketserver import TCPServer
import sqlite3
import stat
import sys
import tempfile
import threading
import time
from urllib.parse import unquote, urlsplit
from uuid import uuid4
import zlib

# Older Pythons may not know WebP, which the badge sheets use.
mimetypes.add_type("image/webp", ".webp")

PUBLIC = Path(__file__).resolve().parent / "public"
DAY = r"[0-9]{4}-[0-9]{2}-[0-9]{2}"
# Keep in sync with isSceneBreak in src/markdown.ts. Splitting consumes
# the whole line, including the ornament.
SCENE = re.compile(r"^[ \t]*(?:\*(?:[ \t]*\*){2,}|-(?:[ \t]*-){2,}|_(?:[ \t]*_){2,}|(?:#+|#(?:[ \t]+#)+)(?![ \t])|[⁂❧•·🌙🐑☾✦*~]+|[⁂❧•·🌙🐑☾✦~]+(?:[ \t]+[⁂❧•·🌙🐑☾✦~]+)+)[ \t]*\r?$", re.M)
ENTRY_PATH = re.compile(r"/api/entries/(" + DAY + r")")
HISTORY = r"/revisions(?:/(list|[0-9]{1,16}))?"
HISTORY_PATH = re.compile(ENTRY_PATH.pattern + HISTORY)
CHAPTERS_PATH = re.compile(ENTRY_PATH.pattern + r"/chapters")
CLOSE_PATH = re.compile(ENTRY_PATH.pattern + r"/close")
UUID4 = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
PROJECT_PATH = re.compile(r"/api/projects/(" + UUID4.pattern + r")")
PROJECT_HISTORY_PATH = re.compile(PROJECT_PATH.pattern + HISTORY)
TEXT_LIMIT = 2 * 1024 * 1024
PROJECT_LIMIT = 16 * 1024 * 1024
IMPORT_LIMIT = 64 * 1024 * 1024
MAX_TIMESTAMP = 253402300799999  # final millisecond of year 9999
MAX_DURATION = 366 * 86400000
MAX_REVISION = 2**53 - 2
DRAFT_ADJUSTMENTS = ("editGrowth", "joinedCuts", "joinedRewrites", "nonWriting", "remainingImport", "movedEntered", "movedGrowth")


def dumps(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def invalid_constant(value):
    raise ValueError("Invalid JSON number")


DURABLE = True  # Most tests turn this off. Emptying the drive's cache takes time.


class DamagedText(sqlite3.DatabaseError):
    pass


def stored_text(raw):
    # sqlite3's default error includes the beginning of the private document.
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        raise DamagedText("The journal contains invalid UTF-8 text.") from None


class ReadOnlyJournal(PermissionError):
    def __init__(self):
        super().__init__("journal.sqlite3 is read-only. Allow writing to this file before restarting Wordhoard.")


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


def offsets(values, limit):
    if not isinstance(values, list):
        raise ValueError("Expected a list of offsets")
    previous = -1
    for value in values:
        previous = integer(value, limit, previous + 1)
    return values


def text_ranges(raw, doc, *fields):
    keys = [key for key in fields if key in raw]
    if not keys:
        return
    # The editor indexes text in UTF-16 code units, including surrogate pairs.
    limit = len(doc["text"].encode("utf-16-le")) // 2
    for key in keys:
        doc[key] = offsets(raw[key], limit)
        if len(doc[key]) % 2:
            raise ValueError("Invalid text ranges")


def token_spans(value, limit):
    # Decimal gaps and signed lengths in UTF-16 units. A negative length
    # continues the same word around Markdown; zero is allowed only for gaps.
    if not isinstance(value, str):
        raise ValueError("Invalid token spans")
    if not value:
        return []
    fields = value.split(",")
    if len(fields) % 2:
        raise ValueError("Invalid token spans")
    result = []
    end = 0
    for i in range(0, len(fields), 2):
        gap, length = fields[i], fields[i+1]
        if len(gap) > 8 or len(length) > 9:
            raise ValueError("Invalid token span")
        n, size = int(gap), int(length)
        start = end + n
        end = start + abs(size)
        if str(n) != gap or str(size) != length or n < 0 or not size or end > limit:
            raise ValueError("Invalid token span")
        result.extend((start, end if size > 0 else -end))
    if result[-1] < 0:
        raise ValueError("Incomplete token span")
    return result


# Reuse validation for unchanged chapters. Only compact boundary strings
# are cached, capped at 8 MiB; ownership always comes from the transaction.
@lru_cache(maxsize=128)
def validate_tokens(value, limit):
    token_spans(value, limit)


def encode_tokens(tokens):
    fields = []
    previous = 0
    for i in range(0, len(tokens), 2):
        start, end = tokens[i], tokens[i+1]
        fields.extend((str(start - previous), str(end - start if end > 0 else end + start)))
        previous = abs(end)
    return ",".join(fields)


def text_origins(raw, doc, *, chapter=False, indexed=False):
    if "tokens" in raw:
        tokens = raw["tokens"]
        if not isinstance(raw.get("origins"), list) or not isinstance(tokens, str):
            raise ValueError("Invalid token spans")
        validate = validate_tokens if len(tokens) <= 65536 else token_spans
        validate(tokens, len(doc["text"].encode("utf-16-le")) // 2)
        doc["tokens"] = tokens
    for field in ("ids", "sources") if chapter else ("ids",):
        if field not in raw:
            continue
        runs, refs = raw.get("origins"), raw[field]
        if not isinstance(runs, list) or not isinstance(refs, dict):
            raise ValueError("Invalid origin IDs")
        for index, value in refs.items():
            if not re.fullmatch("0|[1-9][0-9]{0,7}", index) or int(index) >= len(runs):
                raise ValueError("Invalid origin index")
            if field == "ids":
                if not isinstance(value, list) or len(value) != 2:
                    raise ValueError("Invalid origin ID")
                value, offset = value
                integer(offset, 10**9)
            checked_id(value)
        doc[field] = refs
    if "origins" not in raw:
        return
    # The covering index holds only the identity ranges of retained pages.
    limit = TEXT_LIMIT if indexed else len(doc["text"].encode("utf-16-le")) // 2
    runs = raw["origins"]
    if chapter and isinstance(runs, str):
        # The navigation build used one letter per visible word.
        if len(runs) > 10**7 or not re.fullmatch("[bpteg]*", runs):
            raise ValueError("Invalid word origins")
    else:
        if not isinstance(runs, list):
            raise ValueError("Invalid word origins")
        at = 0
        for run in runs:
            if not isinstance(run, list) or len(run) not in (3, 4) or integer(run[0], limit) != at:
                raise ValueError("Invalid origin range")
            at = integer(run[1], limit, at + 1)
            if len(run) == 4:
                if run[2] not in ("typed", "dictated", "short paste", "legacy"):
                    raise ValueError("Invalid dated origin")
                checked_day(run[3])
            elif run[2] not in ("pasted", "imported", "legacy"):
                raise ValueError("Invalid undated origin")
        if not indexed and at != limit:
            raise ValueError("Incomplete word origins")
    doc["origins"] = runs


def word_offsets(value):
    if not isinstance(value, dict):
        raise ValueError("Expected word offsets")
    for key, values in value.items():
        checked_id(key)
        offsets(values, 10**9)
    return value


def claim_ranges(doc, claimed):
    for index, (key, start) in doc.get("ids", {}).items():
        run = doc["origins"][int(index)]
        claimed.setdefault(key, []).append((start, start + run[1] - run[0]))


def claim_document(doc, claimed):
    # The same journal-wide check handles saves and restores. Fast path for
    # unrelated insertions, including a fragmented Replace All in a long book.
    own = {}
    claim_ranges(doc, own)
    for key, spans in own.items():
        spans.sort()
        if key in claimed or any(a[1] > b[0] for a, b in zip(spans, spans[1:])):
            break
    else:
        claimed.update(own)
        return False
    runs, ids, sources = [], {}, {}
    changed = False
    for i, run in enumerate(doc["origins"]):
        pair = doc["ids"].get(str(i))
        key, start = pair or (None, 0)
        cuts = [run[0]]
        for left, right in sorted(claimed.get(key, ())):
            a = max(cuts[-1], run[0] + left - start)
            b = min(run[1], run[0] + right - start)
            if a < b:
                cuts.extend((a, b))
        cuts.append(run[1])
        for j, (a, b) in enumerate(zip(cuts, cuts[1:])):
            if a == b:
                continue
            if j % 2 or start + a - run[0] > 10**9:
                changed = True
                runs.append([a, b, "pasted"])
                continue
            index = str(len(runs))
            if pair:
                offset = start + a - run[0]
                ids[index] = [key, offset]
                claimed.setdefault(key, []).append((offset, offset + b - a))
            if str(i) in doc.get("sources", {}):
                sources[index] = doc["sources"][str(i)]
            runs.append([a, b, *run[2:]])
    if changed:
        doc.update(origins=runs, ids=ids)
        if "sources" in doc:
            doc["sources"] = sources
    return changed


def projection(doc, day, bank, historical=None, remaining=0):
    # The editor supplies the visible UTF-16 spans of each qualified token.
    # A negative end continues a word past Markdown delimiters. Recheck all
    # those spans after removing overlapping claims, never just the start.
    tokens = token_spans(doc.get("tokens", ""), len(doc["text"].encode("utf-16-le")) // 2)
    runs = doc.get("origins", [])
    keep, live, activity = [], {}, {}
    written = i = begin = 0
    valid = True
    for j in range(0, len(tokens), 2):
        at, end = tokens[j:j + 2]
        while runs[i][1] <= at:
            i += 1
        if begin == j:
            first = i
            pair = doc.get("ids", {}).get(str(i))
            birth = runs[i][3] if len(runs[i]) == 4 else None
            valid = pair is not None and birth is not None
        while valid:
            run = runs[i]
            valid = len(run) == 4 and run[3] == birth and run[2] != "legacy" and str(i) in doc["ids"]
            if run[1] >= abs(end):
                break
            i += 1
        if end < 0:
            continue
        if valid:
            keep.extend(tokens[begin:j + 2])
            key, start = pair
            offset = start + tokens[begin] - runs[first][0]
            eligible = offset <= 10**9 and (birth == day or offset in bank.get(key, ()))
            if eligible and (birth == day or birth == historical and remaining > 0):
                remaining -= 1
                live.setdefault(key, []).append(offset)
                source = doc.get("sources", {}).get(str(first), doc.get("id"))
                activity[source] = activity.get(source, 0) + 1
            if eligible:
                written += 1
        begin = j + 2
    if len(keep) != len(tokens):
        doc["tokens"] = encode_tokens(keep)
    return written, {key: sorted(values) for key, values in live.items()}, activity


def daily_projection(project, today):
    credit = project.get("credit")
    if credit and credit["date"] == today and "frozen" in project:
        return max(0, credit["words"] - credit.get("base", 0))
    return 0


def closing_words(entry, projects):
    words = dict(entry.get("live", {}))
    for project in projects:
        if project.get("credit", {}).get("date") != entry["date"]:
            continue
        for chapter in project["chapters"]:
            credit = chapter.get("credit", {})
            if credit.get("date") == entry["date"]:
                for key, offsets in credit.get("live", {}).items():
                    words[key] = sorted(set(words.get(key, ())).union(offsets))
    return words


def retained_document(section, key, body):
    # Snapshot validation reports damage. An unreadable document must
    # neither block an unrelated save nor be rewritten when a day closes.
    try:
        raw = json.loads(body.decode("utf-8"), parse_constant=invalid_constant)
        identity, doc = backup_document(section, raw, stored=True)
        if identity == (key,):
            return doc
    except (ValueError, RecursionError):
        pass
    return None


def retained_projects(db, excluded=()):
    skip = next(iter(excluded)) if len(excluded) == 1 else ""
    # Merely reading a damaged row can end the transaction of an unrelated save.
    for key, body in db.execute("SELECT id,CAST(body AS BLOB) FROM projects WHERE id<>? AND typeof(body)='text' "
                                "AND readable('projects',rowid)", (skip,)):
        if key not in excluded:
            project = retained_document("projects", key, body)
            if project:
                yield project


def freeze_entries(db, entries):
    projects = list(retained_projects(db))
    for entry in entries:
        entry["survivors"] = closing_words(entry, projects)
        db.execute("UPDATE entries SET body=? WHERE day=?", (dumps(entry), entry["date"]))


# Old pages can receive writing from a merged book without gaining page runs.
OPEN_DAY = """(json_type(body,'$.tokens')='text' OR CASE WHEN json_type(body,'$.manuscripts')='object'
              THEN json_remove(json_extract(body,'$.manuscripts'),'$.legacy')<>'{}' END)
              AND json_type(body,'$.survivors') IS NULL"""


def local_date():
    return date.today().isoformat()


def next_day(local):
    return (date.fromisoformat(local) + timedelta(days=1)).isoformat() if local < "9999-12-31" else local


def writing_day(db, incoming=None):
    """The day being written, which can be tomorrow's date after flying west.

    Only tomorrow's page counts, so a stray page from a wrong clock can't hold
    the date. A damaged page can't either, or block the save that asks. The page
    being saved counts too, so its first save banks the day before.
    """
    local = local_date()
    following = next_day(local)
    row = db.execute("SELECT CAST(body AS BLOB) FROM entries WHERE day=? AND typeof(body)='text'", (following,)).fetchone()
    pages = (row and retained_document("entries", following, row[0]), incoming)
    used = any(page and page["date"] == following and
               (page["text"] or page.get("title") or page["projectWords"] or page.get("manuscripts")) for page in pages)
    return following if used else local


def written_days(projects):
    return {run[3] for p in projects for c in p["chapters"] for i, run in enumerate(c.get("origins", ()))
            if len(run) == 4 and str(i) in c.get("ids", {})}


def close_days(db, active, before=None, incoming=None, projects=()):
    """Close the days before the one being written, except the day being saved.

    A manuscript keeps an earlier day's words only once that day is closed. So a
    day past the writing day, left by a wrong clock, also closes when a
    manuscript holding its words is about to be settled. Otherwise it stays open.
    """
    today = writing_day(db, incoming)
    rows = db.execute(f"""
        SELECT day,CAST(body AS BLOB) FROM entries INDEXED BY open_credit_days
        WHERE day NOT IN (?,?) AND typeof(body)='text' AND {OPEN_DAY} AND readable('entries',rowid)
    """, (today, active)).fetchall()
    if any(day > today for day, _ in rows):
        ahead = written_days(projects)
        rows = [row for row in rows if row[0] < today or row[0] in ahead]
    pages = [page for day, body in rows if (page := retained_document("entries", day, body))]
    if pages:
        if before:
            before(db)
        freeze_entries(db, pages)


class Ownership:
    """One writer transaction. Retained documents win, then new pages and books."""

    def __init__(self, db, days, keys, active):
        self.db = db
        self.claimed = {}
        self.books = {}
        self.active = active
        self.history = {}
        # Read just identity ranges from the covering index. Decode each
        # record separately so an invalid byte cannot interrupt the scan.
        for day, raw in db.execute("""
            SELECT day,CAST(json_object('ids',json_extract(body,'$.ids'),'origins',json_extract(body,'$.origins')) AS BLOB)
            FROM entries INDEXED BY page_origins WHERE json_type(body,'$.ids')='object' AND readable('entries',rowid)
        """):
            if day not in days:
                page = {}
                try:
                    text_origins(json.loads(raw.decode("utf-8")), page, indexed=True)
                except (ValueError, RecursionError):
                    continue
                claim_ranges(page, self.claimed)
        for project in retained_projects(db, keys):
            self.books[project["id"]] = project
            for chapter in project["chapters"]:
                claim_ranges(chapter, self.claimed)

    def ledger(self, day, field, validate):
        row = self.db.execute("""
            SELECT CAST(json_extract(body,?) AS BLOB) FROM entries WHERE day=? AND json_type(body,?)='object'
        """, (field, day, field)).fetchone()
        try:
            return validate(json.loads(row[0].decode("utf-8"))) if row else {}
        except (ValueError, RecursionError):
            return {}

    def survivors(self, day):
        if day not in self.history:
            self.history[day] = self.ledger(day, "$.survivors", word_offsets)
        return self.history[day]

    def shares(self, day):
        return self.ledger(day, "$.manuscripts", manuscript_totals)

    def page(self, entry):
        # A paired write replaces both documents atomically. The same
        # precedence as a backup merge applies to conflicting new claims.
        if not claim_document(entry, self.claimed):
            return False
        _, live, _ = projection(entry, self.active, {})
        if "survivors" not in entry:
            entry.update(live=live, pageWords=sum(map(len, live.values())))
        return True

    def book(self, project, prior=None):
        self.books[project["id"]] = project
        chapters = project["chapters"]
        changed = project.pop("settled", False)
        for c in chapters:
            if claim_document(c, self.claimed):
                changed = True
        if "frozen" not in project or not any("tokens" in c for c in chapters):
            return changed
        # Only changed historical claims need the original closing snapshots.
        def historical_runs(book):
            for c in book["chapters"]:
                for index, (key, start) in c.get("ids", {}).items():
                    run = c["origins"][int(index)]
                    if len(run) == 4 and run[3] != self.active:
                        yield run[3], key, start, start + run[1] - run[0]

        original = project.get("bank", {})
        runs = list(historical_runs(project))
        if (not changed and prior and self.active and original == prior.get("bank", {})
                and prior.get("credit", {}).get("date") == self.active and runs == list(historical_runs(prior))):
            return False
        bank = {}
        for date, key, start, end in runs:
            offsets = self.survivors(date).get(key, ())
            left, right = bisect_left(offsets, start), bisect_left(offsets, end)
            if right > left:
                bank.setdefault(key, []).extend(offsets[left:right])
        for offsets in bank.values():
            offsets.sort()
        if bank != original:
            changed = True
            project["bank"] = bank
        eligible = {key: set(offsets) for key, offsets in bank.items()}
        # The bank follows a moved word. Historical activity stays with
        # the manuscript credited by the accepted page at the close.
        day = project.get("credit", {}).get("date")
        share = self.shares(day).get(project["id"], 0) if day and day != self.active else 0
        activity, total = {}, 0
        for c in chapters:
            if "tokens" not in c:
                continue
            credit = c.get("credit", {})
            historical = day if self.active != day and credit.get("live") else None
            written, live, attributed = projection(c, self.active, eligible, historical, share - total)
            amount = min(c.get("frozen", 0) + written, 10**7)
            if amount != c.get("written", 0):
                changed = True
                c["written"] = amount
            if not credit or credit.get("date") != day:
                continue
            for key, n in attributed.items():
                activity[key] = activity.get(key, 0) + n
            n = sum(map(len, live.values()))
            total += n
            words = min(n + credit.get("base", 0), 10**7)
            if live != credit.get("live", {}) or credit["words"] != words:
                changed = True
                credit.update(live=live, words=words)
        if changed:
            for c in chapters:
                credit = c.get("credit", {})
                if credit and credit.get("date") == project.get("credit", {}).get("date"):
                    n = credit.get("baseActivity", credit.get("base", 0)) + activity.get(c["id"], 0)
                    if "activity" in credit or n != credit["words"]:
                        credit["activity"] = min(n, 10**7)
            net = sum(max(0, c.get("written", 0) - c.get("frozen", 0)) for c in chapters)
            project["written"] = min(10**7, project["frozen"] + net)
            credit = project.get("credit", {})
            if credit:
                credit["words"] = min(credit.get("base", 0) + total, 10**7)
        return changed

    def daily(self, entry, previous, changed, *, importing=False):
        if previous and "survivors" in previous:
            # A rollback may change prose, never the closed day's history.
            text = ("text", "title", "origins", "ids", "tokens")
            protected = {k: v for k, v in previous.items() if k not in text}
            protected.update((k, entry[k]) for k in text if k in entry)
            changed = changed or protected != entry
            entry.clear()
            entry.update(protected)
            return changed
        books = {key: n for key, p in self.books.items() if (n := daily_projection(p, entry["date"]))}
        legacy = entry.get("manuscripts", {}).get("legacy", 0) if "origins" in entry else entry["projectWords"]
        if legacy:
            books["legacy"] = legacy
        if books != entry.get("manuscripts", {}) and ("origins" in entry or books.keys() - {"legacy"}):
            changed = True
            entry["manuscripts"] = books
        if books and not legacy and not entry["text"]:
            entry.update(origins=[], tokens="")
        if changed and "origins" in entry:
            entry["projectWords"] = min(sum(books.values()), 10**7)
            count = entry.get("pageWords", 0) + entry.get("floor", 0) + entry["projectWords"] - legacy
            if not importing:
                # Live Markdown may still be waiting to confirm the peak.
                count = min(count, entry["peakWords"])
            peak = (previous or {}).get("peakWords", 0)
            entry["peakWords"] = integer(max(peak, count), 10**7)
            if count < entry["goal"]:
                entry.update(completedAt=None, timeTo750Ms=None)
                entry.pop("breaksAtGoal", None)
                entry.update((k, previous[k]) for k in ("completedAt", "timeTo750Ms", "breaksAtGoal")
                             if previous and k in previous)
            elif entry["completedAt"] is None and peak < entry["goal"]:
                entry.update(completedAt=int(time.time() * 1000), timeTo750Ms=entry["activeMs"], breaksAtGoal=entry["breaks"])
        if "survivors" in entry:
            frozen = closing_words(entry, self.books.values())
            changed = changed or frozen != entry["survivors"]
            entry["survivors"] = frozen
        return changed


def settle_save(db, entry, previous, project=None, current=None, repaired=False):
    if not (entry and ("tokens" in entry or previous and "survivors" in previous) or
            project and (project.get("settled") or any("tokens" in c for c in project["chapters"]))):
        return False
    day = entry["date"] if entry else writing_day(db)
    closed = (previous and "survivors" in previous) if entry else db.execute(
        "SELECT 1 FROM entries WHERE day=? AND json_type(body,'$.survivors')='object'", (day,)).fetchone()
    # Words cut from the saved copy may be on their way to another book.
    close_days(db, day, incoming=entry, projects=[p for p in (project, current) if p])
    active = None if closed else day
    owner = Ownership(db, {day} if entry else set(), {project["id"]} if project else set(), active)
    changed = bool(entry and owner.page(entry))
    adjusted = bool(project and owner.book(project, current))
    if entry:
        changed = owner.daily(entry, previous, changed or repaired)
    return changed or adjusted


def earned_data(raw):
    if not isinstance(raw, dict) or len(raw) > 256:
        raise ValueError("Invalid badges")
    for key, day in raw.items():
        if not re.fullmatch("[a-z][a-z0-9-]{0,63}", key):
            raise ValueError("Invalid badge key")
        checked_day(day)
    return raw


def uncredited(text):
    end = len(text.encode("utf-16-le")) // 2
    return {"origins": [[0, end, "pasted"]] if end else [], "tokens": ""}


def save_entry(raw, day=None, *, stored=False):
    if not isinstance(raw, dict) or not stored and "revision" not in raw:
        raise ValueError("Missing revision")
    try:
        return entry_data(raw, day), False
    except ValueError:
        # Revalidate the page independently. Keep bad credit out of the
        # archive and never infer typing from text with missing provenance.
        fields = ("date", "text", "title", "revision", "updatedAt", "goal", "activeMs", "startedAt", "breaks")
        page = entry_data({k: raw[k] for k in fields if k in raw}, day)
        return dict(page, **uncredited(page["text"])), True


def stored_entry(body):
    return save_entry(json.loads(body, parse_constant=invalid_constant), stored=True)[0]


def manuscript_totals(value):
    if not isinstance(value, dict):
        raise ValueError("Invalid manuscript totals")
    for key, count in value.items():
        if key != "legacy":
            checked_id(key)
        integer(count, 10**7, 1)
    return value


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

    def timeline(points):
        if not isinstance(points, list) or len(points) > 5000:
            raise ValueError("Invalid timeline")
        for pair in points:
            if not isinstance(pair, list) or len(pair) != 2:
                raise ValueError("Expected a time and word count")
            integer(pair[0], MAX_TIMESTAMP)
            integer(pair[1], 10**7)
        return points

    entry = {
        "date": day, "text": text, **metadata(raw),
        "goal": integer(raw.get("goal", 750), 100000, 1),
        "projectWords": number("projectWords", 10**7),
        "timeline": timeline(raw.get("timeline", [])),
        "activeMs": number("activeMs", MAX_DURATION),
        "breaks": number("breaks", 10**9),
        "completedAt": number("completedAt", MAX_TIMESTAMP, None),
        "timeTo750Ms": number("timeTo750Ms", MAX_DURATION, None),
        "startedAt": number("startedAt", MAX_TIMESTAMP, None),
        "peakWords": number("peakWords", 10**7),
    }
    text_origins(raw, entry)
    for key in ("survivors", "live"):
        if key in raw:
            entry[key] = word_offsets(raw[key])
    text_ranges(raw, entry, "typed", "importRanges")
    if "manuscripts" in raw:
        entry["manuscripts"] = manuscript_totals(raw["manuscripts"])
    if "title" in raw:
        entry["title"] = title(raw)
    if "badgeActiveMs" in raw:
        entry["badgeActiveMs"] = number("badgeActiveMs", MAX_DURATION)
    if "breaksAtGoal" in raw:
        entry["breaksAtGoal"] = number("breaksAtGoal", 10**9)
    for key in ("badgeTimeline", "sessionTimeline"):
        if key in raw:
            entry[key] = timeline(raw[key])
    counts(raw, entry, ("floor", "pageWords", "journalBulk", "projectDeficit", "legacyCredit", "entered", "projectEntered",
                        "nonWriting", "projectNonWriting", "badgePeak"), ("projectGrowth", "projectEdits", "journalEdits"))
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


def cast_edits(edits):
    # Pairs of names, up to 120 UTF-16 units each like the page counts them.
    if not isinstance(edits, list) or len(edits) > 200:
        raise ValueError("Invalid cast")
    for pair in edits:
        if (not isinstance(pair, list) or len(pair) != 2 or not all(isinstance(name, str) for name in pair) or
                not pair[0] or any(len(name.encode("utf-16-le")) > 240 for name in pair)):
            raise ValueError("Invalid cast")
    return edits


def chapter_ids(ids, chapter_id):
    if not isinstance(ids, list) or len(ids) > 10000 or any(checked_id(key) == chapter_id for key in ids):
        raise ValueError("Invalid chapter IDs")
    if len(set(ids)) != len(ids):
        raise ValueError("Duplicate chapter ID")
    return ids


def split_info(split, chapter_id):
    if not isinstance(split, dict) or split.get("from") == chapter_id:
        raise ValueError("Invalid chapter split")
    info = {
        "from": checked_id(split.get("from")), "date": checked_day(split.get("date")),
        "at": integer(split.get("at"), MAX_TIMESTAMP),
        "before": integer(split.get("before"), 10**7),
        "words": integer(split.get("words"), 10**7),
    }
    if "midWord" in split:
        if type(split["midWord"]) is not bool:
            raise ValueError("Invalid split boundary")
        info["midWord"] = split["midWord"]
    return info


def counts(raw, doc, positive, signed=()):
    for key in (*positive, *signed):
        if key in raw:
            doc[key] = integer(raw[key], 10**7, -10**7 if key in signed else 0)


def credit_data(raw):
    if not isinstance(raw, dict):
        raise ValueError("Invalid manuscript credit")
    credit = {"date": checked_day(raw.get("date")), "words": integer(raw.get("words"), 10**7)}
    if "live" in raw:
        credit["live"] = word_offsets(raw["live"])
    counts(raw, credit, ("base", "baseActivity", "activity", "removed", "pasted", "cut", "entered", "imported",
                         "remainingImport", "joinedCuts", "joinedRewrites", "chapterEntered", "nonWriting", "pastNonWriting"),
           ("growth", "editGrowth", "chapterGrowth", "movedEntered", "movedGrowth"))
    for key, prefix, length in (("marks", "", 0), ("clipboard", "[0-9a-f]{16}:", 17)):
        if key in raw:
            value = raw[key]
            if not isinstance(value, str) or len(value) > 10**7 + length or not re.fullmatch(prefix + "[012]*", value):
                raise ValueError("Invalid credit marks")
            credit[key] = value
    return credit


def with_chapter(project, retired):
    # Older stores allowed empty manuscripts. Pick the same stable UUID on
    # both platforms without writing a new revision just for opening a book.
    if project["chapters"] == []:
        key = project["id"]
        # The retired IDs still matter if repair dropped their counters.
        rows = retired[:10000] if isinstance(retired, list) else []
        removed = {c["id"] for c in rows if isinstance(c, dict) and isinstance(c.get("id"), str)}
        while key in removed:
            key = f"{(int(key[:4], 16) + 1) % 65536:04x}" + key[4:]
        project["chapters"] = [{"id": key, "title": "", "text": ""}]
    return project


# The same rules as isSceneMark and isIconName in src/types.ts. Lone
# surrogates can't be stored as UTF-8.
SCENE_MARK = re.compile("(?! )[^\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069\ud800-\udfff]{1,40}(?<! )")
ICON_NAME = re.compile(r"[a-z0-9-]{1,40}")


def project_look(raw):
    # Only how a manuscript looks. A value this version can't use is left
    # out, and never stops the manuscript from opening or saving.
    return {
        key: raw[key] for key, pattern in (("sceneBreak", SCENE_MARK), ("icon", ICON_NAME))
        if isinstance(raw.get(key), str) and pattern.fullmatch(raw[key])
    }


def project_data(raw, project_id=None, *, stored=False):
    if not isinstance(raw, dict):
        raise ValueError("Expected project")
    key = checked_id(raw.get("id"))
    if project_id is not None and key != project_id:
        raise ValueError("ID does not match URL")
    if raw.get("kind") not in ("story", "book", "script") or type(raw.get("archived")) is not bool:
        raise ValueError("Invalid project properties")
    chapters = raw.get("chapters")
    if not isinstance(chapters, list) or len(chapters) > 10000:
        raise ValueError("Invalid chapters")
    seen = set()
    clean = []
    repaired = False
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
        if "split" in chapter:
            clean_chapter["split"] = split_info(chapter["split"], chapter_id)
        if "joinedIds" in chapter:
            clean_chapter["joinedIds"] = chapter_ids(chapter["joinedIds"], chapter_id)
        try:
            fields = clean_chapter.copy()
            text_origins(chapter, fields, chapter=True)
            text_ranges(chapter, fields, "typed", "writing", "importRanges")
            if "frozen" in chapter:
                fields["frozen"] = integer(chapter["frozen"], 10**7)
            if "written" in chapter:
                # Preserve legacy chapters with negative balances when reading backups.
                fields["written"] = integer(chapter["written"], 10**7, -10**7)
            if "startedHere" in chapter:
                if type(chapter["startedHere"]) is not bool:
                    raise ValueError("Invalid chapter origin")
                fields["startedHere"] = chapter["startedHere"]
            if "firstPaste" in chapter:
                paste = chapter["firstPaste"]
                if not isinstance(paste, dict):
                    raise ValueError("Invalid chapter origin")
                fields["firstPaste"] = {
                    "date": checked_day(paste.get("date")), "words": integer(paste.get("words"), 10**7),
                }
            if "credit" in chapter:
                fields["credit"] = credit_data(chapter["credit"])
        except ValueError:
            if project_id is None and not stored:
                raise
            repaired = True
            fields = dict(clean_chapter, **uncredited(chapter["text"]))
        clean.append(fields)
    if any("split" in c and c["split"]["from"] not in seen for c in clean):
        raise ValueError("A split needs both chapters")
    project = {
        "id": key, "title": title(raw), "kind": raw["kind"], **metadata(raw),
        "chapters": clean, "archived": raw["archived"],
    }
    if "target" in raw:
        target = raw["target"]
        if not isinstance(target, dict) or target.get("mode") not in ("atLeast", "atMost"):
            raise ValueError("Invalid project target")
        project["target"] = {"words": integer(target.get("words"), 10**7, 1), "mode": target["mode"]}
        if "deadline" in target:
            project["target"]["deadline"] = checked_day(target["deadline"])
    if "cast" in raw:
        try:
            project["cast"] = cast_edits(raw["cast"])
        except ValueError:
            # These only correct names in Stats. Never lock a manuscript over them.
            if not stored:
                raise
    project.update(project_look(raw))

    def removed_chapters(removed):
        if not isinstance(removed, list) or len(removed) > 10000:
            raise ValueError("Invalid removed chapters")
        result = []
        for chapter in removed:
            if not isinstance(chapter, dict):
                raise ValueError("Invalid removed chapter")
            chapter_id = checked_id(chapter.get("id"))
            if chapter_id in seen:
                raise ValueError("Duplicate chapter ID")
            seen.add(chapter_id)
            result.append({
                "id": chapter_id, "written": integer(chapter.get("written"), 10**7),
                "credit": credit_data(chapter.get("credit")),
            })
        return result

    def legacy_floors(floors):
        if not isinstance(floors, dict):
            raise ValueError("Invalid migrated chapter totals")
        # A version can bring a previously joined or removed chapter back.
        return {checked_id(key): credit_data(value) for key, value in floors.items()}

    def words(value):
        return integer(value, 10**7)

    # Damage to one ledger must not discard the manuscript's migration marker.
    for field, validate in (("removedChapters", removed_chapters), ("credit", credit_data), ("bank", word_offsets),
                            ("legacyFloors", legacy_floors), ("written", words), ("frozen", words)):
        if field in raw:
            try:
                project[field] = validate(raw[field])
            except ValueError:
                if project_id is None and not stored:
                    raise
                repaired = True
    if repaired and not stored:
        project["settled"] = True
    return with_chapter(project, raw.get("removedChapters"))


def draft_words(source, day):
    credit = source.get("credit")
    if not credit or credit["date"] != day:
        return None
    if "frozen" in source or isinstance(source.get("origins"), list):
        return credit["words"]
    if "chapters" not in source and "chapterEntered" in credit and "chapterGrowth" in credit:
        return max(0, min(credit["chapterEntered"], credit["chapterGrowth"]))
    entered = credit.get("entered", credit["words"]) - credit.get("nonWriting", 0)
    return max(0, min(credit["words"], entered))


def draft_ledger(chapter, day):
    credit = chapter.get("credit", {})
    if credit.get("date") != day:
        return {}
    if isinstance(chapter.get("origins"), list) or "entered" not in credit or "growth" not in credit:
        ledger = {"chapterWords": draft_words(chapter, day)}
        if "activity" in credit:
            ledger["activity"] = credit["activity"]
        return ledger
    ledger = {key: credit[key] for key in ("entered", "growth", *DRAFT_ADJUSTMENTS) if key in credit}
    # Translate old split and join snapshots to offsets from the one ledger.
    if ("chapterEntered" in credit and "chapterGrowth" in credit and
            "movedEntered" not in credit and "movedGrowth" not in credit):
        entered = credit["entered"] - credit.get("nonWriting", 0) - credit["chapterEntered"]
        growth = credit["growth"] - credit["chapterGrowth"]
        if max(abs(entered), abs(growth)) > 10**7:
            ledger["chapterWords"] = draft_words(chapter, day)
        else:
            if entered:
                ledger["movedEntered"] = entered
            if growth:
                ledger["movedGrowth"] = growth
    return ledger


def dated_chapter(project, chapter, day, ledger=None):
    draft = {
        "date": day, "projectId": project["id"], "chapterId": chapter["id"],
        "projectTitle": project["title"], "title": chapter["title"],
        "text": chapter["text"], "updatedAt": project["updatedAt"],
    }
    draft.update(draft_ledger(chapter, day) if ledger is None else ledger)
    if isinstance(chapter.get("origins"), list):
        draft["origins"] = chapter["origins"]
        draft.setdefault("chapterWords", 0)
    for key in ("ids", "typed", "joinedIds"):
        if key in chapter:
            draft[key] = chapter[key]
    words = draft_words(project, day)
    if words is not None:
        draft["projectWords"] = words
    return draft


def moved_boundaries(before, after, edited):
    # A restored version can undo a split or join without carrying the
    # forward operation's metadata. Compare each surviving chapter and its
    # adjacent fragments, so an unrelated edit cannot hide a pure split.
    shared = {c["id"] for c in before} & {c["id"] for c in after}

    def groups(chapters):
        result = {}
        head = None
        for chapter in chapters:
            if chapter["id"] in shared:
                head = chapter["id"]
                result[head] = []
            if head:
                result[head].append(chapter)
        return result

    def prose(group):
        return " ".join(SCENE.sub("", "\n".join(c["text"] for c in group)).split())

    previous = groups(before)
    structural = set()
    for key, group in groups(after).items():
        old = previous[key]
        if len(old) == len(group) or prose(old) != prose(group):
            continue
        structural.update(c["id"] for c in group)
        if any(c["id"] in edited for c in old):
            structural.discard(key)
    return structural


def day_draft_data(raw):
    # A historical chapter may have since been renamed, split or removed.
    # Its backup contains the catalogue data needed to read it independently.
    if not isinstance(raw, dict):
        raise ValueError("Expected historical chapter")
    text = raw.get("text")
    if not isinstance(text, str) or len(text.encode("utf-8")) > PROJECT_LIMIT:
        raise ValueError("Invalid chapter text")
    total_only = raw.get("chapterId") == ""
    draft = {
        "date": checked_day(raw.get("date")),
        "projectId": checked_id(raw.get("projectId")),
        "chapterId": "" if total_only else checked_id(raw.get("chapterId")),
        "projectTitle": title(raw, "projectTitle"),
        "title": title(raw),
        "text": text,
        "updatedAt": integer(raw.get("updatedAt"), MAX_TIMESTAMP),
    }
    text_origins(raw, draft)
    text_ranges(raw, draft, "typed")
    if "entered" in raw or "growth" in raw:
        draft["entered"] = integer(raw.get("entered"), 10**7)
        draft["growth"] = integer(raw.get("growth"), 10**7, -10**7)
    counts(raw, draft, ("activity", "projectSize", "joinedCuts", "joinedRewrites", "nonWriting", "remainingImport",
                        "chapterWords", "projectWords"), ("editGrowth", "movedEntered", "movedGrowth"))
    if "kind" in raw:
        removal = "entered" in draft or ("origins" in draft and draft.get("chapterWords") == 0)
        if raw["kind"] not in ("structure", "removal") or (
                raw["kind"] == "removal" and (text or not removal or "projectSize" not in draft)):
            raise ValueError("Invalid draft kind")
        draft["kind"] = raw["kind"]
    # Older backups included provenance on each side of a split.
    if "split" in raw:
        draft["split"] = split_info(raw["split"], draft["chapterId"])
    for field in ("splitIds", "joinedIds"):
        if field in raw:
            draft[field] = chapter_ids(raw[field], draft["chapterId"])
    if "chapterOrder" in raw:
        draft["chapterOrder"] = chapter_ids(raw["chapterOrder"], "")
    if total_only and (not draft.get("projectWords") or text or draft["title"] or
                       draft.keys() - {"date", "projectId", "projectTitle", "chapterId", "title", "text",
                                       "updatedAt", "projectWords"}):
        raise ValueError("Invalid manuscript total")
    return draft


def stored_draft(raw):
    try:
        return day_draft_data(raw)
    except ValueError:
        if not isinstance(raw, dict):
            raise
        # Recheck the actual writing, identity and structural links. A
        # malformed ledger must not imply that the writer typed the draft.
        fields = ("date", "projectId", "chapterId", "projectTitle", "title", "text", "updatedAt",
                  "kind", "split", "splitIds", "joinedIds", "chapterOrder")
        draft = {k: raw[k] for k in fields if k in raw}
        if draft.get("chapterId") == "":
            # A legacy total has no prose. Validate its shape before
            # dropping the unusable counter and the empty row with it.
            day_draft_data(dict(draft, projectWords=1))
            return None
        if isinstance(draft.get("text"), str):
            draft.update(origins=uncredited(draft["text"])["origins"], chapterWords=0)
        if draft.get("kind") == "removal":
            draft["projectSize"] = 0
        return day_draft_data(draft)


def only_look(before, after):
    # Choosing an icon or a scene break is not writing. The manuscript keeps
    # its date and its place in the Library.
    def writing(project):
        chapters = [[c["id"], c["title"], c["text"]] for c in project["chapters"]]
        return chapters, [project.get(k) for k in ("title", "kind", "archived", "target", "cast")]
    return project_look(before) != project_look(after) and writing(before) == writing(after)


def saved_version(document, updated=None):
    document["updatedAt"] = int(time.time() * 1000) if updated is None else updated
    document["revision"] = integer(document["revision"] + 1, MAX_REVISION)
    return dumps(document)


def replay(db, key, raw, current, activity=None):
    # The last successful PUT is enough. A newer revision of either
    # document is a real conflict, even if the save ID matches.
    token = raw.get("saveId")
    if not current or current["revision"] != raw["revision"] + 1 or not isinstance(token, str):
        return False
    if "activity" in raw and (not activity or activity["revision"] != raw["activity"]["revision"] + 1):
        return False
    return db.execute("SELECT 1 FROM settings WHERE name=? AND value=?", ("save:" + key, token)).fetchone()


def remember_save(db, key, raw):
    token = raw.get("saveId")
    if isinstance(token, str) and UUID4.fullmatch(token):
        db.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", ("save:" + key, token))


def stale(document, current):
    return document["revision"] != (current["revision"] if current else 0)


def large_cut(before, after, limit):
    """Whether a save takes out one long passage, or more than half of the text."""
    if after.startswith(before):
        return False
    start = len(os.path.commonprefix((before, after)))
    end = len(os.path.commonprefix((before[start:][::-1], after[start:][::-1])))
    return len(before) - start - end > min(limit, len(before) // 2)


class GoalChanged(ValueError):
    pass


class DifferentJournal(ValueError):
    """Reject the request if the journal changed."""


def placeholder(entry):
    empty = ("text", "title", "floor", "manuscripts", "projectWords", "journalBulk", "projectDeficit", "timeline", "activeMs",
             "breaks", "peakWords", "legacyCredit", "entered", "projectEntered", "projectGrowth", "projectEdits", "journalEdits",
             "nonWriting", "projectNonWriting", "badgePeak", "badgeTimeline", "sessionTimeline", "badgeActiveMs")
    absent = ("startedAt", "completedAt", "timeTo750Ms", "breaksAtGoal")
    return not any(entry.get(k) for k in empty) and all(entry.get(k) is None for k in absent)


def file_info(path, *, follow=False):
    # Path.exists() can hide permission errors. Only ENOENT means absent.
    try:
        return path.stat() if follow else path.lstat()
    except FileNotFoundError:
        return None


# Each backup section has the same validator as its import. The database
# keys must agree with the keys in the JSON even when integrity_check passes.
BACKUP_SECTIONS = {
    "entries": ("journal entry", entry_data, ("date",), "SELECT day,body FROM entries ORDER BY day"),
    "projects": ("manuscript", project_data, ("id",), "SELECT id,body FROM projects"),
    "dayDrafts": ("dated manuscript draft", day_draft_data, ("date", "projectId", "chapterId"),
                  "SELECT day,projectId,chapterId,body FROM day_drafts ORDER BY day,projectId,rowid"),
    "revisions": ("entry revision", entry_data, ("date", "revision"),
                  "SELECT day,revision,body FROM revisions ORDER BY day,revision"),
    "projectRevisions": ("manuscript revision", project_data, ("id", "revision"),
                         "SELECT id,revision,body FROM project_revisions ORDER BY id,revision"),
}


class BackupDamage(Exception):
    def __init__(self, label):
        super().__init__(f"The {label} is damaged.")
        self.label = label
        self.warning = f"{self} Wordhoard kept your earlier backups."


@contextmanager
def checking_backup(label):
    try:
        yield
    except sqlite3.OperationalError:
        raise  # A lock or a failed read is not damage.
    except (ValueError, TypeError, RecursionError, sqlite3.DatabaseError):
        raise BackupDamage(label) from None


def backup_document(section, raw, *, stored=False):
    _, validate, fields, _ = BACKUP_SECTIONS[section]
    if not stored:
        doc = validate(raw)
    elif validate is entry_data:
        doc, _ = save_entry(raw, stored=True)
    elif validate is project_data:
        doc = project_data(raw, stored=True)
    else:
        doc = stored_draft(raw)
    # Early journal entries could lack timestamps. Manuscripts and archived
    # versions always had both stamps. An early entry can be archived as zero.
    if stored and section == "entries" and ("revision" in raw) != ("updatedAt" in raw):
        raise ValueError("Missing version")
    if section in ("revisions", "projectRevisions") or stored and section == "projects":
        if "revision" not in raw or "updatedAt" not in raw or (section != "revisions" and not doc["revision"]):
            raise ValueError("Missing version")
    return tuple(raw[field] for field in fields), doc


def backup_rows(db, section):
    label, _, _, query = BACKUP_SECTIONS[section]
    with checking_backup(label):
        for *keys, body in db.execute(query):
            if not isinstance(body, str):
                raise ValueError("Expected JSON text")
            raw = json.loads(body, parse_constant=invalid_constant)
            identity, doc = backup_document(section, raw, stored=True)
            if identity != tuple(keys):
                raise ValueError("Mismatched document ID")
            # Both backup formats must use the validated, repaired fields.
            # In particular, never forward an old response or save ID.
            if doc is not None:
                yield doc


# Earlier versions made plain JSON, and so is a copy that was unpacked in the
# folder. Each kind counts, and neither is ever turned into the other.
COPY_ENDINGS = (".json.gz", ".json")
GZIP = zlib.MAX_WBITS + 16  # With the header and checksum of a .gz file.


def unpacked(file, block=1024 * 1024):
    """Yield what is in a .gz file. zlib compares the length and the checksum at
    the end, and nothing may follow them. Matches Gzip.swift.
    """
    stream = zlib.decompressobj(GZIP)
    try:
        while not stream.eof:
            data = file.read(block)
            if not data:
                raise ValueError("The file is cut off")
            yield stream.decompress(data)
    except zlib.error:
        raise ValueError("The file is damaged") from None
    if stream.unused_data or file.read(1):
        raise ValueError("The file has something after its end")


def valid_snapshot(path):
    # A truncated file, a folder or a well-formed but unusable backup must
    # never suppress today's copy or count as the last known good one.
    try:
        if not stat.S_ISREG(path.lstat().st_mode):
            return False
        with path.open("rb") as file:
            data = b"".join(unpacked(file)) if path.suffix == ".gz" else file.read()
        data = json.loads(data.decode("utf-8"), parse_constant=invalid_constant)
        if not isinstance(data, dict) or "entries" not in data:
            return False
        if not (data["entries"] or data.get("projects") or data.get("dayDrafts")):
            return False
        version = integer(data.get("version", 1), 2, 1)
        if version == 1 and data.keys() & {"goal", "revisions", "projectRevisions"}:
            return False
        earned_data(data.get("earned", {}))
        if "goal" in data:
            integer(data["goal"], 100000, 1)
        parents = {}
        for section in BACKUP_SECTIONS:
            records = data.get(section, [])
            if not isinstance(records, list):
                return False
            seen = set()
            for raw in records:
                identity, doc = backup_document(section, raw)
                # Older imports take the first duplicate. Dated drafts
                # follow the same rule even in version 2.
                if version == 1 or section == "dayDrafts":
                    continue
                if identity in seen:
                    return False
                seen.add(identity)
                if len(identity) == 1:
                    parents[identity[0]] = max(1, doc["revision"])
                elif len(identity) == 2 and identity[1] >= parents.get(identity[0], 0):
                    return False
        return True
    except (ValueError, TypeError, RecursionError):
        return False


def snapshot_stamp(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def keep_damaged(path):
    path.rename(path.with_name(f"{path.name}.damaged-{uuid4()}"))


def backup_files(folder):
    if file_info(folder) is None:
        return []
    return sorted(p for p in folder.iterdir() if re.fullmatch(DAY + r"\.json(\.gz)?", p.name))


def snapshot_sequence(path):
    # The first JSON field travels with a renamed or copied snapshot. Read
    # only its header, even when the journal contains years of writing.
    try:
        if not stat.S_ISREG(path.lstat().st_mode):
            return 0
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb", buffering=0) as file:
            start = file.read(40) if path.suffix != ".gz" else next(filter(None, unpacked(file, 512)), b"")
    except OSError:
        # Keep inaccessible copies out of rotation.
        return None
    except ValueError:
        return 0
    marker = re.match(rb'\{"snapshotSequence":([0-9]{1,16}),', start)
    return int(marker[1]) if marker else 0


def backup_places(paths):
    """The age of each copy: where it belongs, and the number inside. None if unreadable."""
    # The numbers tell the age, since the calendar can run backwards. But
    # versions up to 1.2.1 don't see compressed copies. After going back to one,
    # plain copies start again at a low number. When both the name and the time
    # of the file say that a plain copy came after a compressed one, place it
    # there. A time in the future says only that the clock was wrong.
    numbers = {path: snapshot_sequence(path) for path in paths}
    ages = {path: (path.name[:10], path.lstat().st_mtime_ns) for path in paths if numbers[path] is not None}
    now, places = time.time_ns(), {}
    for path, number in numbers.items():
        place = number, 0
        if path.suffix != ".gz" and path in ages and ages[path][1] <= now:
            day, changed = ages[path]
            # One of the same day with the same number is what it was unpacked from.
            earlier = max((numbers[p] for p, age in ages.items()
                           if p.suffix == ".gz" and age[0] <= day and age[1] < changed
                           and (age[0], numbers[p]) != (day, number)), default=0)
            if earlier and earlier >= number:
                place = earlier, 1
        places[path] = None if number is None else (*place, number)
    return places


def latest_backup(folder):
    """The highest number, and the newest copy."""
    places = backup_places(backup_files(folder))
    # With no sequence markers, retain the original filename advice.
    newest = max(places, key=lambda p: (places[p] or (0, 0, 0), p), default=None)
    return max((place[2] for place in places.values() if place), default=0), newest


def existing_journal(path):
    info = file_info(path)
    if info is None:
        _, newest = latest_backup(path.parent / "backups")
        sidecars = ("-wal", "-shm", "-journal")
        if not newest and not any(file_info(path.with_name(path.name + suffix)) for suffix in sidecars):
            return False
        # Another launch may have published the journal and started a write.
        info = file_info(path)
        if info is None:
            hint = (f"Newest backup is backups/{newest.name}. To use it instead, move everything in this folder somewhere safe, "
                    "reopen Wordhoard and import the file from Settings." if newest else "Keep the SQLite temporary files.")
            raise ValueError(f"Missing journal.sqlite3 in {path.parent}. Restore the journal before restarting. {hint}")
    if stat.S_ISLNK(info.st_mode):
        raise PermissionError("The journal database cannot be a symbolic link")
    if not stat.S_ISREG(info.st_mode) or not info.st_size:
        raise ValueError(f"The journal at {path} is empty or is not a regular file.")
    if not info.st_mode & stat.S_IWUSR:
        raise ReadOnlyJournal()
    return True


def flush(folder):
    """Empty the drive's cache once a save is complete.

    SQLite ends a save by deleting its rollback journal. After a power cut that
    file can return and undo the save. The save itself has succeeded, so ignore
    a failure here.
    """
    if not DURABLE:
        return
    with suppress(OSError):
        fd = os.open(folder, os.O_RDONLY)
        try:
            fcntl.fcntl(fd, fcntl.F_FULLFSYNC)
        except (AttributeError, OSError):  # Only macOS needs more than fsync.
            os.fsync(fd)
        finally:
            os.close(fd)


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
    # A journal ID proves that the file is ours. One damaged page must not keep
    # the rest closed, so Journal.read() reports it instead.
    if opening and not (db.execute("SELECT 1 FROM pragma_table_info('settings')").fetchone() and Journal.stored_id(db)):
        for day, body in db.execute("SELECT day,body FROM entries"):
            try:
                if not isinstance(body, str) or stored_entry(body)["date"] != day:
                    raise error
            except (ValueError, RecursionError):
                raise error from None


class Journal:
    def __init__(self, home, *, public=None):
        self._verified_snapshot = None
        self._snapshot_failure = None
        self.imports = {}
        self.import_lock = threading.Lock()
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
                # Versions before 1.0.3 kept a Spotify sign-in here.
                db.execute("PRAGMA secure_delete=ON")
                db.execute("DROP TABLE IF EXISTS spotify")
            db.executescript(f"""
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
                CREATE INDEX IF NOT EXISTS open_credit_days ON entries(day) WHERE {OPEN_DAY};
                CREATE INDEX IF NOT EXISTS page_origins ON entries(day,
                    json_object('ids',json_extract(body,'$.ids'),'origins',json_extract(body,'$.origins')))
                    WHERE json_type(body,'$.ids')='object';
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
            self._unreadable = {table: self.unreadable(db, table, "") for table in ("entries", "projects")}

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

    def connect(self, path=None, *, check_same_thread=True, writing=False):
        # A missing path during a later save must never create another database.
        path = path or self.path
        mode = path.lstat().st_mode
        if stat.S_ISLNK(mode):
            raise PermissionError("The journal database cannot be a symbolic link")
        if writing and not mode & stat.S_IWUSR:
            raise ReadOnlyJournal()
        db = sqlite3.connect(path.as_uri() + "?mode=rw", uri=True, timeout=15, check_same_thread=check_same_thread)
        db.text_factory = stored_text
        # macOS lets a drive write in any order unless a program asks for more.
        # The rollback journal must reach the disk before the change that it can
        # undo. EXTRA also syncs its deletion.
        if DURABLE:
            db.execute("PRAGMA fullfsync=1")
        db.execute("PRAGMA synchronous=EXTRA")
        db.create_function("readable", 2, lambda table, row: row not in self._unreadable[table])
        return db

    @staticmethod
    def configured_goal(db):
        row = db.execute("SELECT value FROM settings WHERE name='goal'").fetchone()
        return row[0] if row else None

    @contextmanager
    def reader(self):
        # The identity and the requested data must come from one SQLite snapshot.
        # Close without a commit, which fails once a damaged page has been met.
        with closing(self.connect()) as db:
            db.execute("BEGIN")
            self.check_identity(db)
            yield db

    @contextmanager
    def writer(self, *, durable=True):
        with closing(self.connect(writing=True)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            check_journal_schema(db, self.path, opening=False)
            self.check_identity(db)
            yield db
        if durable:
            flush(self.home)

    def settings(self):
        with self.reader() as db:
            goal = self.configured_goal(db)
            earned = self.earned(db)
        result = {"goal": goal} if goal is not None else {}
        if earned:
            result["earned"] = earned
        return result

    @staticmethod
    def earned(db, *, strict=False):
        sql = "SELECT substr(name,7),value FROM settings WHERE name GLOB 'badge:*'"
        if not strict:  # Leave a damaged badge out.
            sql += " AND name GLOB 'badge:[a-z]*' AND name NOT GLOB 'badge:*[^a-z0-9-]*' AND value IS date(value)"
        return earned_data(dict(db.execute(sql)))

    @staticmethod
    def add_badges(db, earned, table="settings"):
        # The first valid date survives a concurrent writer, a recount or a restore.
        db.executemany(f"""INSERT INTO {table}(name,value) VALUES (?,?) ON CONFLICT(name)
                           DO UPDATE SET value=excluded.value WHERE value IS NOT date(value)""",
                       (("badge:" + key, day) for key, day in earned_data(earned).items()))

    def save_badges(self, raw):
        if not isinstance(raw, dict):
            raise ValueError("Expected badges")
        with self.writer() as db:
            self.add_badges(db, raw.get("earned"))
            return {"earned": self.earned(db)}

    def changed_goal(self, db, raw, entry, current):
        # A blank day has no revision to invalidate when another window sets a goal.
        if raw.get("checkGoal") is True and entry and not current and entry["date"] == writing_day(db):
            goal = self.configured_goal(db) or 750
            if goal != entry["goal"]:
                return goal
        return None

    def set_goal(self, raw):
        if not isinstance(raw, dict):
            raise ValueError("Expected settings")
        goal = integer(raw.get("goal"), 100000, 1)
        notice = {}
        dated = "date" in raw or "revision" in raw
        day = checked_day(raw.get("date")) if dated else None
        revision = integer(raw.get("revision"), MAX_REVISION) if dated else 0
        with self.writer() as db:
            entry = self.current_entry(db, day or writing_day(db))
            if revision != (entry["revision"] if entry else 0):
                return 409, {"entry": entry}
            if entry and "survivors" not in entry and entry["goal"] != goal:
                notice = self.snapshot(db)
                # A peak may still earn the new goal, but its timing is unknown.
                previous = entry
                entry = dict(entry, goal=goal, completedAt=None, timeTo750Ms=None)
                entry.pop("breaksAtGoal", None)
                self.write_entry(db, entry, previous)
            db.execute("INSERT OR REPLACE INTO settings (name,value) VALUES ('goal',?)", (goal,))
        return 200, {"goal": goal, "entry": entry, **notice} if dated else {"goal": goal, **notice}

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
                return {"projects": [project_data(json.loads(body), key, stored=True) for (body,) in rows]}
            return {"entries": [stored_entry(body) for (body,) in rows]}

    def read(self, day=None, selection=None):
        if day is not None:
            return self.history(checked_day(day), selection)
        entries, damaged = [], []
        with self.reader() as db:
            with suppress(BackupDamage), checking_backup("journal entry"):
                return {"entries": self.all_entries(db)}
            # One is damaged. Read each page on its own to find the others.
            days = db.execute("SELECT DISTINCT ifnull(date(day),'an unknown date') FROM entries ORDER BY 1 DESC").fetchall()
            for day, in days:
                page = None
                with suppress(BackupDamage, ValueError):
                    page = self.current_entry(db, day)
                (entries if page else damaged).append(page or day)
        result = {"entries": entries}
        if damaged:
            result["backupWarning"] = f"The journal page for {', '.join(damaged)} is damaged. Wordhoard left it unopened."
        return result

    @staticmethod
    def all_entries(db):
        # Older journals have no timeline, project credit or custom goal.
        pages = [(day, stored_entry(body)) for day, body in db.execute("SELECT day,body FROM entries ORDER BY day DESC")]
        if any(page["date"] != day for day, page in pages):
            raise ValueError("Mismatched entry date")
        return [page for _, page in pages]

    def projects(self, project_id=None, selection=None):
        if project_id is not None:
            return self.history(checked_id(project_id), selection, project=True)
        with self.reader() as db:
            result = {"projects": []}
            try:
                rows = db.execute("SELECT rowid FROM projects NOT INDEXED").fetchall()
            except sqlite3.DatabaseError:  # The index still lists the others.
                rows = db.execute("SELECT rowid FROM projects").fetchall()
            for row in rows:
                try:
                    with checking_backup("manuscript"):
                        key, body = db.execute("SELECT id,body FROM projects WHERE rowid=?", row).fetchone()
                        result["projects"].append(project_data(json.loads(body), key, stored=True))
                except BackupDamage:
                    result["backupWarning"] = "A manuscript is damaged. Wordhoard left it unopened."
            result["projects"].sort(key=lambda project: project["updatedAt"], reverse=True)
            return result

    @staticmethod
    def all_drafts(db):
        # A save inserts drafts in manuscript order. Keep that order for ties
        # in history and in backups, which import replays in array order.
        return list(backup_rows(db, "dayDrafts"))

    def backup_settings(self, db):
        settings = {"version": 2}
        with checking_backup("daily goal"):
            goal = self.configured_goal(db)
            if goal is not None:
                settings["goal"] = integer(goal, 100000, 1)
        with checking_backup("badge record"):
            earned = self.earned(db, strict=True)
            if earned:
                settings["earned"] = earned
        return settings

    def backup(self):
        # A concurrent save must appear in every section or in none of them.
        with self.reader() as db:
            result = self.backup_settings(db)
            for section in BACKUP_SECTIONS:
                result[section] = list(backup_rows(db, section))
            result["entries"].reverse()
            result["projects"].sort(key=lambda project: project["updatedAt"], reverse=True)
            for history, documents, key in (("revisions", "entries", "date"), ("projectRevisions", "projects", "id")):
                parents = {doc[key]: doc["revision"] for doc in result[documents]}
                if any(row["revision"] >= parents.get(row[key], 0) for row in result[history]):
                    raise BackupDamage(BACKUP_SECTIONS[history][0])
            return result

    def day_drafts(self, day=None):
        with self.reader() as db:
            if day is None:
                return {"dayDrafts": self.all_drafts(db)}
            rows = db.execute(
                "SELECT body FROM day_drafts WHERE day=? AND chapterId<>'' AND json_extract(body,'$.kind') IS NOT 'removal' "
                "ORDER BY projectId,rowid",
                (checked_day(day),),
            )
            chapters = [draft for body, in rows if (draft := stored_draft(json.loads(body)))]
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

    def write_drafts(self, db, day, project, current, selected, size, replace, joined):
        prior = {c["id"]: c for c in current["chapters"]} if current else {}
        project_id = project["id"]
        structural = set()

        if replace and current:
            removed = prior.keys() - {c["id"] for c in project["chapters"]}
            # Keep a real edit's date even if a later title change replaces the copy.
            kinds = dict(db.execute("SELECT chapterId,json_extract(body,'$.kind') FROM day_drafts "
                                    "WHERE day=? AND projectId=? AND json_valid(body)", (day, project_id)))
            if joined:
                if removed != {joined} or not selected.issubset(prior):
                    raise ValueError("Invalid joined chapter")
                pair = selected | removed
                # Even an untouched chapter can bring a shared definition
                # into the survivor. Keep its new text for later references.
                if pair.isdisjoint(kinds) and not any("]:" in prior[key]["text"] for key in pair):
                    return
                if all(kinds.get(key, "absent") is not None for key in pair):
                    structural.update(selected)
            else:
                for c in project["chapters"]:
                    key = c["id"]
                    if key in prior and prior[key]["text"] == c["text"]:
                        structural.add(key)
                    split = c.get("split")
                    if key not in prior and split and split["date"] == day:
                        structural.update((key, split["from"]))
                edited = {key for key, kind in kinds.items() if kind is None}
                structural.update(moved_boundaries(current["chapters"], project["chapters"], edited))
                structural.difference_update(edited)
            db.executemany("DELETE FROM day_drafts WHERE day=? AND projectId=? AND chapterId=? AND json_valid(body)",
                           ((day, project_id, key) for key in removed))

        words = draft_words(project, day)
        modern = "frozen" in project
        removals = project.get("removedChapters", []) if size is not None and not modern else []
        if modern and size is not None and not selected:
            # Modern books have no running deletion balances. A standalone
            # deletion retires the live credit but keeps any readable draft.
            removed = prior.keys() - {c["id"] for c in project["chapters"]}
            removals = [{"id": key} for key in prior if key in removed]
        # Today's real draft or a zero balance supersedes a restored total.
        if words is not None and (selected or removals or not words):
            db.execute("DELETE FROM day_drafts WHERE day=? AND projectId=? AND chapterId='' AND json_valid(body)", (day, project_id))
        if not selected and size is None:
            # Older clients sent no removal ledger. Preserve the dated prose
            # and correct only the balances they actually saved.
            removed = prior.keys() - {c["id"] for c in project["chapters"]}
            if removed and words is not None:
                db.executemany("""
                    UPDATE day_drafts SET body=json_set(body,'$.chapterWords',0)
                    WHERE day=? AND projectId=? AND chapterId=? AND json_valid(body)
                """, ((day, project_id, key) for key in removed))
                db.execute("""
                    UPDATE day_drafts SET body=json_set(body,'$.projectWords',?)
                    WHERE rowid=(SELECT rowid FROM day_drafts WHERE day=? AND projectId=? AND json_valid(body)
                                 ORDER BY json_extract(body,'$.updatedAt') DESC,rowid DESC LIMIT 1)
                """, (words, day, project_id))
            return

        # A deletion keeps the last readable copy, if one exists. Otherwise
        # record the balance alone. A restored split has already transferred
        # both balances to the survivor and has no removedChapters counter.
        for removed in removals:
            key = removed["id"]
            ledger = {"chapterWords": 0} if modern else draft_ledger(removed, day)
            if key not in prior or not modern and "entered" not in ledger:
                continue
            row = db.execute("SELECT CASE WHEN json_valid(body) THEN body END FROM day_drafts "
                             "WHERE day=? AND projectId=? AND chapterId=?",
                             (day, project_id, key)).fetchone()
            if row and row[0] is None:
                continue
            draft = json.loads(row[0]) if row else {
                "date": day, "projectId": project_id, "chapterId": key, "kind": "removal",
                "projectTitle": project["title"], "title": prior[key]["title"], "text": "",
            }
            if not row and modern:
                draft["origins"] = []
            for name in ("chapterOrder", "chapterWords", "activity", "entered", "growth", *DRAFT_ADJUSTMENTS):
                draft.pop(name, None)
            draft.update(ledger, updatedAt=project["updatedAt"], projectSize=size)
            if words is not None:
                draft["projectWords"] = words
            self.write_day_draft(db, draft)
        for chapter in project["chapters"]:
            key = chapter["id"]
            ledger = draft_ledger(chapter, day)
            # A reference definition can change another chapter's visible word count.
            if key not in selected:
                if not ledger or key not in prior:
                    continue
                previous = draft_ledger(prior[key], day)
                if previous == ledger or not previous and ledger == {"chapterWords": 0}:
                    continue
            draft = dated_chapter(project, chapter, day, ledger)
            if key in structural:
                draft["kind"] = "structure"
            if size is not None:
                draft["projectSize"] = size
                if not ledger and "origins" not in draft:
                    draft.update(entered=0, growth=0)
            self.write_day_draft(db, draft)

    def backfill(self, db, current, project, today):
        # Old drafts saved only the prose. Capture the last available
        # counters when their dates roll over, without replacing dated text.
        def day(item):
            return item.get("credit", {}).get("date")

        book_day = day(current)
        rolling = book_day and book_day != today and book_day != day(project)
        dates = {c["id"]: day(c) for c in project["chapters"]}
        changed = False
        for chapter in current["chapters"]:
            date = day(chapter)
            if not date or date == today:
                continue
            if date == dates.get(chapter["id"]) and not (rolling and date == book_day):
                continue
            keys = (date, current["id"], chapter["id"])
            # A damaged historical copy must neither block the new day's
            # writing nor be overwritten by a reconstructed chapter.
            row = db.execute("""
                SELECT CASE WHEN json_valid(body) THEN coalesce(json_type(body,'$.entered'),
                    json_type(body,'$.chapterWords')) ELSE 'damaged' END FROM day_drafts
                WHERE day=? AND projectId=? AND chapterId=?
            """, keys).fetchone()
            if row and row[0] == "damaged":
                continue
            if row is None:
                # Updating the manuscript total can stamp untouched chapters
                # too. Don't invent an edit or supersede a deletion's size.
                credit = chapter["credit"]
                if isinstance(chapter.get("origins"), list) and not credit["words"] and not credit.get("activity"):
                    continue
                self.write_day_draft(db, dated_chapter(current, chapter, date))
                changed = True
            elif row[0] is None:
                db.execute("""
                    UPDATE day_drafts SET body=json_patch(body,?)
                    WHERE day=? AND projectId=? AND chapterId=?
                """, (dumps(draft_ledger(chapter, date)), *keys))
                changed = True
            # A legacy import may already have a final chapterWords count
            # without the zero input that distinguishes it from typed prose.
            credit = chapter["credit"]
            if (not chapter.get("written") and not chapter.get("typed") and
                    credit.get("entered") == 0 and credit.get("growth", 0) > 0):
                if db.execute("""
                    UPDATE day_drafts SET body=json_set(body,'$.typed',json_array())
                    WHERE day=? AND projectId=? AND chapterId=? AND json_type(body,'$.typed') IS NULL
                """, keys).rowcount:
                    changed = True
        if rolling:
            keys = (book_day, current["id"])
            words = draft_words(current, book_day)
            if db.execute("""
                UPDATE day_drafts SET body=json_set(body,'$.projectWords',?)
                WHERE day=? AND projectId=? AND json_valid(body) AND json_type(body,'$.projectWords') IS NULL
            """, (words, *keys)).rowcount:
                changed = True
            # Early books may have only a total. An empty chapter key keeps
            # that credit without dating a chapter the writer never touched.
            if words and not db.execute(
                "SELECT 1 FROM day_drafts WHERE day=? AND projectId=? LIMIT 1", keys
            ).fetchone():
                self.write_day_draft(db, dated_chapter(current, {"id": "", "title": "", "text": ""}, book_day))
                changed = True
        return changed

    def snapshot(self, db):
        try:
            return self.daily_copy(db)
        except (OSError, sqlite3.Error, zlib.error):
            warning = ("Wordhoard couldn’t make today’s automatic backup. Your writing is still being saved. "
                       "Check the backups folder and the free space on this disk.")
            self._snapshot_failure = self.home / "backups" / f"{date.today()}{COPY_ENDINGS[0]}", time.monotonic() + 60, warning
            return {"backupWarning": warning}

    def daily_copy(self, db):
        """Only the first change of the day needs to read the entire journal."""
        folder = self.home / "backups"
        # An earlier version may have made today's copy.
        today = [folder / (local_date() + ending) for ending in COPY_ENDINGS]
        target = today[0]
        prior = {path: info for path in today if (info := file_info(path))}
        if folder.is_symlink() or any(stat.S_ISLNK(info.st_mode) for info in prior.values()):
            raise PermissionError("Journal backups cannot be symbolic links")
        if any(self._verified_snapshot == snapshot_stamp(info) for info in prior.values()):
            return {}
        for path, info in prior.items():
            if valid_snapshot(path):
                self._verified_snapshot = snapshot_stamp(info)
                return {}
        # Give repairs a chance to take effect without copying a damaged
        # journal again on every autosave. Full exports always retry.
        if self._snapshot_failure:
            failed, retry, warning = self._snapshot_failure
            if failed == target and time.monotonic() < retry:
                return {"backupWarning": warning}
            self._snapshot_failure = None
        if not db.execute(
            "SELECT 1 FROM entries UNION ALL SELECT 1 FROM projects UNION ALL SELECT 1 FROM day_drafts LIMIT 1"
        ).fetchone():
            return {}
        folder.mkdir(mode=0o700, exist_ok=True)
        try:
            # A connection that has met a damaged page refuses every change.
            # Nothing has changed yet, so read the journal through another.
            with closing(self.connect()) as reader:
                if not self.write_snapshot(reader, target, prior):
                    return {}
            self._verified_snapshot = snapshot_stamp(target.lstat())
            damaged = self.prune_snapshots(folder, today)
        except BackupDamage as error:
            if error.label != "automatic backup":
                self._snapshot_failure = target, time.monotonic() + 60, error.warning
            return {"backupWarning": error.warning}
        if prior:
            return {"backupWarning": "Wordhoard found a problem with today's automatic backup. It kept the damaged file and made a new copy."}
        if damaged:
            return {"backupWarning": BackupDamage("automatic backup").warning}
        return {}

    def write_snapshot(self, db, target, previous):
        # Validate each stored document while streaming. Read the synced file
        # back in full and compare with that validated stream before publishing.
        fd, tmp = tempfile.mkstemp(dir=target.parent)
        try:
            with os.fdopen(fd, "w+b") as file:
                expected = hashlib.sha256()
                gzip = zlib.compressobj(4, zlib.DEFLATED, GZIP)  # The level in Gzip.swift.

                def write(text):
                    data = text.encode("utf-8")
                    expected.update(data)
                    file.write(gzip.compress(data))

                sequence, _ = latest_backup(target.parent)
                write(dumps({"snapshotSequence": sequence + 1, **self.backup_settings(db)})[:-1])
                has_writing = False
                for section in ("entries", "projects", "dayDrafts"):
                    if section == "dayDrafts" and not db.execute("SELECT 1 FROM day_drafts LIMIT 1").fetchone():
                        continue
                    write(f',"{section}":[')
                    for index, doc in enumerate(backup_rows(db, section)):
                        has_writing = True
                        if index:
                            write(",")
                        write(dumps(doc))
                    write("]")
                if not has_writing:
                    return False
                write("}\n")
                file.write(gzip.flush())
                file.flush()
                os.fsync(file.fileno())
                file.seek(0)
                actual = hashlib.sha256()
                with checking_backup("automatic backup"):
                    for block in unpacked(file):
                        actual.update(block)
                    if actual.digest() != expected.digest():
                        raise ValueError("The file has something else in it")
            for path in previous:
                keep_damaged(path)
            os.link(tmp, target)  # Never overwrite a copy that appeared while we wrote.
            return True
        finally:
            Path(tmp).unlink(missing_ok=True)

    def prune_snapshots(self, folder, today):
        def day(path):
            return path.name[:10]

        # A copy and what was unpacked from it are one backup, so unpacking a
        # copy never costs an older day.
        kept = {day(p) for p in (*today, *self._protected_backups)}
        copies = [p for p in backup_files(folder) if day(p) not in kept]

        # Only legacy, unnumbered copies retain their old rotation order.
        places = backup_places(copies)
        copies = [p for p in copies if places[p]]
        copies.sort(key=lambda p: (places[p], 0 if places[p][2] else p.lstat().st_mtime_ns, p.name))
        # The copies of each day, newest day first. Its newest copy gives its place.
        days = {}
        for path in reversed(copies):
            days.setdefault(day(path), []).append(path)
        days = list(days.values())
        damaged = False

        def usable(path):
            nonlocal damaged
            if valid_snapshot(path):
                return True
            keep_damaged(path)
            damaged = True
            return False

        # Protect one verified previous day even if every other file is bad.
        while len(days) > 13 and not list(filter(usable, days[0])):
            days.pop(0)
        for old in days[13:]:
            for path in filter(usable, old):
                path.unlink()
        return damaged

    @staticmethod
    def current_entry(db, day):
        with checking_backup(f"journal page for {day}"):
            row = db.execute("SELECT body FROM entries WHERE day=?", (day,)).fetchone()
            entry = stored_entry(row[0]) if row else None
        # Closing the day and changing a goal write by the document's date.
        if entry and entry["date"] != day:
            raise ValueError("Mismatched entry date")
        return entry

    @staticmethod
    def versions(project):
        return ("project_revisions", "id") if project else ("revisions", "day")

    @staticmethod
    def archive(db, key, revision, body, project=False, keep=False):
        table, column = Journal.versions(project)
        db.execute(f"INSERT INTO {table} ({column},revision,body) VALUES (?,?,?)", (key, revision, body))
        # Mark the version from before a large change, so that it outlives the
        # saves right after it. Earlier releases ignore these settings.
        mark = f"kept:{table}:{key}:"
        if keep:
            db.execute("INSERT OR REPLACE INTO settings VALUES (?,strftime('%s','now'))", (mark + str(revision),))
            db.execute("""
                DELETE FROM settings WHERE name GLOB ? AND name NOT IN (
                    SELECT name FROM settings WHERE name GLOB ? ORDER BY CAST(substr(name,length(?)+1) AS INTEGER) DESC LIMIT 50
                )
            """, (mark + "*", mark + "*", mark))

    def prune(self, key, project=False, damaged=()):
        """Thin out the older versions once the save is on disk.

        SQLite can't remove a version that it can't read, and a connection that
        has met a damaged page refuses every change. Neither may cost a save.
        """
        table, column = self.versions(project)
        mark = f"kept:{table}:{key}:"
        # Use the time index so a save never parses every previous manuscript.
        # Keep the opening copy even when work resumes after a long gap.
        # Group days locally but use elapsed time for ten-minute intervals
        # so both occurrences of an hour survive when clocks go back.
        # Count the days written, not the calendar. Then a save under a wrong
        # date takes one place among the 30 and leaves the others alone.
        thin = f"""
            WITH versions AS (
                SELECT revision, json_extract(body,'$.updatedAt') / 1000 AS stamp
                FROM {table} INDEXED BY {table}_time WHERE {column}=?
                    AND rowid NOT IN (SELECT value FROM json_each(?))
            ), recent AS (SELECT revision FROM versions ORDER BY revision DESC LIMIT 5),
            dated AS (SELECT revision, date(stamp,'unixepoch','localtime') AS saved, stamp/600 AS slot FROM versions),
            daily AS (SELECT max(revision) AS revision FROM dated WHERE saved<>date('now','localtime')
                      GROUP BY saved ORDER BY saved DESC LIMIT 30)
            DELETE FROM {table} WHERE {column}=? AND revision IN (
                SELECT revision FROM versions
                EXCEPT SELECT revision FROM recent
                EXCEPT SELECT min(revision) FROM dated WHERE saved=date('now','localtime') GROUP BY slot
                EXCEPT SELECT revision FROM daily
                EXCEPT SELECT max(revision) FROM dated WHERE saved<date('now','localtime')
                EXCEPT SELECT CAST(substr(name,length(?)+1) AS INTEGER) FROM settings WHERE name GLOB ?
            )
        """
        try:
            with self.writer(durable=False) as db:
                db.execute(thin, (key, dumps(list(damaged)), key, mark, mark + "*"))
        except (OSError, ValueError, sqlite3.Error):
            # Leave the damaged versions where they are and thin out the others.
            if not damaged:
                with suppress(OSError, sqlite3.Error), closing(self.connect()) as db:
                    if rows := self.unreadable(db, table, f"WHERE {column}=?", key):
                        self.prune(key, project, rows)

    @staticmethod
    def unreadable(db, table, where, *key):
        def valid(rowid):
            with suppress(sqlite3.Error):
                return db.execute(f"SELECT * FROM {table} WHERE rowid=? AND json_valid(body)", (rowid,)).fetchone()

        with suppress(sqlite3.Error):  # The index itself can be damaged.
            return [rowid for rowid, in db.execute(f"SELECT rowid FROM {table} {where}", key).fetchall() if not valid(rowid)]
        return []

    @staticmethod
    def write_entry(db, entry, current, keep=False):
        day = entry["date"]
        if current and any(current.get(key) != entry.get(key) for key in ("text", "title", "origins", "ids")):
            Journal.archive(db, day, current["revision"], dumps(current),
                            keep=keep or large_cut(current["text"], entry["text"], 19))
        db.execute("INSERT OR REPLACE INTO entries (day,body) VALUES (?,?)", (day, saved_version(entry)))

    def close_day(self, day, raw):
        if raw != {}:
            raise ValueError("Only the saved projection can close a day")
        with self.writer() as db:
            notice = {}
            entry = self.current_entry(db, checked_day(day))
            if entry and "survivors" not in entry and ("tokens" in entry or entry.get("manuscripts", {}).keys() - {"legacy"}):
                notice = self.snapshot(db)
                freeze_entries(db, [entry])
            return {"survivors": entry and entry.get("survivors"), **notice}

    def save(self, day, raw):
        entry, repaired = save_entry(raw, day)
        with self.writer() as db:
            current = self.current_entry(db, day)
            if stale(entry, current):
                if replay(db, day, raw, current):
                    return 200, dict(current, settled=True)
                return 409, {"entry": current}
            goal = self.changed_goal(db, raw, entry, current)
            if goal is not None:
                return 412, {"goal": goal}
            notice = self.snapshot(db)
            changed = settle_save(db, entry, current, repaired=repaired)
            self.write_entry(db, entry, current, raw.get("keepPrevious") is True)
            remember_save(db, day, raw)
            if changed:
                entry["settled"] = True
        self.prune(day)
        entry.update(notice)
        return 200, entry

    def save_project(self, project_id, raw):
        project = project_data(raw, project_id)
        activity, repaired = save_entry(raw["activity"]) if "activity" in raw else (None, False)
        size = raw.get("projectSize")
        if "projectSize" in raw and (type(size) is not int or not 0 <= size <= 10**7):
            size, project["settled"] = None, True
        selected = set()
        if "editedChapter" in raw or "editedChapters" in raw:
            if "editedChapter" in raw and "editedChapters" in raw:
                raise ValueError("Ambiguous edited chapters")
            ids = raw.get("editedChapters", [raw.get("editedChapter")])
            if activity is None or not isinstance(ids, list) or not 1 <= len(ids) <= len(project["chapters"]):
                raise ValueError("Expected edited chapters and daily activity")
            selected = {checked_id(key) for key in ids}
            if len(selected) != len(ids) or not selected.issubset(c["id"] for c in project["chapters"]):
                raise ValueError("Invalid or duplicate edited chapter")
        replace = "editedChapters" in raw
        joined = checked_id(raw["joinedChapter"]) if "joinedChapter" in raw else None
        if joined and (not replace or len(selected) != 1 or joined in selected):
            raise ValueError("Invalid joined chapter")
        if "revision" not in raw:
            raise ValueError("Missing revision")
        with self.writer() as db:
            row = db.execute("SELECT body FROM projects WHERE id=?", (project_id,)).fetchone()
            current = project_data(json.loads(row[0]), project_id, stored=True) if row else None
            if joined and not current:
                raise ValueError("A join requires a saved project")
            previous = self.current_entry(db, activity["date"]) if activity else None
            if stale(project, current) or (activity and stale(activity, previous)):
                if replay(db, project_id, raw, current, previous):
                    if activity:
                        current["activity"] = previous
                    return 200, dict(current, settled=True)
                conflict = {"project": current}
                if activity:
                    conflict["entry"] = previous
                return 409, conflict
            goal = self.changed_goal(db, raw, activity, previous)
            if goal is not None:
                return 412, {"goal": goal}
            notice = self.snapshot(db)
            changed = settle_save(db, activity, previous, project, current, repaired)
            backfilled = current and self.backfill(db, current, project, activity and activity["date"])
            updated = current["updatedAt"] if current and not activity and only_look(current, project) else None
            if current:
                texts = {c["id"]: c["text"] for c in project["chapters"]}
                keep = replace or raw.get("keepPrevious") is True or any(large_cut(c["text"], texts.get(c["id"], ""), 999) for c in current["chapters"])
                self.archive(db, project_id, current["revision"], row[0], project=True, keep=keep)
            db.execute("INSERT OR REPLACE INTO projects (id,body) VALUES (?,?)", (project_id, saved_version(project, updated)))
            if activity:
                self.write_entry(db, activity, previous, raw.get("keepPrevious") is True)
                if not previous or "survivors" not in previous:
                    self.write_drafts(db, activity["date"], project, current, selected, size, replace, joined)
                project["activity"] = activity  # Response only. Never copy journal text into a manuscript.
            # Store one order per book and day, even when only the order changed.
            order = [c["id"] for c in project["chapters"]]
            reordered = current and order != [c["id"] for c in current["chapters"]]
            if (activity or reordered) and (not previous or "survivors" not in previous):
                day = activity["date"] if activity else writing_day(db)
                db.execute("""
                    UPDATE day_drafts SET body=json_patch(body,?)
                    WHERE rowid=(SELECT rowid FROM day_drafts WHERE day=? AND projectId=? AND chapterId<>''
                                 ORDER BY rowid LIMIT 1) AND json_valid(body)
                """, (dumps({"chapterOrder": order}), day, project_id))
            remember_save(db, project_id, raw)
            if changed:
                project["settled"] = True
            if backfilled:
                project["backfilled"] = True
        self.prune(project_id, project=True)
        if activity:
            self.prune(activity["date"])
        project.update(notice)
        return 200, project

    def import_connection(self, key, index, total, version):
        # One request at a time owns each connection. Its private TEMP tables
        # survive between batches without leaving a transaction or lock open.
        with self.import_lock:
            prior = self.imports.pop(key, None)
        if prior:
            db, next_index, expected, timer, format_version = prior
            timer.cancel()
            if index and (index, total, version) == (next_index, expected, format_version):
                return db
            db.close()
        if index:
            raise ValueError("Missing or out-of-order import batch")
        db = self.connect(check_same_thread=False)
        try:
            tables = ["entries", "projects", "day_drafts"]
            if version == 2:
                tables.extend(["revisions", "project_revisions"])
                db.execute("CREATE TEMP TABLE incoming_goal (value INTEGER)")
            for table in tables:
                db.execute(f"CREATE TEMP TABLE incoming_{table} AS SELECT * FROM {table} LIMIT 0")
            db.execute("CREATE TEMP TABLE incoming_badges (name TEXT PRIMARY KEY, value TEXT)")
            db.execute("CREATE INDEX temp.incoming_days ON incoming_entries(day)")
            return db
        except sqlite3.Error:
            db.close()
            raise

    def keep_import(self, key, db, index, total, version):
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
            self.imports[key] = db, index + 1, total, timer, version
            timer.start()

    @staticmethod
    def stage_history(db, data):
        if "goal" in data:
            if db.execute("SELECT 1 FROM incoming_goal").fetchone():
                raise ValueError("Duplicate daily goal")
            db.execute("INSERT INTO incoming_goal VALUES (?)", (integer(data["goal"], 100000, 1),))
        for section, table in (("revisions", "revisions"), ("projectRevisions", "project_revisions")):
            versions = data.get(section, [])
            if not isinstance(versions, list):
                raise ValueError("Expected version history")
            for raw in versions:
                identity, doc = backup_document(section, raw)
                db.execute(f"INSERT INTO incoming_{table} VALUES (?,?,?)", (*identity, dumps(doc)))

    @staticmethod
    def check_history(db):
        # A version and its current document can arrive in different batches.
        # Check the complete set before taking the writer lock.
        for table, parent, key in (("revisions", "entries", "day"), ("project_revisions", "projects", "id")):
            for name, fields in ((parent, key), (table, key + ",revision")):
                if db.execute(f"SELECT 1 FROM incoming_{name} GROUP BY {fields} HAVING count(*)>1 LIMIT 1").fetchone():
                    raise ValueError("Duplicate backup record")
            if db.execute(f"""
                SELECT 1 FROM incoming_{table} h LEFT JOIN incoming_{parent} p USING({key})
                WHERE p.rowid IS NULL OR h.revision>=json_extract(p.body,'$.revision') LIMIT 1
            """).fetchone():
                raise ValueError("Invalid version history")

    def import_entries(self, data):
        if not isinstance(data, dict) or not isinstance(data.get("entries"), list):
            raise ValueError("Expected entries array")
        if not isinstance(data.get("projects", []), list):
            raise ValueError("Expected projects array")
        if not isinstance(data.get("dayDrafts", []), list):
            raise ValueError("Expected dayDrafts array")
        version = integer(data.get("version", 1), 2, 1)
        if version == 1 and data.keys() & {"goal", "revisions", "projectRevisions"}:
            raise ValueError("Expected a version 2 backup")

        def restored_revision(document):
            # Reserve the upper half of the revision range for future saves.
            return max(1, integer(document["revision"], MAX_REVISION // 2)) if version == 2 else 1

        key, index, total = None, 0, 1
        if "batch" in data:
            batch = data["batch"]
            if not isinstance(batch, dict):
                raise ValueError("Expected batch information")
            key = checked_id(batch.get("id"))
            total = integer(batch.get("total"), MAX_REVISION, 1)
            index = integer(batch.get("index"), total - 1)

        db = self.import_connection(key, index, total, version)
        try:
            with db:
                if "earned" in data:
                    self.add_badges(db, data["earned"], "incoming_badges")
                if version == 2:
                    self.stage_history(db, data)
                for raw in data["entries"]:
                    entry = entry_data(raw)
                    entry["revision"] = restored_revision(entry)
                    # An inferred goal must still match at publication. An
                    # explicit goal from a backup always belongs to that day.
                    if version == 1 and "goal" not in raw:
                        del entry["goal"]
                    elif version == 1 and raw.get("plainText") is True:
                        entry["expectedGoal"] = entry.pop("goal")
                    db.execute("INSERT INTO incoming_entries (day,body) VALUES (?,?)", (entry["date"], dumps(entry)))
                for raw in data.get("projects", []):
                    project = project_data(raw)
                    project["revision"] = restored_revision(project)
                    db.execute("INSERT INTO incoming_projects (id,body) VALUES (?,?)", (project["id"], dumps(project)))
                for raw in data.get("dayDrafts", []):
                    draft = day_draft_data(raw)
                    db.execute("INSERT INTO incoming_day_drafts (day,projectId,chapterId,body) VALUES (?,?,?,?)",
                               (draft["date"], draft["projectId"], draft["chapterId"], dumps(draft)))
            if index + 1 < total:
                self.keep_import(key, db, index, total, version)
                db = None
                return dict(imported=0, skipped=0, projectsImported=0, projectsSkipped=0,
                            dayDraftsImported=0, dayDraftsSkipped=0)

            if version == 2:
                self.check_history(db)
            report = self.publish_import(db, version, "projects" in data or bool(key), "dayDrafts" in data or bool(key))
            flush(self.home)
            return report
        finally:
            if db is not None:
                db.close()

    def publish_import(self, db, version, projects, drafts):
        # Recheck duplicates under the writer lock, including any changes
        # made while uploading. Snapshot once, before the first new row.
        notice = None

        def snapshot(db):
            nonlocal notice
            if notice is None:
                # A save goes on without a copy from before. An import stops.
                self._snapshot_failure = None
                notice = self.daily_copy(db)

        def publish(table, keys):
            count = db.execute(f"SELECT count(*) FROM incoming_{table}").fetchone()[0]
            if not count:
                return 0, 0
            if notice is None:
                unseen = f"""
                    SELECT 1 FROM incoming_{table} LEFT JOIN {table} USING ({keys})
                    WHERE {table}.rowid IS NULL LIMIT 1
                """
                if not db.execute(unseen).fetchone():
                    return 0, count
                snapshot(db)
            added = db.execute(f"""
                INSERT INTO {table} ({keys},body) SELECT {keys},body FROM incoming_{table} ORDER BY rowid
                ON CONFLICT ({keys}) DO NOTHING
            """).rowcount
            return added, count - added

        if not self.path.lstat().st_mode & stat.S_IWUSR:
            raise ReadOnlyJournal()
        with db:
            db.execute("BEGIN IMMEDIATE")
            check_journal_schema(db, self.path, opening=False)
            self.check_identity(db)
            # Close local days first, so an incoming book can't add words to them.
            arriving = [json.loads(body) for body, in db.execute("""
                SELECT body FROM incoming_projects WHERE id NOT IN (SELECT id FROM projects)
            """)]
            close_days(db, writing_day(db), snapshot, projects=arriving)
            if version == 2:
                # A local document owns its whole history, including gaps left
                # by retention. Never mix in versions from a different copy.
                db.execute("DELETE FROM incoming_revisions WHERE day IN (SELECT day FROM entries)")
                db.execute("DELETE FROM incoming_project_revisions WHERE id IN (SELECT id FROM projects)")
                goal = db.execute("SELECT value FROM incoming_goal").fetchone()
                if goal and self.configured_goal(db) is None:
                    snapshot(db)
                    db.execute("INSERT INTO settings (name,value) VALUES ('goal',?)", goal)
            replacements = self.import_days(db) if version == 1 else []
            if replacements:
                snapshot(db)
                for day, revision, goal in replacements:
                    db.execute("""
                        UPDATE incoming_entries
                        SET body=json_remove(json_set(body,'$.revision',?,'$.goal',?),'$.expectedGoal')
                        WHERE day=?
                    """, (integer(revision + 1, MAX_REVISION), goal, day))
                    db.execute("DELETE FROM entries WHERE day=?", (day,))
            accepted = [key for key, in db.execute("SELECT id FROM incoming_projects EXCEPT SELECT id FROM projects")]
            days = {day for day, in db.execute("SELECT day FROM incoming_entries EXCEPT SELECT day FROM entries")}
            imported, skipped = publish("entries", "day")
            report = dict(imported=imported, skipped=skipped)
            if projects:
                report["projectsImported"], report["projectsSkipped"] = publish("projects", "id")
            if version == 2:
                publish("revisions", "day,revision")
                publish("project_revisions", "id,revision")
            if accepted or days or drafts:
                ignored = self.reconcile_import(db, accepted, days)
            if drafts:
                # An incoming branch cannot set the order of a retained day.
                db.execute("""
                    UPDATE incoming_day_drafts AS d SET body=json_remove(body,'$.chapterOrder')
                    WHERE json_type(body,'$.chapterOrder') IS NOT NULL AND EXISTS
                        (SELECT 1 FROM day_drafts WHERE day=d.day AND projectId=d.projectId)
                """)
                report["dayDraftsImported"], report["dayDraftsSkipped"] = publish("day_drafts", "day,projectId,chapterId")
                report["dayDraftsSkipped"] += ignored
            if db.execute("SELECT 1 FROM incoming_badges LIMIT 1").fetchone():
                report["badgesImported"] = db.execute(
                    "INSERT OR IGNORE INTO settings SELECT name,value FROM incoming_badges"
                ).rowcount
                if report["badgesImported"]:
                    self.earned(db)  # The merged record must fit in a backup.
            return {**report, **(notice or {})}

    def reconcile_import(self, db, accepted, days):
        # The import may have just brought in the page being written.
        today = writing_day(db)
        books = {key: json.loads(db.execute("SELECT body FROM projects WHERE id=?", (key,)).fetchone()[0]) for key in accepted}
        close_days(db, today, projects=books.values())
        current = self.current_entry(db, today)
        incoming = dict(current) if current else None
        active = None if current and "survivors" in current else today
        owner = Ownership(db, days, accepted, active)
        changed = False
        for day in sorted(days):
            page = incoming if day == today else self.current_entry(db, day)
            if owner.page(page):
                if day == today:
                    changed = True
                if day != today or not active:
                    db.execute("UPDATE entries SET body=? WHERE day=?", (dumps(page), day))
        # An intact book's earlier drafts keep their running totals.
        intact = set(accepted)
        for key in accepted:
            book = books[key]
            if owner.book(book):
                intact.remove(key)
                db.execute("UPDATE projects SET body=? WHERE id=?", (dumps(book), key))
        if active and (accepted or today in days and "origins" in current):
            entry = incoming or entry_data(dict(date=today, text="", origins=[], tokens="",
                                                goal=self.configured_goal(db) or 750))
            # The just-published page cannot prove a peak reached only
            # through a manuscript whose ownership the merge rejected.
            if owner.daily(entry, None if today in days else current, changed, importing=True):
                self.write_entry(db, entry, current)
        # Dated prose always survives. A rejected branch cannot contribute
        # another chapter's activity or vocabulary to the accepted history.
        ignored = 0
        rows = db.execute("""
            SELECT d.body FROM incoming_day_drafts d LEFT JOIN entries e USING(day)
            WHERE json_type(d.body,'$.origins')='array'
               OR CASE WHEN json_valid(e.body) THEN json_type(e.body,'$.tokens')='text' END
        """).fetchall()
        for body, in rows:
            draft = json.loads(body)
            day, key, chapter = draft["date"], draft["projectId"], draft["chapterId"]
            book = owner.books.get(key)
            if day in days and (key in intact or key in accepted and (day != active or "origins" not in draft)):
                continue
            if not chapter:
                # A rejected total-only row has no readable prose.
                ignored += db.execute("""
                    DELETE FROM incoming_day_drafts WHERE day=? AND projectId=? AND chapterId=''
                """, (day, key)).rowcount
                continue
            match = next((c for c in book["chapters"] if c["id"] == chapter), None) if book else None
            if ("origins" in draft and match and book.get("credit", {}).get("date") == day and match["text"] == draft["text"]
                    and (key in accepted or match.get("ids") == draft.get("ids"))):
                ledger = draft_ledger(match, day)
                draft.update(chapterWords=ledger.get("chapterWords", 0), projectWords=book["credit"]["words"])
                for field in ("ids", "origins"):
                    draft.pop(field, None)
                    if field in match:
                        draft[field] = match[field]
                if "activity" in ledger:
                    draft["activity"] = ledger["activity"]
                else:
                    draft.pop("activity", None)
            else:
                draft.update(chapterWords=0, activity=0, kind="structure")
                # A later timestamp must not replace a retained running
                # manuscript total with this rejected chapter's zero.
                shares = owner.shares(day)
                if key in shares or "legacy" in shares:
                    draft.pop("projectWords", None)
                else:
                    draft["projectWords"] = 0
            db.execute("""
                UPDATE incoming_day_drafts SET body=? WHERE day=? AND projectId=? AND chapterId=?
            """, (dumps(draft), day, key, chapter))
        return ignored

    def import_days(self, db):
        # Resolve inferred goals and fill structural placeholders under the
        # writer lock. The first occurrence of each date wins, as in publish().
        rows = db.execute("""
            SELECT i.body FROM incoming_entries i LEFT JOIN entries e USING(day)
            WHERE (CASE WHEN json_valid(e.body) THEN json_extract(e.body,'$.text')='' END
                   OR (e.day IS NULL AND json_type(i.body,'$.goal') IS NULL))
              AND i.rowid IN (SELECT min(rowid) FROM incoming_entries GROUP BY day)
        """)
        replacements = []
        today = writing_day(db)
        for (body,) in rows:
            incoming = json.loads(body)
            day = incoming["date"]
            current = self.current_entry(db, day)
            if current and ("survivors" in current or not placeholder(current) or placeholder(incoming)):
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
                # Open the journal before publishing the launch key, so the
                # launcher can show recovery advice.
                self._journal = open_journal(self.public)
            else:
                check_outside_public(home.resolve(), self.public)
        except PermissionError:
            pass  # The recovery page can retry after permissions are repaired.
        except BaseException:
            self.server_close()
            raise

    def server_bind(self):
        # HTTPServer also looks up this computer's name, which nothing here
        # uses. Without a working network that can take longer than the start.
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]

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
        # Every window with icons asks for the drawings again. They hold nothing private.
        self.send_header("Cache-Control", "private, max-age=3600" if mime == "image/svg+xml" else "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", (
            "default-src 'self'; connect-src 'self'; "
            "base-uri 'none'; "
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
                    return self.reply(200, self.server.journal.settings())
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
                close_day = CLOSE_PATH.fullmatch(path) if self.command == "PUT" else None
                manuscript = PROJECT_PATH.fullmatch(path) if self.command == "PUT" else None
                importing = self.command == "POST" and path == "/api/import"
                settings = self.command == "PUT" and path == "/api/settings"
                badges = self.command == "PUT" and path == "/api/badges"
                if save or close_day or manuscript or importing or settings or badges:
                    if self.headers.get_content_type() != "application/json":
                        return self.reply(415, {"error": "Send application/json."})
                    if "Transfer-Encoding" in self.headers or len(self.headers.get_all("Content-Length", [])) != 1:
                        return self.reply(400, {"error": "Expected one Content-Length."})
                    length = self.headers["Content-Length"].strip(" \t")
                    if not re.fullmatch("[0-9]+", length):
                        raise ValueError("Invalid content length")
                    size = int(length)
                    limit = 6 * TEXT_LIMIT + 256 * 1024 if save else IMPORT_LIMIT
                    if badges:
                        limit = 32 * 1024
                    if size < 0 or size > (4096 if settings or close_day else limit):
                        return self.reply(413, {"error": "Request too large."})
                    raw = self.rfile.read(size)
                    if len(raw) != size:
                        raise ValueError("Truncated request")
                    data = json.loads(raw.decode("utf-8"), parse_constant=invalid_constant)
                    if settings:
                        return self.reply(*self.server.journal.set_goal(data))
                    if badges:
                        return self.reply(200, self.server.journal.save_badges(data))
                    if close_day:
                        return self.reply(200, self.server.journal.close_day(close_day[1], data))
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
        except BackupDamage as error:
            message = f"{error} Wordhoard could not make a backup." if path == "/api/backup" else error.warning
            self.reply(500, {"error": message, "backupWarning": error.warning})
        except ReadOnlyJournal as error:
            self.reply(500, {"error": str(error)})
        except (OSError, sqlite3.Error):
            self.reply(500, {"error": "Wordhoard couldn’t read or write the local files."})

    do_GET = do_HEAD = do_PUT = do_POST = do_OPTIONS = dispatch


def launch_home():
    # Discover the launch key without opening a journal.
    if "WORDS_HOME" in os.environ:
        if not os.environ["WORDS_HOME"]:
            raise ValueError("Set WORDS_HOME to a private folder or unset it.")
        return Path(os.environ["WORDS_HOME"]).expanduser()
    return Path.home() / "Library/Application Support/Wordhoard"


def open_journal(public=None):
    return Journal(launch_home(), public=public)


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
                # Never create the journal folder just to hold a key.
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
