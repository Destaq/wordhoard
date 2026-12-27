"""The Mac app for the App Store: what its project puts in, and what stays out. Needs no Xcode."""
from pathlib import Path
import plistlib
import re
import struct
import unittest

ROOT = Path(__file__).resolve().parents[1]
STORE = ROOT / 'desktop/Store'
PROJECT = (ROOT / 'desktop/WordhoardStore.xcodeproj/project.pbxproj').read_text()
# Updates, the local port and the modes for tests.
LEFT_OUT = {'Updates.swift', 'Loopback.swift', 'Stdio.swift'}
# What the app may do in any build.
RIGHTS = {f'com.apple.security.{name}': True for name in (
    'app-sandbox', 'network.client', 'files.user-selected.read-write', 'files.bookmarks.app-scope',
    'files.downloads.read-write', 'device.audio-input', 'print')}


def settings(build):
    """What the Debug or the Release app has of its own."""
    found = [body for body, name in re.findall(r'isa = XCBuildConfiguration;(.*?)\n\t\t\tname = (\w+);', PROJECT, re.S)
             if name == build and 'PRODUCT_BUNDLE_IDENTIFIER' in body]
    assert len(found) == 1
    return {name: value.strip('"') for name, value in re.findall(r'(\w+) = ([^;{]+);', found[0])}


def exceptions(folder):
    body = re.search(rf'Exceptions for "{folder}" folder in "WordhoardStore" target \*/ = \{{.*?membershipExceptions = \((.*?)\);', PROJECT, re.S)[1]
    return {name.strip().strip('"') for name in body.split(',') if name.strip()}


