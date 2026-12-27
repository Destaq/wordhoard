import Foundation

// What the app learns about a journal before it opens it.
struct FoundJournal: Equatable, Sendable {
    let id: String?  // The oldest journals get one when they are first opened.
    let pages: Int
    let lastDay: String?
    let manuscripts: Int
    var changed: Int?  // Milliseconds, as in the journal. Tells an older copy apart.
    var damaged = 0  // Pages and manuscripts that can't be read. The rest opens.
}

enum JournalProblem: Error, Equatable, Sendable {
    case missing, noPermission, inTrash          // The folder itself
    case empty, inside(String), backupsFolder    // No journal in it
    case fileMissing(newestBackup: String?)      // Only what lay beside one
    case newer, unreadable, readOnly, notPrivate, busy
    case different, alreadyOpen
    case failed(String)

    init(_ error: Error) {
        switch error {
        case let problem as JournalProblem: self = problem
        case JournalError.readOnly: self = .readOnly
        case JournalError.privateHome: self = .notPrivate
        case JournalError.newer: self = .newer
        case let error as OldJournal.Refusal: self = .failed(error.localizedDescription)
        case let error as CocoaError where [.fileReadNoPermission, .fileWriteNoPermission].contains(error.code): self = .noPermission
        case let error as CocoaError where error.code == .fileWriteOutOfSpace: self = .full
        default: self = .failed("Something went wrong while opening it. Try again.")
        }
    }

    static let full = failed("There’s too little free space on this Mac to check it first. Free up some space, then try again.")
}

// Looks into a folder without creating, moving or changing anything in it.
// Opening a journal adds what an old one lacks, so this always comes first.
enum JournalCheck {
    static func look(in folder: URL) throws -> FoundJournal {
        guard let real = realpath(folder.path, nil) else {
            throw errno == EACCES || errno == EPERM ? JournalProblem.noPermission : .missing
        }
        defer { free(real) }
        let home = URL(filePath: String(cString: real), directoryHint: .isDirectory)
        // A saved permission follows its folder into the Trash.
        guard !home.pathComponents.contains(where: { $0 == ".Trash" || $0 == ".Trashes" }) else { throw JournalProblem.inTrash }
        guard let list = opendir(home.path) else {
            throw errno == EACCES || errno == EPERM ? JournalProblem.noPermission : .missing
        }
        closedir(list)

        let file = home.appending(component: "journal.sqlite3")
        guard let info = try item(file) else { throw try noJournal(home) }
        guard info.st_mode & S_IFMT == S_IFREG, info.st_size > 0 else { throw JournalProblem.unreadable }
        guard access(file.path, R_OK) == 0 else { throw JournalProblem.noPermission }
        let found = try read(file)
        guard access(file.path, W_OK) == 0, access(home.path, W_OK) == 0 else { throw JournalProblem.readOnly }
        guard let mode = try item(home)?.st_mode, mode & 0o077 == 0 else { throw JournalProblem.notPrivate }
        return found
    }

    private static func item(_ url: URL) throws -> stat? {
        do { return try DataFolder.info(url) } catch let error as POSIXError {
            if error.code == .ENOTDIR { return nil }
            throw error.code == .EACCES || error.code == .EPERM ? JournalProblem.noPermission : .failed(error.localizedDescription)
        }
    }

    private static func noJournal(_ home: URL) throws -> JournalProblem {
        if let newest = try? DataFolder.backupFiles(home.appending(component: "backups")).last {
            return .fileMissing(newestBackup: String(newest.dropLast(5)))
        }
        for name in ["-journal", "-wal", "-shm"] where try item(home.appending(component: "journal.sqlite3" + name)) != nil {
            return .fileMissing(newestBackup: nil)
        }
        if try item(home.appending(path: "Wordhoard/journal.sqlite3")) != nil { return .inside("Wordhoard") }
        if home.lastPathComponent == "backups", let files = try? DataFolder.backupFiles(home), !files.isEmpty { return .backupsFolder }
        return .empty
    }

    private static func read(_ file: URL) throws -> FoundJournal {
        let handle = try FileHandle(forReadingFrom: file)
        let header = try handle.read(upToCount: 100) ?? Data()
        try handle.close()
        guard header.count == 100, header.starts(with: Data("SQLite format 3\0".utf8)) else { throw JournalProblem.unreadable }
        // Reading a journal in SQLite's WAL mode would leave files beside it.
        if header[18] != 2 {
            let db = try SQLite(file.path, readOnly: true)
            do { return try inspect(db, file) } catch {
                if db.busy { throw JournalProblem.busy }
                guard db.unfinished else { throw error is JournalProblem ? error : JournalProblem.unreadable }
            }
        }
        return try readCopy(file)
    }

