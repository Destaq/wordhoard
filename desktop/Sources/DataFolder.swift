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
            .filter { Journal.matches($0, Journal.dayPattern + #"\.json"#) }.sorted()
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

    static func checkJournalSchema(_ db: SQLite, at path: String, opening: Bool = true) throws {
        // Column name, declared type and position in the primary key (0 for non-keys).
        let tables = [
            "entries": ["day TEXT 1", "body TEXT 0"],
            "revisions": ["day TEXT 1", "revision INTEGER 2", "body TEXT 0"],
            "settings": ["name TEXT 1", "value INTEGER 0"],
            "projects": ["id TEXT 1", "body TEXT 0"],
            "day_drafts": ["day TEXT 1", "projectId TEXT 2", "chapterId TEXT 3", "body TEXT 0"],
            "project_revisions": ["id TEXT 1", "revision INTEGER 2", "body TEXT 0"],
        ]
        let failure = Failure("Unrecognized journal database at \(path).")
        for (table, expected) in tables {
            var columns = [String]()
            try db.run("""
                SELECT CASE WHEN hidden=0 THEN name||' '||type||' '||pk END
                FROM pragma_table_xinfo(?) ORDER BY cid
                """, [table]) {
                columns.append($0)
            }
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

    // Compare the resolved directory and its ancestors by filesystem identity.
    static func contains(_ root: URL, directory: URL) throws -> Bool {
        guard let root = try info(root, follow: true) else { return false }
        var ancestor = directory
        while true {
            if try sameFile(root, info(ancestor, follow: true)) { return true }
            if ancestor.path == "/" { return false }
            ancestor.deleteLastPathComponent()
        }
    }

    static func open(environment: [String: String] = ProcessInfo.processInfo.environment, publicRoot: URL) throws -> Journal {
        let files = FileManager.default
        let user = environment["HOME"].map { URL(filePath: $0, directoryHint: .isDirectory) }
            ?? files.homeDirectoryForCurrentUser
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
}
