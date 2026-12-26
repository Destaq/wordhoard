import Foundation

// The tables of sync, all beside the six of the journal itself. They are
// made when sync is turned on, and any version of the app ignores them.
enum SyncTables {
    typealias Record = Journal.Record

    static let schema = """
        CREATE TABLE IF NOT EXISTS sync_state (name TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sync_base (name TEXT PRIMARY KEY, envelope TEXT NOT NULL, tag TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sync_sent (
            name TEXT NOT NULL, line TEXT NOT NULL, n INTEGER NOT NULL, envelope TEXT NOT NULL, PRIMARY KEY (name,line,n,envelope)
        );
        CREATE TABLE IF NOT EXISTS sync_inbox (name TEXT PRIMARY KEY, envelope TEXT NOT NULL, tag TEXT NOT NULL, held TEXT);
        CREATE TABLE IF NOT EXISTS sync_part (
            day TEXT NOT NULL, writer TEXT NOT NULL, body TEXT NOT NULL, live TEXT, shown TEXT, PRIMARY KEY (day,writer)
        );
        CREATE TABLE IF NOT EXISTS sync_copy (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL,
            reason TEXT NOT NULL, opened INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sync_file (
            name TEXT NOT NULL, batch TEXT NOT NULL, envelope TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (name,batch)
        );
        CREATE TABLE IF NOT EXISTS sync_import (
            name TEXT NOT NULL, batch TEXT NOT NULL, envelope TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (name,batch)
        );
        CREATE TABLE IF NOT EXISTS sync_note (id TEXT PRIMARY KEY, body TEXT NOT NULL, at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS sync_pair (name TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sync_gone (name TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sync_was (
            name TEXT NOT NULL, writer TEXT NOT NULL, base TEXT NOT NULL, last TEXT NOT NULL, PRIMARY KEY (name,writer)
        );
        CREATE TABLE IF NOT EXISTS sync_past (name TEXT PRIMARY KEY, batches TEXT NOT NULL);
        """

    static func make(_ db: SQLite) throws {
        for table in schema.split(separator: ";") where table.contains("CREATE") { try db.run(String(table)) }
    }
    static func exist(_ db: SQLite) throws -> Bool {
        try db.scalar("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_state'") != nil
    }
    static func set(_ db: SQLite, _ name: String, _ value: String?) throws {
        if let value { try db.run("INSERT OR REPLACE INTO sync_state (name,value) VALUES (?,?)", [name, value]) }
        else { try db.run("DELETE FROM sync_state WHERE name=?", [name]) }
    }

    /// Under a new name this is a copy, and the device it came from may go on
    /// writing. Until something newer arrives here, its versions are ours, and we
    /// can't remember them. So this keeps what each record was based on.
    static func setWriter(_ db: SQLite, _ writer: String) throws {
        let old = try db.scalar("SELECT value FROM sync_state WHERE name='writer'")
        if old == writer { return }
        if let old {
            try make(db)
            var files = [String: [Envelope]](), bases = [String: Envelope]()
            func read(_ table: String, _ action: @escaping (String, Envelope) -> Void) throws {
                try db.run("SELECT name||char(10)||envelope FROM \(table) ORDER BY rowid") { row in
                    let row = row.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
                    guard let version = Envelope(row[1]) else { throw JournalError.database }
                    action(row[0], version)
                }
            }
            try read("sync_file") { files[$0, default: []].append($1) }
            try read("sync_base") { bases[$0] = $1 }
            for name in Set(files.keys).union(bases.keys) {
                let last = SyncVersions(files: files[name] ?? [], base: bases[name], sent: []).last
                try db.run("INSERT OR REPLACE INTO sync_was (name,writer,base,last) VALUES (?,?,?,?)", [name, old, bases[name]?.batch ?? "", last?.batch ?? ""])
            }
        }
        try set(db, "writer", writer)
    }

