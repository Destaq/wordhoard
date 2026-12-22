"""Browser-only Spotify authorization. Playback goes directly to the Web API."""
import base64
from collections import OrderedDict
from contextlib import closing
from dataclasses import dataclass
import hashlib
from http.client import HTTPSConnection, HTTPException
import json
import math
import re
import secrets
import sqlite3
import threading
from time import monotonic
from urllib.parse import parse_qs, urlencode

CALLBACK = "/spotify/callback"
SCOPES = ("user-read-playback-state user-modify-playback-state user-read-currently-playing "
          "playlist-read-private playlist-read-collaborative")
RECONNECT = "Reconnect Spotify in Settings."
UNAVAILABLE = "Can’t reach Spotify. Try again later."
SLOW_DOWN = "Spotify is busy. Try again later."
ERROR_PAGE = """<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Spotify didn’t connect · Wordhoard</title>
<script src="/js/theme.js"></script>
<link rel="stylesheet" href="/style.css">
<main class="opening">
  <div class="recovery">
    <span class="emblem" aria-hidden="true"></span>
    <h1>Spotify didn’t connect</h1>
    <p>Try again from Settings in Wordhoard.</p>
    <a class="btn primary" href="{home}">Back to Wordhoard</a>
  </div>
</main>
</html>"""


@dataclass(frozen=True)
class Authorization:
    client_id: str
    redirect: str
    home: str
    state: str
    verifier: str
    deadline: float


class TokenError(Exception):
    def __init__(self, status, message, retry_after=None):
        self.status = status
        self.body = {"error": message}
        if retry_after is not None:
            self.body["retryAfter"] = retry_after


def exchange(fields):
    # One fixed TLS destination, with no redirect following or URL parameters.
    try:
        with closing(HTTPSConnection("accounts.spotify.com", timeout=12)) as connection:
            connection.request("POST", "/api/token", urlencode(fields),
                               {"Content-Type": "application/x-www-form-urlencoded"})
            response = connection.getresponse()
            if response.status == 429:
                delay = response.getheader("Retry-After") or ""
                seconds = int(delay) if re.fullmatch(r"[0-9]{1,9}", delay) else 30
                raise TokenError(429, SLOW_DOWN, max(1, seconds))
            if response.status in (400, 401, 403):
                raise TokenError(401, RECONNECT)
            if response.status != 200:
                raise TokenError(503, UNAVAILABLE)
            data = json.loads(response.read(65536))
    except (OSError, HTTPException, ValueError, RecursionError):
        raise TokenError(503, UNAVAILABLE) from None
    if not isinstance(data, dict):
        raise TokenError(503, UNAVAILABLE)
    access, lifetime = data.get("access_token"), data.get("expires_in")
    refresh = data.get("refresh_token", fields.get("refresh_token"))
    if not (isinstance(access, str) and access and isinstance(refresh, str) and refresh
            and type(lifetime) is int and 0 < lifetime <= 86400):
        raise TokenError(503, UNAVAILABLE)
    return access, lifetime, refresh


def has_connection_id(db):
    return db.execute("SELECT 1 FROM pragma_table_info('spotify') WHERE name='connection_id'").fetchone() is not None


def saved_connection(db):
    # This table is private to the browser build and never part of a snapshot.
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='spotify'").fetchone():
        return None
    # Older connections keep a null identity until the next sign-in.
    identity = "connection_id" if has_connection_id(db) else "NULL"
    return db.execute(f"SELECT client_id, refresh, {identity} FROM spotify WHERE id=1").fetchone()


def credentials(journal):
    with journal.reader() as db:
        saved = saved_connection(db)
        return saved and saved[:2]


def save_credentials(journal, client_id, refresh):
    with journal.writer() as db:
        db.execute("PRAGMA secure_delete=ON")
        db.execute("""CREATE TABLE IF NOT EXISTS spotify (
            id INTEGER PRIMARY KEY CHECK(id=1), client_id TEXT NOT NULL, refresh TEXT NOT NULL, connection_id TEXT
        )""")
        if not has_connection_id(db):
            db.execute("ALTER TABLE spotify ADD COLUMN connection_id TEXT")
        connection_id = secrets.token_hex(16)
        db.execute("INSERT OR REPLACE INTO spotify VALUES (1,?,?,?)", (client_id, refresh, connection_id))
        return connection_id


def rotate_credentials(journal, saved, refresh):
    rotating = refresh != saved[1]
    with (journal.writer() if rotating else journal.reader()) as db:
        if saved_connection(db) != saved:
            return False
        if rotating:
            db.execute("PRAGMA secure_delete=ON")
            db.execute("UPDATE spotify SET refresh=? WHERE id=1", (refresh,))
        return True


def credential_tag(client_id, refresh, connection_id):
    # Bind the first access token without caching the refresh token.
    return client_id, hashlib.sha256(refresh.encode()).digest(), connection_id