    // A program that stopped halfway through a save leaves the undo beside the
    // journal. SQLite applies it when the journal is opened, so look at a copy
    // with it applied, and leave the real one alone. A copy without its undo
    // would show the half save, so every file must come along.
    private static func readCopy(_ file: URL) throws -> FoundJournal {
        let files = FileManager.default
        let folder = URL.temporaryDirectory.appending(component: UUID().uuidString, directoryHint: .isDirectory)
        try files.createDirectory(at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? files.removeItem(at: folder) }
        // SQLite follows no links on the way to a file, and /var is one.
        guard let copy = WebService.realPath(folder)?.appending(component: file.lastPathComponent) else { throw JournalProblem.missing }
        func stamps() throws -> [String] {
            try ["", "-journal", "-wal"].map { name in
                try item(URL(filePath: file.path + name)).map { "\($0.st_ino) \($0.st_size) \($0.st_mtimespec)" } ?? ""
            }
        }
        for _ in 0..<5 {
            let before = try stamps()
            var failure: Error?
            for name in ["", "-journal", "-wal"] {
                try? files.removeItem(atPath: copy.path + name)
                guard try item(URL(filePath: file.path + name)) != nil else { continue }
                do { try files.copyItem(atPath: file.path + name, toPath: copy.path + name) } catch { failure = failure ?? error }
                chmod(copy.path + name, 0o600)
            }
            // Another program may have finished or undone the save meanwhile.
            if try stamps() == before {
                if let failure { throw failure }
                guard files.fileExists(atPath: copy.path) else { continue }
                let db = try SQLite(copy.path)
                do { return try inspect(db, file) } catch {
                    throw error is JournalProblem ? error : db.outOfSpace ? JournalProblem.full : .unreadable
                }
            }
            usleep(200_000)
        }
        throw JournalProblem.busy
    }

    private static func inspect(_ db: SQLite, _ file: URL) throws -> FoundJournal {
        try db.transaction(immediate: false) {
            do { try Journal.checkFormat(db) } catch JournalError.newer { throw JournalProblem.newer }
            for (table, expected) in DataFolder.tables {
                let columns = try DataFolder.columns(db, table)
                if columns.count > expected.count, Set(columns).isSuperset(of: expected) { throw JournalProblem.newer }
            }
            try DataFolder.checkJournalSchema(db, at: file.path)
            func count(_ sql: String) throws -> Int { try db.scalar(sql).flatMap(Int.init) ?? 0 }
            func has(_ table: String) throws -> Bool { try !DataFolder.columns(db, table).isEmpty }
            let books = try has("projects")
            // One damaged page or manuscript doesn't keep the others closed,
            // here or in the journal itself. SQLite may not even get past it.
            var damaged = [String: [String]]()
            for table in books ? ["entries", "projects"] : ["entries"] { damaged[table] = Journal.unreadable(db, table, "") }
            func sound(_ table: String) -> String { "rowid NOT IN (\((damaged[table] ?? []).joined(separator: ",")))" }
            if books, try count("""
                SELECT count(*) FROM projects WHERE \(sound("projects"))
                AND json_type(body,'$.kind')='text' AND json_extract(body,'$.kind') NOT IN ('story','book','script')
                """) > 0 { throw JournalProblem.newer }
            let written = "FROM entries WHERE \(sound("entries")) AND json_extract(body,'$.text')<>''"
            let last = try db.scalar("SELECT coalesce(max(day),'') " + written) ?? ""
            // A page and a manuscript keep the time of their last change.
            func changed(_ table: String) throws -> Int {
                try count("""
                    SELECT coalesce(max(json_extract(body,'$.updatedAt')),0) FROM \(table)
                    WHERE \(sound(table)) AND json_type(body,'$.updatedAt')='integer'
                    """)
            }
            let latest = try max(changed("entries"), books ? changed("projects") : 0)
            let empty = try count("SELECT count(*) FROM entries WHERE \(sound("entries")) AND coalesce(json_type(body,'$.text'),'')<>'text'")
            return FoundJournal(id: try has("settings") ? db.scalar("SELECT value FROM settings WHERE name='journalId'") : nil,
                                pages: try count("SELECT count(*) " + written), lastDay: last.isEmpty ? nil : last,
                                manuscripts: books ? try count("SELECT count(*) FROM projects") : 0,
                                changed: latest > 0 ? latest : nil, damaged: empty + damaged.values.reduce(0) { $0 + $1.count })
        }
    }
}
