import AppKit
import SwiftUI
import WebKit
import os

private func expect(_ ok: @autoclosure () throws -> Bool, _ message: @autoclosure () -> String = "", line: Int = #line) {
    do { if try ok() { return } } catch { print(error) }
    print("Failed at line \(line). \(message())")
    exit(EXIT_FAILURE)
}

// The first start of the store app, against invented folders. Nothing here
// opens a window. Script answers in place of the screens and Apple's folder
// window, and the folder permissions are ordinary bookmarks.
@MainActor
private final class Script: JournalDialogs {
    struct Step {
        let title: String
        let choice: JournalScreen.Choice
        var pick: URL?
        var first: () throws -> Void = {}
    }
    var steps: [Step] = []
    var seen: [JournalScreen] = []
    var near: [URL] = []
    private var pick: URL?

    func ask(_ screen: JournalScreen) async -> JournalScreen.Choice {
        seen.append(screen)
        expect(!steps.isEmpty, "Unexpected screen: \(screen)")
        let step = steps.removeFirst()
        expect(screen.title == step.title, "Expected “\(step.title)”, got \(screen)")
        expect(screen.buttons.contains { $0.choice == step.choice }, "No \(step.choice) on \(screen)")
        expect(Set(screen.buttons.map(\.choice)).count == screen.buttons.count)
        try! step.first()
        pick = step.pick
        return step.choice
    }
    func folder(near: URL) async -> URL? {
        self.near.append(near)
        return pick
    }
    func checking() {}
}

@MainActor
private final class World {
    let base: URL, old: URL, own: URL
    var memory: Data?
    var version = ""  // Of this app. Empty: it makes no copy.
    var syncs = false  // A build with iCloud.
    var unreadable: Data?
    // Whether the app allowed macOS to connect a disk, each time it looked.
    let connected = OSAllocatedUnfairLock(initialState: [Bool]())
    var script = Script()
    let files = FileManager.default

    init(_ name: String, in folder: URL) throws {
        base = folder.appending(component: name, directoryHint: .isDirectory)
        old = base.appending(path: "Support/Wordhoard", directoryHint: .isDirectory)
        own = base.appending(path: "Container/Wordhoard", directoryHint: .isDirectory)
        for url in [old, own] { try files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true) }
        try files.createDirectory(at: base.appending(component: "public"), withIntermediateDirectories: false)
    }

    // Each launch starts from what the last one saved.
    func launch() -> JournalFolder {
        let connected = connected
        return JournalFolder(.init(own: own, old: old, version: version, refuse: { url in
            if url.path.contains("Refused") { throw OldJournal.Refusal("Not this one.") }
        }, load: { self.memory }, save: { self.memory = $0 }, setAside: { self.unreadable = $0 }, permission: [], resolve: { data, connect in
            connected.withLock { $0.append(connect) }
            var stale = false
            let url = try URL(resolvingBookmarkData: data, options: [.withoutUI, .withoutMounting], bookmarkDataIsStale: &stale)
            return (url, stale)
        }))
    }

    func start(_ steps: Script.Step...) async -> OpenedJournal? {
        script = Script()
        script.steps = steps
        let folder = launch()
        let opened = await JournalFinder(folder: folder, dialogs: script, publicRoot: base.appending(component: "public"), syncs: syncs).start()
        if let opened { folder.remember(opened.journal) }
        expect(script.steps.isEmpty, "Never asked: \(script.steps.map(\.title))")
        return opened
    }

    func another(_ key: String?, _ steps: Script.Step...) async -> OpenedJournal? {
        script = Script()
        script.steps = steps
        let folder = launch()
        let opened = await JournalFinder(folder: folder, dialogs: script, publicRoot: base.appending(component: "public"), syncs: syncs, starting: false).another(key)
        if let opened { folder.remember(opened.journal) }
        expect(script.steps.isEmpty, "Never asked: \(script.steps.map(\.title))")
        return opened
    }

    var others: [[String: Any]] { launch().summary["others"] as? [[String: Any]] ?? [] }

    @discardableResult
    func journal(_ folder: URL, _ pages: [String: String] = ["2026-12-20": "The ferry was late.", "2026-12-21": "Rain until four."]) throws -> String {
        let service = try WebService(home: folder, publicRoot: base.appending(component: "public"))
        for (day, text) in pages { expect(try service.journal.save(day, ["text": text, "revision": 0] as [String: Any]).0 == 200) }
        try? files.removeItem(at: folder.appending(component: "backups"))
        return try service.journal.journalID
    }

    func sql(_ folder: URL, _ script: String) throws {
        // SQLite follows no links, and /var is one.
        guard let real = realpath(folder.path + "/journal.sqlite3", nil) else { throw JournalError.database }
        defer { free(real) }
        try SQLite(String(cString: real)).createSchema(script)
    }

    // Everything about a folder that opening or saving would change.
    func state(_ folder: URL) throws -> [String] {
        let names = try files.subpathsOfDirectory(atPath: folder.path).sorted()
        return try ([""] + names).map { name in
            var info = stat()
            let path = folder.path + "/" + name
            expect(lstat(path, &info) == 0)
            let data = info.st_mode & S_IFMT == S_IFREG && info.st_mode & 0o400 != 0 ? try Data(contentsOf: URL(filePath: path)).base64EncodedString() : ""
            return "\(name) \(info.st_ino) \(info.st_mode) \(info.st_size) \(info.st_mtimespec) \(info.st_ctimespec) \(data)"
        }
    }
}

@MainActor private func same(_ a: URL?, _ b: URL) -> Bool { a.map { JournalFolder.same($0.path, b.path) } ?? false }

@main
struct JournalFinderTests {
    static let found = "You already have a journal on this Mac", confirm = "Is this your journal?"
    static let lost = "Wordhoard can’t find your journal", denied = "Wordhoard needs your permission again"

    static let slowCheck = """
        async function runSelfTest() {
          await new Promise(done => setTimeout(done, 9000))
          return JSON.stringify([{check: 'slow', ok: true}])
        }
        """

