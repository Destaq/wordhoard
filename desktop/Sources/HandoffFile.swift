import Foundation

// "Send to another device": the whole journal in one file, for two devices
// that don't share an iCloud. The other device merges it with the same code.
//
// Nobody puts files in order. Two devices can both write version 6, and an old
// file can be opened again. So every version that was written to a file or
// merged from one is kept here, and only a version that both sides are known
// to have had can be the one they are compared with.

enum HandoffProblem: Error, Equatable {
    case damaged        // cut off on the way, or no file of ours
    case newer          // made by a later version of the app
    case otherLibrary   // both journals are in iCloud already, and not in the same one
}

struct HandoffFile {
    typealias Record = Journal.Record
    static let mark = "wordhoard-handoff"
    var library = "", inCloud = false, from = "", at = 0, days = 0, books = 0
    var rows = [(name: String, version: Envelope)]()

    /// A line for the header, and then a line with a name and an envelope for each record.
    func data() throws -> Data {
        var body = Data()
        for (name, version) in rows { body.append(Data("\(name) \(version.json)\n".utf8)) }
        let header: Record = ["file": Self.mark, "format": 1, "library": library, "inCloud": inCloud, "from": from, "at": at, "days": days, "books": books,
                              "count": rows.count, "hash": SyncRecords.hash(body)]
        return Data((try SyncRecords.json(header) + "\n").utf8) + body
    }

    /// Reads the file whole, or not at all. A document that is missing or
    /// damaged could hold the paragraph that another one lost.
    init(_ data: Data) throws {
        let end = data.firstIndex(of: 10) ?? data.endIndex, body = data[end...].dropFirst()
        guard let header = SyncRecords.parse(data[..<end]), header["file"] as? String == Self.mark, let format = header["format"] as? Int else { throw HandoffProblem.damaged }
        if format > 1 { throw HandoffProblem.newer }
        guard let library = header["library"] as? String, (try? Journal.identifier(library)) != nil, let count = header["count"] as? Int,
              header["hash"] as? String == SyncRecords.hash(Data(body)) else { throw HandoffProblem.damaged }
        (self.library, inCloud) = (library, header["inCloud"] as? Bool ?? false)
        (from, at) = (header["from"] as? String ?? "", header["at"] as? Int ?? 0)
        (days, books) = (header["days"] as? Int ?? 0, header["books"] as? Int ?? 0)
        var names = Set<String>()
        for line in body.split(separator: 10) {
            guard let space = line.firstIndex(of: 32), let name = String(data: line[..<space], encoding: .utf8),
                  let json = String(data: line[line.index(after: space)...], encoding: .utf8), names.insert(name).inserted else { throw HandoffProblem.damaged }
            switch SyncRecords.read(name, json) {
            case .known(let version): rows.append((name, version))
            case .damaged: throw HandoffProblem.damaged
            case .newer, .unknownKind: throw HandoffProblem.newer
            }
        }
        guard rows.count == count else { throw HandoffProblem.damaged }
    }
    init() {}
}

/// What this device has had of one record, oldest first. Each version was the
/// state of the document here at some time, or went into it.
struct SyncVersions {
    struct Row { let version: Envelope; var known: Set<String> }
    private(set) var rows = [Row]()
    let known: Set<String>          // every batch that is part of what is here

    init(files: [Envelope], base: Envelope?, sent: [Envelope]) {
        rows = files.map(Self.row)
        if let base {
            // iCloud's version comes last only if it is known to follow the last file.
            let own = Self.row(base), after = rows.last.map { own.known.contains($0.version.batch) } ?? true
            rows.insert(own, at: after ? rows.count : 0)
        }
        rows = Self.whole(rows)
        known = (rows + sent.map(Self.row)).reduce(into: []) { $0.formUnion($1.known) }
    }
    private static func row(_ version: Envelope) -> Row { Row(version: version, known: batches(version)) }
    /// A version contains all that is in the ones it was made of, also where it
    /// doesn't name it. Without that, two sides that share such an older version
    /// seem to have nothing in common, and what was deleted comes back.
    private static func whole(_ rows: [Row]) -> [Row] {
        var rows = rows, grew = true
        while grew {
            grew = false
            for i in rows.indices {
                for other in rows where rows[i].known.contains(other.version.batch) && !other.known.isSubset(of: rows[i].known) {
                    rows[i].known.formUnion(other.known)
                    grew = true
                }
            }
        }
        return rows
    }
    static func batches(_ version: Envelope) -> Set<String> { Set(version.trail.map(\.batch) + version.merged + [version.batch]) }

