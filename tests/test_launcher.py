"""Exercise the browser launcher without opening a port or a browser."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


LAUNCHER = Path(__file__).resolve().parents[1] / "Open Wordhoard.command"
URL = "http://127.0.0.1:7500/#key=" + "a" * 64


class LauncherTest(unittest.TestCase):
    def launch(self, response, delay=0, child="bind"):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "src").mkdir()
            (root / "public/js").mkdir(parents=True)
            (root / "public/js/app.js").touch()
            # Simulate one second per poll and the child's liveness.
            stubs = """
            response=$1
            delay=$2
            child=$3
            ticks=0
            SECONDS=0
            /usr/bin/nohup() {
                case "$child" in
                    bind|other) echo "Address already in use" >&2; return 75 ;;
                    fail) echo "Found two journal folders" >&2; return 1 ;;
                esac
            }
            kill() { [[ "$child" == live ]]; }
            sleep() { ticks=$((ticks+1)); SECONDS=$ticks; }
            /usr/bin/python3() {
                [[ "$*" == *--launch-url && -f log && $ticks -ge $delay && -n "$response" ]] && echo "$response"
            }
            /usr/bin/curl() { [[ "$child" == other ]] && echo '{"app":"other"}'; }
            /usr/bin/osascript() {
                [[ "$*" == "-l JavaScript" ]] || return 1
                sed -n 's/^const link = .*URLWithString("\\(.*\\)")$/\\1/p'
            }
            mktemp() { echo "$PWD/log"; }
            """
            command = ["/bin/bash", "-c", stubs + LAUNCHER.read_text(), str(root / LAUNCHER.name),
                       response, str(delay), child]
            return subprocess.run(command, env=dict(os.environ, HOME=folder, WORDS_HOME=folder),
                                  capture_output=True, text=True, timeout=5)

    def test_other_launcher_won_bind(self):
        for delay in (0, 3, 18):
            with self.subTest(delay=delay):
                result = self.launch(URL, delay)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout.strip(), URL)
                self.assertEqual(result.stderr, "")

    def test_live_child_waits_for_migration_lock(self):
        result = self.launch(URL, 61, "live")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), URL)

    def test_failed_migration_stops_polling(self):
        result = self.launch(URL, 10, "fail")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Found two journal folders", result.stderr)
        self.assertEqual(result.stdout, "")

    def test_failed_start_reports_error(self):
        result = self.launch("")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Address already in use", result.stderr)
        self.assertEqual(result.stdout, "")

    def test_unrelated_server_does_not_open(self):
        result = self.launch("", child="other")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Another server", result.stderr)
        self.assertEqual(result.stdout, "")
