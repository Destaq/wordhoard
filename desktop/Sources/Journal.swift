import Foundation
import os

enum JournalError: LocalizedError {
    case invalid, database, privateHome, publicHome, goalChanged, differentJournal

    var errorDescription: String? {
        switch self {
        case .invalid: "Invalid JSON, date or field values."
        case .database: "Could not read or write the local files."
        case .privateHome: "The journal directory must be private (mode 700)."
        case .publicHome: "Choose a private WORDS_HOME outside public/."
        case .goalChanged: "The daily goal changed. Try again to use the new goal."
        case .differentJournal: "This is a different journal"
        }
    }
}

struct Journal: Sendable {
    let home: URL
    let journalID: String
    private let moved: OSAllocatedUnfairLock<Bool>
    private let path: String
    private let protectedBackups: Set<String>

    private struct Import {
        let db: SQLite
        let next: Int
        let total: Int
        let expiry: UUID
    }
    private let imports = OSAllocatedUnfairLock(uncheckedState: [String: Import]())
    private static var today: String {
        Date.now.formatted(Date.ISO8601FormatStyle(timeZone: .current).year().month().day())
    }

    // SQLite's no-follow flag checks ancestors too. Foundation can leave
    // /var aliased to /private/var, including when opening an older journal.
    private static func resolvedHome(_ home: URL) throws -> URL {
        guard let resolved = realpath(home.path, nil) else { throw JournalError.database }
        defer { free(resolved) }
        return URL(fileURLWithPath: String(cString: resolved))
    }

    static func checkedHome(_ home: URL, publicRoot: URL) throws -> URL {
        // Resolve links before applying "..", even when later components are missing.
        var path = URL(filePath: "/")
        for part in home.absoluteURL.pathComponents.dropFirst() {
            if part == "." { continue }
            if part == ".." { path.deleteLastPathComponent(); continue }
            path.append(component: part, directoryHint: .isDirectory)
            if let item = try DataFolder.info(path), item.st_mode & S_IFMT != S_IFDIR {
                guard item.st_mode & S_IFMT == S_IFLNK, let target = try DataFolder.info(path, follow: true),
                      target.st_mode & S_IFMT == S_IFDIR else { throw JournalError.database }
                path = try resolvedHome(path)
            }
        }
        if try DataFolder.contains(publicRoot, directory: path) { throw JournalError.publicHome }
        return path
    }

    init(home: URL, publicRoot: URL, moved: Bool = false) throws {
        self.moved = OSAllocatedUnfairLock(initialState: moved)
        let home = try Self.checkedHome(home, publicRoot: publicRoot)
        let files = FileManager.default
        try files.createDirectory(at: home.deletingLastPathComponent(), withIntermediateDirectories: true,
                                  attributes: [.posixPermissions: 0o700])
        // Set permissions at creation so concurrent launches always see a private directory.
        guard mkdir(home.path, 0o700) == 0 || errno == EEXIST else { throw JournalError.database }
        self.home = try Self.resolvedHome(home)
        if try DataFolder.contains(publicRoot, directory: self.home) { throw JournalError.publicHome }
        let attributes = try files.attributesOfItem(atPath: self.home.path)
        guard let mode = attributes[.posixPermissions] as? Int, mode & 0o077 == 0
        else { throw JournalError.privateHome }

        let file = self.home.appending(component: "journal.sqlite3")
        path = file.path
        if try !DataFolder.existingJournal(file) {
            // Publish only a complete, closed database. link() cannot replace a
            // journal that another launch has just published in this WORDS_HOME.
            let temporary = self.home.appending(component: UUID().uuidString).path
            let fd = open(temporary, O_RDWR | O_CREAT | O_EXCL, 0o600)
            guard fd >= 0 else { throw JournalError.database }
            close(fd)
            defer { unlink(temporary) }
            let identity = try Self.createSchema(SQLite(temporary))
            // Keep any backups that appeared during initialization out of rotation.
            let protected = try DataFolder.backupFiles(self.home.appending(component: "backups"))
            if link(temporary, path) == 0 {
                journalID = identity
                protectedBackups = Set(protected)
                return
            }
            guard errno == EEXIST, try DataFolder.existingJournal(file) else { throw JournalError.database }
        }
        protectedBackups = []
        let db = try SQLite(path)
        try DataFolder.checkJournalSchema(db, at: path)
        let fd = open(path, O_RDWR | O_NOFOLLOW)
        guard fd >= 0 else { throw JournalError.database }
        let changed = fchmod(fd, 0o600)
        close(fd)
        guard changed == 0 else { throw JournalError.database }
        journalID = try Self.createSchema(db)
    }

