import Darwin
import Foundation

enum DataFolder {
    struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    private static func systemError() -> POSIXError {
        POSIXError(.init(rawValue: errno) ?? .EIO)
    }

    // Propagate permission errors. Only ENOENT means absent.
    static func info(_ url: URL, follow: Bool = false) throws -> stat? {
        var value = stat()
        let result = follow ? stat(url.path, &value) : lstat(url.path, &value)
        if result == 0 { return value }
        if errno == ENOENT { return nil }
        throw systemError()
    }

    // SQLite ends a save by deleting its rollback journal. After a power cut
    // that file can return and undo the save, unless the drive has also
    // emptied its cache. The save itself is complete, so ignore a failure.
    static func flush(_ folder: URL) {
        let fd = Darwin.open(folder.path, O_RDONLY | O_DIRECTORY)
        guard fd >= 0 else { return }
        defer { close(fd) }
        if fcntl(fd, F_FULLFSYNC) != 0 { fsync(fd) }
    }

    static func backupFiles(_ folder: URL) throws -> [String] {
        guard try info(folder) != nil else { return [] }
        return try FileManager.default.contentsOfDirectory(atPath: folder.path)
            .filter { Journal.matches($0, Journal.dayPattern + #"\.json(\.gz)?"#) }.sorted()
    }

    static func existingJournal(_ path: URL) throws -> Bool {
        var file = try info(path)
        if file == nil {
            let home = path.deletingLastPathComponent()
            let newest = try Backups.latest(home.appending(component: "backups"))?.name
            let sidecars = ["-wal", "-shm", "-journal"]
            guard try newest != nil || sidecars.contains(where: { try info(URL(filePath: path.path + $0)) != nil })
            else { return false }
            // Another launch may have published the journal and started a write.
            file = try info(path)
            if file == nil {
                let hint = newest.map {
                    "Newest backup is backups/\($0). To use it instead, move everything in this folder somewhere safe, "
                        + "reopen Wordhoard and import the file from Settings."
                } ?? "Keep the SQLite temporary files."
                throw Failure("Missing journal.sqlite3 in \(home.path). Restore the journal before restarting. \(hint)")
            }
        }
        guard let file, file.st_mode & S_IFMT == S_IFREG, file.st_size > 0 else {
            throw Failure("The journal at \(path.path) is empty or is not a regular file.")
        }
        guard file.st_mode & S_IWUSR != 0 else { throw JournalError.readOnly }
        return true
    }

    // Column name, declared type and position in the primary key (0 for non-keys).
    static let tables = [
        "entries": ["day TEXT 1", "body TEXT 0"],
        "revisions": ["day TEXT 1", "revision INTEGER 2", "body TEXT 0"],
        "settings": ["name TEXT 1", "value INTEGER 0"],
        "projects": ["id TEXT 1", "body TEXT 0"],
        "day_drafts": ["day TEXT 1", "projectId TEXT 2", "chapterId TEXT 3", "body TEXT 0"],
        "project_revisions": ["id TEXT 1", "revision INTEGER 2", "body TEXT 0"],
    ]

    static func columns(_ db: SQLite, _ table: String) throws -> [String] {
        var columns = [String]()
        try db.run("""
            SELECT CASE WHEN hidden=0 THEN name||' '||type||' '||pk END
            FROM pragma_table_xinfo(?) ORDER BY cid
            """, [table]) {
            columns.append($0)
        }
        return columns
    }

    static func checkJournalSchema(_ db: SQLite, at path: String, opening: Bool = true) throws {
        let failure = Failure("Unrecognized journal database at \(path).")
        for (table, expected) in tables {
            let columns = try columns(db, table)
            if opening && columns.isEmpty && table != "entries" { continue } // Older journals may only have entries.
            guard columns == expected else { throw failure }
        }
        // A journal ID proves that the file is ours. One damaged page must not
        // keep the rest closed, so Journal.read() reports it instead.
        if opening, (try? db.scalar("SELECT value FROM settings WHERE name='journalId'")) == nil {
            try db.run("""
                SELECT CASE WHEN typeof(body)='text' AND json_valid(body) AND day=json_extract(body,'$.date')
                            THEN body ELSE '' END FROM entries
                """) { body in
                guard let raw = try? JSONSerialization.jsonObject(with: Data(body.utf8)),
                      (try? Journal.storedEntry(raw)) != nil else { throw failure }
            }
        }
    }

    private static func sameFile(_ file: stat, _ other: stat?) -> Bool {
        file.st_dev == other?.st_dev && file.st_ino == other?.st_ino
    }

    // An iOS app may not be able to inspect the folders above its container.
    #if os(iOS)
    static let container: URL? = URL(filePath: NSHomeDirectory(), directoryHint: .isDirectory)
    #else
    static let container: URL? = nil
    #endif

    // Compare the resolved directory and its ancestors by filesystem identity.
    // Stop at the app container, which never sits inside the page's files.
    static func contains(_ root: URL, directory: URL, container: URL? = Self.container) throws -> Bool {
        guard let root = try info(root, follow: true) else { return false }
        let limit = try container.flatMap { try info($0, follow: true) }
        var ancestor = directory
        while true {
            let file = try info(ancestor, follow: true)
            if sameFile(root, file) { return true }
            if ancestor.path == "/" { return false }
            if let limit, sameFile(limit, file) { return false }
            ancestor.deleteLastPathComponent()
        }
    }

    static func isTheWriters(_ folder: URL, environment: [String: String]) throws -> Bool {
        // HOME can be anything. The user's own folder is looked up as well.
        let users = [environment["HOME"], NSHomeDirectory(), getpwuid(getuid()).map { String(cString: $0.pointee.pw_dir) }]
        for user in Set(users.compactMap { $0 }) {
            let support = URL(filePath: user, directoryHint: .isDirectory).appending(path: "Library/Application Support")
            if try contains(support.appending(component: "Wordhoard"), directory: folder) { return true }
            // It may be somewhere else for now, or not made yet. Its place still
            // isn't free. Compare the names below the last folder that is there.
            var there = support, missing = ["wordhoard"]
            while there.path != "/", try info(there, follow: true) == nil {
                missing.insert(there.lastPathComponent.lowercased(), at: 0)
                there.deleteLastPathComponent()
            }
            guard let parent = try info(there, follow: true) else { continue }
            var ancestor = folder, below = [String]()
            while ancestor.path != "/" {
                below.insert(ancestor.lastPathComponent.lowercased(), at: 0)
                ancestor.deleteLastPathComponent()
                if below.starts(with: missing), sameFile(parent, try info(ancestor, follow: true)) { return true }
            }
        }
        return false
    }

    #if os(iOS)
    // The app container is the only place for the journal, so ignore WORDS_HOME.
    static let home = URL.applicationSupportDirectory.appending(component: "Wordhoard")
    static func open(publicRoot: URL) throws -> Journal {
        let journal = try Journal(home: home, publicRoot: publicRoot)
        protect(journal.home)
        return journal
    }

    // Allow saves while the device is locked. New files take the folder's
    // protection. This is also the iOS default, so a failure here must not
    // stop the journal from opening.
    private static func protect(_ home: URL) {
        let database = home.appending(component: "journal.sqlite3").path
        for path in [home.path, database, database + "-wal", database + "-shm", database + "-journal"]
        where FileManager.default.fileExists(atPath: path) {
            try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                                                   ofItemAtPath: path)
        }
    }
    #else
    static func open(environment: [String: String] = ProcessInfo.processInfo.environment, publicRoot: URL) throws -> Journal {
        let files = FileManager.default
        let user = environment["HOME"].map { URL(filePath: $0, directoryHint: .isDirectory) }
            ?? files.homeDirectoryForCurrentUser
        // WORDS_HOME may name the writer's own journal, so a trial app ignores it.
        if let trial = SyncBuild.trial {
            return try Journal(home: user.appending(path: "Library/Application Support/" + trial.folder), publicRoot: publicRoot)
        }
        if let path = environment["WORDS_HOME"] {
            guard !path.isEmpty else { throw Failure("Set WORDS_HOME to a private folder or unset it.") }
            let home: URL
            if path == "~" { home = user }
            else if path.hasPrefix("~/") { home = user.appending(path: path.dropFirst(2)) }
            else {
                let expanded = (path as NSString).expandingTildeInPath
                home = URL(filePath: expanded.hasPrefix("/") ? expanded : files.currentDirectoryPath + "/" + expanded,
                           directoryHint: .isDirectory)
            }
            return try Journal(home: home, publicRoot: publicRoot)
        }
        return try Journal(home: user.appending(path: "Library/Application Support/Wordhoard"),
                           publicRoot: publicRoot)
    }
    #endif
}

/// A trial app sends what it finds to iCloud's zone for tests. So it opens only
/// journals that it made itself, wherever it is pointed. They carry a mark, one
/// for each environment, and the writer's own journal has none.
struct TrialJournal: Sendable {
    /// In Application Support, and also the name of the app.
    let folder: String
    /// SQLite's application_id. It moves with the file, and can be read without
    /// opening the database.
    let mark: UInt32

