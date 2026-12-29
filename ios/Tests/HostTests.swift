import WebKit
import XCTest
@testable import Wordhoard

// The real page in the app's own web view, with a temporary journal.
@MainActor
final class HostTests: PageTestCase {
    private struct Check: Decodable {
        let check: String
        let ok: Bool
        let detail: String?
    }

    // The same checks as the Mac app. The page leaves out those for sounds and
    // dictation, so list the rest here: a check that goes missing is a failure.
    func testSelfTest() async throws {
        let file = try XCTUnwrap(Bundle(for: HostTests.self).url(forResource: "SelfTest", withExtension: "js"))
        let (web, service) = try await openPage()
        let json = try await call(web, String(contentsOf: file, encoding: .utf8) + "\nreturn await runSelfTest(false)")
        let checks = try JSONDecoder().decode([Check].self, from: Data(json.utf8))
        for result in checks {
            print("Self-test:", result.check, result.ok ? "ok" : "FAILED " + (result.detail ?? ""))
            XCTAssertTrue(result.ok, "\(result.check): \(result.detail ?? "")")
        }
        XCTAssertEqual(Set(checks.map(\.check)), [
            "secureContext", "crypto.randomUUID", "localStorage", "typeset PDF", "insights.js worker", "stats-worker.js dated drafts",
            "badges.js worker", "search.js worker", "fetch PUT and GET", "fetch POST", "app and flush",
            "dictation input and undo", "sanitized heading and list structure"])
        // What the page saved is in the store, not only in the page.
        let entries = try XCTUnwrap(service.journal.read()["entries"] as? [Journal.Record])
        XCTAssertTrue(entries.contains { $0["text"] as? String == "Řeka 📝 1" })
    }