    var last: Envelope? { rows.last?.version }

    enum Common { case nothing, version(Envelope), several }
    /// The newest version that both have had. Two that don't know each other
    /// are no answer, and neither is an older one when a newer one is only
    /// known by name: with either, something put back since could be deleted.
    func common(with cloud: Envelope, and proved: String? = nil) -> Common {
        let theirs = SyncVersions.batches(cloud).union(proved.map { [$0] } ?? []), shared = known.intersection(theirs)
        if shared.isEmpty { return .nothing }
        let whole = rows.filter { shared.contains($0.version.batch) && shared.isSubset(of: $0.known) }
        let newest = whole.filter { row in !whole.contains { $0.version.batch != row.version.batch && $0.known.contains(row.version.batch) } }
        return Set(newest.map(\.version.batch)).count == 1 ? .version(newest[0].version) : .several
    }
    /// True if it contains all that is here. The newest versions decide: a long
    /// list no longer names the oldest.
    func isPart(of cloud: Envelope) -> Bool {
        let theirs = SyncVersions.batches(cloud)
        return rows.allSatisfy { row in
            theirs.contains(row.version.batch) || rows.contains { $0.version.batch != row.version.batch && $0.known.contains(row.version.batch) }
        }
    }
    /// True if the other side holds a version of ours that we can't remember.
    /// This journal was then put back from an older copy, or it is a copy itself.
    func forgot(_ cloud: Envelope, writers: Set<String>) -> Bool {
        writers.contains { writer in cloud.trail.last { $0.writer == SyncAncestry.short(writer) }.map { !known.contains($0.batch) } ?? false }
    }

    /// Everything the next version has to say it contains.
    /// `past`: what it was made of before iCloud lost it.
    static func merged(_ versions: SyncVersions?, _ base: Envelope?, _ past: [String] = []) -> [String] {
        let known = base.map(batches) ?? [], old = past.filter { !known.contains($0) } + (base?.merged ?? [])
        return old + (versions?.rows.map(\.version.batch) ?? []).filter { !old.contains($0) && $0 != base?.batch }
    }

    /// For a document that came in a file.
    func compare(_ cloud: Envelope, writers: Set<String>, hash: String) -> SyncAncestry.Answer {
        func answer(_ verdict: SyncAncestry.Verdict, _ base: Envelope? = nil) -> SyncAncestry.Answer { SyncAncestry.Answer(verdict: verdict, base: base, sent: []) }
        // Older than what is here.
        if known.contains(cloud.batch) { return answer(.ignore) }
        let common = common(with: cloud)
        if forgot(cloud, writers: writers) {
            if case .version(let version) = common, version.batch == last?.batch, version.hash == hash { return answer(.base, version) }
            return answer(.none)
        }
        return switch common {
        case .version(let version): answer(.base, version)
        case .several: answer(.none)
        case .nothing: answer(.otherLine)
        }
    }
    /// For one from iCloud. A file may have brought both sides closer together.
    func compare(_ cloud: Envelope, writers: Set<String>, after answer: SyncAncestry.Answer) -> SyncAncestry.Answer {
        if answer.verdict == .ignore || answer.verdict == .otherLibrary { return answer }
        var all = self, next = answer
        // A file that came first already contained this one. With an older
        // version to compare with, something put back since would go again.
        if known.contains(cloud.batch) { (next.verdict, next.base) = (.base, cloud); return next }
        guard answer.verdict != .none else { return answer }
        // An upload of ours that arrived, though its answer didn't.
        if let base = answer.base, !rows.contains(where: { $0.version.batch == base.batch }) { all.rows = Self.whole(all.rows + [Self.row(base)]) }
        // Its trail may no longer reach back that far. iCloud's own order proves it.
        switch all.common(with: cloud, and: answer.base?.batch) {
        case .nothing: return answer
        case .version where answer.verdict == .otherLine && forgot(cloud, writers: writers), .several: (next.verdict, next.base) = (.none, nil)
        case .version(let version): (next.verdict, next.base) = (.base, version)
        }
        return next
    }
}