class Spotify:
    def __init__(self):
        # Serialize single use, refresh rotation and disconnect, without holding
        # the journal's write transaction open across a network call.
        self.lock = threading.Lock()
        self.pending = None
        self.return_homes = OrderedDict()
        self.failure = None
        self.initial = None
        self.retry_at = 0

    def cancel_pending(self):
        # Late callbacks only need the original localhost link, never a verifier.
        if self.pending and self.pending.home != "/":
            self.return_homes[self.pending.state] = self.pending.home
            if len(self.return_homes) > 16:
                self.return_homes.popitem(last=False)
        self.pending = None

    def expire(self):
        if self.pending and monotonic() >= self.pending.deadline:
            self.cancel_pending()
            self.failure = "Spotify sign-in expired. Try again."

    def status(self, journal):
        with self.lock:
            self.expire()
            saved = credentials(journal)
            result = {"connected": bool(saved), "pending": bool(self.pending)}
            if saved:
                result["clientId"] = saved[0]
            if self.failure:
                result["error"] = self.failure
            return result

    def connect(self, client_id, port, localhost):
        if not isinstance(client_id, str) or not re.fullmatch(r"[0-9a-fA-F]{32}", client_id):
            raise ValueError("Invalid Spotify Client ID")
        with self.lock:
            self.cancel_pending()
            redirect = f"http://127.0.0.1:{port}{CALLBACK}"
            home = f"http://localhost:{port}/" if localhost else "/"
            state = secrets.token_urlsafe(32)
            verifier = secrets.token_urlsafe(64)
            digest = hashlib.sha256(verifier.encode("ascii")).digest()
            challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
            self.pending = Authorization(client_id, redirect, home, state, verifier, monotonic() + 300)
            self.failure = None
            return {"url": "https://accounts.spotify.com/authorize?" + urlencode({
                "response_type": "code", "client_id": client_id, "redirect_uri": redirect,
                "scope": SCOPES, "state": state, "code_challenge_method": "S256", "code_challenge": challenge,
            })}

    def request_token(self, fields):
        remaining = self.retry_at - monotonic()
        if remaining > 0:
            raise TokenError(429, SLOW_DOWN, math.ceil(remaining))
        try:
            return exchange(fields)
        except TokenError as error:
            if error.status == 429:
                self.retry_at = monotonic() + error.body["retryAfter"]
            raise

    def callback(self, query, server):
        if "#" in query or re.search(r"%(?![0-9A-Fa-f]{2})", query):
            return False, "/"
        try:
            params = parse_qs(query, keep_blank_values=True, errors="strict", max_num_fields=16)
        except ValueError:
            return False, "/"
        states = params.get("state", [])
        if len(states) != 1:
            return False, "/"
        with self.lock:
            self.expire()
            auth = self.pending
            if not auth or states[0] != auth.state:
                return False, self.return_homes.pop(states[0], "/")
            # A denial also uses the state. An older browser tab never does.
            self.pending = None
            try:
                codes = params.get("code", [])
                if "error" in params or len(codes) != 1 or not codes[0]:
                    raise ValueError("Missing authorization code")
                access, lifetime, refresh = self.request_token({
                    "grant_type": "authorization_code", "client_id": auth.client_id, "code": codes[0],
                    "redirect_uri": auth.redirect, "code_verifier": auth.verifier,
                })
                connection_id = save_credentials(server.journal, auth.client_id, refresh)
                self.initial = access, monotonic() + lifetime, credential_tag(auth.client_id, refresh, connection_id)
                return True, auth.home
            except (TokenError, OSError, sqlite3.Error, ValueError):
                self.failure = "Spotify didn’t connect. Try again."
                return False, auth.home

    def token(self, journal):
        with self.lock:
            with journal.reader() as db:
                saved = saved_connection(db)
            initial, self.initial = self.initial, None
            if not saved:
                return 401, {"error": RECONNECT}
            if initial:
                access, expires, tag = initial
                remaining = int(expires - monotonic())
                if remaining > 0 and tag == credential_tag(*saved):
                    return 200, {"accessToken": access, "expiresIn": remaining}
            for _ in range(2):
                client_id, previous, connection_id = saved
                try:
                    access, lifetime, refresh = self.request_token({
                        "grant_type": "refresh_token", "client_id": client_id, "refresh_token": previous,
                    })
                except TokenError as error:
                    if error.status != 401:
                        return error.status, error.body
                else:
                    if rotate_credentials(journal, saved, refresh):
                        return 200, {"accessToken": access, "expiresIn": lifetime}
                # A concurrent rotation can invalidate the exchange or the
                # checked write. Never follow another sign-in or disconnect.
                with journal.reader() as db:
                    current = saved_connection(db)
                if not current or current == saved or current[0] != client_id or current[2] != connection_id:
                    return 401, {"error": RECONNECT}
                saved = current
            return 503, {"error": UNAVAILABLE}

    def disconnect(self, journal):
        with self.lock:
            if credentials(journal):
                with journal.writer() as db:
                    db.execute("PRAGMA secure_delete=ON")
                    db.execute("DELETE FROM spotify")
            self.cancel_pending()
            self.initial = self.failure = None
            return {"connected": False}