class StoreProjectTest(unittest.TestCase):
    def test_the_folders_leave_out_what_an_app_in_the_store_may_not_have(self):
        self.assertEqual(exceptions('Sources'), LEFT_OUT)
        for name in LEFT_OUT:
            self.assertTrue((ROOT / 'desktop/Sources' / name).is_file(), name)
        # A synchronized folder adds each file that isn't named here, also one added later.
        files = {str(path.relative_to(STORE)) for path in STORE.rglob('*')
                 if path.is_file() and path.name != '.DS_Store' and 'Assets.xcassets' not in path.parts}
        app = {name for name in files if name.endswith('.swift') and '/' not in name and name != 'Trial.swift'}
        self.assertEqual(files - app, exceptions('Store') - {'Assets.xcassets'})
        # The script for the test app builds the same ones.
        script = (ROOT / 'desktop/build-store.sh').read_text()
        listed = re.search(r'case "\$source" in (.*?)\) continue', script, re.S)[1]
        self.assertEqual(set(re.findall(r'(\w+\.swift)', listed)), LEFT_OUT | {'Trial.swift'})

    def test_only_the_release_has_the_id_of_the_store(self):
        ids = {name: re.search(r'PRODUCT_BUNDLE_IDENTIFIER = (\S+);', body)[1]
               for body, name in re.findall(r'isa = XCBuildConfiguration;(.*?)\n\t\t\tname = (\w+);', PROJECT, re.S) if 'PRODUCT_BUNDLE' in body}
        # Run in Xcode builds Debug. That app must never look for the real journal.
        self.assertEqual(ids, {'Debug': 'com.simonilincev.wordhoard.sandboxtest', 'Release': 'com.simonilincev.wordhoard'})
        scheme = (ROOT / 'desktop/WordhoardStore.xcodeproj/xcshareddata/xcschemes/WordhoardStore.xcscheme').read_text()
        self.assertEqual(re.search(r'<LaunchAction\s+buildConfiguration = "(\w+)"', scheme)[1], 'Debug')
        self.assertEqual(re.search(r'<ArchiveAction\s+buildConfiguration = "(\w+)"', scheme)[1], 'Release')
        self.assertEqual(set(re.findall(r'SWIFT_ACTIVE_COMPILATION_CONDITIONS = "?([^";]+)', PROJECT)), {'DEBUG STORE', 'STORE'})

    def test_it_may_do_what_it_needs_and_nothing_else(self):
        rights = plistlib.loads((STORE / 'Wordhoard-Store.entitlements').read_bytes())
        # The same iCloud as in the download, and the same Keychain: its own App ID.
        download = plistlib.loads((ROOT / 'desktop/Wordhoard-iCloud.entitlements').read_bytes())
        icloud = {key: value for key, value in download.items() if key.startswith('com.apple.developer.icloud-')}
        self.assertEqual(len(icloud), 3)
        shared = download['com.apple.application-identifier']
        self.assertEqual(rights, {**RIGHTS, **icloud, 'keychain-access-groups': [shared]})
        self.assertIn(f'group: "{shared}"', (ROOT / 'desktop/Sources/SyncWriter.swift').read_text())
        # A build for trying things out can be signed without a profile, and reaches no iCloud.
        self.assertEqual(plistlib.loads((STORE / 'Wordhoard-Store-Test.entitlements').read_bytes()), RIGHTS)
        self.assertIn('ENABLE_HARDENED_RUNTIME = YES;', PROJECT)

    def test_only_the_release_syncs_and_as_the_download_does(self):
        release, debug = settings('Release'), settings('Debug')
        self.assertEqual((release['WORDHOARD_ICLOUD'], release['WORDHOARD_ICLOUD_ZONE']), ('Production', 'Writing'))
        self.assertEqual(release['CODE_SIGN_ENTITLEMENTS'], 'Store/Wordhoard-Store.entitlements')
        self.assertEqual((debug['WORDHOARD_ICLOUD'], debug['CODE_SIGN_ENTITLEMENTS']), ('off', 'Store/Wordhoard-Store-Test.entitlements'))
        info = plistlib.loads((STORE / 'Info.plist').read_bytes())
        self.assertEqual({key: value for key, value in info.items() if key.startswith('Wordhoard')},
                         {'WordhoardICloud': '$(WORDHOARD_ICLOUD)', 'WordhoardICloudZone': '$(WORDHOARD_ICLOUD_ZONE)'})
        self.assertEqual(plistlib.loads((STORE / 'export.plist').read_bytes())['iCloudContainerEnvironment'], 'Production')
        self.assertIn('set_info WordhoardICloud off', (ROOT / 'desktop/build-store.sh').read_text())
        # Without looking for the download, two apps would sync one journal at once.
        self.assertRegex((STORE / 'StoreLaunch.swift').read_text(), r'SyncRunner\(service, page: native\.syncPage, other: DownloadedApp\(')

    def test_what_it_says_about_itself(self):
        info = plistlib.loads((STORE / 'Info.plist').read_bytes())
        self.assertEqual(info['LSApplicationCategoryType'], 'public.app-category.productivity')
        self.assertIs(info['ITSAppUsesNonExemptEncryption'], False)
        self.assertEqual(info['CFBundleIdentifier'], '$(PRODUCT_BUNDLE_IDENTIFIER)')
        self.assertFalse([key for key in info if key in ('NSAppTransportSecurity', 'LSUIElement', 'WordhoardSource', 'WordhoardOldJournal')])
        # In Applications it lies beside the download, which is Wordhoard.app.
        self.assertIn('PRODUCT_NAME = "Wordhoard Journal";', PROJECT)
        self.assertIn('../ios/PrivacyInfo.xcprivacy', PROJECT)

    def test_the_page_knows_that_it_is_in_the_store(self):
        # Without it the page would offer pictures that the age rating doesn't cover.
        self.assertIn("{platform: 'mac', idiom: 'desktop', store: true,", (STORE / 'PageStart.swift').read_text())
        main = (ROOT / 'desktop/Sources/main.swift').read_text()
        self.assertRegex(main, r'#if STORE\s+webView\.configuration\.userContentController\.addUserScript\(\s*WKUserScript\(source: storePage')

    def test_about_leads_to_no_other_download(self):
        links = (ROOT / 'desktop/Sources/About.swift').read_text().split('#if STORE')[1].split('#else')[0]
        self.assertIn('/privacy', links)
        self.assertNotIn('github', links)

    def test_the_icon_has_every_size(self):
        icons = STORE / 'Assets.xcassets/AppIcon.appiconset'
        for size in (16, 32, 64, 128, 256, 512, 1024):
            data = (icons / f'icon-{size}.png').read_bytes()
            self.assertEqual(struct.unpack('>II', data[16:24]), (size, size))


if __name__ == '__main__':
    unittest.main()
