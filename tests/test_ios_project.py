"""The iOS project's page build and its list of shared files. Needs no Xcode."""
from datetime import datetime, timedelta, timezone
import importlib.util
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class PageBuildTest(unittest.TestCase):
    """Run the real script in a small invented copy of the repository."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name) / 'repo'
        self.home = Path(folder.name) / 'home'
        self.write('ios/build-page.sh', '')
        shutil.copy(ROOT / 'ios/build-page.sh', self.root / 'ios/build-page.sh')
        self.write('src/app.ts', 'export {}')
        self.write('public/index.html', '<!doctype html>')
        self.write('public/sounds/rain.mp3', 'rain')
        self.write('node_modules/.bin/tsc', '').chmod(0o755)
        self.npm('mkdir -p public/js && echo built > public/js/app.js')
        self.products = Path(folder.name) / 'products'
        self.page = self.products / 'Wordhoard.app/public'

    def write(self, path, text):
        path = self.root / path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        return path

    def npm(self, script):
        # Shadows any real npm, since the script puts this folder first.
        npm = self.home / '.nvm/versions/node/v24.1.0/bin/npm'
        npm.parent.mkdir(parents=True, exist_ok=True)
        npm.write_text('#!/bin/bash\n[[ "$*" == "run build" ]] || exit 64\n' + script + '\n')
        npm.chmod(0o755)
        return npm

    def build(self, what='app', bundle='Wordhoard.app'):
        env = {'HOME': str(self.home), 'PATH': '/usr/bin:/bin', 'TARGET_BUILD_DIR': str(self.products), 'TARGET_TEMP_DIR': str(self.products / 'temp'),
               'UNLOCALIZED_RESOURCES_FOLDER_PATH': bundle}
        return subprocess.run([self.root / 'ios/build-page.sh', what], env=env, text=True, capture_output=True)

    def fails(self, message, **options):
        result = self.build(**options)
        self.assertNotEqual(result.returncode, 0)
        self.assertRegex(result.stderr, r'(?m)^error: .*' + re.escape(message))
        self.assertFalse(self.page.exists())

    def test_copies_the_built_page_without_sounds(self):
        self.write('public/.DS_Store', '')
        old = self.page / 'old.css'
        for name in ['old.css', 'sounds/rain.mp3']:
            path = self.page / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('left by an earlier build')
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(old.exists())
        files = sorted(str(p.relative_to(self.page)) for p in self.page.rglob('*'))
        self.assertEqual(files, ['index.html', 'js', 'js/app.js'])

    def test_missing_page_stops_the_build(self):
        self.npm('exit 0')
        self.fails('public/js/app.js is missing')

    def test_stale_page_stops_the_build(self):
        self.npm('exit 0')
        self.write('public/js/app.js', 'old')
        os.utime(self.root / 'public/js/app.js', (1, 1))
        self.fails('public/js/app.js is older than src/app.ts')

    def test_failed_or_impossible_build_stops_the_build(self):
        self.write('public/js/app.js', 'left by an earlier build')
        self.npm('exit 2')
        self.fails('The web page didn\'t build')
        (self.root / 'node_modules/.bin/tsc').unlink()
        self.fails('Run npm ci')
        self.npm('').unlink()
        self.fails('npm wasn\'t found')

    def test_makes_the_pictures_and_ideas_of_the_widgets(self):
        self.write('ios/widget-assets.mjs', '')
        node = self.npm('').with_name('node')
        node.write_text('#!/bin/bash\n[[ "$2" == ios/widget-assets.mjs ]] || exit 64\nmkdir -p "$4/art"\necho wren >"$4/art/0.heic"\necho "[]" >"$4/ideas.json"\n')
        node.chmod(0o755)
        widgets = self.products / 'WordhoardWidgets.appex'
        (widgets / 'art').mkdir(parents=True)
        (widgets / 'art/99.heic').write_text('left by an earlier build')
        (widgets / 'Info.plist').write_text('stays')
        result = self.build('widgets', 'WordhoardWidgets.appex')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(sorted(str(p.relative_to(widgets)) for p in widgets.rglob('*')), ['Info.plist', 'art', 'art/0.heic', 'ideas.json'])
        node.write_text('#!/bin/bash\nexit 1\n')
        self.fails('The pictures for the widgets couldn\'t be made', what='widgets', bundle='WordhoardWidgets.appex')

    def test_self_test_goes_to_the_test_bundle(self):
        self.fails('SelfTest.js is missing', what='tests', bundle='WordhoardTests.xctest')
        self.write('desktop/build/SelfTest.js', 'checks')
        result = self.build('tests', 'WordhoardTests.xctest')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.products / 'WordhoardTests.xctest/SelfTest.js').read_text(), 'checks')
        self.assertFalse(self.page.exists())


class ProjectTest(unittest.TestCase):
    def test_shared_files_match_the_ios_compile_check(self):
        listed = re.search(r'^shared=\((.*?)\)', (ROOT / 'desktop/check-ios.sh').read_text(), re.S | re.M)[1].split()
        project = (ROOT / 'ios/Wordhoard.xcodeproj/project.pbxproj').read_text()
        app = next(p for p in re.findall(r'isa = PBXSourcesBuildPhase;.*?\};', project, re.S) if 'Journal.swift' in p)
        self.assertEqual(sorted(re.findall(r'(\w+)\.swift in Sources', app)), sorted(listed))
        # A folder reference would add every Mac file, main.swift included.
        folders = re.findall(r'isa = PBXFileSystemSynchronizedRootGroup;.*?path = "?([^;"]+)', project)
        self.assertEqual(sorted(folders), ['App', 'ForceQuit', 'Tests'])

    def test_debug_builds_keep_their_own_journal(self):
        project = (ROOT / 'ios/Wordhoard.xcodeproj/project.pbxproj').read_text()
        ids = {}
        for body, name in re.findall(r'isa = XCBuildConfiguration;(.*?)\n\t\t\tname = (\w+);', project, re.S):
            for part, info in [('app', 'Info.plist'), ('widgets', 'Widgets/Info.plist')]:
                if f'INFOPLIST_FILE = {info};' in body:
                    ids[name, part] = re.search(r'PRODUCT_BUNDLE_IDENTIFIER = (\S+);', body)[1]
        self.assertEqual(ids, {('Debug', 'app'): 'com.simonilincev.wordhoard.dev', ('Release', 'app'): 'com.simonilincev.wordhoard',
                               ('Debug', 'widgets'): 'com.simonilincev.wordhoard.dev.widgets', ('Release', 'widgets'): 'com.simonilincev.wordhoard.widgets'})
        # The folder the app shares with its widgets, too.
        self.assertEqual(re.findall(r'WORDHOARD_GROUP = (\S+);', project), ['group.com.simonilincev.wordhoard.dev', 'group.com.simonilincev.wordhoard'])

    def test_the_widgets_know_nothing_of_the_journal(self):
        project = (ROOT / 'ios/Wordhoard.xcodeproj/project.pbxproj').read_text()
        widgets = next(p for p in re.findall(r'isa = PBXSourcesBuildPhase;.*?\};', project, re.S) if 'Widgets.swift' in p)
        self.assertEqual(re.findall(r'(\w+)\.swift in Sources', widgets), ['TodayFile', 'TodayFace', 'Faces', 'Widgets'])
        self.assertEqual(plistlib.loads((ROOT / 'ios/Group.entitlements').read_bytes()), {'com.apple.security.application-groups': ['$(WORDHOARD_GROUP)']})
        self.assertEqual(project.count('CODE_SIGN_ENTITLEMENTS = Group.entitlements;'), 2)
        for file in ['ios/App/TodayFile.swift', *(f'ios/Widgets/{name}.swift' for name in ['TodayFace', 'Faces', 'Widgets'])]:
            self.assertNotRegex((ROOT / file).read_text(), r'URLSession|CloudKit|UserDefaults')


class ICloudTest(unittest.TestCase):
    """iCloud is ready in both apps, and off until a build asks for it."""

    def plist(self, path):
        return plistlib.loads((ROOT / path).read_bytes())

    def test_the_ios_project_leaves_it_out(self):
        project = (ROOT / 'ios/Wordhoard.xcodeproj/project.pbxproj').read_text()
        self.assertEqual(re.findall(r'WORDHOARD_ICLOUD = (\w+);', project), ['off', 'off'])
        # "off" only claims the folder of the widgets.
        self.assertEqual(project.count('CODE_SIGN_ENTITLEMENTS = "$(WORDHOARD_ENTITLEMENTS_$(WORDHOARD_ICLOUD))";'), 2)
        self.assertEqual(set(re.findall(r'WORDHOARD_ENTITLEMENTS_(\w+) = (\S+);', project)),
                         {('Development', 'Wordhoard.entitlements'), ('Production', 'Wordhoard.entitlements'), ('off', 'Group.entitlements')})
        # Invented writing never reaches the zone of the real app.
        self.assertEqual(re.findall(r'WORDHOARD_ICLOUD_ZONE = (\w+);', project), ['Trial', 'Writing'])
        info = self.plist('ios/Info.plist')
        self.assertEqual((info['WordhoardICloud'], info['WordhoardICloudZone']), ('$(WORDHOARD_ICLOUD)', '$(WORDHOARD_ICLOUD_ZONE)'))
        self.assertNotIn('UIBackgroundModes', info)

    def test_testflight_asks_for_it_and_keeps_the_real_journal(self):
        script = (ROOT / 'ios/testflight.sh').read_text()
        # Build 3 went over to "Writing". A step back would part the iPhone from the Mac.
        self.assertEqual(re.findall(r'^(environment|zone|container)=(\S+)$', script, re.M),
                         [('environment', 'Production'), ('zone', 'Writing'), ('container', 'iCloud.com.simonilincev.wordhoard')])
        # Only STORE=1, for the App Store, makes a build that isn't for internal testers alone.
        self.assertEqual(re.findall(r'^.*STORE.*testFlight.*$', script, re.M),
                         ['    [[ -z "${STORE:-}" ]] || plutil -replace testFlightInternalTestingOnly -bool NO "$options"'])
        # The archive is built with them, and the finished app is checked against them.
        archive = re.search(r'xcodebuild archive.*?archive\.log', script, re.S)[0]
        self.assertIn('WORDHOARD_ICLOUD="$environment" WORDHOARD_ICLOUD_ZONE="$zone"', archive)
        check = script[script.index('\ncheck() {'):script.index('case "${1:-}"')]
        for line in ['\nWordhoardICloud $environment\n', '\nWordhoardICloudZone $zone\n', '"$team" "$id" "$environment" "$container" "$group"']:
            self.assertIn(line, check)
        options = self.plist('ios/ExportOptions.plist')
        self.assertEqual((options['iCloudContainerEnvironment'], options['testFlightInternalTestingOnly']), ('Production', True))
        # What the check allows is what the app claims.
        self.assertEqual(self.plist('ios/Wordhoard.entitlements'), {
            'com.apple.developer.icloud-container-environment': '$(WORDHOARD_ICLOUD)',
            'com.apple.developer.icloud-container-identifiers': ['iCloud.com.simonilincev.wordhoard'],
            'com.apple.developer.icloud-services': ['CloudKit'],
            'com.apple.security.application-groups': ['$(WORDHOARD_GROUP)']})
        needed = re.search(r'needed = \{(.*?)\}\n', check, re.S)[1]
        self.assertEqual(sorted(re.findall(r'"(com\.apple\.(?:developer\.icloud|security)[\w.-]+)"', needed)), sorted(self.plist('ios/Wordhoard.entitlements')))

    def test_the_mac_app_leaves_it_out(self):
        self.assertFalse([key for key in self.plist('desktop/Info.plist') if 'ICloud' in key])
        self.assertEqual(list(self.plist('desktop/Wordhoard.entitlements')), ['com.apple.security.device.audio-input'])

    def test_both_apps_claim_the_same_container_and_no_push(self):
        ios, mac = self.plist('ios/Wordhoard.entitlements'), self.plist('desktop/Wordhoard-iCloud.entitlements')
        for name in ['com.apple.developer.icloud-container-identifiers', 'com.apple.developer.icloud-services']:
            self.assertEqual(ios[name], mac[name])
        self.assertFalse([key for key in [*ios, *mac] if 'aps' in key])
        # What the normal Mac app may do, this one may as well.
        for key, value in self.plist('desktop/Wordhoard.entitlements').items():
            self.assertEqual(mac[key], value)

    def test_the_trial_apps_of_the_mac_claim_one_environment_each(self):
        real, development = self.plist('desktop/Wordhoard-iCloud.entitlements'), self.plist('desktop/Wordhoard-Trial.entitlements')
        production = self.plist('desktop/Wordhoard-Trial-Production.entitlements')
        environment = 'com.apple.developer.icloud-container-environment'
        self.assertEqual((development[environment], production[environment]), ('Development', 'Production'))
        self.assertEqual({**development, environment: 'Production'}, production)
        self.assertEqual({key for key in real if real[key] != production.get(key)}, {'com.apple.application-identifier'})
        # What macOS allows and what the app asks for are the same.
        build = (ROOT / 'desktop/build.sh').read_text()
        self.assertIn('environment=$trial zone=Trial', build)
        self.assertIn('[[ $trial == Production ]] && entitlements=Wordhoard-Trial-Production.entitlements', build)

    def test_the_schema_has_the_fields_the_app_writes(self):
        schema = (ROOT / 'cloudkit/schema.ckdb').read_text()
        fields = re.findall(r'^        ([a-z]+) ([A-Z0-9 ]+),$', schema, re.M)
        self.assertEqual(fields, [('kind', 'STRING'), ('format', 'INT64'), ('data', 'ENCRYPTED BYTES'), ('file', 'ASSET')])
        self.assertEqual(re.findall(r'RECORD TYPE (\w+)', schema), ['Item'])
        self.assertNotIn('_world', schema)
        code = (ROOT / 'desktop/Sources/CloudKitCloud.swift').read_text()
        self.assertEqual(re.findall(r'"(\w+)"', re.search(r'enum Field \{(.*)\}', code)[1]), [name for name, _ in fields])

    def test_the_code_asks_apple_to_delete_in_one_place_only(self):
        # Simon, 25 December 2026: after a reset of iCloud's security, Wordhoard
        # may delete its own copy, once he has pressed "Upload it again".
        # Nothing else may, so each step on the way there has one caller.
        paths = [path for folder in ('desktop/Sources', 'ios/App') for path in sorted((ROOT / folder).rglob('*.swift'))]
        self.assertGreater(len(paths), 40)
        # Without comments. A word in one is no call.
        code = {path.name: re.sub(r'//.*', '', path.read_text()) for path in paths}

        def found(pattern):
            return [(name, match) for name, text in code.items() for match in re.findall(pattern, text)]

        def body(name, start):
            text = code[name]
            begin = text.index(start)
            depth = 0
            for at in range(text.index('{', begin), len(text)):
                depth += {'{': 1, '}': -1}.get(text[at], 0)
                if not depth:
                    return text[begin:at + 1]
            self.fail(start)

        cloud = 'CloudKitCloud.swift'
        # Records are never deleted, and one zone in one place: ours.
        self.assertEqual(sorted(found(r'\bdeleting: ([^,)]+)')), [(cloud, '[]'), (cloud, '[]'), (cloud, '[zone]')])
        self.assertIn('modifyRecordZones(saving: [], deleting: [zone])', body(cloud, 'func deleteZone(_ zone: CKRecordZone.ID) async throws {'))
        self.assertFalse(found(r'\b(deleteRecord|delete\(with\w*|deleteRecordZone|CKModifyRecord\w+|recordZonesToDelete|recordZoneIDsToDelete|'
                               r'recordIDsToDelete|CKSyncEngine|CKSubscription|CKDatabaseSubscription)'))
        self.assertFalse([name for name, text in code.items() if 'privateCloudDatabase' in text and name != cloud])
        # Who asks for it: one function, after Apple has just said why.
        self.assertEqual(found(r'(?<!func )\b(deleteZone)\('), [(cloud, 'deleteZone')])
        remove = body(cloud, 'func removeUnreadable(of account: String) async throws {')
        steps = [remove.index(step) for step in ('self.account()', 'guard now == account', 'guard try await unreadable() else { return }', 'try sameAccount()',
                                                 '< freshFor', 'database.deleteZone(zone)')]
        self.assertEqual(steps, sorted(steps))
        # Only one thing counts as a reset.
        self.assertEqual(body(cloud, 'func unreadable() async throws -> Bool {').count('return true'), 1)
        self.assertIn('if isReset(error) { return true }', code[cloud])
        self.assertIn('error.code == .zoneNotFound && (error.userInfo[CKErrorUserDidResetEncryptedDataKey] as? NSNumber)?.boolValue == true', body(cloud, 'func isReset('))
        # And who asks for that: the loop, only for "Upload it again".
        # The runner has only the wrapper that stops every call while the download syncs. It decides nothing.
        self.assertEqual(found(r'(?<!func )\b(removeUnreadable)\('), [('SyncLoop.swift', 'removeUnreadable'), ('SyncRunner.swift', 'removeUnreadable')])
        self.assertIn('try await ask { try await cloud.removeUnreadable(of: account) }', body('SyncRunner.swift', 'private struct YieldingCloud: Cloud {'))
        begin = body('SyncLoop.swift', 'func begin(_ choice: SyncChoice) async throws {')
        self.assertRegex(begin, r'if upload, state\.enabled, state\.pause == \.zoneLost, state\.account == account, try await cloud\.unreadable\(\) \{'
                                r'\s+try store\.copyBeforeRestart\(\)\s+copied = true\s+try await cloud\.removeUnreadable\(of: account\)')
        self.assertEqual(re.findall(r'\bupload = .*', begin), ['upload = choice == .upload'])
        self.assertEqual(found(r'(?<!func )\b(begin\([^)]*\))'), [('SyncLoop.swift', 'begin(choice)')])
        self.assertEqual(found(r'(?<!func )\b(startAgain\([^)]*\))'), [('SyncRunner.swift', 'startAgain(again)')])
        self.assertEqual(found(r'(enable\(again: .*?\) (?:async|\?\?) \S+)'), [('SyncRunner.swift', 'enable(again: choice.flatMap(SyncChoice.init) ?? .combine)'),
                                                                          ('SyncRunner.swift', 'enable(again: SyncChoice? = nil) async throws')])
        self.assertEqual(found(r'([= (]\.upload\b)'), [('SyncLoop.swift', ' .upload')])
        # Before that, and before anything is made there: is it still his own account?
        self.assertLess(begin.index('return try store.pause(question)'), begin.index('cloud.unreadable()'))
        # The page sends it from that button alone.
        page = (ROOT / 'src/sync-ui.ts').read_text()
        self.assertEqual(page.count("choice: 'upload' }"), 1)
        self.assertRegex(page, r"label: 'Upload it again', primary: true, data: \{ choice: 'upload' \}")

    def test_a_profile_has_to_allow_everything(self):
        spec = importlib.util.spec_from_file_location('check_profile', ROOT / 'desktop/check-profile.py')
        check = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(check)
        claimed, now = self.plist('desktop/Wordhoard-iCloud.entitlements'), datetime.now(timezone.utc)
        allowed = {key: value for key, value in claimed.items() if not key.startswith('com.apple.security.')}
        allowed['com.apple.developer.icloud-services'] = '*'
        allowed['com.apple.developer.icloud-container-environment'] = ['Development', 'Production']
        good = {'ExpirationDate': (now + timedelta(days=9)).replace(tzinfo=None), 'Entitlements': allowed, 'ProvisionsAllDevices': True}
        self.assertEqual(list(check.problems(good, claimed, now)), [])
        # A development profile would only do for Development.
        listed = {**good, 'ProvisionsAllDevices': False}
        self.assertEqual(len(list(check.problems(listed, claimed, now))), 1)
        self.assertEqual(list(check.problems(listed, self.plist('desktop/Wordhoard-Trial.entitlements'), now)),
                         ["It doesn't allow 74XZC9N7BV.com.simonilincev.wordhoard for com.apple.application-identifier."])
        self.assertEqual(len(list(check.problems({**good, 'ExpirationDate': (now - timedelta(days=1)).replace(tzinfo=None)}, claimed, now))), 1)
        for key in allowed:
            left = {name: value for name, value in allowed.items() if name != key}
            self.assertTrue(list(check.problems({**good, 'Entitlements': left}, claimed, now)), key)
        other = {**allowed, 'com.apple.developer.icloud-container-identifiers': ['iCloud.other']}
        self.assertTrue(list(check.problems({**good, 'Entitlements': other}, claimed, now)))


if __name__ == '__main__':
    unittest.main()
