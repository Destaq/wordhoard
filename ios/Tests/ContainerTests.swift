import XCTest
@testable import Wordhoard

// The store inside the app's own container. Every test but the first uses a
// temporary folder, and all the writing is invented.
final class ContainerTests: XCTestCase {
    private var folder: URL!
    private var root: URL!
    private var home: URL { folder.appending(component: "Wordhoard") }

    override func setUpWithError() throws {
        folder = FileManager.default.temporaryDirectory.appending(component: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        root = try WebService.assets()
    }

    override func tearDownWithError() throws {
        try FileManager.default.removeItem(at: folder)
    }

    private func mode(_ url: URL) throws -> Int? {
        try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int
    }
    private func open() throws -> Journal { try Journal(home: home, publicRoot: root) }
    private func entries(_ journal: Journal) throws -> [Journal.Record] {
        try XCTUnwrap(journal.read()["entries"] as? [Journal.Record])
    }
    private var database: URL { home.appending(component: "journal.sqlite3") }

    private static let bookID = "64f81d73-dff9-4442-8ab3-60913d25cb5d"
    private func script(revision: Int = 0) -> Journal.Record {
        ["id": Self.bookID, "title": "The lighthouse", "kind": "script", "archived": false, "revision": revision,
         "frozen": 0, "chapters": [["id": "a35466c2-8db4-48ef-bcdb-c825017b8648", "title": "",
                                    "text": "INT. LAMP ROOM - NIGHT", "frozen": 0, "origins": [[0, 22, "pasted"]], "tokens": ""]]]
    }

    // Opens the app's own journal, but writes nothing to it.
    func testAppJournalStaysInTheContainer() throws {
        setenv("WORDS_HOME", folder.appending(component: "elsewhere").path, 1)
        defer { unsetenv("WORDS_HOME") }
        let journal = try DataFolder.open(publicRoot: root)
        XCTAssertEqual(journal.home.lastPathComponent, "Wordhoard")
        XCTAssertEqual(WebService.realPath(journal.home.deletingLastPathComponent()),
                       WebService.realPath(.applicationSupportDirectory))
        XCTAssertTrue(journal.home.path.hasPrefix(try XCTUnwrap(WebService.realPath(URL(filePath: NSHomeDirectory()))).path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.appending(component: "elsewhere").path))
        XCTAssertEqual(try mode(journal.home), 0o700)
        let file = journal.home.appending(component: "journal.sqlite3")
        XCTAssertEqual(try mode(file), 0o600)
        #if !targetEnvironment(simulator)
        for url in [journal.home, file] {
            let kind = try FileManager.default.attributesOfItem(atPath: url.path)[.protectionKey] as? FileProtectionType
            XCTAssertEqual(kind, .completeUntilFirstUserAuthentication)
        }
        #endif
    }

    func testSaveAndReopen() throws {
        let first = try open()
        XCTAssertEqual(try first.save("2027-01-09", ["text": "Řeka 📝 नदी", "revision": 0]).0, 200)
        XCTAssertEqual(try first.saveProject(Self.bookID, script()).0, 200)
        XCTAssertEqual(try first.save("2027-01-09", ["text": "Řeka 📝 नदी, again", "revision": 1]).0, 200)

        let second = try open()
        XCTAssertEqual(second.journalID, first.journalID)
        XCTAssertEqual(try entries(second).map { $0["text"] as? String }, ["Řeka 📝 नदी, again"])
        let earlier = try XCTUnwrap(second.read("2027-01-09")["entries"] as? [Journal.Record])
        XCTAssertEqual(earlier.map { $0["text"] as? String }, ["Řeka 📝 नदी"])
        let books = try XCTUnwrap(second.projects()["projects"] as? [Journal.Record])
        XCTAssertEqual(books.map { $0["kind"] as? String }, ["script"])

        // The app's umask keeps every file private.
        let names = try FileManager.default.subpathsOfDirectory(atPath: home.path)
        XCTAssertTrue(names.contains { $0.hasPrefix("backups/") }, "\(names)")
        for name in names {
            XCTAssertEqual(try XCTUnwrap(mode(home.appending(path: name))) & 0o077, 0, name)
        }
    }

    // Two launches can race to create the journal. Neither may replace the other's.
    func testFirstOpeningPublishesOneJournal() async throws {
        let home = home, root = try XCTUnwrap(root)
        let identities = try await withThrowingTaskGroup(of: String.self) { group in
            for _ in 0..<8 { group.addTask { try Journal(home: home, publicRoot: root).journalID } }
            return try await group.reduce(into: Set<String>()) { $0.insert($1) }
        }
        XCTAssertEqual(identities.count, 1)
        XCTAssertEqual(try open().journalID, identities.first)
        let names = try FileManager.default.contentsOfDirectory(atPath: home.path)
        XCTAssertEqual(names.filter { !$0.hasPrefix("journal.sqlite3") }, [])
    }

    func testRestoreBackup() throws {
        let original = try open()
        _ = try original.save("2027-01-08", ["text": "Fog on the pier.", "title": "Pier", "revision": 0])
        _ = try original.save("2027-01-08", ["text": "Fog on the pier. Gulls.", "title": "Pier", "revision": 1])
        _ = try original.saveProject(Self.bookID, script())
        _ = try original.setGoal(["goal": 400])
        let backup = try JSONSerialization.data(withJSONObject: original.backup())

        let restored = try Journal(home: folder.appending(component: "Restored"), publicRoot: root)
        let report = try restored.importEntries(WebService.parse(backup))
        XCTAssertEqual(report["imported"] as? Int, 1)
        XCTAssertEqual(report["projectsImported"] as? Int, 1)
        // Compare every section, earlier versions included.
        XCTAssertEqual(try restored.backup() as NSDictionary, try original.backup() as NSDictionary)
        XCTAssertNotEqual(restored.journalID, original.journalID)
    }

    // Names a writer has corrected in Stats go wherever the manuscript goes.
    // Damage to them never keeps anyone out of the manuscript.
    func testCastCorrections() throws {
        let cast = [["Carver", "Old Man Carver"], ["Kid", ""], ["Ox", "Ox"]]
        func book(_ journal: Journal) throws -> Journal.Record {
            try XCTUnwrap((journal.projects()["projects"] as? [Journal.Record])?.first)
        }
        var journal = try open()
        XCTAssertEqual(try journal.saveProject(Self.bookID, script().merging(["cast": cast]) { $1 }).0, 200)
        journal = try open()
        XCTAssertEqual(try book(journal)["cast"] as? [[String]], cast)
        XCTAssertEqual(try journal.saveProject(Self.bookID, book(journal).merging(["title": "Lamp"]) { $1 }).0, 200)
        XCTAssertEqual(try book(journal)["cast"] as? [[String]], cast)

        let backup = try JSONSerialization.data(withJSONObject: journal.backup())
        let restored = try Journal(home: folder.appending(component: "Restored"), publicRoot: root)
        _ = try restored.importEntries(WebService.parse(backup))
        XCTAssertEqual(try book(restored)["cast"] as? [[String]], cast)

        for damage in ["[[\"\",\"Kid\"]]", "[[\"Kid\"]]", "\"Kid\"", "null"] {
            try SQLite(database.path).run("UPDATE projects SET body=json_set(body,'$.cast',json(?))", [damage])
            journal = try open()
            var saved = try book(journal)
            XCTAssertNil(saved["cast"], damage)
            XCTAssertEqual((saved["chapters"] as? [Journal.Record])?.first?["text"] as? String, "INT. LAMP ROOM - NIGHT")
            saved["title"] = "After " + damage
            XCTAssertEqual(try journal.saveProject(Self.bookID, saved).0, 200)
            XCTAssertEqual(try book(journal)["title"] as? String, "After " + damage)
        }
    }

    // Sync will need the text as it was first imported.
    func testImportKeepsTheOriginals() throws {
        let journal = try open()
        _ = try journal.importEntries(["entries": [["date": "2027-01-08", "text": "Fog on the pier."]], "projects": [script()]])
        let db = try SQLite(database.path)
        XCTAssertEqual(try db.scalar("SELECT count(*) FROM sync_root"), "3")
        XCTAssertEqual(try db.scalar("SELECT json_extract(body,'$.text') FROM sync_root WHERE name='day.2027-01-08'"), "Fog on the pier.")
    }

    func testDamagedJournalIsNeverReplaced() throws {
        let journal = try open()
        _ = try journal.save("2027-01-09", ["text": "One", "revision": 0])
        _ = try journal.save("2027-01-09", ["text": "Two", "revision": 1]) // Makes a backup.
        let copies = try DataFolder.backupFiles(home.appending(component: "backups"))
        let newest = try XCTUnwrap(copies.last)
        let files = FileManager.default
        for name in ["-wal", "-shm"] { try? files.removeItem(atPath: database.path + name) }

        for damage in [Data(), Data("Not a database, just words. ".utf8)] {
            try damage.write(to: database)
            XCTAssertThrowsError(try open())
            XCTAssertEqual(try Data(contentsOf: database), damage)
        }
        try files.removeItem(at: database)
        for _ in 1...2 {
            XCTAssertThrowsError(try open()) { error in
                XCTAssertTrue(error.localizedDescription.contains("backups/" + newest), error.localizedDescription)
            }
            XCTAssertFalse(files.fileExists(atPath: database.path))
        }
        XCTAssertEqual(try DataFolder.backupFiles(home.appending(component: "backups")), copies)
    }
}