extension SyncTables {
    static func keepFile(_ db: SQLite, _ name: String, _ version: Envelope, now: Int) throws {
        try db.run("INSERT OR IGNORE INTO sync_file (name,batch,envelope,at) VALUES (?,?,?,CAST(? AS INTEGER))", [name, version.batch, version.json, String(now)])
    }
    /// Three months of them, and always the newest five of each.
    static func pruneFiles(_ db: SQLite, now: Int) throws {
        try db.run("""
            DELETE FROM sync_file WHERE at<CAST(? AS INTEGER) AND rowid NOT IN (
                SELECT rowid FROM (SELECT rowid,row_number() OVER (PARTITION BY name ORDER BY rowid DESC) AS place FROM sync_file) WHERE place<=5)
            """, [String(now - 90 * 86_400_000)])
    }
    static func dropImport(_ db: SQLite, _ name: String, _ batch: String) throws {
        try db.run("DELETE FROM sync_import WHERE name=? AND batch=?", [name, batch])
    }
}

extension Journal {
    /// The journal as one file. `left` names what can't be read here and
    /// therefore isn't in it, with everything it exchanged text with.
    func writeHandoff(writer: String) throws -> (data: Data, left: [String]) {
        _ = try Self.identifier(writer)
        try makeSyncTables()
        return try consistent { db in
            let settings = try SyncSettings(db, clock), library = try SyncLibrary(self, db, writer: writer)
            try library.countParts()
            var file = HandoffFile(), fresh = [(String, Envelope)](), parts = [String: Record]()
            for (name, row) in library.parts where library.isSent(row.part) { parts[name] = row.part.record }
            file.library = settings["library"] ?? UUID().uuidString.lowercased()
            file.inCloud = library.base["library"] != nil
            (file.from, file.at) = (settings["place"] ?? SyncTables.device, settings.now)
            let batch = UUID().uuidString.lowercased(), today = clock.localDate(), names = Set(library.hashes.keys).union(parts.keys)
            func body(_ name: String) throws -> Record? { try parts[name] ?? library.body(name) }
            let left = try library.linked(to: library.damaged, among: names, body)
            for name in names.subtracting(left).sorted() {
                guard let body = try body(name) else { continue }
                let versions = library.versions(name), last = versions.last, hash = try parts[name] == nil ? library.hashes[name] ?? "" : SyncRecords.bodyHash(body)
                if let last, last.hash == hash {
                    file.rows.append((name, last))
                    // iCloud's version goes into a file for the first time.
                    fresh.append((name, last))
                    continue
                }
                let sender = SyncAncestry.Sender(library: file.library, writer: writer, from: file.from, at: file.at, day: today, batch: batch)
                let next = try SyncAncestry.nextVersion(body, last, unanswered: [], sender, root: last == nil ? library.root(name) : nil,
                                                        above: versions.highest(library.sent(name)), merged: SyncVersions.merged(versions, last, library.past[name] ?? []))
                file.rows.append((name, next))
                fresh.append((name, next))
            }
            file.days = file.rows.count { $0.name.hasPrefix("day.") }
            file.books = file.rows.count { $0.name.hasPrefix("book.") }
            let data = try file.data()
            return { db in
                try library.keepFindings()
                for (name, version) in fresh { try SyncTables.keepFile(db, name, version, now: settings.now) }
                try SyncTables.pruneFiles(db, now: settings.now)
                try SyncTables.setWriter(db, writer)
                try SyncTables.set(db, "library", file.library)
                Checkpoint.hit("handoff.written")
                return (data, left.sorted())
            }
        }
    }