    /// The record will start again at 1, because iCloud no longer has it. The
    /// new first version still has to say what it contains. A device that knows an
    /// older version from a file would take what was put back since for deleted.
    static func dropBase(_ db: SQLite, _ name: String? = nil) throws {
        try make(db)
        var rows = [(String, Envelope)]()
        try db.run("SELECT name||char(10)||envelope FROM sync_base WHERE name=coalesce(nullif(?,''),name)", [name ?? ""]) { row in
            let row = row.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
            if !["library", "group", "copy"].contains(SyncRecords.kind(row[0])), let version = Envelope(row[1]) { rows.append((row[0], version)) }
        }
        for (name, version) in rows {
            let old = try past(db, name), known = SyncVersions.batches(version)
            let all = old.filter { !known.contains($0) } + version.merged.filter { $0 != version.batch } + version.trail.map(\.batch)
            // And the text it had when both sides last agreed, on a line of its own.
            // Whoever still has that text can tell what was changed since.
            try db.run("INSERT OR REPLACE INTO sync_past (name,batches) VALUES (?,?)", [name, all.suffix(64).joined(separator: " ") + "\n" + SyncRecords.textHash(version.body)])
        }
        try db.run("DELETE FROM sync_base WHERE name=coalesce(nullif(?,''),name)", [name ?? ""])
    }
    static func past(_ db: SQLite, _ name: String) throws -> [String] {
        try db.scalar("SELECT batches FROM sync_past WHERE name=?", [name]).map(readPast)?.batches ?? []
    }
    static func readPast(_ row: String) -> (batches: [String], text: String?) {
        let lines = row.split(separator: "\n", omittingEmptySubsequences: false)
        return (lines[0].split(separator: " ").map(String.init), lines.count > 1 && !lines[1].isEmpty ? String(lines[1]) : nil)
    }

    /// The version iCloud holds is now the one we last merged.
    static func setBase(_ db: SQLite, _ name: String, _ cloud: Envelope, _ tag: String, keeping sent: [Envelope]) throws {
        // Without a tag, iCloud has lost the record. It gets a new one.
        if tag.isEmpty { try dropBase(db, name) }
        else { try db.run("INSERT OR REPLACE INTO sync_base (name,envelope,tag) VALUES (?,?,?)", [name, cloud.json, tag]) }
        try keepSent(db, name, sent)
        try db.run("DELETE FROM sync_inbox WHERE name=?", [name])
    }
    static func keepSent(_ db: SQLite, _ name: String, _ sent: [Envelope]) throws {
        if sent.isEmpty { return try db.run("DELETE FROM sync_sent WHERE name=?", [name]) }
        try db.run("DELETE FROM sync_sent WHERE name=? AND envelope NOT IN (\(sent.map { _ in "?" }.joined(separator: ",")))", [name] + sent.map(\.json))
    }

    // Something from iCloud had arrived here and wasn't combined yet, and iCloud's
    // own record of it is gone or has become another one. Nobody else may have the
    // text any more. So it waits beside the inbox, like a version from a file, and
    // is combined after what iCloud has for the same record.
    static func setAside(_ db: SQLite, _ name: String, _ json: String, _ marks: inout Record, careful: Bool, agreed: Bool, now: Int) throws {
        if ["library", "group"].contains(SyncRecords.kind(name)) { return }
        let batch: String
        switch SyncRecords.read(name, json) {
        case .known(let version):
            if SyncRecords.kind(name) == "copy" { return try receiveCopy(db, name, version) }
            batch = version.batch
        case .newer, .unknownKind:
            // For the next version of the app. It names no version we could look for.
            batch = SyncRecords.parse(json)?["batch"] as? String ?? SyncRecords.hash(json)
        case .damaged: return
        }
        // The version both sides had goes with it. Without it, every paragraph
        // that was changed since would be here twice.
        func stored(_ sql: String) throws -> [Envelope] {
            var found = [Envelope]()
            try db.run(sql, [name]) { if let version = Envelope($0) { found.append(version) } }
            return found
        }
        if let base = try stored("SELECT envelope FROM sync_base WHERE name=?").first,
           SyncVersions(files: try stored("SELECT envelope FROM sync_file WHERE name=? ORDER BY rowid"), base: base, sent: []).last?.batch == base.batch {
            for version in try [base] + stored("SELECT envelope FROM sync_sent WHERE name=? ORDER BY n,rowid") { try keepFile(db, name, version, now: now) }
        }
        try db.run("INSERT OR IGNORE INTO sync_import (name,batch,envelope,at) VALUES (?,?,?,CAST(? AS INTEGER))", [name, batch, json, String(now)])
        var mark = Record()
        // The rest of what was sent with it may be missing. Then it deletes nothing here.
        if careful { mark["careful"] = true }
        if !agreed { mark["ask"] = true }
        marks[name + " " + batch] = mark
    }

