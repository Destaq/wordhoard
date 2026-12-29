import CryptoKit
import Foundation
import os

enum JournalError: LocalizedError {
    case invalid, database, readOnly, privateHome, publicHome, goalChanged, differentJournal, newer

    var errorDescription: String? {
        switch self {
        case .invalid: "Invalid JSON, date or field values."
        case .database: "Wordhoard couldn’t read or write the local files."
        case .readOnly: "journal.sqlite3 is read-only. Allow writing to this file before restarting Wordhoard."
        case .privateHome: "The journal directory must be private (mode 700)."
        case .publicHome: "Choose a private WORDS_HOME outside public/."
        case .goalChanged: "The daily goal changed. Try again to use the new goal."
        case .differentJournal: "This is a different journal"
        case .newer: "A newer Wordhoard has changed this journal, so this version can’t save in it. Update Wordhoard, then open it again."
        }
    }
}

struct Journal: Sendable {
    let home: URL
    let journalID: String
    let path: String
    private let protectedBackups: Set<String>
    // Row numbers of the damaged pages and manuscripts found on opening.
    // Even reading one can end the transaction of an unrelated save.
    private var unreadable = [String: String]()
    private let backups = Backups()
    let clock: Clock
    private let keepsOriginals: Bool

    private struct Import {
        let db: SQLite
        let next: Int
        let total: Int
        let version: Int
        let expiry: UUID
    }
    private let imports = OSAllocatedUnfairLock(uncheckedState: [String: Import]())
    let syncMemory = OSAllocatedUnfairLock(initialState: SyncMemory())