    @MainActor
    static func main() async throws {
        umask(0o077)
        let arguments = CommandLine.arguments
        if arguments.count == 3 { return try helper(arguments[1], arguments[2]) }
        // A program without a bundle looks for its files beside itself, and lists
        // them only once.
        let check = Bundle.main.executableURL!.deletingLastPathComponent().appending(component: "SelfTest.js")
        try Data(slowCheck.utf8).write(to: check)
        defer { try? FileManager.default.removeItem(at: check) }
        let base = WebService.realPath(.temporaryDirectory)!.appending(component: "journal-finder-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: base) }
        let parts: [(String, (World) async throws -> Void)] = [
            ("first", firstStart), ("existing", existing), ("wrong", wrongFolders), ("separate", separate), ("second", secondJournal),
            ("moved", moved), ("gone", gone), ("permission", permission), ("versions", otherVersions), ("unusable", unusable),
            ("together", together), ("swapped", swapped), ("linked", linked), ("older", olderCopy), ("own", ownFolder),
            ("notes", unreadableNotes), ("connecting", connecting), ("copying", copying), ("late", lateSave), ("updated", updated), ("writers", twoWriters),
            ("beside", besideTheDownload), ("sync", opensForSync),
            ("back", backAgain), ("container", container), ("page", slowPage)]
        // One name on the command line runs only that part.
        for (name, test) in parts where arguments.count < 2 || arguments[1] == name {
            do { try await test(World(name, in: base)) } catch { expect(false, "\(name): \(error)") }
        }
        print("Journal finder: tests passed")
    }

    @MainActor private static func firstStart(_ world: World) async throws {
        let opened = await world.start()
        expect(try same(opened?.service.journal.home, world.own) && world.script.seen.isEmpty)
        // Not even the folder of the downloaded app may appear.
        expect(!FileManager.default.fileExists(atPath: world.old.path))
        let again = await world.start()
        expect(again?.journal.id == opened?.journal.id && again?.journal.permission == nil)

        // Its own journal has disappeared since. Say so rather than start over.
        let elsewhere = world.base.appending(component: "Moved by hand")
        try FileManager.default.moveItem(at: world.own, to: elsewhere)
        let quit = await world.start(.init(title: lost, choice: .quit))
        expect(quit == nil && !FileManager.default.fileExists(atPath: world.own.path))
        let memory = world.memory
        let found = await world.start(.init(title: lost, choice: .choose, pick: elsewhere), .init(title: confirm, choice: .open))
        expect(found?.journal.id == opened?.journal.id && world.launch().summary["own"] as? Bool == false)
        world.memory = memory
        let fresh = await world.start(.init(title: lost, choice: .separate), .init(title: "Start a new journal?", choice: .start))
        expect(fresh != nil && fresh?.journal.id != opened?.journal.id)
    }

    @MainActor private static func existing(_ world: World) async throws {
        let id = try world.journal(world.old), before = try world.state(world.old)
        // Quit, or Cancel in Apple's window, leaves everything open for later.
        let quit = await world.start(.init(title: found, choice: .quit))
        expect(quit == nil && world.memory == nil)
        let cancelled = await world.start(.init(title: found, choice: .choose, pick: nil), .init(title: found, choice: .quit))
        expect(cancelled == nil && same(world.script.near.first, world.old))
        let undecided = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .choose, pick: nil),
                                          .init(title: confirm, choice: .back), .init(title: found, choice: .quit))
        expect(undecided == nil && world.script.seen[1].text == ["It has 2 journal pages, the last from \(JournalScreen.date("2026-12-21"))."])
        expect(try world.state(world.old) == before && !FileManager.default.fileExists(atPath: world.own.path))