    private static let identityQuery = "SELECT value FROM settings WHERE name='journalId'"

    private static func createSchema(_ db: SQLite) throws -> String {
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

    private func checkIdentity(_ db: SQLite) throws {
        guard try db.scalar(Self.identityQuery) == journalID else { throw JournalError.differentJournal }
    }

    func health() throws -> Record {
        try readSnapshot { _ in ["app": "wordhoard", "journalId": journalID] }
    }

    private func encode(_ record: Record) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: record, options: .withoutEscapingSlashes)
        return String(decoding: data, as: UTF8.self)
    }

    private func decode(_ json: String) throws -> Record {
        guard let record = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? Record
        else { throw JournalError.invalid }
        return record
    }

    private func configuredGoal(_ db: SQLite) throws -> Int? {
        guard let value = try db.scalar("SELECT value FROM settings WHERE name='goal'") else { return nil }
        guard let goal = Int(value) else { throw JournalError.database }
        return goal
    }

    func settings(includeNotice: Bool = false) throws -> Record {
        var result = Record()
        result["goal"] = try readSnapshot(configuredGoal)
        if includeNotice {
            let show = moved.withLock { pending in
                defer { pending = false }
                return pending
            }
            if show { result["moved"] = true }
        }
        return result
    }

    // Read the identity and the requested data from the same SQLite snapshot.
    private func readSnapshot<T>(_ action: (SQLite) throws -> T) throws -> T {
        let db = try SQLite(path)
        return try db.transaction(immediate: false) {
            try checkIdentity(db)
            return try action(db)
        }
    }

    private func write<T>(_ connection: SQLite? = nil, _ action: (SQLite) throws -> T) throws -> T {
        let db = try connection ?? SQLite(path)
        return try db.transaction {
            try DataFolder.checkJournalSchema(db, at: path, opening: false)
            try checkIdentity(db)
            return try action(db)
        }
    }

    private func changedGoal(_ db: SQLite, _ raw: Record, _ entry: Record?, _ current: Record?) throws -> Int? {
        // A blank day has no revision to invalidate when another window sets a goal.
        guard current == nil, let entry, let flag = raw["checkGoal"] as? NSNumber,
              CFGetTypeID(flag) == CFBooleanGetTypeID(), flag.boolValue, entry["date"] as? String == Self.today
        else { return nil }
        let goal = try configuredGoal(db) ?? 750
        return entry["goal"] as? Int == goal ? nil : goal
    }

    func setGoal(_ raw: Any) throws -> (Int, Record) {
        guard let raw = raw as? Record else { throw JournalError.invalid }
        let goal = try Self.integer(raw["goal"], 100_000, minimum: 1)
        let dated = raw["date"] != nil || raw["revision"] != nil
        let day = try dated ? Self.day(raw["date"]) : Self.today
        let revision = try dated ? Self.integer(raw["revision"], (1 << 53) - 2) : 0
        return try write { db in
            var entry = try currentEntry(db, day)
            guard revision == (entry?["revision"] as? Int ?? 0) else { return (409, ["entry": entry ?? NSNull()]) }
            if var updated = entry, updated["goal"] as? Int != goal {
                try snapshot(db)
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

    private func records(_ db: SQLite, _ sql: String, _ values: [String] = [], entries: Bool = false) throws -> [Record] {
        var rows = [Record]()
        try db.run(sql, values) { json in
            let record = try self.decode(json)
            rows.append(try entries ? Self.entry(record) : record)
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
        return [project ? "projects" : "entries": rows]
    }

    func read(_ day: String? = nil, selection: String? = nil) throws -> Record {
        if let day {
            return try readSnapshot { try history($0, Self.day(day), selection: selection) }
        }
        return ["entries": try readSnapshot(allEntries)]
    }

    private func allEntries(_ db: SQLite) throws -> [Record] {
        try records(db, "SELECT body FROM entries ORDER BY day DESC", entries: true)
    }

    func projects(_ id: String? = nil, selection: String? = nil) throws -> Record {
        if let id {
            return try readSnapshot { try history($0, Self.identifier(id), selection: selection, project: true) }
        }
        return ["projects": try readSnapshot(allProjects)]
    }

    private func allProjects(_ db: SQLite) throws -> [Record] {
        let projects = try records(db, "SELECT body FROM projects")
        return projects.sorted { ($0["updatedAt"] as? Int ?? 0) > ($1["updatedAt"] as? Int ?? 0) }
    }

    private func allDrafts(_ db: SQLite) throws -> [Record] {
        // A save inserts drafts in manuscript order. Keep that order for ties
        // in history and in backups, which import replays in array order.
        try records(db, "SELECT body FROM day_drafts ORDER BY day,projectId,rowid")
    }

    func backup() throws -> Record {
        // A concurrent save must appear in every section or in none of them.
        try readSnapshot { db in
            try ["entries": allEntries(db), "projects": allProjects(db), "dayDrafts": allDrafts(db)]
        }
    }

    func dayDrafts(_ day: String? = nil) throws -> Record {
        guard let day else {
            return ["dayDrafts": try readSnapshot(allDrafts)]
        }
        var chapters = try readSnapshot { db in
            try records(db, "SELECT body FROM day_drafts WHERE day=? ORDER BY projectId,rowid", [Self.day(day)])
        }
        for i in chapters.indices { chapters[i]["date"] = nil }
        chapters.sort { ($0["updatedAt"] as? Int ?? 0) < ($1["updatedAt"] as? Int ?? 0) }
        return ["chapters": chapters]
    }

    // Stream the pre-change rows under the writer lock. Only publish the
    // complete, synced file. A failed backup must abort the pending change.
    private func snapshot(_ db: SQLite) throws {
        let files = FileManager.default
        let folder = home.appending(component: "backups")
        let target = folder.appending(component: Self.today + ".json")
        guard (try? files.destinationOfSymbolicLink(atPath: folder.path)) == nil,
              (try? files.destinationOfSymbolicLink(atPath: target.path)) == nil
        else { throw JournalError.database }
        guard !files.fileExists(atPath: target.path),
              try db.scalar("SELECT 1 FROM entries UNION ALL SELECT 1 FROM projects UNION ALL SELECT 1 FROM day_drafts LIMIT 1") != nil
        else { return }

        guard mkdir(folder.path, 0o700) == 0 || errno == EEXIST else { throw JournalError.database }
        let temporary = folder.appending(component: UUID().uuidString)
        let fd = open(temporary.path, O_WRONLY | O_CREAT | O_EXCL, 0o600)
        guard fd >= 0 else { throw JournalError.database }
        let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? files.removeItem(at: temporary) }
        func write(_ string: String) throws { try file.write(contentsOf: Data(string.utf8)) }
        func section(_ prefix: String, _ query: String) throws {
            try write(prefix)
            var first = true
            try db.run(query) { body in
                if !first { try write(",") }
                try write(body)
                first = false
            }
        }
        try section(#"{"entries":["#, "SELECT body FROM entries ORDER BY day")
        try section(#"],"projects":["#, "SELECT body FROM projects ORDER BY id")
        if try db.scalar("SELECT 1 FROM day_drafts LIMIT 1") != nil {
            try section(#"],"dayDrafts":["#, "SELECT body FROM day_drafts ORDER BY day,projectId,rowid")
        }
        try write("]}\n")
        try file.synchronize()
        try file.close()
        guard rename(temporary.path, target.path) == 0 else { throw JournalError.database }

        let copies = try DataFolder.backupFiles(folder).filter { !protectedBackups.contains($0) }
        for old in copies.dropLast(14) {
            guard unlink(folder.appending(component: old).path) == 0 else { throw JournalError.database }
        }
    }

    private func currentEntry(_ db: SQLite, _ day: String) throws -> Record? {
        try db.scalar("SELECT body FROM entries WHERE day=?", [day]).map { try Self.entry(decode($0)) }
    }

    private func stale(_ record: Record, _ current: Record?) -> Bool {
        (record["revision"] as? Int) != (current?["revision"] as? Int ?? 0)
    }

    private func savedVersion(_ record: inout Record) throws -> String {
        guard let revision = record["revision"] as? Int else { throw JournalError.invalid }
        record["revision"] = revision + 1
        record["updatedAt"] = Self.now
        return try encode(record)
    }

    private func archive(_ db: SQLite, _ current: Record, key: String, projectBody: String? = nil) throws {
        guard let revision = current["revision"] as? Int else { throw JournalError.invalid }
        let (table, column) = projectBody == nil ? ("revisions", "day") : ("project_revisions", "id")
        try db.run("INSERT INTO \(table) (\(column),revision,body) VALUES (?,?,?)",
                   [key, String(revision), projectBody ?? encode(current)])
        // Use the time index so autosave never parses every previous manuscript.
        // Keep the opening copy even when work resumes after a long gap.
        // Group days locally but use elapsed time for ten-minute intervals
        // so both occurrences of an hour survive when clocks go back.
        try db.run("""
            WITH versions AS (
                SELECT revision, json_extract(body,'$.updatedAt') / 1000 AS stamp
                FROM \(table) INDEXED BY \(table)_time WHERE \(column)=?
            ), recent AS (SELECT revision FROM versions ORDER BY revision DESC LIMIT 5),
            dated AS (SELECT revision, date(stamp,'unixepoch','localtime') AS saved, stamp/600 AS slot FROM versions)
            DELETE FROM \(table) WHERE \(column)=? AND revision IN (
                SELECT revision FROM versions
                EXCEPT SELECT revision FROM recent
                EXCEPT SELECT min(revision) FROM dated WHERE saved=date('now','localtime') GROUP BY slot
                EXCEPT SELECT max(revision) FROM dated WHERE saved BETWEEN
                    date('now','localtime','-30 days') AND date('now','localtime','-1 day') GROUP BY saved
                EXCEPT SELECT max(revision) FROM dated WHERE saved<date('now','localtime')
            )
            """, [key, key])
    }

    private func writeEntry(_ db: SQLite, _ entry: inout Record, _ current: Record?) throws {
        let day = try entry.field("date")
        if let current {
            // Swift == considers canonically equivalent spellings identical.
            // Preserve even a change between composed and decomposed text.
            func changed(_ key: String) -> Bool {
                guard let old = current[key] as? String, let new = entry[key] as? String
                else { return (current[key] == nil) != (entry[key] == nil) }
                return !old.utf8.elementsEqual(new.utf8)
            }
            if changed("text") || changed("title") { try archive(db, current, key: day) }
        }
        try db.run("INSERT OR REPLACE INTO entries (day,body) VALUES (?,?)", [day, savedVersion(&entry)])
    }

    func save(_ day: String, _ raw: Any) throws -> (Int, Record) {
        guard let raw = raw as? Record else { throw JournalError.invalid }
        var entry = try Self.entry(raw, on: day, requireRevision: true)
        return try write { db in
            let current = try currentEntry(db, day)
            if stale(entry, current) { return (409, ["entry": current ?? NSNull()]) }
            if let goal = try changedGoal(db, raw, entry, current) { return (412, ["goal": goal]) }
            try snapshot(db)
            try writeEntry(db, &entry, current)
            return (200, entry)
        }
    }

    private func writeDraft(_ db: SQLite, _ draft: Record) throws {
        try db.run("INSERT OR REPLACE INTO day_drafts (day,projectId,chapterId,body) VALUES (?,?,?,?)",
                   [draft.field("date"), draft.field("projectId"), draft.field("chapterId"), encode(draft)])
    }

    func saveProject(_ id: String, _ raw: Any) throws -> (Int, Record) {
        guard let raw = raw as? Record else { throw JournalError.invalid }
        var project = try Self.project(raw, id: id)
        let activity = try raw["activity"].map { try Self.entry($0, requireRevision: true) }
        var edited = [Record]()
        if let values = raw["editedChapters"] ?? raw["editedChapter"].map({ [$0] }) {
            guard raw["editedChapter"] == nil || raw["editedChapters"] == nil, activity != nil,
                  let chapters = project["chapters"] as? [Record],
                  let ids = values as? [String], !ids.isEmpty, ids.count <= chapters.count
            else { throw JournalError.invalid }
            let selected = Set(try ids.map(Self.identifier))
            edited = try chapters.filter { selected.contains(try $0.field("id")) }
            guard edited.count == ids.count else { throw JournalError.invalid }
        }
        return try write { db in
            let row = try db.scalar("SELECT body FROM projects WHERE id=?", [id])
            let current = try row.map(decode)
            let previous = try activity.flatMap { try currentEntry(db, $0.field("date")) }
            if stale(project, current) || activity.map({ stale($0, previous) }) == true {
                var conflict: Record = ["project": current ?? NSNull()]
                if activity != nil { conflict["entry"] = previous ?? NSNull() }
                return (409, conflict)
            }
            if let goal = try changedGoal(db, raw, activity, previous) { return (412, ["goal": goal]) }
            try snapshot(db)
            if let current { try archive(db, current, key: id, projectBody: row) }
            try db.run("INSERT OR REPLACE INTO projects (id,body) VALUES (?,?)", [id, savedVersion(&project)])
            if var activity {
                try writeEntry(db, &activity, previous)
                // A restore can undo a split. Retire superseded IDs on that
                // day, but keep the last dated copy on ordinary deletion.
                if raw["editedChapters"] != nil, let before = current?["chapters"] as? [Record],
                   let after = project["chapters"] as? [Record] {
                    let removed = Set(before.compactMap { $0["id"] as? String })
                        .subtracting(after.compactMap { $0["id"] as? String })
                    for key in removed {
                        try db.run("DELETE FROM day_drafts WHERE day=? AND projectId=? AND chapterId=?",
                                   [activity.field("date"), id, key])
                    }
                }
                for chapter in edited {
                    var draft: Record = [
                        "date": try activity.field("date"), "projectId": id, "chapterId": try chapter.field("id"),
                        "projectTitle": try project.field("title"), "title": try chapter.field("title"),
                        "text": try chapter.field("text"),
                    ]
                    draft["updatedAt"] = project["updatedAt"]
                    try writeDraft(db, draft)
                }
                project["activity"] = activity // Response only. Keep journal text out of manuscripts.
            }
            return (200, project)
        }
    }

    // Remove the connection from the shared map before using it. Only one
    // request owns it at a time. Its TEMP tables are private to this import.
    private func importConnection(_ id: String?, _ index: Int, _ total: Int) throws -> SQLite {
        if let id, let prior = imports.withLockUnchecked({ $0.removeValue(forKey: id) }),
           index == prior.next, total == prior.total {
            return prior.db
        }
        guard index == 0 else { throw JournalError.invalid }
        let db = try SQLite(path)
        for table in ["entries", "projects", "day_drafts"] {
            try db.run("CREATE TEMP TABLE incoming_\(table) AS SELECT * FROM \(table) LIMIT 0")
        }
        try db.run("CREATE INDEX temp.incoming_days ON incoming_entries(day)")
        return db
    }

    private func keepImport(_ db: SQLite, _ id: String, _ index: Int, _ total: Int) throws {
        let expiry = UUID()
        try imports.withLockUnchecked {
            guard $0[id] == nil else { throw JournalError.invalid }
            $0[id] = Import(db: db, next: index + 1, total: total, expiry: expiry)
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + 60) { [imports] in
            imports.withLockUnchecked {
                if $0[id]?.expiry == expiry { $0[id] = nil }
            }
        }
    }

    func importEntries(_ raw: Any) throws -> Record {
        guard let data = raw as? Record, let entries = data["entries"] as? [Any],
              let projects = (data["projects"] ?? []) as? [Any],
              let drafts = (data["dayDrafts"] ?? []) as? [Any]
        else { throw JournalError.invalid }

        var id: String?, index = 0, total = 1
        if let value = data["batch"] {
            guard let batch = value as? Record else { throw JournalError.invalid }
            id = try Self.identifier(batch["id"])
            total = try Self.integer(batch["total"], (1 << 53) - 2, minimum: 1)
            index = try Self.integer(batch["index"], total - 1)
        }
        let db = try importConnection(id, index, total)
        try db.transaction(immediate: false) {
            for item in entries {
                guard let raw = item as? Record else { throw JournalError.invalid }
                var entry = try Self.entry(raw)
                entry["revision"] = 1
                // An inferred goal must still match at publication. An
                // explicit goal from a backup always belongs to that day.
                if raw["goal"] == nil {
                    entry["goal"] = nil
                } else if let flag = raw["plainText"] as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID(), flag.boolValue {
                    entry["expectedGoal"] = entry.removeValue(forKey: "goal")
                }
                try db.run("INSERT INTO incoming_entries (day,body) VALUES (?,?)", [entry.field("date"), encode(entry)])
            }
            for item in projects {
                var project = try Self.project(item)
                project["revision"] = 1
                try db.run("INSERT INTO incoming_projects (id,body) VALUES (?,?)", [project.field("id"), encode(project)])
            }
            for item in drafts {
                let draft = try Self.dayDraft(item)
                try db.run("INSERT INTO incoming_day_drafts (day,projectId,chapterId,body) VALUES (?,?,?,?)",
                           [draft.field("date"), draft.field("projectId"), draft.field("chapterId"), encode(draft)])
            }
        }
        if let id, index + 1 < total {
            try keepImport(db, id, index, total)
            return ["imported": 0, "skipped": 0, "projectsImported": 0, "projectsSkipped": 0,
                    "dayDraftsImported": 0, "dayDraftsSkipped": 0]
        }

        return try publishImport(db, projects: data["projects"] != nil || id != nil,
                                 drafts: data["dayDrafts"] != nil || id != nil)
    }

    private func publishImport(_ db: SQLite, projects: Bool, drafts: Bool) throws -> Record {
        // Recheck duplicates under the writer lock, including any changes
        // made while uploading. Snapshot once, before the first new row.
        return try write(db) { db in
            var changed = false
            func publish(_ table: String, _ keys: String) throws -> (Int, Int) {
                guard let count = try db.scalar("SELECT count(*) FROM incoming_\(table)").flatMap(Int.init)
                else { throw JournalError.database }
                guard count > 0 else { return (0, 0) }
                if !changed {
                    let unseen = """
                        SELECT 1 FROM incoming_\(table) LEFT JOIN \(table) USING (\(keys))
                        WHERE \(table).rowid IS NULL LIMIT 1
                        """
                    guard try db.scalar(unseen) != nil else { return (0, count) }
                    try snapshot(db)
                    changed = true
                }
                try db.run("""
                    INSERT INTO \(table) (\(keys),body) SELECT \(keys),body FROM incoming_\(table) ORDER BY rowid
                    ON CONFLICT (\(keys)) DO NOTHING
                    """)
                guard let added = try db.scalar("SELECT changes()").flatMap(Int.init)
                else { throw JournalError.database }
                return (added, count - added)
            }
            let replacements = try importDays(db)
            if !replacements.isEmpty {
                try snapshot(db)
                changed = true
                for (day, revision, goal) in replacements {
                    try db.run("""
                        UPDATE incoming_entries
                        SET body=json_remove(json_set(body,'$.revision',CAST(? AS INTEGER),'$.goal',CAST(? AS INTEGER)),'$.expectedGoal')
                        WHERE day=?
                        """, [String(revision + 1), String(goal), day])
                    try db.run("DELETE FROM entries WHERE day=?", [day])
                }
            }
            var report = Record()
            (report["imported"], report["skipped"]) = try publish("entries", "day")
            if projects {
                (report["projectsImported"], report["projectsSkipped"]) = try publish("projects", "id")
            }
            if drafts {
                (report["dayDraftsImported"], report["dayDraftsSkipped"]) = try publish("day_drafts", "day,projectId,chapterId")
            }
            return report
        }
    }

    private func placeholder(_ entry: Record) -> Bool {
        let counts = ["projectWords", "journalBulk", "projectDeficit", "activeMs", "breaks", "peakWords",
                      "legacyCredit", "entered", "projectEntered", "projectGrowth"]
        let optional = ["startedAt", "completedAt", "timeTo750Ms", "breaksAtGoal"]
        return (entry["text"] as? String) == "" && (entry["title"] as? String ?? "") == "" &&
            (entry["timeline"] as? [[Any]])?.isEmpty == true &&
            counts.allSatisfy({ (entry[$0] as? Int ?? 0) == 0 }) &&
            optional.allSatisfy({ entry[$0] == nil || entry[$0] is NSNull })
    }

    private func importDays(_ db: SQLite) throws -> [(String, Int, Int)] {
        // Resolve inferred goals and fill structural placeholders under the
        // writer lock. The first occurrence of each date wins, as in publish().
        var replacements = [(String, Int, Int)]()
        let today = Self.today
        try db.run("""
            SELECT i.body FROM incoming_entries i LEFT JOIN entries e USING(day)
            WHERE (json_extract(e.body,'$.text')='' OR (e.day IS NULL AND json_type(i.body,'$.goal') IS NULL))
              AND i.rowid IN (SELECT min(rowid) FROM incoming_entries GROUP BY day)
            """) { body in
            let incoming = try decode(body)
            let day = try incoming.field("date")
            let current = try currentEntry(db, day)
            if let current, !placeholder(current) || placeholder(incoming) { return }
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

private extension Dictionary where Key == String, Value == Any {
    func field(_ name: String) throws -> String {
        guard let value = self[name] as? String else { throw JournalError.invalid }
        return value
    }
}
