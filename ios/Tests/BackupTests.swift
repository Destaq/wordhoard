import WebKit
import XCTest
@testable import Wordhoard

// A backup of the Mac app, restored and saved again on this device through the
// page, has the same documents. tests/backup-devices.test.ts does the way back.
// Both example backups are from the day after their last page: restoring a page
// that is still open on a later day settles its word counts.
final class BackupTests: PageTestCase {
    private typealias Documents = [String: NSObject]

    // Every document under its own name, so a difference says which one.
    private func documents(_ json: Data) throws -> Documents {
        var backup = try XCTUnwrap(JSONSerialization.jsonObject(with: json) as? [String: Any]), found: Documents = [:]
        for (section, fields) in [("entries", ["date"]), ("projects", ["id"]), ("dayDrafts", ["date", "projectId", "chapterId"]),
                                  ("revisions", ["date", "revision"]), ("projectRevisions", ["id", "revision"])] {
            for row in try XCTUnwrap(backup.removeValue(forKey: section) as? [[String: Any]], section) {
                let name = ([section] + fields.map { String(describing: row[$0] ?? "?") }).joined(separator: " ")
                XCTAssertNil(found[name], name)
                found[name] = row as NSDictionary
            }
        }
        found["settings"] = backup as NSDictionary
        return found
    }

    private func has(_ web: WebHost, _ selector: String) async throws -> Bool {
        try await call(web, "return String(!!document.querySelector('\(selector)'))") == "true"
    }
    private func tap(_ web: WebHost, _ selector: String) async throws {
        try await wait(for: selector, seconds: 20) { try await has(web, selector) }
        _ = try await call(web, "document.querySelector('\(selector)').click(); return ''")
    }

    private func restore(_ web: WebHost, _ json: Data) async throws {
        try await wait(for: "the header") { try await call(web, "return String(!!document.documentElement.dataset.idiom && !!document.querySelector('[data-go=settings]'))") == "true" }
        try await tap(web, "[data-go=settings]")
        try await tap(web, "[data-action=import]")
        try await wait(for: "the file input") { try await has(web, "#file") }
        // The way a chosen file reaches the page. The picker itself is Apple's.
        _ = try await web.answer("""
            const chosen = new DataTransfer(), file = document.querySelector('#file')
            chosen.items.add(new File([backup], 'wordhoard-backup.json', {type: 'application/json'}))
            file.files = chosen.files
            if (!file.files.length) throw Error('No file')
            file.dispatchEvent(new Event('change'))
            """, ["backup": XCTUnwrap(String(data: json, encoding: .utf8))])
        try await tap(web, "#import-result [data-action=do-import]")
        // It says what it restored once it has read everything back.
        try await wait(for: "the restored writing") { try await call(web, "return document.querySelector('#modal').textContent").contains("Skipped") }
        try await tap(web, "#import-result [data-action=close]")
    }

    private func export(_ web: WebHost) async throws -> Data {
        TemporaryCopies.remove()
        let root = try controller, exports = FileManager.default.temporaryDirectory.appending(component: "Exports")
        try await tap(web, "[data-go=settings]")
        try await tap(web, "[data-action=backup]")
        try await wait(for: "the share sheet") { root.presentedViewController is UIActivityViewController }
        let file = try XCTUnwrap(FileManager.default.subpathsOfDirectory(atPath: exports.path).first { $0.hasSuffix(".json") })
        let json = try Data(contentsOf: exports.appending(path: file))
        root.dismiss(animated: false)
        try await wait(for: "the sheet to close") { root.presentedViewController == nil }
        TemporaryCopies.remove()
        return json
    }

    // For the way back, and for iphone-backup.json.
    private func keep(_ json: Data, _ name: String) throws {
        guard let folder = ProcessInfo.processInfo.environment["BACKUPS"] else { return }
        try json.write(to: URL(filePath: folder).appending(component: name))
    }

    private func compare(_ after: Documents, _ before: Documents) {
        XCTAssertEqual(after.keys.sorted(), before.keys.sorted())
        for (name, document) in before { XCTAssertEqual(after[name], document, name) }
    }

