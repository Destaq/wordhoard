"""The Mac's trial apps sync invented writing. They must never open the writer's journal.

The first class needs desktop/build.sh --test, the second one a trial app, and
the third one both programs of desktop/Trial/trial.sh.
"""
import json
import os
from pathlib import Path
import plistlib
import shutil
import sqlite3
import subprocess
import tempfile
import unittest

from test_native_store import DESKTOP, DESKTOP_TESTS, current_build

NAMES = {"Development": "Wordhoard Trial Dev", "Production": "Wordhoard Trial"}
SUPPORT = "Library/Application Support"
DAY = "/api/entries/2024-02-29"
PAGE = {"text": "Invented rain.", "origins": [[0, 14, "typed", "2024-02-29"]], "revision": 0}


def contents(folder):
    return {str(f.relative_to(folder)): (f.stat().st_ino, f.stat().st_mtime_ns, f.stat().st_mode, f.read_bytes() if f.is_file() else None)
            for f in [folder, *folder.rglob("*")]}


class TrialTestCase(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.user = Path(root.name).resolve()
        self.support = self.user / SUPPORT
        self.real = self.support / "Wordhoard"
        self.env = {"HOME": str(self.user)}

    def run_program(self, *command, env={}, input=None):
        return subprocess.run([str(part) for part in command], env={**self.env, **env}, input=input,
                              capture_output=True, text=True, timeout=30)

    def make_real(self):
        """An ordinary journal in the writer's place, with a page and a backup."""
        self.assertEqual(self.run_program(DESKTOP_TESTS, "--data-folder", self.user).returncode, 0)
        # Built by the same code, so the mark is all that tells them apart.
        with sqlite3.connect(self.real / "journal.sqlite3") as db:
            self.assertEqual(db.execute("PRAGMA application_id").fetchone(), (0,))
            db.execute("INSERT INTO settings VALUES ('goal',321)")
        db.close()
        (self.real / "backups").mkdir(mode=0o700)
        (self.real / "backups/2024-02-28.json").write_text("{}")
        return contents(self.real)


@unittest.skipUnless(current_build(DESKTOP_TESTS, "Sources", "Tests"), "Run desktop/build.sh --test for the released app's rights")
class WithoutRightsTest(TrialTestCase):
    def test_an_app_signed_again_by_someone_else_has_no_sync(self):
        """It says it has iCloud, but nothing in its signature allows it. CloudKit would end it."""
        program = self.user / "Wordhoard.app/Contents/MacOS/Wordhoard"
        program.parent.mkdir(parents=True)
        shutil.copy(DESKTOP_TESTS, program)
        info = {"CFBundleExecutable": "Wordhoard", "CFBundleIdentifier": "test.released", "WordhoardICloud": "Production", "WordhoardICloudZone": "Writing"}
        (program.parents[1] / "Info.plist").write_bytes(plistlib.dumps(info))
        subprocess.run(["codesign", "--force", "--sign", "-", program.parents[2]], check=True, capture_output=True)
        run = self.run_program(program, "--icloud-place")
        self.assertEqual((run.returncode, run.stdout), (0, "none\n"), run.stderr)
        # The journal opens as always.
        run = self.run_program(program, "--data-folder", self.user)
        self.assertEqual(Path(json.loads(run.stdout)[0]), self.real, run.stderr)


@unittest.skipUnless(current_build(DESKTOP_TESTS, "Sources", "Tests"), "Run desktop/build.sh --test for the trial journals")
class TrialJournalTest(TrialTestCase):
    def app(self, environment="Production"):
        """The tests' program inside an app that says it is a trial, as build.sh does."""
        program = self.user / f"{environment}.app/Contents/MacOS/Trial"
        if not program.exists():
            program.parent.mkdir(parents=True)
            shutil.copy(DESKTOP_TESTS, program)
            info = {"CFBundleExecutable": "Trial", "CFBundleIdentifier": "test.trial", "WordhoardICloud": environment, "WordhoardICloudZone": "Trial"}
            (program.parents[1] / "Info.plist").write_bytes(plistlib.dumps(info))
        return program

    def opened(self, environment="Production", **env):
        """As the app starts from Finder."""
        run = self.run_program(self.app(environment), "--data-folder", env.get("HOME", self.user), env=env)
        self.assertEqual(run.returncode, 0, run.stderr)
        return Path(json.loads(run.stdout)[0]).resolve()

    def refused(self, environment="Production", **env):
        run = self.run_program(self.app(environment), "--data-folder", env.get("HOME", self.user), env=env)
        self.assertEqual((run.returncode, run.stdout), (1, ""), run.stderr)
        self.assertIn(f"{NAMES[environment]} opens only journals that it made itself.", run.stderr)

    def at(self, folder, *requests, environment="Production", env={}):
        """As with --serve-stdio and a folder. None if it doesn't open."""
        run = self.run_program(self.app(environment), "--keep-originals", folder, env=env, input="".join(json.dumps(r) + "\n" for r in requests))
        return [json.loads(line) for line in run.stdout.splitlines()] if run.returncode == 0 else None

    def test_each_environment_has_a_journal_of_its_own(self):
        before = self.make_real()
        for environment, name in NAMES.items():
            self.assertEqual(self.opened(environment), self.support / name)
            # Whatever the variable says, also a second time.
            for home in (self.real, "~/" + SUPPORT + "/Wordhoard", self.support / "Other", ""):
                self.assertEqual(self.opened(environment, WORDS_HOME=str(home)), self.support / name)
        self.assertEqual({f.name for f in self.support.iterdir()}, {"Wordhoard", *NAMES.values()})
        self.assertEqual(contents(self.real), before)

    def test_it_keeps_working_with_its_own(self):
        own = self.support / NAMES["Production"]
        self.opened()
        # The second save copies the first one to a backup.
        saved = self.at(own, *({"method": "PUT", "path": DAY, "body": {**PAGE, "revision": revision}} for revision in (0, 1)))
        self.assertEqual([reply["status"] for reply in saved], [200, 200], saved)
        self.assertTrue(list((own / "backups").iterdir()))
        self.assertEqual(self.opened(), own)
        self.assertEqual(self.at(own, {"method": "GET", "path": "/api/entries"})[0]["body"]["entries"][0]["text"], PAGE["text"])
        # The mark goes with the journal to another folder, and to no app but this one.
        moved = self.user / "moved"
        own.rename(moved)
        self.assertEqual(self.at(moved, {"method": "GET", "path": "/api/entries"})[0]["body"]["entries"][0]["text"], PAGE["text"])
        self.assertIsNone(self.at(moved, environment="Development"))

    def test_a_link_leads_nowhere(self):
        before = self.make_real()
        own = self.support / NAMES["Production"]
        for target in (self.real, self.real / "backups", "Wordhoard", "../Application Support/Wordhoard/."):
            own.symlink_to(target)
            self.refused()
            own.unlink()
        # The real one is elsewhere, on another disk for example, and has a link.
        elsewhere = self.user / "disk/My journal"
        elsewhere.parent.mkdir()
        self.real.rename(elsewhere)
        own.symlink_to(elsewhere)
        self.refused()
        self.real.symlink_to(elsewhere)
        self.refused()
        own.unlink()
        for folder in (self.real, elsewhere, elsewhere / "new"):
            self.assertIsNone(self.at(folder))
        self.assertEqual(contents(elsewhere), before)

    def test_no_invented_copy_lands_in_the_real_backups(self):
        before = self.make_real()
        own = self.support / NAMES["Production"]
        self.opened()
        (own / "backups").symlink_to(self.real / "backups")
        self.refused()
        self.assertEqual(contents(self.real), before)

    def test_the_real_journal_in_the_place_of_its_own(self):
        self.make_real()
        own = self.support / NAMES["Production"]
        for put in ("move", "copy", "file", "hard link", "link"):
            with self.subTest(put):
                if put == "move": self.real.rename(own)
                elif put == "copy": shutil.copytree(self.real, own)
                else:
                    own.mkdir(mode=0o700)
                    file = own / "journal.sqlite3"
                    if put == "file": shutil.copy2(self.real / "journal.sqlite3", file)
                    elif put == "hard link": os.link(self.real / "journal.sqlite3", file)
                    else: file.symlink_to(self.real / "journal.sqlite3")
                before = contents(own)
                if put == "link": self.assertNotEqual(self.run_program(self.app(), "--data-folder", self.user).returncode, 0)
                else: self.refused()
                self.assertEqual(contents(own), before)
                if put == "move": own.rename(self.real)
                else: shutil.rmtree(own)

    def test_the_place_of_the_real_journal_stays_free(self):
        for folder in (self.real, self.user / "library/application support/WORDHOARD", self.real / "Trial"):
            self.assertIsNone(self.at(folder), folder)
        self.assertFalse((self.user / "Library").exists())
        self.support.mkdir(parents=True)
        for folder in (self.real, self.support / "wordhoard", self.real / "Trial", self.support / "Other/../Wordhoard"):
            self.assertIsNone(self.at(folder), folder)
        # The user's own folder counts, not only the one in HOME.
        self.assertIsNone(self.at(self.real, env={"HOME": str(self.user / "other"), "CFFIXED_USER_HOME": str(self.user)}))
        self.assertEqual(list(self.support.iterdir()), [])

    def test_another_home_folder(self):
        before = self.make_real()
        other = self.user / "other"
        (other / SUPPORT).mkdir(parents=True)
        self.assertEqual(self.opened(HOME=str(other)), other / SUPPORT / NAMES["Production"])
        shutil.rmtree(other / SUPPORT / NAMES["Production"])
        (other / SUPPORT / NAMES["Production"]).symlink_to(self.real)
        self.refused(HOME=str(other), CFFIXED_USER_HOME=str(self.user))
        self.assertEqual(contents(self.real), before)

    def test_development_and_production_never_share_a_journal(self):
        for environment, other in (("Development", "Production"), ("Production", "Development")):
            self.opened(environment)
            (self.support / NAMES[environment]).rename(self.support / NAMES[other])
            before = contents(self.support / NAMES[other])
            self.refused(other)
            self.assertEqual(contents(self.support / NAMES[other]), before)
            shutil.rmtree(self.support / NAMES[other])

    def test_the_folders_are_exchanged_while_it_runs(self):
        self.make_real()
        own = self.support / NAMES["Production"]
        app = subprocess.Popen([self.app(), "--keep-originals", own], env=self.env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.addCleanup(app.stdout.close)
        self.addCleanup(app.wait, 10)
        self.addCleanup(app.stdin.close)

        def ask(request):
            app.stdin.write(json.dumps(request) + "\n")
            app.stdin.flush()
            return json.loads(app.stdout.readline())
        self.assertEqual(ask({"method": "GET", "path": "/api/entries"})["body"], {"entries": []})
        own.rename(self.user / "away")
        self.real.rename(own)
        before = contents(own)
        for request in ({"method": "GET", "path": "/api/entries"}, {"method": "GET", "path": "/api/backup"}, {"method": "GET", "path": "/api/settings"},
                        {"method": "PUT", "path": DAY, "body": PAGE}, {"method": "PUT", "path": "/api/settings", "body": {"goal": 5}}):
            self.assertEqual(ask(request)["status"], 500)
        self.assertEqual(contents(own), before)


def built(name):
    return DESKTOP / f"build/trial-app.noindex/{name}.app"


class BuiltTrialAppTest(TrialTestCase):
    """What build.sh made, without opening its window. Asks nothing of iCloud."""

    def apps(self):
        found = [(environment, built(name)) for environment, name in NAMES.items()
                 if current_build(built(name) / "Contents/MacOS/Wordhoard", "Sources")]
        if not found:
            self.skipTest("Run desktop/build.sh --trial-production for the trial app")
        return found

    def test_who_it_says_it_is(self):
        for environment, app in self.apps():
            with self.subTest(environment):
                info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
                self.assertEqual((info["CFBundleIdentifier"], info["CFBundleName"]), ("com.simonilincev.wordhoard", NAMES[environment]))
                self.assertEqual((info["WordhoardICloud"], info["WordhoardICloudZone"]), (environment, "Trial"))
                # Its page comes from the app, not from a folder with other code.
                self.assertNotIn("WordhoardSource", info)
                # No file type, link, service or data type that macOS could give it instead of the real app.
                self.assertFalse([key for key in info if "URLTypes" in key or "DocumentTypes" in key or key.startswith(("NSServices", "UT", "NSUserActivity"))])
                self.assertFalse((app / "Contents/Library").exists())  # login items and helpers

    def test_what_macos_lets_it_do(self):
        for environment, app in self.apps():
            with self.subTest(environment):
                subprocess.run(["codesign", "--verify", "--strict", app], check=True, capture_output=True)
                claimed = plistlib.loads(subprocess.run(["codesign", "-d", "--entitlements", "-", "--xml", app], check=True, capture_output=True).stdout)
                file = {"Development": "Wordhoard-Trial", "Production": "Wordhoard-Trial-Production"}[environment]
                self.assertEqual(claimed, plistlib.loads((DESKTOP / f"{file}.entitlements").read_bytes()))
                check = subprocess.run(["python3", "-I", DESKTOP / "check-profile.py", app / "Contents/embedded.provisionprofile", DESKTOP / f"{file}.entitlements"],
                                       capture_output=True, text=True)
                self.assertEqual(check.returncode, 0, check.stderr)
                # The updater takes only the real app, by the name it was signed with.
                real = subprocess.run(["codesign", "--verify", '-R=identifier "local.wordhoard.desktop"', app], capture_output=True)
                self.assertNotEqual(real.returncode, 0)

    def test_the_journals_it_opens(self):
        for environment, app in self.apps():
            with self.subTest(environment):
                program, own = app / "Contents/MacOS/Wordhoard", self.user / environment
                health = json.dumps({"method": "GET", "path": "/api/health"}) + "\n"
                run = self.run_program(program, "--serve-stdio", own, input=health)
                self.assertEqual((run.returncode, json.loads(run.stdout)["body"]["app"]), (0, "wordhoard"), run.stderr)
                again = self.run_program(program, "--serve-stdio", own, input=health)
                self.assertEqual(json.loads(again.stdout), json.loads(run.stdout))
                self.assertNotEqual(self.run_program(program, "--serve-stdio", self.real, input=health).returncode, 0)
                self.assertFalse(self.real.exists())
                # A journal of the real app, with its mark missing.
                with sqlite3.connect(own / "journal.sqlite3") as db:
                    db.execute("PRAGMA application_id=0")
                db.close()
                before = contents(own)
                self.assertNotEqual(self.run_program(program, "--serve-stdio", own, input=health).returncode, 0)
                self.assertEqual(contents(own), before)


class TrialProgramTest(TrialTestCase):
    """desktop/Trial, which saves and deletes zones by itself. Asks nothing of iCloud."""

    ZONES = {"Development": ["Trial", "Trial-a"], "Production": ["Trial-proof-a"]}
    REFUSED = {"Development": ["Writing", "_defaultZone", "Trials", "trial-a", ""],
               "Production": ["Writing", "_defaultZone", "Trial", "Trial-a", "Trial-proof", "Trial-proof-", "Trial-proofa", "trial-proof-a", "Trial-proof-a\nWriting", "XTrial-proof-a", ""]}

    def setUp(self):
        super().setUp()
        # Away from the home folder of this account, CloudKit could ask for a keychain. The journal is named each time.
        self.env = dict(os.environ)
        self.apps = {environment: DESKTOP / f"build/{folder}.noindex/Build/Products/Release/WordhoardTrial.app"
                     for environment, folder in (("Development", "trial"), ("Production", "proof"))}
        if not all(current_build(app / "Contents/MacOS/WordhoardTrial", "Sources", "Trial") for app in self.apps.values()):
            self.skipTest("Run desktop/Trial/trial.sh --build --only-build, with and without --proof")

    def start(self, app, zone, request=""):
        home = Path(tempfile.mkdtemp(dir=self.user)) / "device"
        return self.run_program(app / "Contents/MacOS/WordhoardTrial", "--serve-stdio", home, "--icloud", zone, input=request), home.exists()

    def test_each_takes_only_its_own_zones(self):
        for environment, app in self.apps.items():
            for zone in self.REFUSED[environment]:
                with self.subTest(environment, zone=zone):
                    run, opened = self.start(app, zone)
                    self.assertEqual((run.returncode, opened), (1, False))
                    self.assertIn("A zone called Trial", run.stderr)
            for zone in self.ZONES[environment]:
                with self.subTest(environment, zone=zone):
                    self.assertEqual(self.start(app, zone)[0].returncode, 0)

    def test_neither_deletes_another_zone(self):
        # None of these is the name of a zone that exists.
        for environment, name in (("Development", "Writing-nowhere"), ("Production", "Writing-nowhere"), ("Production", "Trial-nowhere")):
            with self.subTest(environment, name=name):
                run, _ = self.start(self.apps[environment], self.ZONES[environment][0], json.dumps({"sync": "deleteZone", "zone": name}) + "\n")
                self.assertEqual(json.loads(run.stdout), {"status": 500, "body": "invalid"})

    def test_each_refuses_the_signature_of_the_other(self):
        for environment, app in self.apps.items():
            other = self.apps["Production" if environment == "Development" else "Development"]
            copy, claimed = self.user / environment / app.name, self.user / f"{environment}.plist"
            shutil.copytree(app, copy)
            shutil.copy(other / "Contents/embedded.provisionprofile", copy / "Contents/embedded.provisionprofile")
            claimed.write_bytes(subprocess.run(["codesign", "-d", "--entitlements", "-", "--xml", other], check=True, capture_output=True).stdout)
            signer = subprocess.run(["codesign", "-dvv", other], check=True, capture_output=True, text=True).stderr.split("Authority=")[1].split("\n")[0]
            subprocess.run(["codesign", "--force", "--sign", signer, "--options", "runtime", "--timestamp=none", "--entitlements", claimed, copy], check=True, capture_output=True)
            with self.subTest(environment):
                run, opened = self.start(copy, self.ZONES[environment][0])
                self.assertEqual((run.returncode, opened, run.stderr), (1, False, f"This program isn't signed for the {environment} environment.\n"))


class TrialSourceTest(unittest.TestCase):
    def source(self, name):
        return (DESKTOP / f"Sources/{name}.swift").read_text()

    def test_no_preference_names_a_folder(self):
        for file in (DESKTOP / "Sources").glob("*.swift"):
            if file.name in ("DataFolder.swift", "Journal.swift", "WebService.swift", "SQLite.swift"):
                self.assertNotIn("UserDefaults", file.read_text(), file.name)

    def test_it_has_no_updates(self):
        self.assertIn("supported = SyncBuild.trial == nil && ", self.source("Updates"))
        self.assertIn('if SyncBuild.trial == nil { app.item("Check for Updates…"', self.source("Menus"))

    def test_every_connection_is_checked(self):
        opened = [file.name for file in (DESKTOP / "Sources").glob("*.swift") if "sqlite3_open" in file.read_text()]
        self.assertEqual(opened, ["SQLite.swift"])
        self.assertRegex(self.source("SQLite"), r"init\(_ path: String, readOnly: Bool = false\) throws \{\n        try SyncBuild\.trial\?\.check\(file: path\)")


if __name__ == "__main__":
    unittest.main()
