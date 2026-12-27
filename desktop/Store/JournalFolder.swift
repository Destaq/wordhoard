import Foundation

struct KnownJournal: Codable, Equatable, Sendable {
    var key: String
    var id: String
    var path: String
    var permission: Data?  // None for the journal in the app's own container.
    var changed: Int?  // When its writing last changed, as far as this app knows.
    var version: String?  // The version of this app that last opened it.
}

extension KnownJournal {
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        key = try values.decode(String.self, forKey: .key)
        id = try values.decode(String.self, forKey: .id)
        path = try values.decode(String.self, forKey: .path)
        // A journal that has lost its permission must not pass for the app's own.
        permission = (try? values.decode(Data.self, forKey: .permission)) ?? (key == JournalFolder.ownKey ? nil : Data())
        changed = try? values.decode(Int.self, forKey: .changed)
        version = try? values.decode(String.self, forKey: .version)
    }
}

// Remembers which journal the store app opens, and every other one it has had
// open. It never forgets one by itself.
@MainActor
final class JournalFolder {
    // Tests put invented folders and their own file permissions here.
    struct Place {
        var own: URL
        var old: URL
        var version = ""
        var refuse: (URL) throws -> Void
        var load: () -> Data?
        var save: (Data) -> Void
        var setAside: (Data) -> Void  // Notes this version can't read.
        var permission: URL.BookmarkCreationOptions = .withSecurityScope
        var resolve: @Sendable (Data, Bool) throws -> (URL, stale: Bool) = JournalFolder.resolve
    }

    // Connecting a disk or a server can take long and ask for a password, so
    // do it only once the person has clicked Try Again.
    nonisolated static func options(connect: Bool) -> URL.BookmarkResolutionOptions {
        connect ? .withSecurityScope : [.withSecurityScope, .withoutUI, .withoutMounting]
    }
    nonisolated static func resolve(_ permission: Data, connect: Bool) throws -> (URL, stale: Bool) {
        var stale = false
        let url = try URL(resolvingBookmarkData: permission, options: options(connect: connect), bookmarkDataIsStale: &stale)
        return (url, stale)
    }

    struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    private struct Memory: Codable {
        var current: String?
        var journals: [KnownJournal] = []
        // The person has seen the old journal and chose to keep their own.
        var keptOwn = false
        // Something in the notes couldn't be read.
        var damaged = false

        private enum CodingKeys: CodingKey { case current, journals, keptOwn }
        private struct Row: Decodable {
            let journal: KnownJournal?
            init(from decoder: Decoder) { journal = try? KnownJournal(from: decoder) }
        }
        init() {}
        // Another version may have written these. Keep whatever can be read.
        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            current = try? values.decode(String.self, forKey: .current)
            keptOwn = (try? values.decode(Bool.self, forKey: .keptOwn)) ?? false
            let rows = try? values.decode([Row].self, forKey: .journals)
            journals = rows?.compactMap(\.journal) ?? []
            damaged = journals.count != rows?.count
        }
    }

    nonisolated static let ownKey = "own", oldKey = "old"
    let place: Place
    private var memory: Memory
    private(set) var permissionWasStale = false

    init(_ place: Place) {
        self.place = place
        memory = Memory()
        guard let saved = place.load() else { return }
        do { memory = try JSONDecoder().decode(Memory.self, from: saved) } catch { memory.damaged = true }
        if memory.damaged || lostTrack { place.setAside(saved) }
    }

    // The app has had a journal open but can't tell which. That isn't a first start.
    var lostTrack: Bool { current == nil && (memory.damaged || !memory.journals.isEmpty) }

    // Without the sandbox, Application Support is the real one. Don't compare
    // with the home folder: one that is a link has two names.
    static func isContained(_ own: URL, id: String, sandbox: String?) -> Bool {
        sandbox == id && own.path.contains("/Library/Containers/" + id + "/Data/")
    }

    // Call this before anything else in the app runs.
    static func forThisApp() throws -> JournalFolder {
        let home = try OldJournal.accountHome()
        let id = Bundle.main.bundleIdentifier ?? "", info = Bundle.main.infoDictionary ?? [:]
        let old = try OldJournal.folder(info: info, bundleID: id, home: home)
        let own = URL.applicationSupportDirectory.appending(component: "Wordhoard", directoryHint: .isDirectory)
        guard isContained(own, id: id, sandbox: ProcessInfo.processInfo.environment["APP_SANDBOX_CONTAINER_ID"]) else {
            throw Failure("macOS didn’t start Wordhoard in a protected space of its own.")
        }
        try OldJournal.check(own, bundleID: id, home: home)
        let defaults = UserDefaults.standard
        return JournalFolder(Place(own: own, old: old, version: info["CFBundleShortVersionString"] as? String ?? "",
                                   refuse: { try OldJournal.check($0, bundleID: id, home: home) },
                                   load: { defaults.data(forKey: "journals") }, save: { defaults.set($0, forKey: "journals") },
                                   setAside: { defaults.set($0, forKey: "journals-unreadable") }))
    }

    var journals: [KnownJournal] { memory.journals }
    var current: KnownJournal? { memory.journals.first { $0.key == memory.current } }
    func known(_ key: String) -> KnownJournal? { memory.journals.first { $0.key == key } }

    private func has(_ folder: URL, _ names: [String]) throws -> Bool {
        try names.contains { try DataFolder.info(folder.appending(component: $0)) != nil }
    }

    // What a journal leaves behind, even when its main file is gone.
    private static let traces = ["", "-journal", "-wal", "-shm"].map { "journal.sqlite3" + $0 } + ["backups"]

    // Is there a journal of the app's own? One that can't be checked counts.
    var hasOwn: Bool { (try? has(place.own, ["journal.sqlite3"])) ?? true }
    var hasTraceOfOwn: Bool { (try? has(place.own, Self.traces)) ?? true }
    var canStartOwn: Bool { (try? DataFolder.existingJournal(place.own.appending(component: "journal.sqlite3"))) == false }

    enum Old: Equatable { case none, there, away(String), unknown }
    // The sandbox lets the app see that a file exists, not open it. Only "not
    // found" means there is no old journal. Someone who made a link to another
    // place had a reason, so nothing at its end means the journal is away.
    var old: Old {
        do {
            if try has(place.old, Self.traces) { return .there }
            if let info = try DataFolder.info(place.old), info.st_mode & S_IFMT == S_IFLNK {
                return .away("/" + (try OldJournal.resolve(place.old.path)).joined(separator: "/"))
            }
            return try DataFolder.info(place.old.deletingLastPathComponent(), follow: true) == nil ? .unknown : .none
        } catch { return .unknown }
    }
    var oldIsKnown: Bool { memory.journals.contains { Self.same($0.path, place.old.path) } }
    var offersOld: Bool { !memory.keptOwn && !oldIsKnown && old == .there }

    static func same(_ a: String, _ b: String) -> Bool {
        if URL(filePath: a).standardizedFileURL.path == URL(filePath: b).standardizedFileURL.path { return true }
        guard let a = try? DataFolder.info(URL(filePath: a), follow: true),
              let b = try? DataFolder.info(URL(filePath: b), follow: true) else { return false }
        return a.st_dev == b.st_dev && a.st_ino == b.st_ino
    }

    // Where a remembered journal is now, or why the app can't tell.
    func find(_ journal: KnownJournal, connect: Bool = false) async throws -> URL {
        guard let permission = journal.permission else { return place.own }
        let resolve = place.resolve
        guard let (folder, stale) = try? await Task.detached(operation: { try resolve(permission, connect) }).value else {
            // The file can still be seen where it was, so only the permission is gone.
            let last = URL(filePath: journal.path, directoryHint: .isDirectory)
            try place.refuse(last)
            throw (try? has(last, ["journal.sqlite3"])) == false ? JournalProblem.missing : .noPermission
        }
        permissionWasStale = stale
        return folder
    }

    // Does what the app remembers of this journal lead to that folder?
    func leads(_ journal: KnownJournal, to url: URL) async -> Bool {
        if Self.same(journal.path, url.path) { return true }
        guard journal.permission != nil, let folder = try? await find(journal) else { return false }
        return Self.same(folder.path, url.path)
    }

    // Is there still a journal where this one was?
    static func inSight(_ journal: KnownJournal) -> Bool {
        (try? DataFolder.info(URL(filePath: journal.path).appending(component: "journal.sqlite3"))) != nil
    }

    // Without this, the app would only find the folder again until it quits.
    func permission(for folder: URL) throws -> Data? {
        if Self.same(folder.path, place.own.path) { return nil }
        do { return try folder.bookmarkData(options: place.permission) } catch {
            throw JournalProblem.failed("macOS didn’t let Wordhoard remember this folder, so it left the journal alone. Try again.")
        }
    }

    func remember(_ journal: KnownJournal) {
        if let i = memory.journals.firstIndex(where: { $0.key == journal.key }) { memory.journals[i] = journal }
        else { memory.journals.append(journal) }
        memory.current = journal.key
        save()
    }

    func changed(_ key: String, at time: Int) {
        guard let i = memory.journals.firstIndex(where: { $0.key == key }), time > memory.journals[i].changed ?? 0 else { return }
        memory.journals[i].changed = time
        save()
    }

    func keepOwn() {
        memory.keptOwn = true
        save()
    }

    private func save() {
        if let data = try? JSONEncoder().encode(memory) { place.save(data) }
    }

    // For Settings: the open journal and all the others the app knows of.
    var summary: [String: Any] {
        func row(_ key: String, _ path: String) -> [String: Any] {
            ["key": key, "path": Self.short(path), "own": key == Self.ownKey, "old": Self.same(path, place.old.path)]
        }
        var others = memory.journals.filter { $0.key != memory.current }.map { row($0.key, $0.path) }
        if known(Self.ownKey) == nil, hasOwn { others.append(row(Self.ownKey, place.own.path)) }
        if !oldIsKnown, old == .there { others.append(row(Self.oldKey, place.old.path)) }
        var result = current.map { row($0.key, $0.path) } ?? [:]
        result["others"] = others
        return result
    }

    static func short(_ path: String) -> String {
        guard let home = try? OldJournal.accountHome().path, path.hasPrefix(home + "/") else { return path }
        return "~" + path.dropFirst(home.count)
    }
}