    /// Text that arrived and can't be combined. He can still read it.
    static func keepText(_ db: SQLite, _ name: String, _ body: Record, now: Int) throws {
        guard ["day", "chapter", "bookday"].contains(SyncRecords.kind(name)), body["gone"] as? Bool != true else { return }
        let rows = body["rows"] as? [Record]
        for (row, body) in rows?.map({ ($0, body.merging(["rows": [$0]]) { $1 }) }) ?? [(body, body)] where (row["text"] as? String)?.isEmpty == false {
            try db.run("INSERT INTO sync_copy (id,name,title,body,at,reason,opened) VALUES (?,?,?,?,?,'waiting',\(opened))",
                       [UUID().uuidString.lowercased(), name, row["title"] as? String ?? "", SyncRecords.json(body), String(now)])
        }
    }

    /// Text that the website replaced. It is only kept, never merged.
    static func receiveCopy(_ db: SQLite, _ name: String, _ cloud: Envelope) throws {
        let copy = cloud.body
        if let body = copy["body"] as? Record {
            try db.run("""
                INSERT INTO sync_copy (id,name,title,body,at,reason,opened) VALUES (?,?,?,?,?,?,\(opened))
                ON CONFLICT (id) DO UPDATE SET name=excluded.name,title=excluded.title,body=excluded.body,at=excluded.at,reason=excluded.reason
                """, [copy.field("id"), copy.field("of"), copy.field("title"), SyncRecords.json(body), String(copy["at"] as? Int ?? 0), copy.field("reason")])
        }
        // Without its text, the browser that made it has let it go. Ours goes
        // when its own thirty days are over.
        try db.run("DELETE FROM sync_inbox WHERE name=?", [name])
    }
    static let opened = "coalesce((SELECT CAST(value AS INTEGER) FROM sync_state WHERE name='opened'),0)"

    // The clock alone doesn't decide. A date set a year ahead for one minute
    // must not remove anything.
    static func prune(_ db: SQLite, now: Int, today: String) throws {
        if try db.scalar("SELECT value FROM sync_state WHERE name='openedDate'") != today {
            try set(db, "opened", db.scalar("SELECT \(opened)+1"))
            try set(db, "openedDate", today)
        }
        try db.run("""
            DELETE FROM sync_copy WHERE at<CAST(? AS INTEGER) AND opened<=\(opened)-30
            AND name NOT IN (SELECT json_extract(body,'$.of') FROM sync_note)
            """, [String(now - 30 * 86_400_000)])
    }

    /// An update may know what to do with a document this version had to put aside.
    static let version = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? ""

    /// The kind of device, for "from your iPad".
    static let device: String = {
        #if os(iOS)
        let model = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? {
            var info = utsname()
            uname(&info)
            return withUnsafeBytes(of: info.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        }()
        return model.hasPrefix("iPad") ? "ipad" : "iphone"
        #else
        return "mac"
        #endif
    }()
}

/// The sync_state table, read once.
struct SyncSettings {
    typealias Record = Journal.Record
    private var values = [String: String]()
    let now: Int
    let waiting: Record
    private let stops: Record, answers: Record