    /// Puts a file beside the inbox. The page combines it like anything from
    /// iCloud. Returns how many documents have something new.
    func takeHandoff(_ data: Data, writer: String) throws -> Int {
        _ = try Self.identifier(writer)
        let file = try HandoffFile(data)
        try makeSyncTables()
        if try syncValue("fileCopy") == nil { try copyBeforeSync("before-file") }
        let db = try SQLite(path)
        try db.transaction {
            try checkIdentity(db)
            let settings = try SyncSettings(db, clock), library = try SyncLibrary(self, db, writer: writer), mine = settings["library"]
            if library.base["library"] != nil {
                if file.inCloud, file.library != mine { throw HandoffProblem.otherLibrary }
            } else if !settings.enabled {
                // Two journals that have never met. Both sides have to choose
                // the same one, whichever file is opened first.
                let next = mine == nil || file.inCloud ? file.library : min(mine ?? "", file.library)
                if next != mine { try SyncTables.set(db, "library", next) }
            }
            try SyncTables.setWriter(db, writer)
            try SyncTables.set(db, "fileCopy", "1")
            var kept = settings.record("kept")
            for (name, version) in file.rows {
                // Whoever opens the file wants what is in it, also where the same
                // version waits for his answer to the first question.
                let key = name + " " + version.batch
                if let mark = kept[key] as? Record, mark["ask"] != nil {
                    kept[key] = mark.filter { $0.key != "ask" }
                    try SyncTables.set(db, "kept", SyncRecords.json(kept))
                }
                // One that contains what still waits here takes its place.
                let known = SyncVersions.batches(version)
                for old in try library.stored("SELECT batch FROM sync_import WHERE name=?", [name]) where old != version.batch && known.contains(old) {
                    try SyncTables.dropImport(db, name, old)
                }
                if library.versions(name).known.contains(version.batch) { continue }
                try db.run("INSERT OR IGNORE INTO sync_import (name,batch,envelope,at) VALUES (?,?,?,CAST(? AS INTEGER))", [name, version.batch, version.json, String(settings.now)])
            }
            Checkpoint.hit("handoff.taken")
        }
        _ = try sortInbox()
        return try importsWaiting()
    }
    /// Lets the page combine it, until nothing is left that can be. For a device
    /// without iCloud. With it, a pass does the same.
    func combineHandoff(_ merge: @Sendable () async -> MergeAnswer) async throws -> Int {
        var refusals = 0
        while try sortInbox().ready > 0, refusals < 50 {
            switch await merge() {
            case .applied: refusals = 0
            case .busy, .noPage: return try importsWaiting()
            case .refused: refusals += 1
            }
        }
        return try importsWaiting()
    }
    func importsWaiting() throws -> Int { Int(try reading { try SyncTables.exist($0) ? $0.scalar("SELECT count(*) FROM sync_import") : nil } ?? "") ?? 0 }

    /// Remembers both versions of what was merged from a file. If two devices
    /// open each other's files, both arrive at the same text, and give that
    /// version the same name without having to ask.
    func keepMerged(_ db: SQLite, _ items: [SyncInbox.Candidate], _ before: SyncLibrary, _ settings: SyncSettings) throws {
        if items.isEmpty { return }
        let library = try SyncLibrary(self, db, writer: before.writer)
        for item in items {
            let name = item.name, versions = before.versions(name), old = versions.last
            try SyncTables.keepFile(db, name, item.cloud, now: settings.now)
            try SyncTables.dropImport(db, name, item.cloud.batch)
            guard let old, old.hash == item.hereHash else { continue }  // Changed here since. The next file will have it.
            let part = library.parts[name]?.part.record
            // The same as the one in the file is still a new version if that one
            // knows less. Under its old name, nobody else would look at it again.
            guard let hash = try part.map(SyncRecords.bodyHash) ?? library.hashes[name], hash != item.cloud.hash || !versions.isPart(of: item.cloud),
                  let body = try part ?? library.body(name) else { continue }
            let mark = SyncRecords.hash(([name, hash] + [old.batch, item.cloud.batch].sorted()).joined(separator: "\n")), at = Array(mark)
            let batch = "\(String(at[0..<8]))-\(String(at[8..<12]))-4\(String(at[13..<16]))-8\(String(at[17..<20]))-\(String(at[20..<32]))"
            let sender = SyncAncestry.Sender(library: item.cloud.library, writer: before.writer, from: settings["place"] ?? SyncTables.device, at: settings.now,
                                             day: clock.localDate(), batch: batch)
            let both = SyncVersions(files: versions.rows.map(\.version) + [item.cloud], base: nil, sent: [])
            try SyncTables.keepFile(db, name, SyncAncestry.nextVersion(body, item.cloud, unanswered: [], sender, above: both.highest(before.sent(name)),
                                                                      merged: SyncVersions.merged(both, item.cloud)), now: settings.now)
        }
    }
}

extension SyncVersions {
    /// One above this can't be mistaken for any version held here.
    func highest(_ sent: [Envelope]) -> Int { (rows.map(\.version) + sent).map(\.n).max() ?? 0 }
}