    // SQLite's no-follow flag checks ancestors too. Foundation can leave
    // /var aliased to /private/var, including when opening an older journal.
    private static func resolvedHome(_ home: URL, container: URL?) throws -> URL {
        if let resolved = realpath(home.path, nil) {
            defer { free(resolved) }
            return URL(fileURLWithPath: String(cString: resolved))
        }
        // realpath() inspects every parent folder. An open folder knows its own path.
        guard container != nil else { throw JournalError.database }
        let fd = open(home.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard fd >= 0 else { throw JournalError.database }
        defer { close(fd) }
        var resolved = [CChar](repeating: 0, count: Int(PATH_MAX))
        guard fcntl(fd, F_GETPATH, &resolved) == 0 else { throw JournalError.database }
        return URL(fileURLWithPath: resolved.withUnsafeBufferPointer { String(cString: $0.baseAddress!) })
    }

    static func checkedHome(_ home: URL, publicRoot: URL, container: URL? = DataFolder.container) throws -> URL {
        // Resolve links before applying "..", even when later components are missing.
        var path = URL(filePath: "/")
        var parts = home.absoluteURL.pathComponents.dropFirst()
        // Start at the app container when the journal is inside it. Either
        // path can use /var or its real name, /private/var.
        if let container {
            func named(_ parts: ArraySlice<String>) -> ArraySlice<String> {
                parts.first == "private" ? parts.dropFirst() : parts
            }
            let prefix = named(container.absoluteURL.pathComponents.dropFirst())
            if named(parts).starts(with: prefix) {
                path = try resolvedHome(container, container: container)
                parts = named(parts).dropFirst(prefix.count)
            }
        }
        for part in parts {
            if part == "." { continue }
            if part == ".." { path.deleteLastPathComponent(); continue }
            path.append(component: part, directoryHint: .isDirectory)
            if let item = try DataFolder.info(path), item.st_mode & S_IFMT != S_IFDIR {
                guard item.st_mode & S_IFMT == S_IFLNK, let target = try DataFolder.info(path, follow: true),
                      target.st_mode & S_IFMT == S_IFDIR else { throw JournalError.database }
                path = try resolvedHome(path, container: container)
            }
        }
        if try DataFolder.contains(publicRoot, directory: path, container: container) { throw JournalError.publicHome }
        return path
    }

    // Sync compares against the text that was first imported, so the store keeps
    // a second copy of it, even if sync is off now.
    static let keepsOriginalsHere = true

    // With mustExist, a folder without a journal stays as it is.
    init(home: URL, publicRoot: URL, clock: Clock = .system, container: URL? = DataFolder.container,
         keepsOriginals: Bool = Journal.keepsOriginalsHere, mustExist: Bool = false) throws {
        self.clock = clock
        self.keepsOriginals = keepsOriginals
        let home = try Self.checkedHome(home, publicRoot: publicRoot, container: container)
        try SyncBuild.trial?.check(home: home)
        let files = FileManager.default
        if !mustExist {
            try files.createDirectory(at: home.deletingLastPathComponent(), withIntermediateDirectories: true,
                                      attributes: [.posixPermissions: 0o700])
            // Set permissions at creation so concurrent launches always see a private directory.
            guard mkdir(home.path, 0o700) == 0 || errno == EEXIST else { throw JournalError.database }
        }
        self.home = try Self.resolvedHome(home, container: container)
        if try DataFolder.contains(publicRoot, directory: self.home, container: container) { throw JournalError.publicHome }
        let attributes = try files.attributesOfItem(atPath: self.home.path)
        guard let mode = attributes[.posixPermissions] as? Int, mode & 0o077 == 0
        else { throw JournalError.privateHome }

        let file = self.home.appending(component: "journal.sqlite3")
        path = file.path
        if try !DataFolder.existingJournal(file) {
            guard !mustExist else { throw DataFolder.Failure("There is no journal in \(self.home.path).") }
            // Publish only a complete, closed database. RENAME_EXCL cannot replace a
            // journal that another launch has just published in this WORDS_HOME.
            let temporary = self.home.appending(component: UUID().uuidString).path
            let fd = open(temporary, O_RDWR | O_CREAT | O_EXCL, 0o600)
            guard fd >= 0 else { throw JournalError.database }
            close(fd)
            defer { unlink(temporary) }
            let identity = try Self.createSchema(SQLite(temporary), mark: SyncBuild.trial?.mark)
            // Keep any backups that appeared during initialization out of rotation.
            let protected = try DataFolder.backupFiles(self.home.appending(component: "backups"))
            if renamex_np(temporary, path, UInt32(RENAME_EXCL)) == 0 {
                journalID = identity
                protectedBackups = Set(protected)
                return
            }
            guard errno == EEXIST, try DataFolder.existingJournal(file) else { throw JournalError.database }
        }
        protectedBackups = []
        let db = try SQLite(path)
        try Self.checkFormat(db)
        try DataFolder.checkJournalSchema(db, at: path)
        let fd = open(path, O_RDWR | O_NOFOLLOW)
        guard fd >= 0 else { throw JournalError.database }
        let changed = fchmod(fd, 0o600)
        close(fd)
        guard changed == 0 else { throw JournalError.database }
        journalID = try Self.createSchema(db)
        for table in ["entries", "projects"] {
            unreadable[table] = Self.unreadable(db, table, "").joined(separator: ",")
        }
    }

    // No journal has a PRAGMA user_version yet, so it reads as 0. A later
    // change that this version must not touch has to raise it.
    static let format = 0

    static func checkFormat(_ db: SQLite) throws {
        if let format = try db.scalar("PRAGMA user_version").flatMap(Int.init), format > Self.format { throw JournalError.newer }
    }

    private static let identityQuery = "SELECT value FROM settings WHERE name='journalId'"

    // Legacy pages can receive writing from a merged book before their first edit.
    private static let openDay = """
        (json_type(body,'$.tokens')='text' OR CASE WHEN json_type(body,'$.manuscripts')='object'
         THEN json_remove(json_extract(body,'$.manuscripts'),'$.legacy')<>'{}' END)
        AND json_type(body,'$.survivors') IS NULL
        """

    private static func createSchema(_ db: SQLite, mark: UInt32? = nil) throws -> String {
        if let mark { try db.run("PRAGMA application_id=\(mark)") }
        try db.createSchema("""
            CREATE TABLE IF NOT EXISTS entries (
                day TEXT PRIMARY KEY, body TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS revisions (
                day TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL,
                PRIMARY KEY (day,revision)
            );
            CREATE TABLE IF NOT EXISTS settings (
                name TEXT PRIMARY KEY, value INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY, body TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS day_drafts (
                day TEXT NOT NULL, projectId TEXT NOT NULL, chapterId TEXT NOT NULL,
                body TEXT NOT NULL, PRIMARY KEY (day,projectId,chapterId)
            );
            CREATE TABLE IF NOT EXISTS project_revisions (
                id TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL,
                PRIMARY KEY (id,revision)
            );
            CREATE INDEX IF NOT EXISTS open_credit_days ON entries(day) WHERE \(openDay);
            CREATE INDEX IF NOT EXISTS page_origins ON entries(day,
                json_object('ids',json_extract(body,'$.ids'),'origins',json_extract(body,'$.origins')))
                WHERE json_type(body,'$.ids')='object';
            CREATE INDEX IF NOT EXISTS revisions_time
                ON revisions(day,revision,json_extract(body,'$.updatedAt'));
            CREATE INDEX IF NOT EXISTS project_revisions_time
                ON project_revisions(id,revision,json_extract(body,'$.updatedAt'));
            """)
        // An older journal may open in both stores at once. Use the ID that
        // won the unique insert, stored as text despite INTEGER affinity.
        var identity = try db.scalar(identityQuery)
        if identity == nil {
            try db.run("INSERT OR IGNORE INTO settings (name,value) VALUES ('journalId',?)",
                       [UUID().uuidString.lowercased()])
            identity = try db.scalar(identityQuery)
        }
        guard let identity, matches(identity, idPattern) else { throw JournalError.database }
        return identity
    }

    func checkIdentity(_ db: SQLite) throws {
        guard try db.scalar(Self.identityQuery) == journalID else { throw JournalError.differentJournal }
    }

    func health() throws -> Record {
        try readSnapshot { _ in ["app": "wordhoard", "journalId": journalID] }
    }

    func encode(_ record: Record) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: record, options: .withoutEscapingSlashes)
        return String(decoding: data, as: UTF8.self)
    }

    func decode(_ json: String) throws -> Record {
        guard let record = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? Record
        else { throw JournalError.invalid }
        return record
    }

    func configuredGoal(_ db: SQLite) throws -> Int? {
        guard let value = try db.scalar("SELECT value FROM settings WHERE name='goal'") else { return nil }
        guard let goal = Int(value) else { throw JournalError.database }
        return goal
    }

    func settings() throws -> Record {
        try readSnapshot { db in
            var settings = Record()
            settings["goal"] = try configuredGoal(db)
            let badges = try earned(db)
            if !badges.isEmpty { settings["earned"] = badges }
            return settings
        }
    }

    func earned(_ db: SQLite, strict: Bool = false) throws -> Record {
        var sql = "SELECT json_group_object(substr(name,7),value) FROM settings WHERE name GLOB 'badge:*'"
        if !strict { // Leave a damaged badge out.
            sql += " AND name GLOB 'badge:[a-z]*' AND name NOT GLOB 'badge:*[^a-z0-9-]*' AND value IS date(value)"
        }
        return try Self.earnedData(decode(db.scalar(sql) ?? "{}"))
    }

    func addBadges(_ db: SQLite, _ records: Any?, table: String = "settings") throws {
        // The first valid date survives a concurrent writer, a recount or a restore.
        let badges = try Self.earnedData(records)
        try db.run("""
            INSERT INTO \(table)(name,value) SELECT 'badge:' || key,value FROM json_each(?) WHERE true
            ON CONFLICT(name) DO UPDATE SET value=excluded.value WHERE value IS NOT date(value)
            """, [encode(badges)])
    }

    func saveBadges(_ raw: Any) throws -> Record {
        guard let raw = raw as? Record else { throw JournalError.invalid }
        return try write { db, _ in
            try addBadges(db, raw["earned"])
            return (200, ["earned": try earned(db)])
        }.1
    }

    // Read the identity and the requested data from the same SQLite snapshot.
    private func readSnapshot<T>(_ action: (SQLite) throws -> T) throws -> T {
        // Close without a commit, which fails after meeting a damaged page.
        let db = try SQLite(path)
        try db.run("BEGIN")
        try checkIdentity(db)
        return try action(db)
    }

    func write(_ connection: SQLite? = nil, durable: Bool = true,
                       _ action: (SQLite, () throws -> Void) throws -> (Int, Record)) throws -> (Int, Record) {
        if let file = try DataFolder.info(URL(filePath: path)), file.st_mode & S_IWUSR == 0 { throw JournalError.readOnly }
        let db = try connection ?? SQLite(path)
        let reply = try db.transaction {
            // Another app may have updated the journal since this one opened it.
            try Self.checkFormat(db)
            try DataFolder.checkJournalSchema(db, at: path, opening: false)
            try checkIdentity(db)
            // An import can change several tables. Attempt one snapshot before
            // the first change, even if damaged data prevents its publication.
            // Without a copy, a save goes on with a warning. An import stops.
            var attempted = false, warning: String?
            var (status, response) = try action(db) {
                guard !attempted else { return }
                attempted = true
                do { warning = try snapshot(again: connection != nil) }
                catch let damage as Backups.Damage { warning = damage.warning }
                catch let full as Backups.Full where connection == nil { warning = full.warning }
                catch where connection == nil {
                    warning = "Wordhoard couldn’t make today’s automatic backup. Your writing is still being saved. " +
                        "Check the backups folder and the free space on this disk."
                }
            }
            response["backupWarning"] = warning
            return (status, response)
        }
        if durable, reply.0 == 200 { DataFolder.flush(home) }
        return reply
    }

    // The day he is writing, which can be tomorrow's date after flying west.
    // Count the page being saved too, so its first save banks the day before.
    // A damaged page can't hold the date or block the save that asks.
    func writingDay(_ db: SQLite, saving incoming: Record? = nil) throws -> String {
        let local = clock.localDate(), next = WritingDay.next(after: local)
        let body = try db.scalar("SELECT body FROM entries WHERE day=? AND typeof(body)='text'", [next],
                                 skipInvalidUTF8: true)
        let page = try? body.map { try Backups.Section.entries.stored(decode($0)) }
        let used = [page ?? nil, incoming].contains { page in
            guard let page, page["date"] as? String == next else { return false }
            return page["text"] as? String != "" || (page["title"] as? String)?.isEmpty == false ||
                page["projectWords"] as? Int ?? 0 > 0 || (page["manuscripts"] as? Record)?.isEmpty == false
        }
        return WritingDay.resolve(local: local, nextIsUsed: used)
    }

    private func changedGoal(_ db: SQLite, _ raw: Record, _ entry: Record?, _ current: Record?) throws -> Int? {
        // A blank day has no revision to invalidate when another window sets a goal.
        guard current == nil, let entry, let flag = raw["checkGoal"] as? NSNumber,
              CFGetTypeID(flag) == CFBooleanGetTypeID(), flag.boolValue, try entry["date"] as? String == writingDay(db)
        else { return nil }
        let goal = try configuredGoal(db) ?? 750
        return entry["goal"] as? Int == goal ? nil : goal
    }

    func setGoal(_ raw: Any) throws -> (Int, Record) {
        guard let raw = raw as? Record else { throw JournalError.invalid }
        let goal = try Self.integer(raw["goal"], 100_000, minimum: 1)
        let dated = raw["date"] != nil || raw["revision"] != nil
        let date = try dated ? Self.day(raw["date"]) : nil
        let revision = try dated ? Self.integer(raw["revision"], Self.maxRevision) : 0
        return try write { db, snapshot in
            let day = try date ?? writingDay(db)
            var entry = try currentEntry(db, day)
            guard revision == (entry?["revision"] as? Int ?? 0) else { return (409, ["entry": entry ?? NSNull()]) }
            if var updated = entry, updated["survivors"] == nil, updated["goal"] as? Int != goal {
                try snapshot()
                // A peak may still earn the new goal, but its timing is unknown.
                updated["goal"] = goal
                updated["completedAt"] = NSNull()
                updated["timeTo750Ms"] = NSNull()
                updated["breaksAtGoal"] = nil
                try writeEntry(db, &updated, entry)
                entry = updated
            }
            try db.run("INSERT OR REPLACE INTO settings (name,value) VALUES ('goal',?)", [String(goal)])
            var response: Record = ["goal": goal]
            if dated { response["entry"] = entry ?? NSNull() }
            return (200, response)
        }
    }

    func records(_ db: SQLite, _ sql: String, _ values: [String] = [], entries: Bool = false) throws -> [Record] {
        var rows = [Record]()
        try db.run(sql, values) { json in
            let record = try self.decode(json)
            rows.append(try entries ? Self.storedEntry(record) : record)
        }
        return rows
    }

    private func history(_ db: SQLite, _ key: String, selection: String?, project: Bool = false) throws -> Record {
        let (table, column) = project ? ("project_revisions", "id") : ("revisions", "day")
        if selection == "list" {
            return ["versions": try records(db, """
                SELECT json_object('revision',revision,'updatedAt',coalesce(json_extract(body,'$.updatedAt'),0))
                FROM \(table) INDEXED BY \(table)_time WHERE \(column)=? ORDER BY revision DESC
                """, [key])]
        }
        let sql = "SELECT body FROM \(table) WHERE \(column)=?"
        let rows = try selection.map { try records(db, sql + " AND revision=?", [key, $0], entries: !project) }
            ?? records(db, sql + " ORDER BY revision DESC", [key], entries: !project)
        return [project ? "projects" : "entries": try project ? rows.map { try Self.project($0, id: key, stored: true) } : rows]
    }

    func read(_ day: String? = nil, selection: String? = nil) throws -> Record {
        if let day {
            return try readSnapshot { try history($0, Self.day(day), selection: selection) }
        }
        return try readSnapshot { db in
            if let pages = try? allEntries(db) { return ["entries": pages] }
            // One is damaged. Read each page on its own to find the others.
            var days = [String](), pages = [Record](), damaged = [String]()
            try db.run("SELECT DISTINCT ifnull(date(day),'an unknown date') FROM entries ORDER BY 1 DESC") { days.append($0) }
            for day in days {
                if let page = try? currentEntry(db, day) { pages.append(page) } else { damaged.append(day) }
            }
            var result: Record = ["entries": pages]
            if !damaged.isEmpty {
                result["backupWarning"] = "The journal page for \(damaged.joined(separator: ", ")) is damaged. Wordhoard left it unopened."
            }
            return result
        }
    }

    private func allEntries(_ db: SQLite) throws -> [Record] {
        var pages = [Record]()
        try db.run("SELECT day||body FROM entries ORDER BY day DESC") { row in
            let page = try Self.storedEntry(decode(String(row.dropFirst(10))))
            guard try page.field("date") == row.prefix(10) else { throw JournalError.invalid }
            pages.append(page)
        }
        return pages
    }

    func projects(_ id: String? = nil, selection: String? = nil) throws -> Record {
        if let id {
            return try readSnapshot { try history($0, Self.identifier(id), selection: selection, project: true) }
        }
        return try readSnapshot { db in
            var result = Record(), projects = [Record](), rows = [String]()
            do { try db.run("SELECT rowid FROM projects NOT INDEXED") { rows.append($0) } }
            catch { // The index still lists the others.
                rows = []
                try db.run("SELECT rowid FROM projects") { rows.append($0) }
            }
            for row in rows {
                let stored = "SELECT json(body) FROM projects WHERE rowid=? AND id=json_extract(body,'$.id')"
                if let body = try? db.scalar(stored, [row]), let book = try? Self.storedProject(decode(body)) {
                    projects.append(book)
                } else {
                    result["backupWarning"] = "A manuscript is damaged. Wordhoard left it unopened."
                }
            }
            result["projects"] = projects.sorted { ($0["updatedAt"] as? Int ?? 0) > ($1["updatedAt"] as? Int ?? 0) }
            return result
        }
    }

    private func allDrafts(_ db: SQLite) throws -> [Record] {
        // A save inserts drafts in manuscript order. Keep that order for ties
        // in history and in backups, which import replays in array order.
        var drafts = [Record]()
        try Backups.Section.dayDrafts.read(db) { drafts.append($0) }
        return drafts
    }

    private func backupSettings(_ db: SQLite) throws -> Record {
        var result: Record = ["version": 2]
        result["goal"] = try Backups.checked("daily goal") {
            try configuredGoal(db).map { try Self.integer($0, 100_000, minimum: 1) }
        }
        let badges = try Backups.checked("badge record") { try earned(db, strict: true) }
        if !badges.isEmpty { result["earned"] = badges }
        return result
    }

    func backup() throws -> Record {
        // A concurrent save must appear in every section or in none of them.
        try readSnapshot { db in
            var result = try backupSettings(db)
            for section in [Backups.Section.entries, .projects, .dayDrafts, .revisions, .projectRevisions] {
                var rows = [Record]()
                try section.read(db) { rows.append($0) }
                if section == .entries { rows.reverse() }
                if section == .projects { rows.sort { ($0["updatedAt"] as? Int ?? 0) > ($1["updatedAt"] as? Int ?? 0) } }
                result[section.rawValue] = rows
            }
            return result
        }
    }

    func dayDrafts(_ day: String? = nil) throws -> Record {
        guard let day else {
            return ["dayDrafts": try readSnapshot(allDrafts)]
        }
        var chapters = try readSnapshot { db in
            try records(db, """
                SELECT body FROM day_drafts WHERE day=? AND chapterId<>'' AND json_extract(body,'$.kind') IS NOT 'removal'
                ORDER BY projectId,rowid
                """, [Self.day(day)]).compactMap(Self.storedDraft)
        }
        for i in chapters.indices { chapters[i]["date"] = nil }
        chapters.sort { ($0["updatedAt"] as? Int ?? 0) < ($1["updatedAt"] as? Int ?? 0) }
        return ["chapters": chapters]
    }

    // Keep the daily pre-change snapshot small. Full exports also include
    // revision history. Both use the same checks on stored rows and settings.
    // Keep a full copy, with earlier versions, from before each of the last
    // three app updates. The daily JSON backups ignore these names.
    func copy(before version: String) throws { try Self.copy(in: home, before: version) }

    static func copy(in home: URL, before version: String, pack: (URL, URL) throws -> Void = { try Gzip.pack($0, to: $1) }) throws {
        let home = try resolvedHome(home, container: nil), files = FileManager.default // SQLite follows no links.
        let folder = home.appending(component: "backups")
        try files.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let name = "before-\(version).sqlite3"
        let partial = folder.appending(component: ".before-\(version).partial"), packed = partial.appendingPathExtension("gz")
        func clear() { for file in [partial, packed] { try? files.removeItem(at: file) } }
        clear()
        defer { clear() }
        try SQLite(home.appending(component: "journal.sqlite3").path).run("VACUUM INTO ?", [partial.path])
        guard try SQLite(partial.path).scalar("PRAGMA quick_check") == "ok" else { throw JournalError.database }
        try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: partial.path)
        // With no room for a compressed copy beside it, the plain one stays.
        let isPacked = (try? pack(partial, packed)) != nil
        let plain = folder.appending(component: name), gz = plain.appendingPathExtension("gz")
        let (copy, other) = isPacked ? (gz, plain) : (plain, gz)
        guard rename((isPacked ? packed : partial).path, copy.path) == 0 else { throw POSIXError(.init(rawValue: errno) ?? .EIO) }
        try? files.removeItem(at: other) // From before the same version. The new copy takes its place.
        // A copy and what was unpacked from it are one, and the earlier of the
        // two tells the age. Unpacking never costs an older version its place.
        var versions = [String: (age: Date, copies: [URL])]()
        for file in try files.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])
        where matches(file.lastPathComponent, #"before-[0-9.]+\.sqlite3(\.gz)?"#) {
            let made = try file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate ?? .distantPast
            let version = (file.pathExtension == "gz" ? file.deletingPathExtension() : file).lastPathComponent
            let known = versions[version]
            versions[version] = (min(made, known?.age ?? made), (known?.copies ?? []) + [file])
        }
        // The copy just made stays, whatever dates the others carry.
        for (version, (_, copies)) in versions.sorted(by: { $0.value.age > $1.value.age }).dropFirst(3) where version != name {
            for old in copies { try? files.removeItem(at: old) }
        }
    }

    private func snapshot(again: Bool) throws -> String? {
        // A connection that has met a damaged page refuses every change.
        // Nothing has changed yet, so read the journal through another.
        let db = try SQLite(path)
        return try backups.publish(db, in: home.appending(component: "backups"), day: clock.localDate(), protected: protectedBackups, again: again) {
            try encode(backupSettings(db))
        }
    }

    func currentEntry(_ db: SQLite, _ day: String) throws -> Record? {
        guard let entry = try Backups.checked("journal page for \(day)", {
            try db.scalar("SELECT CASE WHEN json_valid(body) THEN body ELSE '' END FROM entries WHERE day=?", [day])
                .map { try Self.storedEntry(decode($0)) }
        }) else { return nil }
        // Closing a day and changing its goal write by the stored date.
        guard entry["date"] as? String == day else { throw JournalError.invalid }
        return entry
    }

    private func stale(_ record: Record, _ current: Record?) -> Bool {
        (record["revision"] as? Int) != (current?["revision"] as? Int ?? 0)
    }

    private func replay(_ db: SQLite, _ key: String, _ raw: Record, _ current: Record?, _ activity: Record? = nil) throws -> Bool {
        guard let token = try? Self.identifier(raw["saveId"]), let revision = raw["revision"] as? Int,
              current?["revision"] as? Int == revision + 1 else { return false }
        if let page = raw["activity"] as? Record, let before = page["revision"] as? Int,
           activity?["revision"] as? Int != before + 1 { return false }
        return try db.scalar("SELECT value FROM settings WHERE name=?", ["save:" + key]) == token
    }

    private func rememberSave(_ db: SQLite, _ key: String, _ raw: Record) throws {
        if let token = try? Self.identifier(raw["saveId"]) {
            try db.run("INSERT OR REPLACE INTO settings VALUES (?,?)", ["save:" + key, token])
        }
    }

    // Choosing an icon or a scene break is not writing. The manuscript keeps
    // its date and its place in the Library.
    private static func onlyLook(_ before: Record, _ after: Record) -> Bool {
        func look(_ project: Record) -> [String?] { ["icon", "sceneBreak"].map { project[$0] as? String } }
        return look(before) != look(after) && sameWriting(before, after)
    }

    static func sameWriting(_ before: Record, _ after: Record) -> Bool {
        func writing(_ project: Record) -> NSDictionary {
            var fields = project.filter { ["title", "kind", "archived", "target", "cast"].contains($0.key) }
            fields["chapters"] = (project["chapters"] as? [Record] ?? []).map { chapter in
                chapter.filter { ["id", "title", "text"].contains($0.key) }
            }
            return fields as NSDictionary
        }
        return writing(before) == writing(after)
    }

    func savedVersion(_ record: inout Record, updated: Any? = nil) throws -> String {
        guard let revision = record["revision"] as? Int else { throw JournalError.invalid }
        record["revision"] = try Self.integer(revision + 1, Self.maxRevision)
        record["updatedAt"] = updated ?? Self.now
        return try encode(record)
    }

    // Whether a save takes out one long passage, or more than half of the text.
    private static func largeCut(_ before: String, _ after: String, limit: Int) -> Bool {
        if (before as NSString).isEqual(to: after) { return false }
        let old = Array(before.unicodeScalars), new = Array(after.unicodeScalars)
        let shared = min(old.count, new.count)
        var start = 0, end = 0
        while start < shared, old[start] == new[start] { start += 1 }
        while end < shared - start, old[old.count - end - 1] == new[new.count - end - 1] { end += 1 }
        return old.count - start - end > min(limit, old.count / 2)
    }

    private static func versions(project: Bool) -> (table: String, key: String) {
        project ? ("project_revisions", "id") : ("revisions", "day")
    }

    // Also what the page puts another version in place of, and says so.
    func archive(_ db: SQLite, _ current: Record, key: String, projectBody: String? = nil, keep: Bool) throws {
        guard let revision = current["revision"] as? Int else { throw JournalError.invalid }
        let (table, column) = Self.versions(project: projectBody != nil)
        try db.run("INSERT INTO \(table) (\(column),revision,body) VALUES (?,?,?)",
                   [key, String(revision), projectBody ?? encode(current)])
        // Mark the version from before a large change, so that it outlives the
        // saves right after it. Earlier releases ignore these settings.
        let mark = "kept:\(table):\(key):"
        if keep {
            try db.run("INSERT OR REPLACE INTO settings VALUES (?,strftime('%s','now'))", [mark + String(revision)])
            try db.run("""
                DELETE FROM settings WHERE name GLOB ? AND name NOT IN (
                    SELECT name FROM settings WHERE name GLOB ? ORDER BY CAST(substr(name,length(?)+1) AS INTEGER) DESC LIMIT 50
                )
                """, [mark + "*", mark + "*", mark])
        }
    }

    // Thin out the older versions once the save is on disk. SQLite can't
    // remove a version that it can't read, and a connection that has met a
    // damaged page refuses every change. Neither may cost the writer a save.
    func prune(_ key: String, project: Bool = false, damaged: [String] = []) {
        let (table, column) = Self.versions(project: project), mark = "kept:\(table):\(key):"
        // Use the time index so a save never parses every previous manuscript.
        // Keep the opening copy even when work resumes after a long gap.
        // Group days locally but use elapsed time for ten-minute intervals
        // so both occurrences of an hour survive when clocks go back.
        // Count the days written, not the calendar. Then a save under a wrong
        // date takes one place among the 30 and leaves the others alone.
        let thin = """
            WITH versions AS (
                SELECT revision, json_extract(body,'$.updatedAt') / 1000 AS stamp
                FROM \(table) INDEXED BY \(table)_time WHERE \(column)=?
                    AND rowid NOT IN (SELECT value FROM json_each(?))
            ), recent AS (SELECT revision FROM versions ORDER BY revision DESC LIMIT 5),
            dated AS (SELECT revision, date(stamp,'unixepoch','localtime') AS saved, stamp/600 AS slot FROM versions),
            daily AS (SELECT max(revision) AS revision FROM dated WHERE saved<>date('now','localtime')
                      GROUP BY saved ORDER BY saved DESC LIMIT 30)
            DELETE FROM \(table) WHERE \(column)=? AND revision IN (
                SELECT revision FROM versions
                EXCEPT SELECT revision FROM recent
                EXCEPT SELECT min(revision) FROM dated WHERE saved=date('now','localtime') GROUP BY slot
                EXCEPT SELECT revision FROM daily
                EXCEPT SELECT max(revision) FROM dated WHERE saved<date('now','localtime')
                EXCEPT SELECT CAST(substr(name,length(?)+1) AS INTEGER) FROM settings WHERE name GLOB ?
            )
            """
        let skipped = "[" + damaged.joined(separator: ",") + "]"
        if (try? write(durable: false) { db, _ in
            try db.run(thin, [key, skipped, key, mark, mark + "*"])
            return (200, [:])
        }) != nil { return }
        // Leave the damaged versions where they are and thin out the others.
        guard damaged.isEmpty, let db = try? SQLite(path) else { return }
        let rows = Self.unreadable(db, table, "WHERE \(column)=?", [key])
        if !rows.isEmpty { prune(key, project: project, damaged: rows) }
    }

    static func unreadable(_ db: SQLite, _ table: String, _ condition: String, _ values: [String] = []) -> [String] {
        var rows = [String]()
        try? db.run("SELECT rowid FROM \(table) \(condition)", values) { rows.append($0) }
        return rows.filter { (try? db.scalar("SELECT json_valid(body) FROM \(table) WHERE rowid=?", [$0])) != "1" }
    }

    private static func keepsPrevious(_ raw: Record) -> Bool { raw["keepPrevious"] as? Bool == true }

    func writeEntry(_ db: SQLite, _ entry: inout Record, _ current: Record?, keep: Bool = false) throws {
        let day = try entry.field("date")
        if let current {
            // Swift == considers canonically equivalent spellings identical.
            // Preserve even a change between composed and decomposed text.
            func changed(_ key: String) -> Bool {
                guard let old = current[key] as? String, let new = entry[key] as? String
                else { return (current[key] == nil) != (entry[key] == nil) }
                return !old.utf8.elementsEqual(new.utf8)
            }
            if changed("text") || changed("title") || current["origins"] as? NSArray != entry["origins"] as? NSArray ||
               current["ids"] as? NSDictionary != entry["ids"] as? NSDictionary {
                try archive(db, current, key: day, keep: keep || Self.largeCut(current.field("text"), entry.field("text"), limit: 19))
            }
        }
        try db.run("INSERT OR REPLACE INTO entries (day,body) VALUES (?,?)", [day, savedVersion(&entry)])
    }

    func save(_ day: String, _ raw: Any) throws -> (Int, Record) {
        guard let raw = raw as? Record else { throw JournalError.invalid }
        let (entry, repaired) = try Self.saveEntry(raw, on: day)
        let reply = try write { db, snapshot in
            let current = try currentEntry(db, day)
            if stale(entry, current) {
                if var current, try replay(db, day, raw, current) {
                    current["settled"] = true
                    return (200, current)
                }
                return (409, ["entry": current ?? NSNull()])
            }
            if let goal = try changedGoal(db, raw, entry, current) { return (412, ["goal": goal]) }
            try snapshot()
            let result = try settleSave(db, entry, current, repaired: repaired)
            var page = result.page ?? entry
            try writeEntry(db, &page, current, keep: Self.keepsPrevious(raw))
            try rememberSave(db, day, raw)
            try keepPairs(db, ["day." + day: raw["pairs"]])
            if result.changed { page["settled"] = true }
            return (200, page)
        }
        if reply.0 == 200 { prune(day) }
        return reply
    }

    private static let draftAdjustments = ["editGrowth", "joinedCuts", "joinedRewrites", "nonWriting", "remainingImport",
                                           "movedEntered", "movedGrowth"]

    func draftLedger(_ chapter: Record, _ day: String) -> [String: Int] {
        guard let credit = chapter["credit"] as? Record, credit["date"] as? String == day else { return [:] }
        guard !(chapter["origins"] is [Any]), let entered = credit["entered"] as? Int, let growth = credit["growth"] as? Int else {
            guard let words = draftWords(chapter, day) else { return [:] }
            var ledger = ["chapterWords": words]
            ledger["activity"] = credit["activity"] as? Int
            return ledger
        }
        var ledger = ["entered": entered, "growth": growth]
        for key in Self.draftAdjustments {
            ledger[key] = credit[key] as? Int
        }
        // Translate old split and join snapshots to offsets from the one ledger.
        if let originalEntered = credit["chapterEntered"] as? Int, let originalGrowth = credit["chapterGrowth"] as? Int,
           credit["movedEntered"] == nil, credit["movedGrowth"] == nil {
            let movedEntered = entered - (ledger["nonWriting"] ?? 0) - originalEntered
            let movedGrowth = growth - originalGrowth
            if max(abs(movedEntered), abs(movedGrowth)) > Self.maxWords {
                ledger["chapterWords"] = draftWords(chapter, day)
            } else {
                if movedEntered != 0 { ledger["movedEntered"] = movedEntered }
                if movedGrowth != 0 { ledger["movedGrowth"] = movedGrowth }
            }
        }
        return ledger
    }

    func writeDraft(_ db: SQLite, _ draft: Record) throws {
        try db.run("INSERT OR REPLACE INTO day_drafts (day,projectId,chapterId,body) VALUES (?,?,?,?)",
                   [draft.field("date"), draft.field("projectId"), draft.field("chapterId"), encode(draft)])
    }

    // A restored version can undo a split or join without carrying the
    // forward operation's metadata. Compare each surviving chapter and
    // its adjacent fragments independently of unrelated edits.
    private func movedBoundaries(_ before: [Record], _ after: [Record], _ edited: Set<String>) throws -> Set<String> {
        let shared = try Set(before.map { try $0.field("id") }).intersection(after.map { try $0.field("id") })
        func groups(_ chapters: [Record]) throws -> [String: [Record]] {
            var result = [String: [Record]](), head: String?
            for chapter in chapters {
                let key = try chapter.field("id")
                if shared.contains(key) { head = key }
                if let head { result[head, default: []].append(chapter) }
            }
            return result
        }
        func prose(_ group: [Record]) throws -> String {
            // Splitting consumes the ornament line. Match isSceneBreak in src/markdown.ts.
            let scene = #"(?m)^[ \t]*(?:\*(?:[ \t]*\*){2,}|-(?:[ \t]*-){2,}|_(?:[ \t]*_){2,}|(?:#+|#(?:[ \t]+#)+)(?![ \t])|[⁂❧•·🌙🐑☾✦*~]+|[⁂❧•·🌙🐑☾✦~]+(?:[ \t]+[⁂❧•·🌙🐑☾✦~]+)+)[ \t]*\r?$"#
            let text = try group.map { try $0.field("text") }.joined(separator: "\n")
            return text.replacingOccurrences(of: scene, with: "", options: .regularExpression)
                .split(whereSeparator: \.isWhitespace).joined(separator: " ")
        }
        let previous = try groups(before)
        var structural = Set<String>()
        for (key, group) in try groups(after) {
            guard let old = previous[key], old.count != group.count, try prose(old).utf8.elementsEqual(prose(group).utf8) else { continue }
            structural.formUnion(try group.map { try $0.field("id") })
            if try old.contains(where: { try edited.contains($0.field("id")) }) { structural.remove(key) }
        }
        return structural
    }

    private func writeDrafts(_ db: SQLite, _ day: String, _ project: Record, _ current: Record?,
                             _ selected: Set<String>, _ size: Int?, replace: Bool, joined: String?) throws {
        let id = try project.field("id")
        let chapters = project["chapters"] as? [Record] ?? []
        var prior = [String: Record](), structural = Set<String>()
        let before = current?["chapters"] as? [Record] ?? []
        for chapter in before {
            prior[try chapter.field("id")] = chapter
        }

        if replace, current != nil {
            let removed = Set(prior.keys).subtracting(try chapters.map { try $0.field("id") })
            // Keep a real edit's date even if a later title change replaces the copy.
            let rows = try records(db, """
                SELECT json_object('id',chapterId,'kind',json_extract(body,'$.kind')) FROM day_drafts
                WHERE day=? AND projectId=? AND json_valid(body)
                """, [day, id])
            let dated = Set(try rows.map { try $0.field("id") })
            let edited = Set(try rows.filter { $0["kind"] is NSNull }.map { try $0.field("id") })
            if let joined {
                guard removed == [joined], selected.isSubset(of: prior.keys) else { throw JournalError.invalid }
                let pair = selected.union(removed)
                // Even an untouched chapter can bring a shared definition
                // into the survivor. Keep its new text for later references.
                if pair.isDisjoint(with: dated),
                   !pair.contains(where: { (prior[$0]?["text"] as? String)?.contains("]:") == true }) { return }
                if pair.isDisjoint(with: edited) { structural = selected }
            } else {
                for chapter in chapters {
                    let key = try chapter.field("id")
                    if let before = prior[key], try before.field("text").utf8.elementsEqual(chapter.field("text").utf8) {
                        structural.insert(key)
                    }
                    if prior[key] == nil, let split = chapter["split"] as? Record, split["date"] as? String == day {
                        structural.insert(key)
                        structural.insert(try split.field("from"))
                    }
                }
                structural.formUnion(try movedBoundaries(before, chapters, edited))
                structural.subtract(edited)
            }
            for key in removed {
                try db.run("DELETE FROM day_drafts WHERE day=? AND projectId=? AND chapterId=? AND json_valid(body)", [day, id, key])
            }
        }

        let words = draftWords(project, day)
        let modern = project["frozen"] != nil
        var removals = size == nil || modern ? [] : project["removedChapters"] as? [Record] ?? []
        if modern, size != nil, selected.isEmpty {
            // Modern books have no running deletion balances. A standalone
            // deletion retires the live credit but keeps any readable draft.
            let remaining = Set(try chapters.map { try $0.field("id") })
            removals = try before.filter { try !remaining.contains($0.field("id")) }
        }
        // Today's real draft or a zero balance supersedes a restored total.
        if let words, !selected.isEmpty || !removals.isEmpty || words == 0 {
            try db.run("DELETE FROM day_drafts WHERE day=? AND projectId=? AND chapterId='' AND json_valid(body)", [day, id])
        }
        if selected.isEmpty, size == nil {
            // Older clients sent no removal ledger. Preserve the dated prose
            // and correct only the balances they actually saved.
            let removed = Set(prior.keys).subtracting(try chapters.map { try $0.field("id") })
            if !removed.isEmpty, let words {
                for key in removed {
                    try db.run("""
                        UPDATE day_drafts SET body=json_set(body,'$.chapterWords',0)
                        WHERE day=? AND projectId=? AND chapterId=? AND json_valid(body)
                        """, [day, id, key])
                }
                try db.run("""
                    UPDATE day_drafts SET body=json_set(body,'$.projectWords',CAST(? AS INTEGER))
                    WHERE rowid=(SELECT rowid FROM day_drafts WHERE day=? AND projectId=? AND json_valid(body)
                                 ORDER BY json_extract(body,'$.updatedAt') DESC,rowid DESC LIMIT 1)
                    """, [String(words), day, id])
            }
            return
        }

        // A deletion keeps the last readable copy, if one exists. Otherwise
        // record the balance alone. A restored split transfers both balances.
        for removed in removals {
            let key = try removed.field("id")
            let ledger = modern ? ["chapterWords": 0] : draftLedger(removed, day)
            guard let old = prior[key], modern || ledger["entered"] != nil else { continue }
            let row = try db.scalar("""
                SELECT CASE WHEN json_valid(body) THEN body ELSE '' END FROM day_drafts
                WHERE day=? AND projectId=? AND chapterId=?
                """, [day, id, key])
            if row == "" { continue }
            var draft: Record = try row.map(decode) ?? [
                "date": day, "projectId": id, "chapterId": key, "kind": "removal",
                "projectTitle": project.field("title"), "title": old.field("title"), "text": "",
            ]
            if row == nil, modern { draft["origins"] = [] }
            for name in ["chapterOrder", "chapterWords", "activity", "entered", "growth"] + Self.draftAdjustments {
                draft[name] = nil
            }
            for (name, value) in ledger { draft[name] = value }
            draft["updatedAt"] = project["updatedAt"]
            draft["projectSize"] = size
            if let words { draft["projectWords"] = words }
            try writeDraft(db, draft)
        }
        for chapter in chapters {
            let key = try chapter.field("id")
            let ledger = draftLedger(chapter, day)
            // A reference definition can change another chapter's visible word count.
            if !selected.contains(key) {
                guard !ledger.isEmpty, let old = prior[key] else { continue }
                let previous = draftLedger(old, day)
                if previous == ledger || previous.isEmpty && ledger == ["chapterWords": 0] { continue }
            }
            var draft = try datedChapter(project, chapter, day, ledger: ledger)
            draft["projectSize"] = size
            if structural.contains(key) { draft["kind"] = "structure" }
            if size != nil, ledger.isEmpty, draft["origins"] == nil {
                draft["entered"] = 0
                draft["growth"] = 0
            }
            try writeDraft(db, draft)
        }
    }

    private func draftWords(_ source: Record, _ day: String) -> Int? {
        guard let credit = source["credit"] as? Record, credit["date"] as? String == day,
              let words = credit["words"] as? Int else { return nil }
        if source["frozen"] != nil || source["origins"] is [Any] { return words }
        if source["chapters"] == nil, let entered = credit["chapterEntered"] as? Int,
           let growth = credit["chapterGrowth"] as? Int { return max(0, min(entered, growth)) }
        let entered = (credit["entered"] as? Int ?? words) - (credit["nonWriting"] as? Int ?? 0)
        return max(0, min(words, entered))
    }

    func datedChapter(_ project: Record, _ chapter: Record, _ day: String, ledger: [String: Int]? = nil) throws -> Record {
        var draft: Record = ledger ?? draftLedger(chapter, day)
        draft["date"] = day
        draft["projectId"] = try project.field("id")
        draft["chapterId"] = try chapter.field("id")
        draft["projectTitle"] = try project.field("title")
        draft["title"] = try chapter.field("title")
        draft["text"] = try chapter.field("text")
        draft["typed"] = chapter["typed"]
        draft["ids"] = chapter["ids"]
        draft["joinedIds"] = chapter["joinedIds"]
        if chapter["origins"] is [Any] {
            draft["origins"] = chapter["origins"]
            if draft["chapterWords"] == nil { draft["chapterWords"] = 0 }
        }
        draft["updatedAt"] = project["updatedAt"]
        draft["projectWords"] = draftWords(project, day)
        return draft
    }

    private func backfill(_ db: SQLite, _ current: Record, _ project: Record, _ today: String?) throws -> Bool {
        // Old drafts saved only the prose. Capture the last available
        // counters when their dates roll over, without replacing dated text.
        func day(_ item: Record) -> String? { (item["credit"] as? Record)?["date"] as? String }
        guard let before = current["chapters"] as? [Record], let after = project["chapters"] as? [Record]
        else { throw JournalError.invalid }
        let id = try current.field("id")
        let bookDay = day(current)
        let rolling = bookDay != nil && bookDay != today && bookDay != day(project)
        var dates = [String: String]()
        for chapter in after { dates[try chapter.field("id")] = day(chapter) }
        var changed = false
        for chapter in before {
            guard let date = day(chapter), date != today else { continue }
            let key = try chapter.field("id")
            if date == dates[key] && !(rolling && date == bookDay) { continue }
            let keys = [date, id, key]
            let kind = try db.scalar("""
                SELECT CASE WHEN json_valid(body) THEN coalesce(json_type(body,'$.entered'),json_type(body,'$.chapterWords'),'missing')
                       ELSE 'damaged' END FROM day_drafts
                WHERE day=? AND projectId=? AND chapterId=?
                """, keys)
            if kind == "damaged" { continue }
            if kind == nil {
                // Updating the manuscript total can stamp untouched chapters
                // too. Don't invent an edit or supersede a deletion's size.
                if chapter["origins"] is [Any], let credit = chapter["credit"] as? Record,
                   credit["words"] as? Int == 0, (credit["activity"] as? Int ?? 0) == 0 { continue }
                try writeDraft(db, datedChapter(current, chapter, date))
                changed = true
            } else if kind == "missing" {
                try db.run("""
                    UPDATE day_drafts SET body=json_patch(body,?)
                    WHERE day=? AND projectId=? AND chapterId=?
                    """, [encode(draftLedger(chapter, date))] + keys)
                changed = true
            }
            // A legacy import may already have a final chapterWords count
            // without the zero input that distinguishes it from typed prose.
            if (chapter["written"] as? Int ?? 0) == 0, (chapter["typed"] as? [Any] ?? []).isEmpty,
               let credit = chapter["credit"] as? Record, credit["entered"] as? Int == 0,
               (credit["growth"] as? Int ?? 0) > 0 {
                try db.run("""
                    UPDATE day_drafts SET body=json_set(body,'$.typed',json_array())
                    WHERE day=? AND projectId=? AND chapterId=? AND json_type(body,'$.typed') IS NULL
                    """, keys)
                if try db.scalar("SELECT changes()") != "0" { changed = true }
            }
        }
        if rolling, let bookDay, let words = draftWords(current, bookDay) {
            try db.run("""
                UPDATE day_drafts SET body=json_set(body,'$.projectWords',CAST(? AS INTEGER))
                WHERE day=? AND projectId=? AND json_valid(body) AND json_type(body,'$.projectWords') IS NULL
                """, [String(words), bookDay, id])
            if try db.scalar("SELECT changes()") != "0" { changed = true }
            // Early books may have only a total. An empty chapter key keeps
            // that credit without dating a chapter the writer never touched.
            if words > 0,
               try db.scalar("SELECT 1 FROM day_drafts WHERE day=? AND projectId=? LIMIT 1", [bookDay, id]) == nil {
                try writeDraft(db, datedChapter(current, ["id": "", "title": "", "text": ""], bookDay))
                changed = true
            }
        }
        return changed
    }

    func saveProject(_ id: String, _ raw: Any) throws -> (Int, Record) {
        guard let raw = raw as? Record else { throw JournalError.invalid }
        var project = try Self.project(raw, id: id)
        let (activity, repaired) = try raw["activity"].map { try Self.saveEntry($0) } ?? (nil, false)
        let size = try? Self.integer(raw["projectSize"], Self.maxWords)
        if raw["projectSize"] != nil && size == nil { project["settled"] = true }
        var selected = Set<String>()
        if let values = raw["editedChapters"] ?? raw["editedChapter"].map({ [$0] }) {
            guard raw["editedChapter"] == nil || raw["editedChapters"] == nil, activity != nil,
                  let chapters = project["chapters"] as? [Record],
                  let ids = values as? [String], !ids.isEmpty, ids.count <= chapters.count
            else { throw JournalError.invalid }
            selected = Set(try ids.map(Self.identifier))
            guard selected.count == ids.count, try selected.isSubset(of: chapters.map { try $0.field("id") })
            else { throw JournalError.invalid }
        }
        let replace = raw["editedChapters"] != nil
        let joined = try raw["joinedChapter"].map(Self.identifier)
        if let joined {
            guard replace, selected.count == 1, !selected.contains(joined) else { throw JournalError.invalid }
        }
        let reply = try write { db, snapshot in
            let row = try db.scalar("SELECT body FROM projects WHERE id=?", [id])
            let current = try row.map { try Self.project(decode($0), id: id, stored: true) }
            if joined != nil, current == nil { throw JournalError.invalid }
            let previous = try activity.flatMap { try currentEntry(db, $0.field("date")) }
            if stale(project, current) || activity.map({ stale($0, previous) }) == true {
                if var current, try replay(db, id, raw, current, previous) {
                    current["activity"] = previous
                    current["settled"] = true
                    return (200, current)
                }
                var conflict: Record = ["project": current ?? NSNull()]
                if activity != nil { conflict["entry"] = previous ?? NSNull() }
                return (409, conflict)
            }
            if let goal = try changedGoal(db, raw, activity, previous) { return (412, ["goal": goal]) }
            try snapshot()
            let result = try settleSave(db, activity, previous, project, current, repaired: repaired)
            if let book = result.project { project = book }
            let backfilled = try current.map { try backfill(db, $0, project, activity?["date"] as? String) } ?? false
            if let current {
                var texts = [String: String]()
                for chapter in project["chapters"] as? [Record] ?? [] { texts[try chapter.field("id")] = try chapter.field("text") }
                let keep = try replace || Self.keepsPrevious(raw) || (current["chapters"] as? [Record] ?? []).contains {
                    try Self.largeCut($0.field("text"), texts[$0.field("id")] ?? "", limit: 999)
                }
                try archive(db, current, key: id, projectBody: row, keep: keep)
            }
            let updated = current.flatMap { activity == nil && Self.onlyLook($0, project) ? $0["updatedAt"] : nil }
            try db.run("INSERT OR REPLACE INTO projects (id,body) VALUES (?,?)", [id, savedVersion(&project, updated: updated)])
            if var activity = result.page {
                try writeEntry(db, &activity, previous, keep: Self.keepsPrevious(raw))
                if previous?["survivors"] == nil {
                    try writeDrafts(db, activity.field("date"), project, current, selected, size, replace: replace, joined: joined)
                }
                project["activity"] = activity // Response only. Keep journal text out of manuscripts.
            }
            // Store one order per book and day, even when only the order changed.
            let order = try (project["chapters"] as? [Record] ?? []).map { try $0.field("id") }
            let prior = try (current?["chapters"] as? [Record])?.map { try $0.field("id") }
            if previous?["survivors"] == nil, activity != nil || prior != nil && order != prior {
                let day = try activity?["date"] as? String ?? writingDay(db)
                try db.run("""
                    UPDATE day_drafts SET body=json_patch(body,?)
                    WHERE rowid=(SELECT rowid FROM day_drafts WHERE day=? AND projectId=? AND chapterId<>''
                                 ORDER BY rowid LIMIT 1) AND json_valid(body)
                    """, [encode(["chapterOrder": order]), day, id])
            }
            try rememberSave(db, id, raw)
            try keepPairs(db, Dictionary((raw["chapters"] as? [Record] ?? []).compactMap { chapter in
                (chapter["id"] as? String).map { ("chapter." + $0, chapter["pairs"]) }
            }) { _, last in last })
            if result.changed { project["settled"] = true }
            if backfilled { project["backfilled"] = true }
            return (200, project)
        }
        if reply.0 == 200 {
            prune(id, project: true)
            if let day = activity?["date"] as? String { prune(day) }
        }
        return reply
    }

    // Remove the connection from the shared map before using it. Only one
    // request owns it at a time. Its TEMP tables are private to this import.
    private func importConnection(_ id: String?, _ index: Int, _ total: Int, _ version: Int) throws -> SQLite {
        if let id, let prior = imports.withLockUnchecked({ $0.removeValue(forKey: id) }),
           index == prior.next, total == prior.total, version == prior.version {
            return prior.db
        }
        guard index == 0 else { throw JournalError.invalid }
        let db = try SQLite(path)
        var tables = ["entries", "projects", "day_drafts"]
        if version == 2 {
            tables += ["revisions", "project_revisions"]
            try db.run("CREATE TEMP TABLE incoming_goal (value INTEGER)")
        }
        for table in tables {
            try db.run("CREATE TEMP TABLE incoming_\(table) AS SELECT * FROM \(table) LIMIT 0")
        }
        try db.run("CREATE TEMP TABLE incoming_badges (name TEXT PRIMARY KEY, value TEXT)")
        try db.run("CREATE INDEX temp.incoming_days ON incoming_entries(day)")
        return db
    }

    private func keepImport(_ db: SQLite, _ id: String, _ index: Int, _ total: Int, _ version: Int) throws {
        let expiry = UUID()
        try imports.withLockUnchecked {
            guard $0[id] == nil else { throw JournalError.invalid }
            $0[id] = Import(db: db, next: index + 1, total: total, version: version, expiry: expiry)
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + 60) { [imports] in
            imports.withLockUnchecked {
                if $0[id]?.expiry == expiry { $0[id] = nil }
            }
        }
    }

    private func stageHistory(_ db: SQLite, _ data: Record) throws {
        if let raw = data["goal"] {
            let goal = try Self.integer(raw, 100_000, minimum: 1)
            guard try db.scalar("SELECT value FROM incoming_goal") == nil else { throw JournalError.invalid }
            try db.run("INSERT INTO incoming_goal VALUES (?)", [String(goal)])
        }
        for (name, table, key) in [("revisions", "revisions", "date"),
                                   ("projectRevisions", "project_revisions", "id")] {
            guard let items = (data[name] ?? []) as? [Any] else { throw JournalError.invalid }
            for item in items {
                let version = try Backups.revision(item, project: key == "id")
                guard let number = version["revision"] as? Int else { throw JournalError.invalid }
                try db.run("INSERT INTO incoming_\(table) VALUES (?,?,?)",
                           [version.field(key), String(number), encode(version)])
            }
        }
    }

    // Parents and their versions can arrive in different batches. Reject
    // ambiguous or unowned history before publishing any part of the restore.
    private func checkHistory(_ db: SQLite) throws {
        for (table, parent, key) in [("revisions", "entries", "day"), ("project_revisions", "projects", "id")] {
            guard try db.scalar("SELECT 1 FROM incoming_\(parent) GROUP BY \(key) HAVING count(*)>1 LIMIT 1") == nil,
                  try db.scalar("SELECT 1 FROM incoming_\(table) GROUP BY \(key),revision HAVING count(*)>1 LIMIT 1") == nil,
                  try db.scalar("""
                    SELECT 1 FROM incoming_\(table) h LEFT JOIN incoming_\(parent) p USING(\(key))
                    WHERE p.rowid IS NULL OR h.revision>=json_extract(p.body,'$.revision') LIMIT 1
                    """) == nil else { throw JournalError.invalid }
        }
    }

    func importEntries(_ raw: Any) throws -> Record {
        guard let data = raw as? Record, let entries = data["entries"] as? [Any],
              let projects = (data["projects"] ?? []) as? [Any],
              let drafts = (data["dayDrafts"] ?? []) as? [Any]
        else { throw JournalError.invalid }

        let version = try Self.integer(data["version"] ?? 1, 2, minimum: 1)
        guard version == 2 || (data["goal"] == nil && data["revisions"] == nil && data["projectRevisions"] == nil)
        else { throw JournalError.invalid }
        func restoredRevision(_ document: Record) throws -> Int {
            // Reserve the upper half of the revision range for future saves.
            try version == 2 ? max(1, Self.integer(document["revision"], Self.maxRevision / 2)) : 1
        }
        var id: String?, index = 0, total = 1
        if let value = data["batch"] {
            guard let batch = value as? Record else { throw JournalError.invalid }
            id = try Self.identifier(batch["id"])
            total = try Self.integer(batch["total"], (1 << 53) - 2, minimum: 1)
            index = try Self.integer(batch["index"], total - 1)
        }
        let db = try importConnection(id, index, total, version)
        try db.transaction(immediate: false) {
            if let earned = data["earned"] { try addBadges(db, earned, table: "incoming_badges") }
            if version == 2 { try stageHistory(db, data) }
            for item in entries {
                guard let raw = item as? Record else { throw JournalError.invalid }
                var entry = try Self.entry(raw)
                // An inferred goal must still match at publication. An
                // explicit goal from a backup always belongs to that day.
                entry["revision"] = try restoredRevision(entry)
                if version == 1 && raw["goal"] == nil {
                    entry["goal"] = nil
                } else if version == 1, let flag = raw["plainText"] as? NSNumber,
                          CFGetTypeID(flag) == CFBooleanGetTypeID(), flag.boolValue {
                    entry["expectedGoal"] = entry.removeValue(forKey: "goal")
                }
                try db.run("INSERT INTO incoming_entries (day,body) VALUES (?,?)", [entry.field("date"), encode(entry)])
            }
            for item in projects {
                var project = try Self.project(item)
                project["revision"] = try restoredRevision(project)
                try db.run("INSERT INTO incoming_projects (id,body) VALUES (?,?)", [project.field("id"), encode(project)])
            }
            for item in drafts {
                let draft = try Self.dayDraft(item)
                try db.run("INSERT INTO incoming_day_drafts (day,projectId,chapterId,body) VALUES (?,?,?,?)",
                           [draft.field("date"), draft.field("projectId"), draft.field("chapterId"), encode(draft)])
            }
        }
        if let id, index + 1 < total {
            try keepImport(db, id, index, total, version)
            return ["imported": 0, "skipped": 0, "projectsImported": 0, "projectsSkipped": 0,
                    "dayDraftsImported": 0, "dayDraftsSkipped": 0]
        }

        if version == 2 { try checkHistory(db) }
        var roots = keepsOriginals ? Roots.wanted : .unwanted
        func publish() throws -> Record {
            try publishImport(db, version: version, projects: data["projects"] != nil || id != nil,
                              drafts: data["dayDrafts"] != nil || id != nil, roots: &roots)
        }
        do { return try publish() }
        catch JournalError.database where roots == .lost || (roots == .tried && db.outOfSpace) {
            // The import may still fit without a second copy of every document.
            // Report any other error, such as a busy database: once imported,
            // a document never gets another chance to keep its original.
            roots = .unwanted
            Self.importLog.warning("Importing again without keeping the originals")
            return try publish()
        }
    }

    // Lost means that writing them ended the whole transaction.
    private enum Roots { case wanted, tried, lost, unwanted }

    private func publishImport(_ db: SQLite, version: Int, projects: Bool, drafts: Bool, roots: inout Roots) throws -> Record {
        // Recheck duplicates under the writer lock, including any changes
        // made while uploading. Snapshot once, before the first new row.
        return try write(db) { db, snapshot in
            func publish(_ table: String, _ keys: String) throws -> (Int, Int) {
                guard let count = try db.scalar("SELECT count(*) FROM incoming_\(table)").flatMap(Int.init)
                else { throw JournalError.database }
                guard count > 0 else { return (0, 0) }
                let unseen = """
                    SELECT 1 FROM incoming_\(table) LEFT JOIN \(table) USING (\(keys))
                    WHERE \(table).rowid IS NULL LIMIT 1
                    """
                guard try db.scalar(unseen) != nil else { return (0, count) }
                try snapshot()
                try db.run("""
                    INSERT INTO \(table) (\(keys),body) SELECT \(keys),body FROM incoming_\(table) ORDER BY rowid
                    ON CONFLICT (\(keys)) DO NOTHING
                    """)
                guard let added = try db.scalar("SELECT changes()").flatMap(Int.init)
                else { throw JournalError.database }
                return (added, count - added)
            }
            // Close local days first, so an incoming book can't add words to them.
            let arriving = try records(db, "SELECT body FROM incoming_projects WHERE id NOT IN (SELECT id FROM projects)")
            try closeDays(db, writingDay(db), projects: arriving, beforeChange: snapshot)
            if version == 2 {
                // Keep local history intact, including gaps where versions
                // have aged out. Recheck under the same lock as the insert.
                try db.run("DELETE FROM incoming_revisions WHERE day IN (SELECT day FROM entries)")
                try db.run("DELETE FROM incoming_project_revisions WHERE id IN (SELECT id FROM projects)")
                if let goal = try db.scalar("SELECT value FROM incoming_goal"), try configuredGoal(db) == nil {
                    try snapshot()
                    try db.run("INSERT INTO settings (name,value) VALUES ('goal',?)", [goal])
                }
            }
            let replacements = try version == 1 ? importDays(db) : []
            if !replacements.isEmpty {
                try snapshot()
                for (day, revision, goal) in replacements {
                    try db.run("""
                        UPDATE incoming_entries
                        SET body=json_remove(json_set(body,'$.revision',CAST(? AS INTEGER),'$.goal',CAST(? AS INTEGER)),'$.expectedGoal')
                        WHERE day=?
                        """, [String(Self.integer(revision + 1, Self.maxRevision)), String(goal), day])
                    try db.run("DELETE FROM entries WHERE day=?", [day])
                }
            }
            var accepted = [String](), days = Set<String>()
            try db.run("SELECT id FROM incoming_projects EXCEPT SELECT id FROM projects") { accepted.append($0) }
            try db.run("SELECT day FROM incoming_entries EXCEPT SELECT day FROM entries") { days.insert($0) }
            var report = Record()
            (report["imported"], report["skipped"]) = try publish("entries", "day")
            if projects {
                (report["projectsImported"], report["projectsSkipped"]) = try publish("projects", "id")
            }
            if version == 2 {
                _ = try publish("revisions", "day,revision")
                _ = try publish("project_revisions", "id,revision")
            }
            // Keep the documents as they arrived, before word credit is settled.
            if roots == .wanted, !accepted.isEmpty || !days.isEmpty {
                roots = .tried
                do { try recordRoots(db, days, accepted) }
                catch {
                    roots = .lost
                    throw error
                }
            }
            var ignored = 0
            if !accepted.isEmpty || !days.isEmpty || drafts {
                ignored = try reconcileImport(db, accepted, days)
            }
            if drafts {
                // An incoming branch cannot set the order of a retained day.
                try db.run("""
                    UPDATE incoming_day_drafts AS d SET body=json_remove(body,'$.chapterOrder')
                    WHERE json_type(body,'$.chapterOrder') IS NOT NULL AND EXISTS
                        (SELECT 1 FROM day_drafts WHERE day=d.day AND projectId=d.projectId)
                    """)
                let (inserted, skipped) = try publish("day_drafts", "day,projectId,chapterId")
                report["dayDraftsImported"] = inserted
                report["dayDraftsSkipped"] = skipped + ignored
            }
            if try db.scalar("SELECT 1 FROM incoming_badges LIMIT 1") != nil {
                try db.run("INSERT OR IGNORE INTO settings SELECT name,value FROM incoming_badges")
                guard let added = try db.scalar("SELECT changes()").flatMap(Int.init)
                else { throw JournalError.database }
                report["badgesImported"] = added
                if added > 0 { _ = try earned(db) } // The merged record must fit in a backup.
            }
            return (200, report)
        }.1
    }

    private static let importLog = Logger(subsystem: "com.simonilincev.wordhoard", category: "import")

    // Two devices that restored the same backup can later find the text they
    // both started from. The first import of a document wins.
    private func recordRoots(_ db: SQLite, _ days: Set<String>, _ projects: [String]) throws {
        try db.run("SAVEPOINT roots")
        do {
            try db.run("""
                CREATE TABLE IF NOT EXISTS sync_root (
                    name TEXT PRIMARY KEY, text TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL
                )
                """)
            let at = String(Int(clock.now().timeIntervalSince1970 * 1000))
            func insert(_ name: String, _ hash: String, _ body: String) throws {
                try db.run("INSERT OR IGNORE INTO sync_root (name,text,body,at) VALUES (?,?,?,?)", [name, hash, body, at])
            }
            func record(_ kind: String, _ key: String, _ body: String) throws {
                let document = try decode(body)
                let digest = try SHA256.hash(data: Data(document.field("text").utf8))
                let hash = digest.prefix(16).map { String(format: "%02x", $0) }.joined()
                try insert(kind + "." + document.field(key), hash, body)
            }
            for day in days.sorted() {
                try db.run("SELECT body FROM entries WHERE day=?", [day]) { try record("day", "date", $0) }
            }
            for id in projects {
                try db.run("""
                    SELECT c.value FROM projects p, json_each(p.body,'$.chapters') c WHERE p.id=? ORDER BY c.key
                    """, [id]) { try record("chapter", "id", $0) }
                // The rest of the book, with its chapters' IDs in order.
                try db.run("""
                    SELECT json_set(body,'$.chapters',json((SELECT json_group_array(id) FROM
                        (SELECT json_extract(value,'$.id') AS id FROM json_each(p.body,'$.chapters') ORDER BY key))))
                    FROM projects p WHERE id=?
                    """, [id]) { try insert("book." + id, "", $0) }
            }
        } catch {
            // This throws if SQLite has already ended the transaction. Going on
            // would publish part of the import.
            try db.run("ROLLBACK TO roots")
            Self.importLog.warning("Couldn’t keep the imported originals: \(error.localizedDescription, privacy: .public)")
        }
        try db.run("RELEASE roots")
    }

    typealias WordOffsets = [String: [Int]]
    typealias Claims = [String: [Range<Int>]]

    private struct HistoricalRun: Equatable {
        let date: String
        let key: String
        let range: Range<Int>
    }

    struct Ownership {
        var claimed = Claims()
        var books = [String: Record]()
        var history = [String: WordOffsets]()
        let active: String?
    }

    private func claimRanges(_ doc: Record, _ claimed: inout Claims) throws {
        let runs = doc["origins"] as? [[Any]] ?? []
        for (index, pair) in doc["ids"] as? [String: [Any]] ?? [:] {
            guard let i = Int(index), runs.indices.contains(i), let key = pair[0] as? String,
                  let offset = pair[1] as? Int, let a = runs[i][0] as? Int, let b = runs[i][1] as? Int
            else { throw JournalError.invalid }
            claimed[key, default: []].append(offset..<(offset + b - a))
        }
    }

    // Both PUT and import resolve overlaps in UTF-16 source coordinates.
    func claimDocument(_ doc: inout Record, _ claimed: inout Claims) throws -> Bool {
        var own = Claims()
        try claimRanges(doc, &own)
        let overlap = own.contains { key, spans in
            if claimed[key] != nil { return true }
            let sorted = spans.sorted { $0.lowerBound < $1.lowerBound }
            return zip(sorted, sorted.dropFirst()).contains { $0.upperBound > $1.lowerBound }
        }
        if !overlap {
            claimed.merge(own) { _, right in right }
            return false
        }
        let prior = doc["ids"] as? [String: [Any]] ?? [:]
        var runs = [[Any]](), ids = Record(), sources = Record(), changed = false
        for (i, run) in (doc["origins"] as? [[Any]] ?? []).enumerated() {
            guard let a = run[0] as? Int, let b = run[1] as? Int else { throw JournalError.invalid }
            let pair = prior[String(i)], key = pair?[0] as? String ?? "", start = pair?[1] as? Int ?? 0
            var cuts = [a]
            for range in (claimed[key] ?? []).sorted(by: { $0.lowerBound < $1.lowerBound }) {
                let left = max(cuts.last ?? a, a + range.lowerBound - start)
                let right = min(b, a + range.upperBound - start)
                if left < right { cuts.append(contentsOf: [left, right]) }
            }
            cuts.append(b)
            for (j, (from, to)) in zip(cuts, cuts.dropFirst()).enumerated() where from < to {
                if !j.isMultiple(of: 2) || start + from - a > 1_000_000_000 {
                    changed = true
                    runs.append([from, to, "pasted"])
                    continue
                }
                let index = String(runs.count)
                if pair != nil {
                    let offset = start + from - a
                    ids[index] = [key, offset] as [Any]
                    claimed[key, default: []].append(offset..<(offset + to - from))
                }
                sources[index] = (doc["sources"] as? Record)?[String(i)]
                runs.append([from, to] + Array(run.dropFirst(2)))
            }
        }
        if changed {
            doc["origins"] = runs
            doc["ids"] = ids
            if doc["sources"] != nil { doc["sources"] = sources }
        }
        return changed
    }

    // A negative end continues the same word around Markdown delimiters.
    // Check every visible span against the surviving claims before counting.
    private func projection(_ doc: inout Record, _ day: String?, _ bank: [String: Set<Int>],
                            _ historical: String? = nil, _ allowance: Int = 0)
        throws -> (written: Int, live: WordOffsets, activity: [String: Int]) {
        let tokens = try Self.tokenSpans(doc["tokens"] ?? "", limit: (doc["text"] as? String)?.utf16.count ?? 0)
        let runs = doc["origins"] as? [[Any]] ?? []
        let ids = doc["ids"] as? [String: [Any]] ?? [:]
        let sources = doc["sources"] as? [String: String] ?? [:]
        var keep = [Int](), live = WordOffsets(), activity = [String: Int]()
        var written = 0, i = 0, begin = 0, first = 0, remaining = allowance
        var valid = true, birth: String?
        for j in stride(from: 0, to: tokens.count, by: 2) {
            let at = tokens[j], end = tokens[j + 1]
            while runs.indices.contains(i), let right = runs[i][1] as? Int, right <= at { i += 1 }
            guard runs.indices.contains(i) else { throw JournalError.invalid }
            if begin == j {
                first = i
                birth = runs[i].count == 4 ? runs[i][3] as? String : nil
                valid = birth != nil
            }
            while valid {
                guard runs.indices.contains(i), let right = runs[i][1] as? Int else { throw JournalError.invalid }
                let run = runs[i]
                valid = run.count == 4 && run[3] as? String == birth && run[2] as? String != "legacy" && ids[String(i)] != nil
                if right >= abs(end) { break }
                i += 1
            }
            if end < 0 { continue }
            if valid {
                guard let pair = ids[String(first)], let key = pair[0] as? String,
                      let start = pair[1] as? Int, let left = runs[first][0] as? Int else { throw JournalError.invalid }
                keep.append(contentsOf: tokens[begin...j + 1])
                let offset = start + tokens[begin] - left
                if offset <= 1_000_000_000 && (birth == day || bank[key]?.contains(offset) == true) {
                    written += 1
                    if birth == day || birth == historical && remaining > 0 {
                        remaining -= 1
                        live[key, default: []].append(offset)
                        if let source = sources[String(first)] ?? doc["id"] as? String { activity[source, default: 0] += 1 }
                    }
                }
            }
            begin = j + 2
        }
        if keep.count != tokens.count { doc["tokens"] = Self.encodeTokens(keep) }
        return (written, live.mapValues { $0.sorted() }, activity)
    }

    func closingWords(_ entry: Record, _ projects: some Sequence<Record>) -> WordOffsets {
        var words = entry["live"] as? WordOffsets ?? [:]
        let day = entry["date"] as? String
        for project in projects where (project["credit"] as? Record)?["date"] as? String == day {
            for chapter in project["chapters"] as? [Record] ?? [] {
                guard let credit = chapter["credit"] as? Record, credit["date"] as? String == day else { continue }
                for (key, offsets) in credit["live"] as? WordOffsets ?? [:] {
                    words[key] = Set(words[key] ?? []).union(offsets).sorted()
                }
            }
        }
        return words
    }

    // The snapshot reports damaged rows. A damaged manuscript cannot
    // supply ownership information or prevent a save in another document.
    func retainedProjects(_ db: SQLite, excluding keys: Set<String> = []) throws -> [Record] {
        let excluded = keys.count == 1 ? keys.first ?? "" : ""
        var books = [Record]()
        try db.run("""
            SELECT CASE WHEN json_valid(body) AND id=json_extract(body,'$.id') THEN body ELSE '' END
            FROM projects WHERE id<>? AND typeof(body)='text' AND rowid NOT IN (\(unreadable["projects", default: ""]))
            """, [excluded], skipInvalidUTF8: true) { body in
            guard let book = try? Backups.Section.projects.stored(decode(body)),
                  let id = book["id"] as? String, !keys.contains(id) else { return }
            books.append(book)
        }
        return books
    }

    private func writtenDays(_ projects: [Record]) -> Set<String> {
        var days = Set<String>()
        for chapter in projects.flatMap({ $0["chapters"] as? [Record] ?? [] }) {
            let ids = chapter["ids"] as? Record ?? [:]
            if ids.isEmpty { continue }
            for (i, run) in (chapter["origins"] as? [[Any]] ?? []).enumerated() where run.count == 4 && ids[String(i)] != nil {
                if let day = run[3] as? String { days.insert(day) }
            }
        }
        return days
    }

    // Close the days before the one he is writing, except the day being saved.
    // A manuscript keeps an earlier day's words only once that day is closed. So
    // a day past the writing day, left by a wrong clock, also closes when a
    // manuscript holding its words is about to be settled. Otherwise it stays open.
    func closeDays(_ db: SQLite, _ active: String, saving entry: Record? = nil, projects books: [Record] = [],
                           beforeChange: () throws -> Void = {}) throws {
        let today = try writingDay(db, saving: entry)
        var rows = [Record]()
        try db.run("""
            SELECT body FROM entries INDEXED BY open_credit_days WHERE day NOT IN (?,?) AND \(Self.openDay)
            AND typeof(body)='text' AND day=json_extract(body,'$.date') AND rowid NOT IN (\(unreadable["entries", default: ""]))
            """, [today, active], skipInvalidUTF8: true) { body in
            if let page = try? Backups.Section.entries.stored(decode(body)) { rows.append(page) }
        }
        if try rows.contains(where: { try $0.field("date") > today }) {
            let ahead = writtenDays(books)
            rows = try rows.filter { try $0.field("date") < today || ahead.contains($0.field("date")) }
        }
        if rows.isEmpty { return }
        try beforeChange()
        let projects = try retainedProjects(db)
        for var entry in rows { try freezeEntry(db, &entry, projects) }
    }

    private func freezeEntry(_ db: SQLite, _ entry: inout Record, _ projects: [Record]) throws {
        let open = entry
        entry["survivors"] = closingWords(entry, projects)
        try db.run("UPDATE entries SET body=? WHERE day=?", [encode(entry), entry.field("date")])
        try closePart(db, &entry, open, projects)
    }

    func closeDay(_ day: String, _ raw: Any) throws -> Record {
        guard (raw as? Record)?.isEmpty == true else { throw JournalError.invalid }
        return try write { db, snapshot in
            guard var entry = try currentEntry(db, Self.day(day)) else { return (200, ["survivors": NSNull()]) }
            let books = entry["manuscripts"] as? Record ?? [:]
            if entry["survivors"] == nil, entry["tokens"] != nil || books.keys.contains(where: { $0 != "legacy" }) {
                try snapshot()
                try freezeEntry(db, &entry, retainedProjects(db))
            }
            var reply: Record = ["survivors": entry["survivors"] ?? NSNull()]
            // Other devices may have counted words of this day too.
            if try SyncTables.exist(db) { reply["entry"] = entry }
            return (200, reply)
        }.1
    }

    func ownership(_ db: SQLite, _ days: Set<String>, _ keys: Set<String>, _ active: String?) throws -> Ownership {
        var owner = Ownership(active: active)
        // Covering index, no prose, timelines or survivor sets in this scan.
        try db.run("""
            SELECT day||json_object('ids',json_extract(body,'$.ids'),'origins',json_extract(body,'$.origins'))
            FROM entries INDEXED BY page_origins
            WHERE json_type(body,'$.ids')='object' AND rowid NOT IN (\(unreadable["entries", default: ""]))
            """, skipInvalidUTF8: true) { row in
            if !days.contains(String(row.prefix(10))) {
                var page = Record()
                guard (try? Self.textOrigins(decode(String(row.dropFirst(10))), &page, indexed: true)) != nil else { return }
                try claimRanges(page, &owner.claimed)
            }
        }
        for book in try retainedProjects(db, excluding: keys) {
            owner.books[try book.field("id")] = book
            for chapter in book["chapters"] as? [Record] ?? [] { try claimRanges(chapter, &owner.claimed) }
        }
        return owner
    }

    private func shares(_ db: SQLite, _ day: String) throws -> [String: Int] {
        let json = try db.scalar("""
            SELECT json_extract(body,'$.manuscripts') FROM entries WHERE day=? AND json_type(body,'$.manuscripts')='object'
            """, [day], skipInvalidUTF8: true)
        return json.flatMap { try? Self.manuscriptTotals(decode($0)) as? [String: Int] } ?? [:]
    }

    func settlePage(_ entry: inout Record, _ owner: inout Ownership) throws -> Bool {
        // Paired writes replace both documents. Prefer the page on a
        // conflicting new claim, just as for a merge.
        guard try claimDocument(&entry, &owner.claimed) else { return false }
        let live = try projection(&entry, owner.active, [:]).live
        if entry["survivors"] == nil {
            entry["live"] = live
            entry["pageWords"] = live.values.reduce(0) { $0 + $1.count }
        }
        return true
    }

    // Only the days of claimed identities can establish eligibility.
    private func historicalRuns(_ project: Record, _ active: String?) throws -> [HistoricalRun] {
        var result = [HistoricalRun]()
        for chapter in project["chapters"] as? [Record] ?? [] {
            let ids = chapter["ids"] as? [String: [Any]] ?? [:]
            if ids.isEmpty { continue }
            for (i, run) in (chapter["origins"] as? [[Any]] ?? []).enumerated() where run.count == 4 {
                guard let date = run[3] as? String, date != active, let pair = ids[String(i)] else { continue }
                guard let key = pair[0] as? String, let start = pair[1] as? Int,
                      let a = run[0] as? Int, let b = run[1] as? Int else { throw JournalError.invalid }
                result.append(HistoricalRun(date: date, key: key, range: start..<(start + b - a)))
            }
        }
        return result
    }

    private func banked(_ db: SQLite, _ owner: inout Ownership, _ runs: [HistoricalRun]) throws -> WordOffsets {
        var bank = WordOffsets()
        for run in runs {
            if owner.history[run.date] == nil {
                let raw = try db.scalar("""
                    SELECT json_extract(body,'$.survivors') FROM entries WHERE day=? AND json_type(body,'$.survivors')='object'
                    """, [run.date], skipInvalidUTF8: true)
                owner.history[run.date] = raw.flatMap { try? Self.wordOffsets(decode($0)) as? WordOffsets } ?? [:]
            }
            guard let offsets = owner.history[run.date]?[run.key] else { continue }
            func bound(_ n: Int) -> Int {
                var low = 0, high = offsets.count
                while low < high {
                    let mid = (low + high) / 2
                    if offsets[mid] < n { low = mid + 1 } else { high = mid }
                }
                return low
            }
            let left = bound(run.range.lowerBound), right = bound(run.range.upperBound)
            if right > left { bank[run.key, default: []].append(contentsOf: offsets[left..<right]) }
        }
        return bank.mapValues { $0.sorted() }
    }

    func settleBook(_ db: SQLite, _ owner: inout Ownership, _ project: inout Record, _ prior: Record? = nil) throws -> Bool {
        let id = try project.field("id")
        defer { owner.books[id] = project }
        var chapters = project["chapters"] as? [Record] ?? [], changed = project.removeValue(forKey: "settled") != nil
        for i in chapters.indices {
            if try claimDocument(&chapters[i], &owner.claimed) { changed = true }
        }
        project["chapters"] = chapters
        guard project["frozen"] != nil, chapters.contains(where: { $0["tokens"] != nil }) else { return changed }
        // Compare Foundation arrays directly on the common path. Bridging
        // every banked NSNumber to Int twice scales with the whole novel.
        let runs = try historicalRuns(project, owner.active)
        if !changed, let prior, owner.active != nil, project["bank"] as? NSDictionary == prior["bank"] as? NSDictionary,
           (prior["credit"] as? Record)?["date"] as? String == owner.active,
           runs == (try historicalRuns(prior, owner.active)) { return false }
        let bank = try banked(db, &owner, runs)
        if bank != project["bank"] as? WordOffsets ?? [:] {
            changed = true
            project["bank"] = bank
        }
        let eligible = bank.mapValues(Set.init)
        let day = (project["credit"] as? Record)?["date"] as? String
        // The bank follows a move. Only the accepted closing day can
        // attribute historical activity to a particular manuscript.
        var share = 0
        if let day, day != owner.active { share = try shares(db, day)[id] ?? 0 }
        var activity = [String: Int](), total = 0
        for i in chapters.indices where chapters[i]["tokens"] != nil {
            let saved = (chapters[i]["credit"] as? Record)?["live"] as? Record
            let historical = owner.active != day && saved?.isEmpty == false ? day : nil
            let result = try projection(&chapters[i], owner.active, eligible, historical, share - total)
            let amount = min((chapters[i]["frozen"] as? Int ?? 0) + result.written, Self.maxWords)
            if amount != chapters[i]["written"] as? Int ?? 0 {
                changed = true
                chapters[i]["written"] = amount
            }
            guard var credit = chapters[i]["credit"] as? Record, credit["date"] as? String == day else { continue }
            for (key, n) in result.activity { activity[key, default: 0] += n }
            let n = result.live.values.reduce(0) { $0 + $1.count }
            total += n
            let words = min((credit["base"] as? Int ?? 0) + n, Self.maxWords)
            if result.live != credit["live"] as? WordOffsets ?? [:] || credit["words"] as? Int != words {
                changed = true
                credit["live"] = result.live
                credit["words"] = words
                chapters[i]["credit"] = credit
            }
        }
        if changed {
            for i in chapters.indices {
                guard var credit = chapters[i]["credit"] as? Record, credit["date"] as? String == day else { continue }
                let base = credit["baseActivity"] as? Int ?? credit["base"] as? Int ?? 0
                let n = base + (activity[try chapters[i].field("id")] ?? 0)
                if credit["activity"] != nil || n != credit["words"] as? Int {
                    credit["activity"] = min(n, Self.maxWords)
                    chapters[i]["credit"] = credit
                }
            }
            let written = chapters.reduce(project["frozen"] as? Int ?? 0) {
                $0 + max(0, ($1["written"] as? Int ?? 0) - ($1["frozen"] as? Int ?? 0))
            }
            project["written"] = min(written, Self.maxWords)
            if var credit = project["credit"] as? Record {
                credit["words"] = min((credit["base"] as? Int ?? 0) + total, Self.maxWords)
                project["credit"] = credit
            }
            project["chapters"] = chapters
        }
        return changed
    }

    func settleDaily(_ entry: inout Record, _ previous: Record?, _ owner: Ownership, _ adjusted: Bool, importing: Bool = false) throws -> Bool {
        if var sealed = previous, sealed["survivors"] != nil {
            for key in ["text", "title", "origins", "ids", "tokens"] { sealed[key] = entry[key] }
            let changed = adjusted || (sealed as NSDictionary) != (entry as NSDictionary)
            entry = sealed
            return changed
        }
        var books = [String: Int](), changed = adjusted
        let date = try entry.field("date")
        for (id, project) in owner.books {
            guard project["frozen"] != nil, let credit = project["credit"] as? Record, credit["date"] as? String == date
            else { continue }
            let words = (credit["words"] as? Int ?? 0) - (credit["base"] as? Int ?? 0)
            if words > 0 { books[id] = words }
        }
        let prior = entry["manuscripts"] as? [String: Int] ?? [:]
        let legacy = entry["origins"] == nil ? (entry["projectWords"] as? Int ?? 0) : (prior["legacy"] ?? 0)
        if legacy > 0 { books["legacy"] = legacy }
        if books != prior && (entry["origins"] != nil || books.keys.contains { $0 != "legacy" }) {
            changed = true
            entry["manuscripts"] = books
        }
        if !books.isEmpty, legacy == 0, entry["text"] as? String == "" {
            entry["origins"] = []
            entry["tokens"] = ""
        }
        if changed && entry["origins"] != nil {
            let total = min(books.values.reduce(0, +), Self.maxWords)
            entry["projectWords"] = total
            let page = (entry["pageWords"] as? Int ?? 0) + (entry["floor"] as? Int ?? 0)
            var count = page + total - legacy
            if !importing { count = min(count, entry["peakWords"] as? Int ?? 0) }
            let peak = previous?["peakWords"] as? Int ?? 0, goal = entry["goal"] as? Int ?? 750
            entry["peakWords"] = try Self.integer(max(peak, count), Self.maxWords)
            if count < goal {
                entry["completedAt"] = previous?["completedAt"] ?? NSNull()
                entry["timeTo750Ms"] = previous?["timeTo750Ms"] ?? NSNull()
                entry["breaksAtGoal"] = previous?["breaksAtGoal"]
            } else if entry["completedAt"] is NSNull && peak < goal {
                entry["completedAt"] = Self.now
                entry["timeTo750Ms"] = entry["activeMs"]
                entry["breaksAtGoal"] = entry["breaks"]
            }
        }
        if let saved = entry["survivors"] as? WordOffsets {
            let frozen = closingWords(entry, owner.books.values)
            changed = changed || saved != frozen
            entry["survivors"] = frozen
        }
        return changed
    }

    private func settleSave(_ db: SQLite, _ incoming: Record?, _ previous: Record?, _ manuscript: Record? = nil,
                            _ current: Record? = nil, repaired: Bool = false) throws -> (page: Record?, project: Record?, changed: Bool) {
        var entry = incoming, project = manuscript
        let chapters = project?["chapters"] as? [Record] ?? []
        guard entry?["tokens"] != nil || previous?["survivors"] != nil || project?["settled"] != nil || chapters.contains(where: { $0["tokens"] != nil })
        else { return (entry, project, false) }
        let day = try entry?["date"] as? String ?? writingDay(db)
        let closed = try entry == nil ?
            db.scalar("SELECT 1 FROM entries WHERE day=? AND json_type(body,'$.survivors')='object'", [day]) != nil :
            previous?["survivors"] != nil
        // Words cut from the saved copy may be on their way to another book.
        try closeDays(db, day, saving: entry, projects: [project, current].compactMap { $0 })
        let keys = try project.map { [try $0.field("id")] } ?? []
        var owner = try ownership(db, entry == nil ? [] : [day], Set(keys), closed ? nil : day)
        var changed = false
        if var page = entry {
            changed = try settlePage(&page, &owner)
            entry = page
        }
        var adjusted = false
        if var book = project {
            adjusted = try settleBook(db, &owner, &book, current)
            project = book
        }
        if var page = entry {
            changed = try settleDaily(&page, previous, owner, changed || repaired)
            entry = page
        }
        return (entry, project, changed || adjusted)
    }

    private func reconcileImport(_ db: SQLite, _ accepted: [String], _ days: Set<String>) throws -> Int {
        // The import may have just brought in the page he is writing.
        let today = try writingDay(db)
        var books = [String: Record]()
        for key in accepted {
            guard let body = try db.scalar("SELECT body FROM projects WHERE id=?", [key]) else { throw JournalError.database }
            books[key] = try decode(body)
        }
        try closeDays(db, today, projects: Array(books.values))
        let current = try currentEntry(db, today)
        var incoming = current
        let active = current?["survivors"] != nil ? nil : today
        var owner = try ownership(db, days, Set(accepted), active), changed = false
        for day in days.sorted() {
            guard var entry = try currentEntry(db, day) else { throw JournalError.database }
            if try settlePage(&entry, &owner) {
                if day == today {
                    changed = true
                    incoming = entry
                }
                if day != today || active == nil {
                    try db.run("UPDATE entries SET body=? WHERE day=?", [encode(entry), day])
                }
            }
        }
        var intact = Set(accepted)
        for key in accepted {
            guard var project = books[key] else { throw JournalError.database }
            if try settleBook(db, &owner, &project) {
                intact.remove(key)
                try db.run("UPDATE projects SET body=? WHERE id=?", [encode(project), key])
            }
        }
        if active != nil && (!accepted.isEmpty || days.contains(today) && current?["origins"] != nil) {
            var entry = try incoming ?? Self.entry(["date": today, "text": "", "origins": [], "tokens": "",
                                                                  "goal": configuredGoal(db) ?? 750])
            // A newly published page cannot establish a previous peak
            // reached only through the manuscript this merge rejected.
            if try settleDaily(&entry, days.contains(today) ? nil : current, owner, changed, importing: true) {
                try writeEntry(db, &entry, current)
            }
        }
        // Preserve readable prose, limiting imported activity and vocabulary
        // to the chapter identities accepted by this same writer transaction.
        var ignored = 0
        let drafts = try records(db, """
            SELECT d.body FROM incoming_day_drafts d LEFT JOIN entries e USING(day)
            WHERE json_type(d.body,'$.origins')='array'
               OR CASE WHEN json_valid(e.body) THEN json_type(e.body,'$.tokens')='text' END
            """)
        for var draft in drafts {
            let day = try draft.field("date"), key = try draft.field("projectId"), chapter = try draft.field("chapterId")
            if days.contains(day) && (intact.contains(key) || accepted.contains(key) && (day != active || draft["origins"] == nil)) {
                continue
            }
            if chapter.isEmpty {
                // A rejected total-only row has no readable prose.
                try db.run("DELETE FROM incoming_day_drafts WHERE day=? AND projectId=? AND chapterId=''", [day, key])
                ignored += try db.scalar("SELECT changes()").flatMap(Int.init) ?? 0
                continue
            }
            let book = owner.books[key], credit = book?["credit"] as? Record
            let match = (book?["chapters"] as? [Record])?.first { $0["id"] as? String == chapter }
            if draft["origins"] != nil, let match, credit?["date"] as? String == day,
               try match.field("text").utf8.elementsEqual(draft.field("text").utf8),
               accepted.contains(key) || match["ids"] as? NSDictionary == draft["ids"] as? NSDictionary {
                let ledger = draftLedger(match, day)
                draft["chapterWords"] = ledger["chapterWords"] ?? 0
                draft["activity"] = ledger["activity"]
                draft["projectWords"] = credit?["words"]
                for field in ["ids", "origins"] { draft[field] = match[field] }
            } else {
                // A newer rejected draft cannot reset the accepted book's
                // running total to zero in history.
                let saved = try shares(db, day)
                draft["projectWords"] = saved[key] != nil || saved["legacy"] != nil ? nil : 0
                draft["chapterWords"] = 0
                draft["activity"] = 0
                draft["kind"] = "structure"
            }
            try db.run("""
                UPDATE incoming_day_drafts SET body=? WHERE day=? AND projectId=? AND chapterId=?
                """, [encode(draft), day, key, chapter])
        }
        return ignored
    }

    func placeholder(_ entry: Record) -> Bool {
        let counts = ["floor", "projectWords", "journalBulk", "projectDeficit", "activeMs", "breaks", "peakWords",
                      "legacyCredit", "entered", "projectEntered", "projectGrowth", "projectEdits", "journalEdits",
                      "nonWriting", "projectNonWriting", "badgePeak", "badgeActiveMs"]
        let optional = ["startedAt", "completedAt", "timeTo750Ms", "breaksAtGoal"]
        return (entry["text"] as? String) == "" && (entry["title"] as? String ?? "") == "" &&
            (entry["manuscripts"] as? Record)?.isEmpty != false &&
            (entry["timeline"] as? [[Any]])?.isEmpty == true &&
            (entry["badgeTimeline"] as? [[Any]])?.isEmpty != false &&
            (entry["sessionTimeline"] as? [[Any]])?.isEmpty != false &&
            counts.allSatisfy({ (entry[$0] as? Int ?? 0) == 0 }) &&
            optional.allSatisfy({ entry[$0] == nil || entry[$0] is NSNull })
    }

    private func importDays(_ db: SQLite) throws -> [(String, Int, Int)] {
        // Resolve inferred goals and fill structural placeholders under the
        // writer lock. The first occurrence of each date wins, as in publish().
        var replacements = [(String, Int, Int)]()
        let today = try writingDay(db)
        try db.run("""
            SELECT i.body FROM incoming_entries i LEFT JOIN entries e USING(day)
            WHERE (CASE WHEN json_valid(e.body) THEN json_extract(e.body,'$.text')='' END
                   OR (e.day IS NULL AND json_type(i.body,'$.goal') IS NULL))
              AND i.rowid IN (SELECT min(rowid) FROM incoming_entries GROUP BY day)
            """) { body in
            let incoming = try decode(body)
            let day = try incoming.field("date")
            let current = try currentEntry(db, day)
            if let current, current["survivors"] != nil || !placeholder(current) || placeholder(incoming) { return }
            var goal = incoming["goal"] as? Int
            if goal == nil {
                goal = current?["goal"] as? Int
                if current == nil && day == today {
                    goal = try configuredGoal(db)
                }
                if let expected = incoming["expectedGoal"] as? Int, expected != goal ?? 750 {
                    throw JournalError.goalChanged
                }
            }
            replacements.append((day, current?["revision"] as? Int ?? 0, goal ?? 750))
        }
        return replacements
    }
}

extension Dictionary where Key == String, Value == Any {
    func field(_ name: String) throws -> String {
        guard let value = self[name] as? String else { throw JournalError.invalid }
        return value
    }
}