    init?(_ place: CloudPlace) {
        guard place.zone == "Trial" else { return nil }
        if place.environment == "Production" { (folder, mark) = ("Wordhoard Trial", 0x5754_7250) } // WTrP
        else { (folder, mark) = ("Wordhoard Trial Dev", 0x5754_7244) } // WTrD
    }

    /// Before anything is made or opened there.
    func check(home: URL, environment: [String: String] = ProcessInfo.processInfo.environment) throws {
        for folder in [home, home.appending(component: "backups")] {
            guard try !DataFolder.isTheWriters(folder.resolvingSymlinksInPath(), environment: environment) else { throw refusal(home) }
        }
    }

    /// Before SQLite opens the file. An empty one is about to become a journal.
    func check(file: String) throws {
        let handle = try FileHandle(forReadingFrom: URL(filePath: file))
        defer { try? handle.close() }
        let header = try handle.read(upToCount: 72) ?? Data()
        guard header.isEmpty || header.count == 72 && header.suffix(4).reduce(0, { $0 << 8 | UInt32($1) }) == mark
        else { throw refusal(URL(filePath: file).deletingLastPathComponent()) }
    }

    private func refusal(_ home: URL) -> DataFolder.Failure {
        .init("\(folder) opens only journals that it made itself. The one in \(home.path) isn’t one of them, so nothing was opened or changed.")
    }
}