    init(_ db: SQLite, _ clock: Clock) throws {
        var values = [String: String]()
        if try SyncTables.exist(db) {
            try db.run("SELECT name||char(10)||value FROM sync_state") { row in
                let row = row.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
                values[row[0]] = row[1]
            }
        }
        self.values = values
        now = Int(clock.now().timeIntervalSince1970 * 1000)
        func record(_ name: String) -> Record { values[name].flatMap { SyncRecords.parse($0) } ?? [:] }
        (waiting, stops, answers) = (record("waiting"), record("stopped"), record("answers"))
    }
    subscript(_ name: String) -> String? { values[name] }
    func record(_ name: String) -> Record { values[name].flatMap { SyncRecords.parse($0) } ?? [:] }
    var enabled: Bool { values["enabled"] == "1" }
    var pause: PauseReason? { values["pause"].flatMap(PauseReason.init) }

    /// Why this record can't go on, until either side of it changes.
    func stopped(_ name: String) -> Record? { stops[name] as? Record }
    /// What he said about a deletion, for this version only.
    func answer(_ name: String, _ cloud: Envelope) -> String? {
        guard let answer = answers[name] as? Record, answer["v"] as? String == cloud.hash else { return nil }
        return answer["do"] as? String
    }
}

extension SyncLibrary {
    struct Earlier {
        var bodies = [String: () -> Record?]()
        // When each was here: 0 is now, and a higher number is longer ago.
        // Empty if only the text is known.
        var places = [String: [Int]]()
    }
    /// Earlier versions of one page or chapter, by the hash of their text.
    func earlier(_ name: String) throws -> Earlier {
        var found = Earlier(), age = 1
        if let here = try body(name), here["gone"] as? Bool != true { found.places[SyncRecords.textHash(here)] = [0] }
        let key = SyncRecords.key(name), chapter = name.hasPrefix("chapter.")
        let book = try chapter ? (body(name)?["book"] as? String ?? envelope(name)?.body["book"] as? String) : nil
        func add(_ document: Record, _ book: String?) {
            guard let text = document["text"] as? String, !text.isEmpty else { return }
            let hash = SyncRecords.hash(text)
            found.places[hash, default: []].append(age)
            if found.bodies[hash] == nil { found.bodies[hash] = { chapter ? SyncRecords.chapterBody(book ?? "", document) : SyncRecords.dayBody(document) } }
        }
        // The newest first. The first one found is the one that is used.
        if chapter, let book {
            try db.run("""
                SELECT c.value FROM project_revisions r, json_each(r.body,'$.chapters') c
                WHERE r.id=? AND json_extract(c.value,'$.id')=? ORDER BY r.revision DESC
                """, [book, key], skipInvalidUTF8: true) {
                if let row = SyncRecords.parse($0) { add(row, book) }
                age += 1
            }
        } else if !chapter {
            try db.run("SELECT body FROM revisions WHERE day=? ORDER BY revision DESC", [key], skipInvalidUTF8: true) {
                if let row = SyncRecords.parse($0) { add(row, nil) }
                age += 1
            }
        }
        try db.run("SELECT body FROM sync_copy WHERE name=? ORDER BY at DESC", [name]) { row in
            guard let copy = SyncRecords.parse(row) else { return }
            let hash = SyncRecords.textHash(copy)
            if found.places[hash] == nil { found.places[hash] = [] }
            if found.bodies[hash] == nil { found.bodies[hash] = { copy } }
        }
        if try db.scalar("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_root'") != nil {
            try db.run("SELECT body FROM sync_root WHERE name=?", [name]) { if let row = SyncRecords.parse($0) { add(row, book) } }
        }
        return found
    }
    func root(_ name: String) throws -> String? {
        guard try db.scalar("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_root'") != nil else { return nil }
        return try db.scalar("SELECT text FROM sync_root WHERE name=? AND text<>''", [name])
    }
}