    func testPageKnowsItsHost() async throws {
        let (web, _) = try await openPage()
        XCTAssertEqual(web.url, SchemeHandler.url)
        // Sync is left out of this build. One that has it says so.
        XCTAssertNil(SyncBuild.place)
        XCTAssertNil(web.sync)
        XCTAssertTrue(WebHost.description(of: .phone, syncs: true).contains("sync: true"))
        let host = try await call(web, "return JSON.stringify(window.wordhoardHost)")
        let idiom = UIDevice.current.userInterfaceIdiom == .pad ? "pad" : "phone"
        let version = try XCTUnwrap(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String)
        XCTAssertFalse(version.isEmpty)
        XCTAssertEqual(host, #"{"platform":"ios","idiom":"\#(idiom)","version":"\#(version)","can":{"sync":false,"dictation":false,"print":false,"sounds":false,"settings":true}}"#)
        XCTAssertTrue(WebHost.description(of: .pad).contains("idiom: 'pad'"))
        let viewport = try await call(web, "return document.querySelector('meta[name=viewport]').content")
        XCTAssertEqual(viewport, "width=device-width,initial-scale=1,viewport-fit=cover")
    }

    // Closing the share sheet is not a backup. Saving the file is.
    func testOnlySavedBackupIsRecorded() async throws {
        let (web, _) = try await openPage()
        try await wait(for: "the header") {
            try await call(web, "return String(!!document.querySelector('#editor') && !!document.querySelector('[data-go=settings]'))") == "true"
        }
        _ = try await call(web, "document.querySelector('[data-go=settings]').click(); return ''")
        try await wait(for: "Settings") {
            try await call(web, "return String(!!document.querySelector('[data-action=backup]'))") == "true"
        }
        let root = try XCTUnwrap(window?.rootViewController)
        // Neither is a copy on the clipboard.
        let toFiles = UIActivity.ActivityType("com.apple.DocumentManagerUICore.SaveToFiles")
        for (activity, count) in [(nil, 1), (UIActivity.ActivityType.copyToPasteboard, 2), (toFiles, 3)] {
            let saved = activity == toFiles
            _ = try await call(web, "document.querySelector('[data-action=backup]').click(); return ''")
            try await wait(for: "the share sheet") { root.presentedViewController is UIActivityViewController }
            let sheet = try XCTUnwrap(root.presentedViewController as? UIActivityViewController)
            let exports = FileManager.default.temporaryDirectory.appending(component: "Exports")
            let files = try FileManager.default.subpathsOfDirectory(atPath: exports.path).filter { $0.hasSuffix(".json") }
            XCTAssertEqual(files.count, count)
            for file in files {
                XCTAssertTrue(file.contains("wordhoard-backup-"), file)
                let backup = try JSONSerialization.jsonObject(with: Data(contentsOf: exports.appending(path: file))) as? [String: Any]
                XCTAssertNotNil(backup?["entries"])
            }
            sheet.completionWithItemsHandler?(activity, activity != nil, nil, nil)
            root.dismiss(animated: false)
            try await wait(for: "the sheet to close") { root.presentedViewController == nil }
            try await Task.sleep(for: .milliseconds(300))
            let line = try await call(web, "return document.querySelector('#last-backup').textContent")
            XCTAssertEqual(line.hasPrefix("No backup exported yet."), !saved, line)
        }
        TemporaryCopies.remove()
    }

    // A book and an e-book reach the share sheet whole, and the choices made for
    // them are only remembered once the file has gone somewhere.
    func testBookExports() async throws {
        let id = "64f81d73-dff9-4442-8ab3-60913d25cb5d", chapter = "a35466c2-8db4-48ef-bcdb-c825017b8648"
        let text = "The tide went out before anyone woke.\n\n---\n\n“Tuesday,” said Ivo."
        let journal = try Journal(home: folder.appending(component: "Wordhoard"), publicRoot: WebService.assets())
        _ = try journal.importEntries(["entries": [Journal.Record](), "projects": [
            ["id": id, "title": "Low water", "kind": "book", "archived": false,
             "chapters": [["id": chapter, "title": "One", "text": text]]] as Journal.Record]])
        let (web, service) = try await openPage()
        try await waitForEditor(web)
        _ = try await call(web, "await window.wordhoard.open({project:'\(id)'}); return ''")
        try await wait(for: "the book") { try await call(web, "return document.querySelector('#editor')?.dataset.project ?? ''") == id }
        let before = try service.journal.backup() as NSDictionary
        let root = try XCTUnwrap(window?.rootViewController)
        let exports = FileManager.default.temporaryDirectory.appending(component: "Exports")
        func tap(_ selector: String) async throws {
            try await wait(for: selector) { try await call(web, "return String(!!document.querySelector('\(selector)'))") == "true" }
            _ = try await call(web, "document.querySelector('\(selector)').click(); return ''")
        }
        for (format, start, saved) in [("pdf", "%PDF-", false), ("epub", "PK", true)] {
            try await tap(".project-top [data-action=project-menu]")
            try await tap("#modal [data-action=book-export]")
            try await tap("#export-" + format)
            try await wait(for: "the form") { try await call(web, "return String(!!document.querySelector('#book-export'))") == "true" }
            _ = try await call(web, "document.querySelector('#book-export [name=author]').value = 'M. Vane'; return ''")
            try await tap("#book-export [type=submit]")
            try await wait(for: "the share sheet") { root.presentedViewController is UIActivityViewController }
            let sheet = try XCTUnwrap(root.presentedViewController as? UIActivityViewController)
            let file = try XCTUnwrap(FileManager.default.subpathsOfDirectory(atPath: exports.path).first { $0.hasSuffix("Low water." + format) })
            let bytes = try Data(contentsOf: exports.appending(path: file))
            XCTAssertTrue(bytes.starts(with: Data(start.utf8)), file)
            XCTAssertGreaterThan(bytes.count, 1000)
            sheet.completionWithItemsHandler?(saved ? .copyToPasteboard : nil, saved, nil, nil)
            root.dismiss(animated: false)
            try await wait(for: "the sheet to close") { root.presentedViewController == nil }
            try await Task.sleep(for: .milliseconds(300))
            let kept = try await call(web, "return localStorage.getItem('ink:book-export') ?? ''")
            XCTAssertEqual(kept.contains("M. Vane"), saved, kept)
        }
        XCTAssertEqual(try service.journal.backup() as NSDictionary, before)
        TemporaryCopies.remove()
    }

    // The page unpacks a Word file itself, with what WebKit gives it.
    func testWordImport() async throws {
        let (web, _) = try await openPage()
        try await waitForEditor(web)
        let result = try await call(web, """
            const {prepareSubmission} = await import('/js/docx.js'), {readDraft} = await import('/js/import-file.js')
            const book = {title:'Low water', kind:'story', chapters:[{title:'', text:'The *tide* went out.\\n\\n“Tuesday,” said Ivo. Řeka 📝'}]}
            const bytes = prepareSubmission(book).docx({legalName:'M. Vane', byline:'', address:'1 Quay', phone:'1', email:'m@example.org',
                website:'', membership:'', paper:'A4', font:'Times New Roman'})
            return (await readDraft(new File([bytes], 'Low water.docx'))).read(false).text
            """)
        XCTAssertTrue(result.contains("The *tide* went out.\n\n“Tuesday,” said Ivo. Řeka 📝"), result)
    }

    // Words typed a moment ago are saved before iOS can stop the app.
    func testLeavingSaves() async throws {
        let (web, service) = try await openPage()
        try await waitForEditor(web)
        _ = try await call(web, "document.querySelector('#editor').insertText('Fog on the quay.'); return ''")
        let controller = try XCTUnwrap(window?.rootViewController as? WriterController)
        controller.leave()
        try await wait(for: "the save", seconds: 2) {
            let entries = try service.journal.read()["entries"] as? [Journal.Record]
            return entries?.contains { $0["text"] as? String == "Fog on the quay." } == true
        }
    }

    func testKeyboardReachesThePage() async throws {
        let (web, _) = try await openPage()
        try await waitForEditor(web)
        let screen = try XCTUnwrap(window?.windowScene?.screen), size = screen.bounds.size
        func move(height: CGFloat) {
            let frame = CGRect(x: 0, y: size.height - height, width: size.width, height: height)
            NotificationCenter.default.post(name: UIResponder.keyboardWillChangeFrameNotification, object: screen,
                                            userInfo: [UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: frame)])
        }
        func state() async throws -> String { try await call(web, "return document.documentElement.dataset.keyboard ?? 'down'") }
        move(height: 336)
        try await wait(for: "the keyboard") { try await state() == "up" }
        move(height: 0)
        try await wait(for: "no keyboard") { try await state() == "down" }
        // The bar a hardware keyboard shows.
        move(height: 69)
        try await Task.sleep(for: .milliseconds(300))
        let last = try await state()
        XCTAssertEqual(last, "down")
    }