    func testMacBackup() async throws {
        let bundle = Bundle(for: Self.self)
        // BACKUP gives another one, such as a much larger journal.
        let given = ProcessInfo.processInfo.environment["BACKUP"].map { URL(filePath: $0) }
        let json = try Data(contentsOf: XCTUnwrap(given ?? bundle.url(forResource: "mac-backup", withExtension: "json")))
        let before = try documents(json)
        XCTAssertGreaterThan(before.count, 25)
        let (web, _) = try await openPage()
        try await restore(web, json)
        let made = try await export(web), after = try documents(made)
        try keep(made, "restored.json")
        compare(after, before)
        if after == before { print("BACKUP \(before.count) documents from the Mac, \(json.count) bytes, the same after a restore here") }

        // Restoring it a second time changes nothing either.
        try await restore(web, json)
        let again = try await documents(export(web))
        compare(again, before)
    }

    // Settings says that a copy is made by itself. The journal and its copies are also
    // part of the phone's own iCloud or computer backup, which leaves out only temporary
    // folders and what an app marks.
    func testDailyCopiesAreMadeAndPartOfTheDevicesBackup() throws {
        XCTAssertEqual(DataFolder.home.deletingLastPathComponent().standardizedFileURL, URL.applicationSupportDirectory.standardizedFileURL)
        let home = folder.appending(component: "Wordhoard"), service = try WebService(home: home, publicRoot: WebService.assets())
        let day = { (ago: Double) in Date(timeIntervalSinceNow: -ago * 86_400).formatted(Date.ISO8601FormatStyle(timeZone: .current).year().month().day()) }
        for (ago, revision) in [(1.0, 0), (0, 0)] {
            let page: [String: Any] = ["text": "Low water.", "origins": [[0, 10, "typed", day(ago)] as [Any]], "revision": revision]
            XCTAssertEqual(try service.journal.save(day(ago), page).0, 200)
        }
        let copies = try DataFolder.backupFiles(home.appending(component: "backups"))
        XCTAssertEqual(copies.count, 1)
        for path in ["", "journal.sqlite3", "backups"] + copies.map({ "backups/" + $0 }) {
            let file = path.isEmpty ? home : home.appending(path: path)
            XCTAssertEqual(try file.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, false, path)
        }
    }

    // Writes here on top of the Mac's backup.
    func testBackupFromThisDevice() async throws {
        let (web, service) = try await openPage()
        let json = try Data(contentsOf: XCTUnwrap(Bundle(for: Self.self).url(forResource: "mac-backup", withExtension: "json")))
        try await restore(web, json)
        func write(_ parts: [String]) async throws {
            for part in parts {
                _ = try await call(web, "const page = document.querySelector('#editor'); page.focus(); page.setSelectionRange(page.value.length); page.insertText('\(part)'); return ''")
                try await wait(for: "the save", seconds: 15) { try String(describing: service.journal.backup()).contains(part.trimmingCharacters(in: .whitespacesAndNewlines).prefix(9)) }
                try await Task.sleep(for: .milliseconds(300))
            }
        }
        _ = try await call(web, "await window.wordhoard.open({day: new Intl.DateTimeFormat('sv').format(new Date())}); return ''")
        try await wait(for: "today's page") { try await call(web, "const page = document.querySelector('#editor'); return String(!!page && !page.dataset.project)") == "true" }
        try await write(["Written on the telephone, under the lamp.", " Wrzesień 🦦 and a second save."])
        let book = try XCTUnwrap((service.journal.backup()["projects"] as? [[String: Any]])?.first { $0["title"] as? String == "Low water" }?["id"] as? String)
        _ = try await call(web, "await window.wordhoard.open({project: '\(book)'}); return ''")
        try await wait(for: "the book") { try await call(web, "return document.querySelector('#editor')?.dataset.project ?? ''") == book }
        try await write([" Quietly, the *lamp* went out.", " Halyards knocked all night."])
        let made = try await export(web)
        let store = try JSONSerialization.data(withJSONObject: service.journal.backup())
        try compare(documents(made), documents(store))
        XCTAssertGreaterThan(try documents(made).count, try documents(json).count)
        try keep(made, "written.json")
    }
}
