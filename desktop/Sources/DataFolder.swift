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

    static func backupFiles(_ folder: URL) throws -> [String] {
        guard try info(folder) != nil else { return [] }
        return try FileManager.default.contentsOfDirectory(atPath: folder.path)
            .filter { Journal.matches($0, Journal.dayPattern + #"\.json"#) }.sorted()
    }

    static func existingJournal(_ path: URL) throws -> Bool {
        var file = try info(path)
        if file == nil {
            let home = path.deletingLastPathComponent()
            let newest = try backupFiles(home.appending(component: "backups")).last
            let sidecars = ["-wal", "-shm", "-journal"]
            guard try newest != nil || sidecars.contains(where: { try info(URL(filePath: path.path + $0)) != nil })
            else { return false }
            // Another launch may have published the journal and started a write.
            file = try info(path)
            if file == nil {
                let hint = newest.map { "Newest backup is backups/\($0)." } ?? "Keep the SQLite temporary files."
                throw Failure("Missing journal.sqlite3 in \(home.path). \(hint) Restore the journal before restarting.")
            }
        }
        guard let file, file.st_mode & S_IFMT == S_IFREG, file.st_size > 0 else {
            throw Failure("The journal at \(path.path) is empty or is not a regular file.")
        }
        return true
    }

    private static func checkPreviousJournal(_ old: URL) throws {
        let path = old.appending(component: "journal.sqlite3")
        guard try existingJournal(path) else { return }
        // Read the live WAL, too. SQLite can skip CHECK constraints in read-only
        // mode, so open without CREATE and restrict this connection to queries.
        let db = try SQLite(path.path)
        try db.run("PRAGMA query_only=ON")
        guard try db.scalar("PRAGMA integrity_check") == "ok" else {
            throw Failure("Journal integrity check failed at \(path.path).")
        }
        try checkJournalSchema(db, at: path.path)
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
        if opening {
            try db.run("""
                SELECT CASE WHEN typeof(body)='text' AND json_valid(body) AND day=json_extract(body,'$.date')
                            THEN body ELSE '' END FROM entries
                """) { body in
                guard let raw = try? JSONSerialization.jsonObject(with: Data(body.utf8)),
                      (try? Journal.entry(raw)) != nil else { throw failure }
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

    static func swapFolders(_ old: URL, _ home: URL) throws {
        guard renamex_np(old.path, home.path, UInt32(RENAME_SWAP)) == 0 else { throw systemError() }
    }

    private static func isSelfLink(_ home: URL, _ current: stat?) throws -> Bool {
        guard let current, current.st_mode & S_IFMT == S_IFLNK else { return false }
        return try FileManager.default.destinationOfSymbolicLink(atPath: home.path) == home.lastPathComponent
    }

    private static func checkedFolder(_ folder: URL, publicRoot: URL) throws -> URL {
        guard let directory = try info(folder, follow: true), directory.st_mode & S_IFMT == S_IFDIR else {
            throw Failure("Expected a journal folder at \(folder.path).")
        }
        guard directory.st_mode & 0o077 == 0 else { throw JournalError.privateHome }
        let target = try Journal.checkedHome(folder, publicRoot: publicRoot)
        try checkPreviousJournal(target)
        return target
    }

    private static func moveFolder(from old: URL, to home: URL, publicRoot: URL,
                                   swap: (URL, URL) throws -> Void,
                                   makeLink: (String, String) -> Int32) throws -> (URL, Bool) {
        let conflict = Failure("Found two journal folders. Wordhoard opened neither. " +
                               "Check both paths before restarting.\n\(old.path)\n\(home.path)")
        let previous = try info(old)
        var current = try info(home)
        if let previous, previous.st_mode & S_IFMT == S_IFDIR, try isSelfLink(home, current) {
            // A crash left the swap unperformed. Start over under the lock.
            guard unlink(home.path) == 0 else { throw systemError() }
            current = nil
        }
        if current != nil, previous != nil {
            guard let target = try info(home, follow: true), target.st_mode & S_IFMT == S_IFDIR,
                  try sameFile(target, info(old, follow: true)) else { throw conflict }
            return (home, false)
        }
        guard let previous else {
            // An older app ignores our lock. Reserve its name before publishing a database.
            if current == nil {
                _ = try Journal.checkedHome(home, publicRoot: publicRoot)
                guard mkdir(home.path, 0o700) == 0 else { throw systemError() }
            } else {
                _ = try checkedFolder(home, publicRoot: publicRoot)
            }
            guard makeLink(home.lastPathComponent, old.path) == 0 else {
                if errno == EEXIST { throw conflict }
                throw systemError()
            }
            return (home, false)
        }

        let linked = previous.st_mode & S_IFMT == S_IFLNK
        let target = try checkedFolder(old, publicRoot: publicRoot)

        func fallback(_ error: Error) throws -> (URL, Bool) {
            guard try info(home) == nil, try sameFile(previous, info(old)) else { throw error }
            let message = "Wordhoard could not rename the journal folder. Using the previous folder. \(error.localizedDescription)\n"
            FileHandle.standardError.write(Data(message.utf8))
            return (old, false)
        }

        // Older copies ignore our lock. A gap at the old name could break SQLite
        // journal deletion or let a fresh launch create a second database. Prepare
        // the relative link at the unused new name, where it points to itself.
        // One atomic swap keeps the old name working for open files and new connections.
        guard makeLink(linked ? target.path : home.lastPathComponent, home.path) == 0 else {
            return try fallback(systemError())
        }
        if linked { return (home, false) }  // Both links now point to the writer's chosen location.
        do {
            try swap(old, home)
        } catch {
            if try isSelfLink(home, info(home)) {
                guard unlink(home.path) == 0 else { throw systemError() }
            }
            return try fallback(error)
        }
        return (home, true)
    }

    static func open(environment: [String: String] = ProcessInfo.processInfo.environment, publicRoot: URL,
                     swap: (URL, URL) throws -> Void = swapFolders,
                     makeLink: (String, String) -> Int32 = { symlink($0, $1) }) throws -> Journal {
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
        let support = user.appending(path: "Library/Application Support")
        try files.createDirectory(at: support, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        // Both versions lock the same parent through initialization. A retry cannot
        // rename the folder between a failed attempt and opening the previous path.
        let fd = Darwin.open(support.path, O_RDONLY | O_DIRECTORY)
        guard fd >= 0 else { throw systemError() }
        defer { close(fd) }
        guard flock(fd, LOCK_EX) == 0 else { throw systemError() }
        let (home, moved) = try moveFolder(from: support.appending(component: "750 Words Local"),
                                          to: support.appending(component: "Wordhoard"),
                                          publicRoot: publicRoot, swap: swap, makeLink: makeLink)
        return try Journal(home: home, publicRoot: publicRoot, moved: moved)
    }
}
