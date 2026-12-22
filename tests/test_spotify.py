"""Spotify's browser flow through the HTTP handler, with a fake token endpoint."""
import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr
from hashlib import sha256
from io import StringIO
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import server
import spotify
from tests.stdio_server import TestServer


CLIENT = "abcd0123" * 4
NAVIGATION = {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate"}
CALLBACK = "/spotify/callback"


class SpotifyTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.server = TestServer(0, Path(folder.name))
        self.addCleanup(self.server.server_close)
        if not self.server.in_memory:
            worker = threading.Thread(target=self.server.serve_forever, args=(.01,), daemon=True)
            worker.start()
            self.addCleanup(worker.join)
            self.addCleanup(self.server.shutdown)
        connection = patch("spotify.HTTPSConnection")
        self.https = connection.start()
        self.addCleanup(connection.stop)
        self.response = self.https.return_value.getresponse.return_value
        self.response.status = 200
        self.response.read.return_value = b'{"access_token":"access1","expires_in":3600,"refresh_token":"refresh1"}'

    def api(self, action, data=None, expected=200, headers=None):
        method = "GET" if action == "status" else "POST"
        body = None if method == "GET" else json.dumps({} if data is None else data)
        fields = {"X-Wordhoard-Key": self.server.key, "X-Wordhoard-Journal": self.server.journal.journal_id,
                  "Content-Type": "application/json"}
        fields.update(headers or {})
        status, payload, response = self.server.exchange(method, "/api/spotify/" + action, body, fields)
        self.assertEqual(status, expected)
        self.assertEqual(response["Cache-Control"], "no-store")
        self.assertNotIn("Access-Control-Allow-Origin", response)
        return json.loads(payload)

    def begin(self, headers=None):
        url = urlsplit(self.api("connect", {"clientId": CLIENT}, headers=headers)["url"])
        self.assertEqual((url.scheme, url.netloc, url.path), ("https", "accounts.spotify.com", "/authorize"))
        return {key: value for key, (value,) in parse_qs(url.query).items()}

    def callback(self, state, suffix="&code=abc%2B123"):
        return self.server.exchange("GET", CALLBACK + "?state=" + state + suffix, headers=NAVIGATION)

    def connect(self):
        self.assertEqual(self.callback(self.begin()["state"])[0], 303)

    def form(self):
        method, path, body, headers = self.https.return_value.request.call_args.args
        self.assertEqual((method, path, headers["Content-Type"]), ("POST", "/api/token",
                                                                 "application/x-www-form-urlencoded"))
        return {key: value for key, (value,) in parse_qs(body).items()}

    def test_pkce_and_callback(self):
        params = self.begin()
        self.assertEqual(self.api("status"), {"pending": True, "connected": False})
        self.https.assert_not_called()
        state = params["state"]
        redirect = f"http://127.0.0.1:{self.server.server_port}/spotify/callback"
        status, body, headers = self.callback(state)
        self.assertEqual((status, body, headers["Location"]), (303, b"", "/"))
        self.assertEqual(headers["Referrer-Policy"], "no-referrer")
        self.https.assert_called_once_with("accounts.spotify.com", timeout=12)
        fields = self.form()
        verifier = fields["code_verifier"]
        self.assertRegex(verifier, r"^[a-zA-Z0-9._~-]{43,128}$")
        self.assertNotEqual(verifier, state)
        challenge = base64.urlsafe_b64encode(sha256(verifier.encode()).digest()).decode().rstrip("=")
        self.assertEqual(params, {
            "response_type": "code", "client_id": CLIENT, "redirect_uri": redirect,
            "code_challenge_method": "S256", "code_challenge": challenge, "state": state,
            "scope": "user-read-playback-state user-modify-playback-state user-read-currently-playing "
                     "playlist-read-private playlist-read-collaborative",
        })
        self.assertEqual(fields, {"grant_type": "authorization_code", "code": "abc+123", "client_id": CLIENT,
                                  "code_verifier": verifier, "redirect_uri": redirect})
        self.assertEqual(self.api("status"), {"pending": False, "connected": True, "clientId": CLIENT})
        self.assertEqual(self.callback(state)[0], 400)
        self.https.return_value.request.assert_called_once()

    def test_return_to_original_localhost_session(self):
        host = f"localhost:{self.server.server_port}"
        params = self.begin({"Host": host})
        self.assertTrue(params["redirect_uri"].startswith("http://127.0.0.1:"))
        self.assertEqual(self.callback(params["state"])[2]["Location"], "http://" + host + "/")

    def test_spotify_rejects_another_journal_even_with_a_valid_launch_key(self):
        journal = self.server.journal
        other = server.Journal(journal.home / "other")
        spotify.save_credentials(other, CLIENT, "private")
        wrong = {"X-Wordhoard-Journal": other.journal_id}
        for action in ("status", "connect", "token", "disconnect"):
            result = self.api(action, {"clientId": CLIENT}, 403, wrong)
            self.assertTrue(result["differentJournal"])

        # The journal can also be replaced on disk during browser sign-in.
        host = f"localhost:{self.server.server_port}"
        state = self.begin({"Host": host})["state"]
        journal.path.rename(journal.home / "saved.sqlite3")
        other.path.rename(journal.path)
        for action in ("status", "connect", "token", "disconnect"):
            result = self.api(action, {"clientId": CLIENT}, 403)
            self.assertTrue(result["differentJournal"])
        self.https.assert_not_called()
        status, page, _ = self.callback(state)
        self.assertEqual(status, 400)
        self.assertIn(f'href="http://{host}/"'.encode(), page)
        self.assertEqual(spotify.credentials(server.Journal(journal.home)), (CLIENT, "private"))

    def test_failed_sign_in_returns_to_the_same_localhost_session(self):
        host = f"localhost:{self.server.server_port}"
        self.response.status = 400
        for suffix in ("&error=access_denied", "&code=invalid"):
            state = self.begin({"Host": host})["state"]
            status, page, headers = self.callback(state, suffix)
            self.assertEqual(status, 400)
            self.assertIn(f'href="http://{host}/"'.encode(), page)
            self.assertNotIn(state.encode(), page)
            self.assertNotIn("Location", headers)

    def test_only_callback_can_skip_launch_and_origin_checks(self):
        for action in ("status", "connect", "disconnect", "token"):
            method = "GET" if action == "status" else "POST"
            for headers in ({}, {"X-Wordhoard-Key": "wrong"}, {**NAVIGATION, "X-Wordhoard-Key": self.server.key}):
                self.assertEqual(self.server.exchange(method, "/api/spotify/" + action, headers=headers)[0], 403)
        for value in (False, "", "X" * 32, "1" * 33, "1" * 31):
            self.api("connect", {"clientId": value}, 400)
        self.assertEqual(self.api("status"), {"pending": False, "connected": False})
        for method, path in (("POST", CALLBACK), ("HEAD", CALLBACK), ("GET", CALLBACK + "/"),
                             ("GET", "/spotify/%63allback"), ("GET", "/" + CALLBACK), ("GET", "/api/spotify/callback")):
            self.assertEqual(self.server.exchange(method, path, headers=NAVIGATION)[0], 403)
        self.assertEqual(self.server.exchange("GET", CALLBACK, headers={"Host": "invalid.example"})[0], 403)
        self.https.assert_not_called()

    def test_older_sign_in_cannot_consume_a_newer_attempt(self):
        old = self.begin()["state"]
        current = self.begin()["state"]
        self.assertEqual(self.callback(old)[0], 400)
        self.assertEqual(self.api("status"), {"pending": True, "connected": False})
        self.assertEqual(self.callback(current)[0], 303)
        self.assertEqual(self.callback(current)[0], 400)
        self.https.return_value.request.assert_called_once()

    def test_unrecognized_callbacks_leave_the_current_attempt_pending(self):
        state = self.begin()["state"]
        query = "?state=" + state + "&code=auth"
        self.assertEqual(self.server.exchange("GET", CALLBACK + "/" + query, headers=NAVIGATION)[0], 403)
        self.assertEqual(self.server.exchange("POST", CALLBACK + query, headers=NAVIGATION)[0], 403)
        self.assertEqual(self.server.exchange("GET", CALLBACK + query, headers={"Host": "invalid.example"})[0], 403)
        self.assertEqual(self.server.exchange("GET", CALLBACK + "?code=auth", headers=NAVIGATION)[0], 400)
        for suffix in ("&state=wrong&code=x", "x&code=x", "&code=abc#fragment", "&code=%GG",
                       "&code=%ff", "&code=x" + "&k=v" * 15):
            self.assertEqual(self.callback(state, suffix)[0], 400)
            self.assertEqual(self.api("status"), {"pending": True, "connected": False})
        self.https.assert_not_called()
        self.assertEqual(self.callback(state)[0], 303)

    def test_invalid_codes_with_matching_state_are_single_use(self):
        for suffix in ("", "&code=", "&code=x&code=y", "&error=denied&code=x"):
            state = self.begin()["state"]
            status, body, headers = self.callback(state, suffix)
            self.assertEqual(status, 400)
            self.assertIn(b'class="recovery"', body)
            self.assertIn(b'href="/style.css"', body)
            self.assertNotIn(state.encode(), body)
            self.assertNotIn("Location", headers)
            self.assertEqual(self.api("status").get("error"), "Spotify didn’t connect. Try again.")
            self.assertEqual(self.callback(state)[0], 400)
        self.https.assert_not_called()

    def test_declined_reconnect_reports_failure_despite_saved_credential(self):
        self.connect()
        state = self.begin()["state"]
        self.assertEqual(self.callback(state, "&error=access_denied")[0], 400)
        self.assertEqual(self.api("status"), {"pending": False, "connected": True, "clientId": CLIENT,
                                              "error": "Spotify didn’t connect. Try again."})
        state = self.begin()["state"]
        self.assertNotIn("error", self.api("status"))
        self.assertEqual(self.callback(state)[0], 303)
        self.assertNotIn("error", self.api("status"))

    def test_timeout_and_disconnect(self):
        with patch("spotify.monotonic", return_value=100) as now:
            host = f"localhost:{self.server.server_port}"
            state = self.begin({"Host": host})["state"]
            now.return_value += 300
            status, page, _ = self.callback(state)
            self.assertEqual(status, 400)
            self.assertIn(f'href="http://{host}/"'.encode(), page)
            self.assertEqual(self.api("status"), {"pending": False, "connected": False,
                                                  "error": "Spotify sign-in expired. Try again."})
        state = self.begin()["state"]
        self.api("disconnect")
        self.assertEqual(self.callback(state)[0], 400)
        self.assertEqual(self.api("status"), {"pending": False, "connected": False})
        self.api("token", expected=401)
        self.https.assert_not_called()

    def test_status_before_late_callback_keeps_the_localhost_return_address(self):
        with patch("spotify.monotonic", return_value=100) as now:
            host = f"localhost:{self.server.server_port}"
            state = self.begin({"Host": host})["state"]
            now.return_value += 300
            self.assertFalse(self.api("status")["pending"])
            self.assertIsNone(self.server.spotify.pending)
            current = self.begin()["state"]
            self.assertIn(b'href="/"', self.callback("unknown")[1])
            status, page, _ = self.callback(state)
            self.assertEqual(status, 400)
            self.assertIn(f'href="http://{host}/"'.encode(), page)
            self.assertNotIn(state.encode(), page)
            self.assertIn(b'href="/"', self.callback(state)[1])
            self.https.assert_not_called()
            self.assertEqual(self.callback(current)[0], 303)

    def test_cancelled_and_superseded_logins_keep_their_localhost_return_address(self):
        host = f"localhost:{self.server.server_port}"
        old = self.begin({"Host": host})["state"]
        cancelled = self.begin({"Host": host})["state"]
        self.api("disconnect")
        self.assertIsNone(self.server.spotify.pending)
        current = self.begin()["state"]
        for state in (old, cancelled):
            with self.subTest(state=state):
                status, page, _ = self.callback(state)
                self.assertEqual(status, 400)
                self.assertIn(f'href="http://{host}/"'.encode(), page)
                self.assertIn(b'href="/"', self.callback(state)[1])
        self.https.assert_not_called()
        self.assertEqual(self.callback(current)[0], 303)

    def test_only_recent_logins_keep_their_return_address(self):
        host = f"localhost:{self.server.server_port}"
        states = [self.begin({"Host": host})["state"] for _ in range(17)]
        self.api("disconnect")
        self.assertIn(b'href="/"', self.callback(states[0])[1])
        self.assertIn(f'href="http://{host}/"'.encode(), self.callback(states[-1])[1])
        self.https.assert_not_called()

    def test_failed_exchange_consumes_the_code_without_exposing_the_response(self):
        state = self.begin()["state"]
        self.response.read.return_value = b'{"access_token":"incomplete-grant","expires_in":3600}'
        status, page, _ = self.callback(state)
        self.assertEqual(status, 400)
        self.assertNotIn(b"incomplete-grant", page)
        self.assertNotIn(b"abc", page)
        self.assertEqual(self.api("status"), {"pending": False, "connected": False,
                                              "error": "Spotify didn’t connect. Try again."})
        self.assertEqual(self.callback(state)[0], 400)
        self.https.return_value.request.assert_called_once()

    def test_unused_first_token_expires(self):
        with patch("spotify.monotonic", return_value=0) as now:
            self.connect()
            now.return_value += 3600
            self.response.read.return_value = b'{"access_token":"new","expires_in":3600}'
            self.assertEqual(self.api("token")["accessToken"], "new")
            self.assertEqual(self.form()["refresh_token"], "refresh1")

    def test_first_token_belongs_to_the_saved_connection(self):
        grant = self.response.read.return_value
        for client, refresh in ((CLIENT, "refresh2"), ("a" * 32, "refresh1"), (CLIENT, "refresh1")):
            with self.subTest(client=client, refresh=refresh):
                self.response.read.return_value = grant
                self.connect()
                spotify.save_credentials(self.server.journal, client, refresh)
                self.response.read.return_value = b'{"access_token":"new","expires_in":3600}'
                self.assertEqual(self.api("token")["accessToken"], "new")
                self.assertEqual(self.form()["refresh_token"], refresh)
                self.assertEqual(self.form()["client_id"], client)

    def test_simultaneous_callbacks(self):
        state = self.begin()["state"]
        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = sorted(reply[0] for reply in pool.map(self.callback, [state, state]))
        self.assertEqual(statuses, [303, 400])
        self.https.return_value.request.assert_called_once()

    def test_refresh_cannot_undo_disconnect_or_overwrite_a_new_connection(self):
        journal = self.server.journal
        other = spotify.Spotify()
        for replacement, token in ((None, "rotated"), ("new-connection", "rotated"),
                                   ("refresh1", "rotated"), (None, "refresh1")):
            with self.subTest(replacement=replacement, token=token):
                self.connect()
                self.api("token")  # Use the initial grant so the next call refreshes.

                def during_refresh(fields):
                    self.assertEqual(fields["refresh_token"], "refresh1")
                    other.disconnect(journal)
                    if replacement:
                        spotify.save_credentials(journal, CLIENT, replacement)
                    return "stale-access", 3600, token

                with patch("spotify.exchange", side_effect=during_refresh):
                    self.api("token", expected=401)
                self.assertEqual(spotify.credentials(journal), (CLIENT, replacement) if replacement else None)

    def test_competing_refresh_retries_with_the_winning_rotation(self):
        journal = self.server.journal
        other = spotify.Spotify()
        self.response.read.return_value = b'{"access_token":"other","expires_in":3600,"refresh_token":"winner"}'
        # Also exercise a connection saved before sign-ins had an identity.
        with journal.writer() as db:
            db.execute("CREATE TABLE spotify (id INTEGER PRIMARY KEY, client_id TEXT, refresh TEXT)")
            db.execute("INSERT INTO spotify VALUES (1,?,?)", (CLIENT, "original"))
        for stale in ("rotated", "unchanged", "rejected"):
            with self.subTest(stale=stale):
                if stale != "rotated":
                    spotify.save_credentials(journal, CLIENT, "original")
                presented = []

                def refresh(fields):
                    presented.append(fields["refresh_token"])
                    if len(presented) == 1:
                        self.assertEqual(other.token(journal)[0], 200)
                        if stale == "rejected":
                            raise spotify.TokenError(401, spotify.RECONNECT)
                        return "stale", 3600, "original" if stale == "unchanged" else "loser"
                    return "fresh", 3600, "next"

                with patch.object(self.server.spotify, "request_token", side_effect=refresh):
                    self.assertEqual(self.api("token")["accessToken"], "fresh")
                self.assertEqual(self.form()["refresh_token"], "original")
                self.assertEqual(presented, ["original", "winner"])
                self.assertEqual(spotify.credentials(journal), (CLIENT, "next"))

    def test_repeated_rotation_is_temporary_and_retries_only_once(self):
        journal = self.server.journal
        spotify.save_credentials(journal, CLIENT, "original")
        other = spotify.Spotify()
        self.response.read.side_effect = [
            b'{"access_token":"one","expires_in":3600,"refresh_token":"winner1"}',
            b'{"access_token":"two","expires_in":3600,"refresh_token":"winner2"}',
        ]

        def refresh(fields):
            self.assertEqual(other.token(journal)[0], 200)
            raise spotify.TokenError(401, spotify.RECONNECT)

        with patch.object(self.server.spotify, "request_token", side_effect=refresh) as request:
            self.api("token", expected=503)
        self.assertEqual(request.call_count, 2)
        self.assertEqual(spotify.credentials(journal), (CLIENT, "winner2"))

    def test_refresh_rotation_and_privacy(self):
        journal = self.server.journal
        with redirect_stderr(StringIO()) as log:
            self.connect()
            self.assertEqual(self.api("token")["accessToken"], "access1")
            self.https.return_value.request.assert_called_once()
            self.response.read.return_value = b'{"access_token":"access2","expires_in":120,"refresh_token":"refresh2"}'
            self.assertEqual(self.api("token"), {"accessToken": "access2", "expiresIn": 120})
            self.assertEqual(self.form(), {"grant_type": "refresh_token", "client_id": CLIENT, "refresh_token": "refresh1"})
            self.server.spotify = spotify.Spotify()  # Restart without the in-memory grant.
            self.response.read.return_value = b'{"access_token":"access3","expires_in":60}'
            self.assertEqual(self.api("token")["accessToken"], "access3")
            self.assertEqual(self.form()["refresh_token"], "refresh2")
            self.assertEqual(spotify.credentials(journal), (CLIENT, "refresh2"))
            for revision in (0, 1):
                journal.save("2024-02-29", {"text": "hello", "revision": revision})
            snapshot, = (journal.home / "backups").glob("*.json")
            exported = json.dumps([journal.backup(), journal.settings(), self.api("status")])
            self.assertNotRegex(snapshot.read_text() + exported, r"refresh[12]|access[123]")
            self.assertEqual(self.api("disconnect"), {"connected": False})
            self.assertIsNone(spotify.credentials(journal))
            self.api("token", expected=401)
        self.assertNotRegex(log.getvalue(), r"refresh[12]|access[123]|abc%2B123")

    def test_failures_and_retry_after(self):
        self.connect()
        self.api("token")
        self.response.status = 429
        self.response.getheader.return_value = "90"
        with patch("spotify.monotonic", return_value=0) as now:
            self.assertEqual(self.api("token", expected=429)["retryAfter"], 90)
            now.return_value += 40
            self.assertEqual(self.api("token", expected=429)["retryAfter"], 50)
            self.assertEqual(self.https.call_count, 2)
            now.return_value += 50
            self.response.status = 400
            self.assertIn("Reconnect", self.api("token", expected=401)["error"])
            self.response.status = 302
            self.api("token", expected=503)
            self.https.side_effect = OSError("refresh2")
            self.assertNotIn("refresh2", self.api("token", expected=503)["error"])

    def test_content_policy(self):
        policy = self.server.exchange("GET", "/")[2]["Content-Security-Policy"]
        self.assertIn("connect-src 'self' https://accounts.spotify.com https://api.spotify.com;", policy)
        self.assertIn("img-src 'self' data: blob: https://i.scdn.co;", policy)
        self.assertEqual(policy.count("https:"), 3)