        let opened = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open, first: {
            expect(try world.state(world.old) == before)
        }))
        expect(try same(opened?.service.journal.home, world.old) && opened?.journal.id == id)
        expect(try opened?.service.journal.save("2026-12-22", ["text": "Here.", "revision": 0] as [String: Any]).0 == 200)
        // From now on it opens without a question, and nothing blank appeared.
        let again = await world.start()
        expect(again?.journal.id == id && !FileManager.default.fileExists(atPath: world.own.path))
        let summary = world.launch().summary
        expect(summary["old"] as? Bool == true && (summary["others"] as? [Any])?.isEmpty == true)

        // The downloaded app may keep its folder behind a link.
        let real = world.base.appending(component: "elsewhere")
        try FileManager.default.moveItem(at: world.old, to: real)
        try FileManager.default.createSymbolicLink(at: world.old, withDestinationURL: real)
        world.memory = nil
        let linked = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
        expect(linked?.journal.id == id)
        let followed = await world.start()
        expect(followed?.journal.id == id)
    }

    @MainActor private static func wrongFolders(_ world: World) async throws {
        try world.journal(world.old)
        let files = FileManager.default, support = world.old.deletingLastPathComponent()
        let empty = support.appending(component: "Empty"), only = support.appending(component: "Only backups")
        let missing = support.appending(component: "Not there"), refused = support.appending(component: "Refused")
        let photos = support.appending(component: "Photos"), half = support.appending(component: "Half")
        for folder in [empty, photos, refused, half, only.appending(component: "backups")] {
            try files.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        try Data("x".utf8).write(to: photos.appending(component: "boat.jpg"))
        try Data("x".utf8).write(to: half.appending(component: "journal.sqlite3-journal"))
        for name in ["2026-12-01.json", "2026-12-02.json.gz"] { try Data("{}".utf8).write(to: only.appending(path: "backups/" + name)) }
        let before = try world.state(support)
        let quit = await world.start(
            .init(title: found, choice: .choose, pick: empty),
            .init(title: "There’s no journal in this folder", choice: .choose, pick: photos),
            .init(title: "There’s no journal in this folder", choice: .choose, pick: support),
            .init(title: "You’re one folder too high", choice: .choose, pick: only),
            .init(title: "The journal is missing from this folder", choice: .again),
            .init(title: "The journal is missing from this folder", choice: .choose, pick: only.appending(component: "backups")),
            .init(title: "These are only the backups", choice: .choose, pick: half),
            .init(title: "The journal is missing from this folder", choice: .choose, pick: missing),
            .init(title: "This folder is gone", choice: .choose, pick: photos.appending(component: "boat.jpg")),
            .init(title: "This folder is gone", choice: .choose, pick: refused),
            .init(title: "Wordhoard couldn’t open this journal", choice: .back),
            .init(title: found, choice: .quit))
        expect(quit == nil && world.memory == nil)
        expect(world.script.seen[4].text[0].contains(JournalScreen.date("2026-12-02")))
        expect(try world.state(support) == before && !files.fileExists(atPath: world.own.path))

        // Nor does the store itself make a journal in a folder that has none.
        for folder in [empty, missing] {
            expect((try? WebService(home: folder, publicRoot: photos, mustExist: true)) == nil)
        }
        expect(try world.state(support) == before)
    }

    @MainActor private static func separate(_ world: World) async throws {
        let id = try world.journal(world.old), before = try world.state(world.old)
        let opened = await world.start(.init(title: found, choice: .separate), .init(title: "Start a separate journal?", choice: .back),
                                       .init(title: found, choice: .separate), .init(title: "Start a separate journal?", choice: .start))
        expect(try same(opened?.service.journal.home, world.own) && opened?.journal.id != id)
        // It doesn't ask again, and Settings still lists the old one.
        let again = await world.start()
        expect(again?.journal.id == opened?.journal.id && world.script.seen.isEmpty)
        func others() -> [[String: Any]] { world.launch().summary["others"] as? [[String: Any]] ?? [] }
        expect(others().map { $0["key"] as? String } == ["old"] && others()[0]["old"] as? Bool == true)
        expect(try world.state(world.old) == before)

        // Switch to it from Settings, and back.
        let cancelled = await world.another("old", .init(title: found, choice: .quit))
        expect(cancelled == nil && !world.script.seen[0].buttons.contains { $0.choice == .separate })
        let old = await world.another("old", .init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
        expect(old?.journal.id == id && others().map { $0["key"] as? String } == ["own"])
        let restarted = await world.start()
        expect(restarted?.journal.id == id)
        let same = await world.another(nil, .init(title: "Open another journal", choice: .choose, pick: world.old),
                                       .init(title: "You have this journal open already", choice: .back), .init(title: "Open another journal", choice: .quit))
        expect(same == nil)
        let own = await world.another("own")
        expect(own?.journal.id == opened?.journal.id && others().count == 1)
        let key = others()[0]["key"] as? String
        let back = await world.another(key)
        expect(back?.journal.id == id && world.script.seen.isEmpty)

        // A copy has the same ID. Say so, and keep both in the list.
        let copy = world.base.appending(component: "Copy")
        try FileManager.default.copyItem(at: world.old, to: copy)
        let copied = await world.another(nil, .init(title: "Open another journal", choice: .choose, pick: copy), .init(title: confirm, choice: .open))
        expect(world.script.seen[1].text.last?.contains("copy") == true)
        expect(copied?.journal.path == copy.path && others().count == 2)
    }

    @MainActor private static func secondJournal(_ world: World) async throws {
        let own = await world.start()
        try world.journal(world.old)
        let before = try world.state(world.old), title = "There’s another journal on this Mac"
        let quit = await world.start(.init(title: title, choice: .quit))
        expect(quit == nil)
        let kept = await world.start(.init(title: title, choice: .keep))
        expect(kept?.journal.id == own?.journal.id)
        let again = await world.start()
        expect(try again?.journal.id == own?.journal.id && world.state(world.old) == before)

        // When it can't tell, it asks instead of starting a blank one.
        try FileManager.default.removeItem(at: world.own)
        world.memory = nil
        chmod(world.old.deletingLastPathComponent().path, 0)
        defer { chmod(world.old.deletingLastPathComponent().path, 0o700) }
        let unsure = await world.start(.init(title: "Do you already have a journal?", choice: .quit))
        expect(unsure == nil && !FileManager.default.fileExists(atPath: world.own.path))
    }

    @MainActor private static func moved(_ world: World) async throws {
        let files = FileManager.default, id = try world.journal(world.old)
        _ = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
        let renamed = world.base.appending(component: "Renamed")
        try files.moveItem(at: world.old, to: renamed)
        let followed = await world.start()
        expect(try followed?.journal.id == id && same(followed?.service.journal.home, renamed))

        // In the Trash it would soon be gone for good.
        let trash = world.base.appending(component: ".Trash")
        try files.createDirectory(at: trash, withIntermediateDirectories: false)
        try files.moveItem(at: renamed, to: trash.appending(component: "Renamed"))
        let before = try world.state(trash)
        let saved = await world.start(.init(title: "Your journal is in the Trash", choice: .again),
                                      .init(title: "Your journal is in the Trash", choice: .again, first: {
            expect(try world.state(trash) == before)
            try files.moveItem(at: trash.appending(component: "Renamed"), to: renamed)
        }))
        expect(saved?.journal.id == id)

        // Copied to another disk, then deleted here.
        let disk = world.base.appending(component: "Disk")
        try files.copyItem(at: renamed, to: disk)
        try files.removeItem(at: renamed)
        let found = await world.start(.init(title: lost, choice: .again), .init(title: lost, choice: .choose, pick: nil),
                                      .init(title: lost, choice: .choose, pick: disk), .init(title: confirm, choice: .open))
        expect(found?.journal.id == id && found?.journal.path == disk.path)
        expect(world.script.seen.last?.text.count == 1)
        // The app can't know that the first one is gone for good, so it stays in Settings.
        expect(world.launch().journals.map(\.path) == [renamed.path, disk.path])
        expect(!files.fileExists(atPath: world.own.path) && !files.fileExists(atPath: renamed.path))
    }

    @MainActor private static func gone(_ world: World) async throws {
        let files = FileManager.default, id = try world.journal(world.old)
        _ = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
        let away = world.base.appending(component: "away")
        try files.copyItem(at: world.old, to: away)
        try files.removeItem(at: world.old)

        // An empty folder in its place stays empty.
        try files.createDirectory(at: world.old, withIntermediateDirectories: false)
        let quit = await world.start(.init(title: lost, choice: .quit))
        expect(try quit == nil && files.contentsOfDirectory(atPath: world.old.path).isEmpty)
        // Only its backups are left.
        try files.createDirectory(at: world.old.appending(component: "backups"), withIntermediateDirectories: false)
        try Data("{}".utf8).write(to: world.old.appending(path: "backups/2026-12-21.json"))
        _ = await world.start(.init(title: lost, choice: .quit))
        expect(world.script.seen[0].text[0].contains(JournalScreen.date("2026-12-21")))
        try files.removeItem(at: world.old)

        // Another journal in its place opens only if the person says so.
        let other = try world.journal(world.old, ["2026-12-01": "Someone else."])
        let before = try world.state(world.old), different = "This folder has a different journal now"
        let left = await world.start(.init(title: different, choice: .again), .init(title: different, choice: .quit))
        expect(try left == nil && world.state(world.old) == before)
        let taken = await world.start(.init(title: different, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
        expect(taken?.journal.id == other && world.script.seen[1].text.last == "This isn’t the journal you had open last time.")
        expect(world.launch().journals.map(\.id) == [id, other])
        try files.removeItem(at: world.old)

        // Starting fresh keeps the missing journals in Settings.
        let fresh = await world.start(.init(title: lost, choice: .separate), .init(title: "Start a new journal?", choice: .start))
        expect(try same(fresh?.service.journal.home, world.own))
        let others = world.launch().summary["others"] as? [[String: Any]] ?? []
        expect(others.count == 2)
        try files.moveItem(at: away, to: world.old)
        let back = await world.another(world.launch().journals[0].key)
        expect(back?.journal.id == id)
        // With an own journal there, a missing one leads to it in one click.
        try files.removeItem(at: world.old)
        let own = await world.start(.init(title: lost, choice: .separate))
        expect(own?.journal.id == fresh?.journal.id)
    }

    @MainActor private static func permission(_ world: World) async throws {
        let id = try world.journal(world.old)
        _ = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
        // macOS has forgotten the permission, but the file is still in sight.
        let folder = world.launch()
        var journal = folder.current!
        journal.permission = Data("no longer valid".utf8)
        folder.remember(journal)
        let before = try world.state(world.old)
        let opened = await world.start(.init(title: denied, choice: .again), .init(title: denied, choice: .choose, pick: world.old),
                                       .init(title: confirm, choice: .open, first: { expect(try world.state(world.old) == before) }))
        expect(opened?.journal.id == id && world.launch().journals.count == 1)
        let again = await world.start()
        expect(again?.journal.id == id)
        chmod(world.old.path, 0)
        let blocked = await world.start(.init(title: denied, choice: .again, first: { chmod(world.old.path, 0o700) }))
        expect(blocked?.journal.id == id)
    }

    @MainActor private static func otherVersions(_ world: World) async throws {
        let newer = "This journal is from a newer Wordhoard"
        let changes = ["PRAGMA user_version=1", "ALTER TABLE entries ADD COLUMN mood TEXT",
                       "INSERT INTO projects VALUES ('64f81d73-dff9-4442-8ab3-60913d25cb5d','{\"kind\":\"opera\"}')"]
        for change in changes {
            try? FileManager.default.removeItem(at: world.old)
            try world.journal(world.old)
            try world.sql(world.old, change)
            let before = try world.state(world.old)
            let quit = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: newer, choice: .again),
                                         .init(title: newer, choice: .back), .init(title: found, choice: .quit))
            expect(try quit == nil && world.state(world.old) == before)
        }
        // A newer version changed it since the last start here.
        try FileManager.default.removeItem(at: world.old)
        let id = try world.journal(world.old)
        _ = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
        try world.sql(world.old, "PRAGMA user_version=1")
        let updated = await world.start(.init(title: newer, choice: .again), .init(title: newer, choice: .again, first: {
            try world.sql(world.old, "PRAGMA user_version=0")
        }))
        expect(updated?.journal.id == id)

        // The oldest journals had one table and no ID.
        try FileManager.default.removeItem(at: world.old)
        try FileManager.default.createDirectory(at: world.old, withIntermediateDirectories: false)
        FileManager.default.createFile(atPath: world.old.path + "/journal.sqlite3", contents: nil)
        try world.sql(world.old, """
            CREATE TABLE entries (day TEXT PRIMARY KEY, body TEXT NOT NULL);
            INSERT INTO entries VALUES ('2026-01-02','{"date":"2026-01-02","text":"First"}')
            """)
        world.memory = nil
        let early = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
        expect(early?.journal.id.isEmpty == false)
        let again = await world.start()
        expect(again?.journal.id == early?.journal.id)
    }

    @MainActor private static func unusable(_ world: World) async throws {
        let files = FileManager.default, file = world.old.appending(component: "journal.sqlite3")
        func refused(_ title: String, _ damage: () throws -> Void) async throws {
            try? files.removeItem(at: world.old)
            try world.journal(world.old)
            try damage()
            let before = try world.state(world.old)
            let quit = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: title, choice: .again),
                                         .init(title: title, choice: .back), .init(title: found, choice: .quit))
            expect(try quit == nil && world.state(world.old) == before, title)
        }
        let unreadable = "Wordhoard can’t read this journal", readOnly = "Wordhoard can’t save in this folder"
        try await refused(unreadable) { try Data().write(to: file) }
        try await refused(unreadable) { try Data("Dear diary, this was never a database, and it is long enough to be mistaken for one of them. Rain.".utf8).write(to: file) }
        try await refused(unreadable) {
            let handle = try FileHandle(forWritingTo: file)
            try handle.seek(toOffset: 100)
            try handle.write(contentsOf: Data(repeating: 7, count: 9000))
            try handle.close()
        }
        try await refused(unreadable) { try world.sql(world.old, "DROP TABLE entries; CREATE TABLE entries (x)") }
        try await refused(readOnly) { chmod(file.path, 0o400) }
        try await refused(readOnly) { chmod(world.old.path, 0o500) }
        chmod(world.old.path, 0o700)
        try await refused("This folder isn’t private") { chmod(world.old.path, 0o755) }

        // One damaged page doesn't keep the rest closed, and the question counts it.
        let damage: [() throws -> Void] = [
            { try world.sql(world.old, "UPDATE entries SET body='{\"date\":\"2026-12-20\"}' WHERE day='2026-12-20'") },
            { // As a bad spot on the disk would do it: without the quote after the text, it isn't JSON.
                var data = try Data(contentsOf: file)
                let sentence = Data("The ferry was late.".utf8)
                while let place = data.range(of: sentence + Data("\"".utf8)) { data[place.upperBound - 1] = 0x20 }
                try data.write(to: file)
                chmod(file.path, 0o600)
            }]
        for damage in damage {
            try files.removeItem(at: world.old)
            try world.journal(world.old)
            try damage()
            world.memory = nil
            let opened = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
            expect(world.script.seen[1].text[0].hasPrefix("It has 1 journal page") && world.script.seen[1].text[1].contains("can’t read one page"))
            expect((try opened?.service.journal.read()["entries"] as? [[String: Any]])?.count == 1)
        }
        world.memory = nil

        // WAL mode, if someone turned it on, would leave files behind.
        try files.removeItem(at: world.old)
        try world.journal(world.old)
        try world.sql(world.old, "PRAGMA journal_mode=WAL")
        let before = try world.state(world.old)
        let wal = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .back), .init(title: found, choice: .quit))
        expect(try wal == nil && world.state(world.old) == before)
    }

    // The downloaded app has the journal open too. Here it is a second process.
    @MainActor private static func together(_ world: World) async throws {
        try world.journal(world.old)
        let path = world.old.path, database = path + "/journal.sqlite3"
        // It saves all the time while this app looks, asks and opens.
        let writer = try child("--write", path)
        let opened = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
        for revision in 0..<100 {
            expect(try opened?.service.journal.save("2026-12-23", ["text": "Store \(revision)", "revision": revision] as [String: Any]).0 == 200)
        }
        writer.waitUntilExit()
        expect(writer.terminationStatus == 0)
        let entries = try opened?.service.journal.read()["entries"] as? [[String: Any]] ?? []
        func text(_ day: String) -> String? { entries.first { $0["date"] as? String == day }?["text"] as? String }
        expect(text("2026-12-22") == "Download 99" && text("2026-12-23") == "Store 99")

        // A long save holds it. Wait, then say so.
        let holder = try child("--hold", database)
        let busy = await world.start(.init(title: "The journal is busy", choice: .again, first: { holder.terminate(); holder.waitUntilExit() }))
        expect(busy?.journal.id == opened?.journal.id)

        // It died halfway through a save. Look at a copy, and undo the half
        // save only once the person has said yes.
        try child("--die", database).waitUntilExit()
        expect(try Data(contentsOf: URL(filePath: database + "-journal")).first != 0)
        let before = try world.state(world.old)
        world.memory = nil
        let undone = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open, first: {
            expect(try world.state(world.old) == before)
        }))
        expect(world.script.seen[1].text[0].contains("4 journal pages"))
        expect(!FileManager.default.fileExists(atPath: database + "-journal"))
        expect(undone?.journal.id == opened?.journal.id)

        // Two copies of the store app can start on it together.
        async let one = Task { @MainActor in await JournalFinder(folder: world.launch(), dialogs: Script(), publicRoot: world.base.appending(component: "public")).start() }.value
        async let two = Task { @MainActor in await JournalFinder(folder: world.launch(), dialogs: Script(), publicRoot: world.base.appending(component: "public")).start() }.value
        let both = await [one?.journal.id, two?.journal.id]
        expect(both == [opened?.journal.id, opened?.journal.id])
    }

    // The folder changes between the question and the answer.
    @MainActor private static func swapped(_ world: World) async throws {
        try world.journal(world.old)
        let quit = await world.start(.init(title: found, choice: .choose, pick: world.old),
                                     .init(title: confirm, choice: .open, first: { try FileManager.default.removeItem(at: world.old) }),
                                     .init(title: "This folder is gone", choice: .again),
                                     .init(title: "This folder is gone", choice: .back), .init(title: "You already have a journal on this Mac", choice: .quit))
        expect(quit == nil && !FileManager.default.fileExists(atPath: world.old.path) && world.memory == nil)
        try world.journal(world.old)
        let emptied = await world.start(.init(title: found, choice: .choose, pick: world.old),
                                        .init(title: confirm, choice: .open, first: {
                                            try FileManager.default.removeItem(at: world.old.appending(component: "journal.sqlite3"))
                                        }),
                                        .init(title: "There’s no journal in this folder", choice: .back), .init(title: found, choice: .quit))
        expect(try emptied == nil && FileManager.default.contentsOfDirectory(atPath: world.old.path).isEmpty)

        // Another journal has taken its place. Ask again, about that one.
        try FileManager.default.removeItem(at: world.old)
        try world.journal(world.old)
        var before = [String]()
        let other = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open, first: {
            try FileManager.default.removeItem(at: world.old)
            try world.journal(world.old, ["2020-01-01": "Someone else."])
            before = try world.state(world.old)
        }), .init(title: "This is a different journal", choice: .again), .init(title: confirm, choice: .back), .init(title: found, choice: .quit))
        expect(try other == nil && world.memory == nil && world.state(world.old) == before)
        expect(world.script.seen[3].text[0].hasPrefix("It has 1 journal page"))
        // Or a newer version has changed it.
        let newer = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open, first: {
            try world.sql(world.old, "PRAGMA user_version=1")
        }), .init(title: "This journal is from a newer Wordhoard", choice: .back), .init(title: found, choice: .quit))
        expect(newer == nil && world.memory == nil)
        // Nor may it change under an app that has it open already.
        try world.sql(world.old, "PRAGMA user_version=0")
        let opened = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
        try world.sql(world.old, "PRAGMA user_version=1")
        before = try world.state(world.old)
        let reply = opened!.service.respond(to: save("2026-12-24", opened!.journal.id), body: words)
        expect(reply.status == 500 && String(decoding: reply.body, as: UTF8.self).contains("Update Wordhoard"))
        expect(try world.state(world.old) == before)
        try world.sql(world.old, "PRAGMA user_version=0")
        expect(opened!.service.respond(to: save("2026-12-24", opened!.journal.id), body: words).status == 200)
    }

    private static let words = Data(#"{"text":"Written on the page.","revision":0}"#.utf8)
    private static func save(_ day: String, _ id: String) -> Request {
        Request(method: "PUT", target: "/api/entries/" + day, headers: [
            ("Content-Type", "application/json"), ("Content-Length", String(words.count)), ("X-Wordhoard-Journal", id)])
    }

    // The downloaded app's folder is a link to a disk that isn't connected.
    @MainActor private static func linked(_ world: World) async throws {
        let files = FileManager.default, away = "Wordhoard can’t find the downloaded app’s journal"
        let disk = world.base.appending(component: "Disk"), shelf = world.base.appending(component: "On the shelf")
        let id = try world.journal(disk)
        try files.createSymbolicLink(at: world.old, withDestinationURL: disk)
        try files.moveItem(at: disk, to: shelf)
        let quit = await world.start(.init(title: away, choice: .again), .init(title: away, choice: .separate),
                                     .init(title: "Start a new journal?", choice: .back), .init(title: away, choice: .quit))
        expect(quit == nil && world.memory == nil && !files.fileExists(atPath: world.own.path))
        expect(world.script.seen[0].path == disk.path && world.script.seen[2].path == nil)
        // Some disks leave an empty folder behind.
        try files.createDirectory(at: disk, withIntermediateDirectories: false)
        let back = await world.start(.init(title: away, choice: .again, first: {
            try files.removeItem(at: disk)
            try files.moveItem(at: shelf, to: disk)
        }), .init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
        expect(back?.journal.id == id)

        // Without the main file, whatever SQLite left still says there was one.
        for name in ["-journal", "-wal", "-shm"] {
            try files.removeItem(at: world.old)
            try files.createDirectory(at: world.old, withIntermediateDirectories: false)
            try Data("x".utf8).write(to: world.old.appending(component: "journal.sqlite3" + name))
            world.memory = nil
            let left = await world.start(.init(title: found, choice: .choose, pick: world.old),
                                         .init(title: "The journal is missing from this folder", choice: .back), .init(title: found, choice: .quit))
            expect(left == nil && !files.fileExists(atPath: world.own.path))
        }
    }

    // A new journal, begun while the app couldn't see the downloaded app's, was
    // no answer about that one. So ask once it is there.
    @MainActor private static func backAgain(_ world: World) async throws {
        let files = FileManager.default, title = "There’s another journal on this Mac"
        let disk = world.base.appending(component: "Disk"), shelf = world.base.appending(component: "Shelf")
        let id = try world.journal(disk)
        try files.createSymbolicLink(at: world.old, withDestinationURL: disk)
        try files.moveItem(at: disk, to: shelf)
        let mine = await world.start(.init(title: "Wordhoard can’t find the downloaded app’s journal", choice: .separate),
                                     .init(title: "Start a new journal?", choice: .start))
        let still = await world.start()
        expect(mine != nil && still?.journal.id == mine?.journal.id)
        try files.moveItem(at: shelf, to: disk)
        let kept = await world.start(.init(title: title, choice: .keep))
        let quiet = await world.start()
        expect(kept?.journal.id == mine?.journal.id && quiet?.journal.id == mine?.journal.id)

        // The same when it couldn't look.
        world.memory = nil
        try files.removeItem(at: world.own)
        chmod(world.old.deletingLastPathComponent().path, 0)
        _ = await world.start(.init(title: "Do you already have a journal?", choice: .separate), .init(title: "Start a new journal?", choice: .start))
        chmod(world.old.deletingLastPathComponent().path, 0o700)
        let opened = await world.start(.init(title: title, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
        expect(opened?.journal.id == id)

        // Its own went missing while the downloaded app's turned up. Keeping its
        // own then says that it's gone, and starts nothing by itself.
        world.memory = nil
        try files.removeItem(at: world.own)
        try files.moveItem(at: disk, to: shelf)
        try files.removeItem(at: world.old)
        _ = await world.start()
        try files.removeItem(at: world.own)
        try files.moveItem(at: shelf, to: world.old)
        let none = await world.start(.init(title: title, choice: .keep), .init(title: lost, choice: .quit))
        expect(none == nil && !files.fileExists(atPath: world.own.path))
        expect(world.others.contains { $0["old"] as? Bool == true })
    }

    // The home folder can be a link to another disk. macOS may then name the
    // container by the disk, and the account still by the link.
    @MainActor private static func container(_ world: World) throws {
        let id = OldJournal.storeID, inside = "/Library/Containers/\(id)/Data/Library/Application Support/Wordhoard"
        for home in ["/Users/mia", "/Volumes/Big/mia"] {
            expect(JournalFolder.isContained(URL(filePath: home + inside), id: id, sandbox: id))
        }
        expect(!JournalFolder.isContained(URL(filePath: "/Users/mia" + inside), id: id, sandbox: nil))
        expect(!JournalFolder.isContained(URL(filePath: "/Users/mia" + inside), id: id, sandbox: "another"))
        expect(!JournalFolder.isContained(URL(filePath: "/Users/mia/Library/Application Support/Wordhoard"), id: id, sandbox: id))
    }

    // The store app has one way to show the page. A slow start of WebKit must
    // not end in an app that refuses to open a journal.
    @MainActor private static func slowPage(_ world: World) async throws {
        let path = "~/Somewhere", title = "Wordhoard couldn’t start"
        let good = [Check(check: "storage", ok: true)], bad = [Check.failure("WebKit timed out.")]
        func start(_ results: [[Check]], _ steps: Script.Step...) async -> Bool {
            var left = results
            let script = Script()
            script.steps = steps
            let checks = await startPage(path, dialogs: script) { left.removeFirst() }
            expect(left.isEmpty && script.steps.isEmpty)
            expect(script.seen.allSatisfy { $0.path == path && $0.text.last == "For support: WebKit: WebKit timed out." })
            return checks?.allSatisfy(\.ok) == true
        }
        let first = await start([good]), second = await start([bad, good])
        expect(first && second)
        let third = await start([bad, bad, bad, good], .init(title: title, choice: .again))
        expect(third)
        let quit = await start([bad, bad], .init(title: title, choice: .quit))
        expect(!quit)

        // The real WebKit, with slowCheck, which takes longer than 8 seconds.
        let root = world.base.appending(component: "public")
        try Data("<!DOCTYPE html><title>Invented</title>".utf8).write(to: root.appending(component: "index.html"))
        let slow = try await checkPage(publicRoot: root)
        expect(slow.map(\.check) == ["slow"] && slow[0].ok, "\(slow)")
    }

    // A copy made some days ago, while the journal itself is out of reach.
    @MainActor private static func olderCopy(_ world: World) async throws {
        let files = FileManager.default, disk = world.base.appending(component: "Disk"), copy = world.base.appending(component: "Copy")
        try world.journal(disk)
        try files.copyItem(at: disk, to: copy)
        let opened = await world.start()
        _ = opened
        let first = await world.another(nil, .init(title: "Open another journal", choice: .choose, pick: disk), .init(title: confirm, choice: .open))
        usleep(5000)
        let saved = try first!.service.journal.save("2026-12-23", ["text": "The newest page.", "revision": 0] as [String: Any]).1
        // The page's saves tell the app, even if it never quits properly.
        let folder = world.launch()
        folder.changed(first!.journal.key, at: saved["updatedAt"] as! Int)
        expect(world.launch().current?.changed == saved["updatedAt"] as? Int)
        folder.changed(first!.journal.key, at: 5)
        expect(world.launch().current?.changed == saved["updatedAt"] as? Int)

        // The disk is away. As a new file each time, so that nothing follows it.
        let shelf = world.base.appending(component: "Shelf")
        try files.copyItem(at: disk, to: shelf)
        try files.removeItem(at: disk)
        let memory = world.memory
        let old = await world.start(.init(title: lost, choice: .choose, pick: copy), .init(title: confirm, choice: .open))
        expect(world.script.seen[1].text[1].contains("older copy") && world.script.seen[1].text[1].contains(JournalFolder.short(disk.path)))
        expect(world.script.seen[1].buttons.first?.choice == .choose)
        let page = FoundJournal(id: nil, pages: 1, lastDay: "2026-12-20", manuscripts: 0)
        func older(_ last: Int, _ this: Int?) -> String { JournalScreen.confirm(page, "", note: .older(than: "X", last, this)).text[1] }
        // Import can't combine two journals. Sync can, so no screen may say that they stay apart for good.
        for screen in [JournalScreen.second("X"), .separate("X", .old), .separate(nil, .unknown), .confirm(page, "", note: .copy(of: "X")),
                       .confirm(page, "", note: .older(than: "X", 2, 1))] {
            expect(screen.text.contains { $0.contains("stay separate unless iCloud sync is on for both.") }, screen.title)
        }
        expect(older(1_797_000_001_000, 1_797_000_000_000) == "It’s an older copy. The journal in X was changed after this copy was made.")
        expect(older(1_798_000_000_000, 1_797_000_000_000).hasSuffix(", and this one on \(JournalScreen.time(1_797_000_000_000))."))
        expect(old?.journal.path == copy.path && world.others.count == 2)
        // The journal itself keeps its place in Settings.
        try files.copyItem(at: shelf, to: disk)
        let key = world.launch().journals.first { $0.path == disk.path }!.key
        let back = await world.another(key)
        expect(back?.journal.key == key && back?.journal.path == disk.path)
        expect(world.launch().journals.count == 3)

        // A full copy on another disk isn't older, so there is nothing to say.
        world.memory = memory
        try files.removeItem(at: disk)
        _ = await world.start(.init(title: lost, choice: .choose, pick: shelf), .init(title: confirm, choice: .open))
        expect(world.script.seen[1].text.count == 1)

        // The permission is gone, and the journal is still in its place.
        world.memory = memory
        try files.copyItem(at: shelf, to: disk)
        let denying = world.launch()
        var journal = denying.current!
        journal.permission = Data("no longer valid".utf8)
        denying.remember(journal)
        let refused = world.memory
        _ = await world.start(.init(title: denied, choice: .choose, pick: shelf), .init(title: confirm, choice: .back),
                              .init(title: denied, choice: .choose, pick: copy), .init(title: confirm, choice: .open))
        expect(world.script.seen[1].text.last!.contains("It’s a copy of the one in") && world.script.seen[3].text[1].contains("older copy"))
        expect(world.launch().journals.map(\.path) == [world.own.path, disk.path, copy.path])
        // Nothing to say about the journal itself, unless an old copy lies there now.
        world.memory = refused
        _ = await world.start(.init(title: denied, choice: .choose, pick: disk), .init(title: confirm, choice: .back), .init(title: denied, choice: .quit))
        expect(world.script.seen[1].text.count == 1)
        try files.removeItem(at: disk)
        try files.copyItem(at: copy, to: disk)
        _ = await world.start(.init(title: denied, choice: .choose, pick: disk), .init(title: confirm, choice: .back), .init(title: denied, choice: .quit))
        expect(world.script.seen[1].text[1].contains("older copy"))
    }

    @MainActor private static func ownFolder(_ world: World) async throws {
        let files = FileManager.default, first = await world.start()
        // Another journal in the app's own folder opens only if the person says so.
        let kept = world.base.appending(component: "Kept")
        try files.moveItem(at: world.own, to: kept)
        let other = try world.journal(world.own), before = try world.state(world.own), different = "This folder has a different journal now"
        let left = await world.start(.init(title: different, choice: .again), .init(title: different, choice: .quit))
        expect(try left == nil && world.state(world.own) == before && world.launch().current?.id == first?.journal.id)
        let memory = world.memory
        let taken = await world.start(.init(title: different, choice: .choose, pick: world.own), .init(title: confirm, choice: .open))
        expect(taken?.journal.id == other && world.script.seen[1].text.last == "This isn’t the journal you had open last time.")

        // A new one takes the place of the missing one in Settings, and the screen says so.
        world.memory = memory
        try files.removeItem(at: world.own)
        let fresh = await world.start(.init(title: lost, choice: .separate), .init(title: "Start a new journal?", choice: .start))
        expect(world.script.seen[1].text[0].contains("open it in Settings with “Find the folder”") && world.others.isEmpty)
        let found = await world.another(nil, .init(title: "Open another journal", choice: .choose, pick: kept), .init(title: confirm, choice: .open))
        expect(found?.journal.id == first?.journal.id && world.others.count == 1 && fresh?.journal.id != first?.journal.id)

        // Only the backups are left, and nothing is remembered.
        world.memory = nil
        try files.removeItem(at: world.own)
        try files.createDirectory(at: world.own.appending(component: "backups"), withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: world.own.appending(path: "backups/2026-12-21.json.gz"))
        let backups = await world.start(.init(title: lost, choice: .again), .init(title: lost, choice: .again, first: {
            try files.moveItem(at: world.own, to: world.base.appending(component: "Safe"))
        }), .init(title: lost, choice: .separate), .init(title: "Start a new journal?", choice: .start))
        expect(backups != nil && world.script.seen[0].text[0].contains(JournalScreen.date("2026-12-21")))
        expect(world.script.seen[0].text.last?.contains("import the backup") == true)

        // The same, with a journal of the downloaded app there too.
        world.memory = nil
        try files.removeItem(at: world.own)
        try files.moveItem(at: world.base.appending(component: "Safe"), to: world.own)
        try world.journal(world.old)
        let both = await world.start(.init(title: Self.found, choice: .separate), .init(title: "Start a separate journal?", choice: .start),
                                     .init(title: lost, choice: .quit))
        expect(both == nil && world.memory == nil && world.script.seen[2].text[0].contains(JournalScreen.date("2026-12-21")))
    }

    @MainActor private static func unreadableNotes(_ world: World) async throws {
        let files = FileManager.default, id = try world.journal(world.old), which = "Which journal is yours?"
        _ = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
        let moved = world.base.appending(component: "Moved")
        try files.moveItem(at: world.old, to: moved)
        _ = await world.start()
        let memory = world.memory!
        func change(_ edit: (inout [String: Any]) -> Void) throws {
            var notes = try JSONSerialization.jsonObject(with: memory) as! [String: Any]
            edit(&notes)
            world.memory = try JSONSerialization.data(withJSONObject: notes)
            world.unreadable = nil
        }
        func journal(_ edit: @escaping (inout [String: Any]) -> Void) throws {
            try change {
                var journals = $0["journals"] as! [[String: Any]]
                edit(&journals[0])
                $0["journals"] = journals
            }
        }
        // A part that a later version has renamed or changed doesn't matter.
        for edit in [{ $0["keptOwn"] = nil }, { $0["keptOwn"] = "no"; $0["new"] = 1 }] as [(inout [String: Any]) -> Void] {
            try change(edit)
            let opened = await world.start()
            expect(opened?.journal.id == id && world.unreadable == nil)
        }
        try journal { $0["changed"] = "yesterday" }
        let opened = await world.start()
        expect(opened?.journal.id == id)
        // Without its permission it's one to look for, never the app's own.
        try journal { $0["permission"] = nil }
        _ = await world.start(.init(title: denied, choice: .quit))

        // Otherwise ask, start nothing, and keep the notes.
        try journal { $0["id"] = 7 }
        let partly = world.memory!
        for notes in [Data("nonsense".utf8), Data("{}".utf8), partly] {
            world.memory = notes
            world.unreadable = nil
            let quit = await world.start(.init(title: which, choice: .separate), .init(title: "Start a new journal?", choice: .back),
                                         .init(title: which, choice: .quit))
            expect(quit == nil && world.memory == notes && world.unreadable == notes && !files.fileExists(atPath: world.own.path))
        }
        let shown = await world.start(.init(title: which, choice: .choose, pick: moved), .init(title: confirm, choice: .open))
        expect(shown?.journal.id == id && world.unreadable == partly)
        let again = await world.start()
        expect(again?.journal.id == id)
        // With a journal of its own there too, it can't know which was open.
        try world.journal(world.own)
        world.memory = Data("nonsense".utf8)
        let own = await world.start(.init(title: which, choice: .separate))
        expect(try same(own?.service.journal.home, world.own))
    }

    // Only a click on Try Again may connect a disk or ask for a password.
    @MainActor private static func connecting(_ world: World) async throws {
        try world.journal(world.old)
        _ = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
        try FileManager.default.removeItem(at: world.old)
        world.connected.withLock { $0 = [] }
        _ = await world.start(.init(title: lost, choice: .again), .init(title: lost, choice: .quit))
        expect(world.connected.withLock { $0 } == [false, true])
        let silent = JournalFolder.options(connect: false), asked = JournalFolder.options(connect: true)
        expect(silent == [.withSecurityScope, .withoutUI, .withoutMounting] && asked == .withSecurityScope)
    }

    // A page can still send a save while the next one loads. A copy of the
    // journal has the same ID and the same revisions, so it would accept it.
    @MainActor private static func lateSave(_ world: World) async throws {
        let id = try world.journal(world.old), copy = world.base.appending(component: "Copy")
        try FileManager.default.copyItem(at: world.old, to: copy)
        let root = world.base.appending(component: "public")
        let first = try WebService(home: world.old, publicRoot: root), second = try WebService(home: copy, publicRoot: root)
        var changed: [String: Int] = [:]
        let handler = SchemeHandler(first), page = WKWebView()
        handler.watch { changed["first"] = $0 }
        func send(_ day: String) async -> Int {
            await withCheckedContinuation { done in
                let task = PageRequest(save(day, id), done)
                handler.webView(page, start: task)
            }
        }
        let sent = await send("2026-12-22")
        expect(sent == 200 && changed["first"] ?? 0 > 1_700_000_000_000)
        let before = try world.state(copy)
        handler.open(second) { changed["second"] = $0 }
        let late = await send("2026-12-23")
        expect(try late == 403 && world.state(copy) == before && changed["second"] == nil)
        handler.pageLoaded()
        let new = await send("2026-12-23")
        expect(try new == 200 && world.state(copy) != before && changed["second"] ?? 0 >= changed["first"]!)
    }

    private final class PageRequest: NSObject, WKURLSchemeTask {
        let request: URLRequest
        private(set) var status = 0
        private var done: CheckedContinuation<Int, Never>?
        init(_ save: Request, _ done: CheckedContinuation<Int, Never>) {
            var request = URLRequest(url: URL(string: "wordhoard://app" + save.target)!)
            request.httpMethod = save.method
            request.httpBody = words
            for (name, value) in save.headers { request.setValue(value, forHTTPHeaderField: name) }
            self.request = request
            self.done = done
        }
        func didReceive(_ response: URLResponse) { status = (response as! HTTPURLResponse).statusCode }
        func didReceive(_ data: Data) {}
        func didFinish() { done?.resume(returning: status) }
        func didFailWithError(_ error: any Error) { done?.resume(returning: status) }
    }

    // The App Store replaces the app without a word to it, so the copy that the
    // downloaded app makes before an update is made at the next start here.
    @MainActor private static func updated(_ world: World) async throws {
        let files = FileManager.default, id = try world.journal(world.old), backups = world.old.appending(component: "backups")
        func copies(_ folder: URL) -> [String] {
            ((try? files.contentsOfDirectory(atPath: folder.appending(component: "backups").path)) ?? []).filter { $0.contains("before") }.sorted()
        }
        world.version = "1.0"
        let undecided = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .back), .init(title: found, choice: .quit))
        expect(undecided == nil && copies(world.old).isEmpty)
        let first = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open, first: {
            expect(copies(world.old).isEmpty)
        }))
        expect(copies(world.old) == ["before-1.0.sqlite3.gz"])
        expect(try first?.service.journal.save("2026-12-22", ["text": "After.", "revision": 0] as [String: Any]).0 == 200)
        _ = await world.start()
        expect(copies(world.old) == ["before-1.0.sqlite3.gz"])
        world.version = "1.1"
        _ = await world.start()
        expect(copies(world.old) == ["before-1.0.sqlite3.gz", "before-1.1.sqlite3.gz"])
        // Each one is a whole journal, as it was then.
        for (name, pages) in [("1.0", 2), ("1.1", 3)] {
            let folder = world.base.appending(component: "Copy " + name)
            try files.createDirectory(at: folder, withIntermediateDirectories: false)
            var journal = Data()
            try Gzip.read(FileHandle(forReadingFrom: backups.appending(component: "before-\(name).sqlite3.gz"))) { journal.append($0); return true }
            try journal.write(to: folder.appending(component: "journal.sqlite3"))
            let found = try JournalCheck.look(in: folder)
            expect(found.id == id && found.pages == pages)
        }
        // Without room for one, the journal still opens.
        world.version = "1.2"
        try files.removeItem(at: backups)
        try Data("x".utf8).write(to: backups)
        let opened = await world.start()
        expect(opened?.journal.id == id)

        // A new journal has nothing to keep yet.
        world.memory = nil
        try files.removeItem(at: world.old)
        _ = await world.start()
        let own = await world.start()
        expect(copies(world.own).isEmpty)
        expect(try own?.service.journal.save("2026-12-22", ["text": "Mine.", "revision": 0] as [String: Any]).0 == 200)
        world.version = "1.3"
        _ = await world.start()
        expect(copies(world.own) == ["before-1.3.sqlite3.gz"])
    }

    // Two apps that sync one journal, each with a Keychain of its own, never
    // settle on a name. With one that they share, one Mac stays one device.
    @MainActor private static func twoWriters(_ world: World) async throws {
        final class Keys: WriterKeys {
            let names = OSAllocatedUnfairLock(initialState: [String: String]())
            func read(_ name: String) throws -> String? { names.withLock { $0[name] } }
            func write(_ writer: String, _ name: String) throws { names.withLock { $0[name] = writer } }
        }
        try world.journal(world.old)
        func open(_ folder: URL) throws -> Journal { try WebService(home: folder, publicRoot: world.base.appending(component: "public"), mustExist: true).journal }
        let journal = try open(world.old), download = Keys(), store = Keys(), alone = try journal.syncWriter(download)
        expect(try journal.syncWriter(download) == alone)
        var names = Set([alone])
        for _ in 0..<5 {
            names.insert(try journal.syncWriter(store))
            names.insert(try journal.syncWriter(download))
        }
        expect(names.count == 11)
        let shared = Keys(), first = try journal.syncWriter(shared)
        for _ in 0..<5 { expect(try open(world.old).syncWriter(shared) == first && journal.syncWriter(shared) == first) }
        expect(shared.names.withLock { $0.count } == 1)
        // Both must look in the same place: the download's own, under the words
        // that it has used since 1.1.0. Its entitlements name no other group, so
        // its items are in the one of its App ID.
        let own = KeychainKeys(service: DownloadedApp.id + ".sync-writer")
        expect(KeychainKeys.shared.service == own.service && KeychainKeys.shared.group == "74XZC9N7BV." + DownloadedApp.id)
        // Without the right to it, there is no name at all, and nothing is sent.
        do { _ = try journal.syncWriter(); expect(false, "a name without the shared Keychain") } catch { expect(error is WriterProblem, "\(error)") }
        expect(try journal.syncValue("writer") == first && journal.syncValue("mac") == nil)
        // The folder has the same path in both apps, also through a link.
        let link = world.base.appending(component: "Link")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: world.old)
        expect(try open(link).syncWriter(shared) == first)
    }

    // Which download stands in the way of syncing here, and with which journal.
    @MainActor private static func besideTheDownload(_ world: World) async throws {
        func app(_ name: String, _ info: [String: Any]?) throws -> URL {
            let app = world.base.appending(component: name + ".app"), contents = app.appending(component: "Contents")
            try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
            if let info { try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0).write(to: contents.appending(component: "Info.plist")) }
            return app
        }
        let ours = ["CFBundleShortVersionString": "1.1.0", "WordhoardICloud": "Production", "WordhoardICloudZone": "Writing"]
        expect(try DownloadedApp.syncs(app("1.1.0", ours)) == true)
        expect(try DownloadedApp.syncs(app("1.0.9", ["CFBundleShortVersionString": "1.0.9"])) == false)
        // Built by somebody else, without iCloud.
        expect(try DownloadedApp.syncs(app("own", ours.merging(["WordhoardICloud": "off"]) { $1 })) == false)
        // One that can't be read, in the middle of an update for example, is read again later.
        expect(try DownloadedApp.syncs(app("empty", nil)) == nil && DownloadedApp.syncs(nil) == nil && DownloadedApp.syncs(world.base.appending(component: "gone.app")) == nil)

        try world.journal(world.old)
        let folder = world.launch()
        expect(folder.isTheDownloads(world.old) && !folder.isTheDownloads(world.own))
        let copy = world.base.appending(component: "Copy")
        try FileManager.default.copyItem(at: world.old, to: copy)
        expect(!folder.isTheDownloads(copy))
        // No app with this name runs, so nothing stands in the way, and nothing changes.
        let other = DownloadedApp(id: "local.wordhoard.nobody") { true }
        var heard = 0
        other.watch { heard += 1 }
        other.look()
        expect(!other.syncs && heard == 0)
    }

    // Each journal is opened for sync if the build has it, and asks nothing before.
    @MainActor private static func opensForSync(_ world: World) async throws {
        try world.journal(world.old)
        world.syncs = true
        let opened = await world.start(.init(title: found, choice: .choose, pick: world.old), .init(title: confirm, choice: .open))
        expect(opened?.service.syncs == true)
        let status = opened!.service.respond(to: Request(method: "GET", target: "/api/sync/status", headers: []))
        expect(status.status == 200 && String(decoding: status.body, as: UTF8.self).contains("\"enabled\":false"))
        world.memory = nil
        try FileManager.default.removeItem(at: world.old)
        let own = await world.start()
        expect(own?.service.syncs == true)
        world.syncs = false
        let plain = await world.start()
        expect(plain?.service.syncs == false)
    }

    // What can't be copied along must not pass for an empty or damaged journal.
    @MainActor private static func copying(_ world: World) async throws {
        try world.journal(world.old)
        let database = world.old.path + "/journal.sqlite3"
        try child("--die", database).waitUntilExit()
        chmod(database + "-journal", 0)
        let before = try world.state(world.old)
        let quit = await world.start(.init(title: found, choice: .choose, pick: world.old),
                                     .init(title: "macOS doesn’t let Wordhoard open this folder", choice: .back), .init(title: found, choice: .quit))
        expect(try quit == nil && world.state(world.old) == before)
        expect(JournalProblem(CocoaError(.fileWriteOutOfSpace)) == .full && JournalProblem(CocoaError(.fileReadUnknown)) != .full)
    }

    private static func child(_ mode: String, _ path: String) throws -> Process {
        let process = Process(), output = Pipe()
        process.executableURL = Bundle.main.executableURL
        process.arguments = [mode, path]
        process.standardOutput = output
        try process.run()
        // Each helper says when it is ready.
        expect(output.fileHandleForReading.readData(ofLength: 1).count == 1)
        return process
    }

    @MainActor private static func helper(_ mode: String, _ path: String) throws {
        func ready() { try? FileHandle.standardOutput.write(contentsOf: Data("x".utf8)) }
        switch mode {
        case "--write":
            let service = try WebService(home: URL(filePath: path), publicRoot: URL(filePath: "/usr/share"))
            for revision in 0..<100 {
                expect(try service.journal.save("2026-12-22", ["text": "Download \(revision)", "revision": revision] as [String: Any]).0 == 200)
                if revision == 0 { ready() }
            }
        case "--hold":
            let db = try SQLite(path)
            try db.run("BEGIN EXCLUSIVE")
            ready()
            sleep(60)
        case "--die":
            let db = try SQLite(path)
            // Write part of the save to the file long before it is complete.
            try db.run("PRAGMA cache_size=5")
            try db.run("PRAGMA cache_spill=5")
            try db.run("BEGIN IMMEDIATE")
            try db.run("UPDATE entries SET body=json_set(body,'$.text','')")
            for n in 0..<3000 { try db.run("INSERT INTO settings(name,value) VALUES (?,?)", ["junk\(n)", String(repeating: "x", count: 400)]) }
            ready()
            _exit(9)
        case "--pictures": try pictures(URL(filePath: path))
        default: exit(2)
        }
    }

    // Draws the screens into files, without a window, for a person to look at.
    @MainActor private static func pictures(_ folder: URL) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let path = "~/Library/Application Support/Wordhoard"
        let journal = FoundJournal(id: "a", pages: 412, lastDay: "2026-12-23", manuscripts: 3)
        let screens: [String: JournalScreen] = [
            "1-found": .found(path, starting: true), "2-confirm": .confirm(journal, path, note: nil), "3-separate": .separate(path, .old),
            "4-second": .second(path), "5-unsure": .unsure(path), "6-empty": .problem(.empty, "~/Documents/Photos"), "7-newer": .problem(.newer, path),
            "8-lost": .lost(.missing, path, own: false, canStart: true, hasOwn: false, starting: true),
            "9-permission": .lost(.noPermission, path, own: false, canStart: false, hasOwn: true, starting: true),
            "10-private": .problem(.notPrivate, "/Volumes/Travel/A folder with quite a long name/Wordhoard journal from the old Mac"),
            "11-copy": .confirm(journal, "~/Desktop/Wordhoard", note: .copy(of: path)), "12-elsewhere": .elsewhere,
            "13-older": .confirm(journal, "~/Desktop/Wordhoard", note: .older(than: "/Volumes/Travel/Wordhoard", 1_798_100_000_000, 1_797_000_000_000)),
            "14-away": .away("/Volumes/Travel/Wordhoard"), "15-forgotten": .forgotten(nil, hasOwn: true),
            "16-own-backups": .lost(.fileMissing(newestBackup: "2026-12-21"), "~/Library/Containers/Wordhoard/Data/Library/Application Support/Wordhoard", own: true, canStart: false, hasOwn: false, starting: true),
            "17-start": .separate(path, .own),
        ]
        for (name, screen) in screens {
            for dark in [false, true] where !dark || name.hasPrefix("1-") {
                let model = JournalWindow.Model()
                model.screen = screen
                let view = NSHostingView(rootView: JournalView(model: model) { _ in }.background(Color(nsColor: .windowBackgroundColor)))
                view.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                view.frame.size = view.fittingSize
                view.layoutSubtreeIfNeeded()
                guard let image = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { continue }
                view.cacheDisplay(in: view.bounds, to: image)
                try image.representation(using: .png, properties: [:])?.write(to: folder.appending(component: name + (dark ? "-dark" : "") + ".png"))
            }
        }
    }
}