    // Nothing at the end of the page may be under the keyboard or its bar, the
    // second time it opens as well.
    func testPageEndsAtTheKeyboard() async throws {
        let (web, _) = try await openPage()
        let screen = try XCTUnwrap(window?.windowScene?.screen), size = screen.bounds.size
        func move(to frame: CGRect) -> CGFloat {
            NotificationCenter.default.post(name: UIResponder.keyboardWillChangeFrameNotification, object: screen,
                                            userInfo: [UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: frame)])
            return web.frame.maxY
        }
        for height in [336.0, 414, 0, 414, 336, 69, 0] {
            XCTAssertEqual(move(to: CGRect(x: 0, y: size.height - height, width: size.width, height: height)), size.height - height)
        }
        // Moved off the screen with its height kept, as iOS hides it.
        _ = move(to: CGRect(x: 0, y: size.height - 414, width: size.width, height: 414))
        XCTAssertEqual(move(to: CGRect(x: 0, y: size.height, width: size.width, height: 414)), size.height)
        // An iPad's floating keyboard lies over the page.
        XCTAssertEqual(move(to: CGRect(x: 20, y: size.height - 500, width: 320, height: 300)), size.height)
        // Around a turn iOS can report our bar alone, at the bottom, while the
        // bar stands on the keys. Then the bar is right.
        let bar = web.bar
        window?.addSubview(bar)
        defer { bar.removeFromSuperview() }
        bar.translatesAutoresizingMaskIntoConstraints = true
        bar.frame = CGRect(x: 0, y: size.height - 345, width: size.width, height: 44)
        XCTAssertEqual(move(to: CGRect(x: 0, y: size.height - 44, width: size.width, height: 44)), size.height - 345)
        XCTAssertFalse(bar.isClosed)
        // Hidden, it counts for nothing, wherever the bar still is.
        XCTAssertEqual(move(to: CGRect(x: 0, y: size.height, width: size.width, height: 345)), size.height)
    }

    // The page fills the screen and is told what to keep clear of.
    func testPageReachesTheEdges() async throws {
        let (web, _) = try await openPage()
        let view = try XCTUnwrap(window?.rootViewController?.view)
        view.layoutIfNeeded()
        XCTAssertEqual(web.frame, view.bounds)
        XCTAssertGreaterThan(view.safeAreaInsets.top, 0)
        try await waitForEditor(web)
        // WebKit passes the insets on a moment after the page asks for them.
        try await wait(for: "the insets", seconds: 10) {
            try await call(web, """
                const probe = document.body.appendChild(document.createElement('div'))
                probe.style.cssText = 'position:fixed;height:env(safe-area-inset-top)'
                const height = Math.round(probe.getBoundingClientRect().height)
                probe.remove()
                return String(height)
                """) == String(Int(view.safeAreaInsets.top.rounded()))
        }
    }

    func testTextSize() async throws {
        func scale(_ size: UIContentSizeCategory) -> Int { WebHost.textScale(for: UITraitCollection(preferredContentSizeCategory: size)) }
        XCTAssertEqual(scale(.large), 100)
        XCTAssertGreaterThan(scale(.extraExtraLarge), 100)
        XCTAssertLessThan(scale(.small), 100)
        XCTAssertEqual(scale(.accessibilityExtraExtraExtraLarge), 135)
        let (web, _) = try await openPage()
        web.traitOverrides.preferredContentSizeCategory = .accessibilityLarge
        try await wait(for: "larger text") { try await call(web, "return document.documentElement.style.fontSize") == "135%" }
    }

    // Night has light status bar text on the page's own color, not on white.
    func testStripsMatchTheTheme() async throws {
        let (web, _) = try await openPage()
        let controller = try XCTUnwrap(window?.rootViewController)
        func white() -> CGFloat {
            var white: CGFloat = -1
            controller.view.backgroundColor?.getWhite(&white, alpha: nil)
            return white
        }
        for (theme, dark) in [("night", true), ("day", false)] {
            _ = try await call(web, "document.documentElement.dataset.theme = '\(theme)'; return ''")
            try await wait(for: theme) { dark ? white() < 0.2 : white() > 0.9 }
            XCTAssertEqual(controller.preferredStatusBarStyle, dark ? .lightContent : .darkContent)
            // The keyboard takes its color from here.
            XCTAssertEqual(controller.overrideUserInterfaceStyle, dark ? .dark : .light)
        }
        _ = try await call(web, "document.documentElement.dataset.theme = 'auto'; return ''")
        try await wait(for: "auto") { controller.overrideUserInterfaceStyle == .unspecified }
    }

    // The handles of a selection have the page's accent.
    func testTintIsThePagesAccent() async throws {
        let (web, _) = try await openPage()
        for theme in ["night", "cream", "day"] {
            let accent = try await call(web, "document.documentElement.dataset.theme = '\(theme)'; return getComputedStyle(document.documentElement).getPropertyValue('--accent')")
            try await wait(for: theme + accent) {
                var (red, green, blue): (CGFloat, CGFloat, CGFloat) = (0, 0, 0)
                web.tintColor.resolvedColor(with: web.traitCollection).getRed(&red, green: &green, blue: &blue, alpha: nil)
                return "#" + [red, green, blue].map { String(format: "%02x", Int(($0 * 255).rounded())) }.joined() == accent.trimmingCharacters(in: .whitespaces)
            }
        }
    }

    func testBundle() throws {
        let page = try WebService.assets()
        XCTAssertEqual(page.deletingLastPathComponent().path, Bundle.main.bundleURL.path)
        let files = FileManager.default
        for name in ["index.html", "js/app.js", "js/insights.js", "js/vendor/purify.es.mjs", "fonts/book/EBGaramond-Regular.otf", "hyphen/en-us.txt"] {
            XCTAssertTrue(files.fileExists(atPath: page.appending(path: name).path), name)
        }
        XCTAssertFalse(files.fileExists(atPath: page.appending(path: "sounds").path))
        XCTAssertNil(Bundle.main.url(forResource: "SelfTest", withExtension: "js"))
        XCTAssertNotNil(Bundle.main.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"))
    }

    // A missing journal shows the advice and leaves the folder alone.
    func testMissingJournalIsExplained() async throws {
        let home = folder.appending(component: "Wordhoard"), backups = home.appending(component: "backups")
        let root = try WebService.assets(), files = FileManager.default
        try files.createDirectory(at: backups, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try Data().write(to: backups.appending(component: "2027-01-09.json.gz"))
        let controller = WriterController(offscreen: true, home: home, reminders: reminders, lock: lock) { try WebService(home: home, publicRoot: root) }
        try await show(controller)
        func shown() -> UIContentUnavailableConfiguration? {
            controller.contentUnavailableConfiguration as? UIContentUnavailableConfiguration
        }
        try await wait(for: "the message") { shown() != nil }
        XCTAssertEqual(shown()?.secondaryText?.contains("backups/2027-01-09.json.gz"), true, shown()?.secondaryText ?? "")
        XCTAssertNil(controller.web)
        // An empty file is nothing to save.
        XCTAssertNil(shown()?.secondaryButtonProperties.primaryAction)
        XCTAssertEqual(try files.contentsOfDirectory(atPath: home.path), ["backups"])

        // Try again works once the problem is gone.
        try files.removeItem(at: backups)
        let button = UIButton(primaryAction: try XCTUnwrap(shown()?.buttonProperties.primaryAction))
        button.sendActions(for: .primaryActionTriggered)
        try await wait(for: "the page") { controller.web != nil }
        XCTAssertNil(shown())
    }

    // A journal that can't open can still be copied out of the app.
    func testBrokenJournalCanBeCopied() async throws {
        let home = folder.appending(component: "Wordhoard"), backups = home.appending(component: "backups")
        let root = try WebService.assets(), files = FileManager.default
        try files.createDirectory(at: backups, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        for (name, text) in [("2027-01-08.json", "{\"snapshotSequence\":1}"), ("2027-01-09.json", "{\"snapshotSequence\":2}")] {
            try Data(text.utf8).write(to: backups.appending(component: name))
        }
        let journal = home.appending(component: "journal.sqlite3"), broken = Data("Not a database, but someone's writing.".utf8)
        try broken.write(to: journal)
        let controller = WriterController(offscreen: true, home: home, reminders: reminders, lock: lock) { try WebService(home: home, publicRoot: root) }
        try await show(controller)
        func shown() -> UIContentUnavailableConfiguration? {
            controller.contentUnavailableConfiguration as? UIContentUnavailableConfiguration
        }
        try await wait(for: "the message") { shown() != nil }
        XCTAssertEqual(shown()?.secondaryText?.contains("don’t delete the app"), true, shown()?.secondaryText ?? "")
        XCTAssertEqual(WriterController.journalFiles(in: home).map(\.lastPathComponent), ["2027-01-09.json", "journal.sqlite3"])
        let button = UIButton(primaryAction: try XCTUnwrap(shown()?.secondaryButtonProperties.primaryAction))
        button.sendActions(for: .primaryActionTriggered)
        try await wait(for: "the share sheet") { controller.presentedViewController is UIActivityViewController }
        let exports = files.temporaryDirectory.appending(component: "Exports")
        let copy = try XCTUnwrap(files.subpathsOfDirectory(atPath: exports.path).first { $0.hasSuffix("journal.sqlite3") })
        XCTAssertEqual(try Data(contentsOf: exports.appending(path: copy)), broken)
        XCTAssertEqual(try Data(contentsOf: journal), broken)
        controller.dismiss(animated: false)
        TemporaryCopies.remove()
    }
}
