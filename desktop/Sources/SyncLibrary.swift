import Foundation

// The hashes of unchanged rows. Writing down a whole novel to see that
// nothing changed would cost more than the sync itself.
struct SyncMemory: Sendable {
    struct Row: Sendable {
        let key: String
        var hashes = [String: String]()
        // A day that was only opened. It is sent only if iCloud has it already.
        var blank = false
    }
    var rows = [String: Row]()
    // Closed days whose words were all found in somebody's part, by row.
    var counted = [String: String]()
}

// Rows are read as text with a known number of short fields in front, so a
// manuscript isn't escaped a second time just to read its key.
private func fields(_ row: String, _ count: Int) -> [String] {
    row.split(separator: "\n", maxSplits: count - 1, omittingEmptySubsequences: false).map(String.init)
}

/// Everything here as the records it would be. Nothing in it is written back.
final class SyncLibrary {
    typealias Record = Journal.Record
    struct Base { let line: String, n: Int, hash: String, tag: String, book: String?, gone: Bool, open: Bool, batch: String }
    struct PartRow { var part: Part, live: Places? = nil, shown: SyncParts.Shown? = nil }

    let db: SQLite
    let journal: Journal
    let today: String
    let writer: String
    private(set) var hashes = [String: String]()
    // Rows that can't be read whole. They are never sent.
    private(set) var damaged = Set<String>()
    private(set) var base = [String: Base]()
    private(set) var pairs = [String: [Any]]()
    private(set) var gone = [String: Record]()
    private(set) var newlyGone = [String: Record]()
    private(set) var sentNames = Set<String>()
    private(set) var files = [String: [Envelope]]()     // versions from files and in files, oldest first
    var parts = [String: PartRow]()
    var changedParts = Set<String>()
    private(set) var entryRows = [String: String]()
    private(set) var projectRows = [String: String]()
    private var bodies = [String: Record]()
    private var projects = [String: Record]()
    private var owners = [String: String]()
    private var sentRows = [String: [Envelope]]()
    private var bases = [String: Envelope]()
    private var was = [String: [(writer: String, base: String, last: String)]]()
    private(set) var past = [String: [String]]()    // what each record was made of before iCloud lost it
    private(set) var agreed = [String: String]()    // the hash of its text at that time

    init(_ journal: Journal, _ db: SQLite, writer: String) throws {
        (self.journal, self.db, self.writer) = (journal, db, writer)
        today = try journal.writingDay(db)
        try db.run("""
            SELECT json_array(name,json_extract(envelope,'$.line'),json_extract(envelope,'$.n'),json_extract(envelope,'$.trail[#-1][1]'),
                tag,json_extract(envelope,'$.body.book'),json_extract(envelope,'$.body.gone'),json_extract(envelope,'$.body.open'),json_extract(envelope,'$.batch')) FROM sync_base
            """) { row in
            guard let v = (try? JSONSerialization.jsonObject(with: Data(row.utf8))) as? [Any], v.count == 9, let name = v[0] as? String,
                  let line = v[1] as? String, let n = v[2] as? Int, let hash = v[3] as? String, let tag = v[4] as? String, let batch = v[8] as? String
            else { throw JournalError.database }
            self.base[name] = Base(line: line, n: n, hash: hash, tag: tag, book: v[5] as? String, gone: v[6] as? Int == 1, open: v[7] as? Int == 1, batch: batch)
        }
        try db.run("SELECT DISTINCT name FROM sync_sent") { self.sentNames.insert($0) }
        try db.run("SELECT name||char(10)||envelope FROM sync_file ORDER BY rowid") { row in
            let row = fields(row, 2)
            guard let version = Envelope(row[1]) else { throw JournalError.database }
            self.files[row[0], default: []].append(version)
        }
        try db.run("SELECT name||char(10)||body FROM sync_pair") { row in
            let row = fields(row, 2)
            self.pairs[row[0]] = (try? JSONSerialization.jsonObject(with: Data(row[1].utf8))) as? [Any] ?? []
        }
        try db.run("SELECT name||char(10)||body FROM sync_gone") { row in
            let row = fields(row, 2)
            self.gone[row[0]] = SyncRecords.parse(row[1])
        }
        try db.run("SELECT day||char(10)||writer||char(10)||coalesce(live,'')||char(10)||coalesce(shown,'')||char(10)||body FROM sync_part") { row in
            let row = fields(row, 5)
            guard let body = SyncRecords.parse(row[4]) else { throw JournalError.database }
            let part = Part(body)
            self.parts[part.name] = PartRow(part: part, live: SyncRecords.parse(row[2]).map { Places($0) }, shown: SyncParts.Shown(SyncRecords.parse(row[3])))
        }
        if try db.scalar("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_was'") != nil {
            try db.run("SELECT name||char(10)||writer||char(10)||base||char(10)||last FROM sync_was") { row in
                let row = fields(row, 4)
                self.was[row[0], default: []].append((row[1], row[2], row[3]))
            }
        }
        if try db.scalar("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_past'") != nil {
            try db.run("SELECT name||char(10)||batches FROM sync_past") { row in
                let row = fields(row, 2)
                (self.past[row[0]], self.agreed[row[0]]) = SyncTables.readPast(row[1])
            }
        }
        try readDocuments()
        try readSettings()
        findDeleted()
    }

    // MARK: Reading

    private func remember(_ key: String, _ row: String, _ write: () throws -> SyncMemory.Row) rethrows -> SyncMemory.Row {
        let digest = SyncRecords.hash(row)
        if let known = journal.syncMemory.withLock({ $0.rows[key] }), known.key == digest { return known }
        let fresh = try write(), made = SyncMemory.Row(key: digest, hashes: fresh.hashes, blank: fresh.blank)
        journal.syncMemory.withLock { $0.rows[key] = made }
        return made
    }
    // Two versions kept side by side matter only while both lines are there.
    private func pairs(in text: Any?, _ name: String) -> [Any] {
        guard let all = pairs[name], !all.isEmpty, let text = text as? String else { return [] }
        let lines = Set(text.utf8.split(separator: 10).map { SyncRecords.hash(Data($0.last == 13 ? $0.dropLast() : $0)) })
        return all.filter { pair in
            guard let pair = pair as? Record, let a = pair["a"] as? String, let b = pair["b"] as? String else { return false }
            return lines.contains(a) && lines.contains(b)
        }
    }
    private func pairKey(_ names: [String]) -> String {
        names.compactMap { name in pairs[name].flatMap { try? SyncRecords.json($0) } }.joined()
    }

    private func dayBody(_ day: String, _ row: String) throws -> (Record, Bool) {
        let entry = try Journal.entry(journal.decode(row))
        guard entry["date"] as? String == day else { throw JournalError.invalid }
        let blank = journal.placeholder(entry) && (entry["survivors"] as? Record)?.isEmpty != false
        return (SyncRecords.dayBody(entry, pairs: pairs(in: entry["text"], "day." + day)), blank)
    }
    private func projectBodies(_ project: Record) throws -> [String: Record] {
        let id = try project.field("id")
        var result = ["book." + id: SyncRecords.bookBody(project)]
        for chapter in SyncRecords.chapters(project) {
            let name = try "chapter." + chapter.field("id")
            result[name] = SyncRecords.chapterBody(id, chapter, pairs: pairs(in: chapter["text"], name))
        }
        return result
    }
    func project(_ id: String) throws -> Record {
        if let known = projects[id] { return known }
        guard let row = projectRows[id] else { throw JournalError.invalid }
        // Unlike a page that opens a book, accept nothing that needs repair. A
        // chapter without its word credit must not replace the one in iCloud.
        let project = try Journal.project(journal.decode(row))
        guard project["id"] as? String == id else { throw JournalError.invalid }
        projects[id] = project
        return project
    }

    private func readDocuments() throws {
        try db.run("SELECT day||char(10)||body FROM entries WHERE typeof(body)='text'", skipInvalidUTF8: true) { row in
            let row = fields(row, 2)
            self.entryRows[row[0]] = row[1]
        }
        try db.run("SELECT id||char(10)||body FROM projects WHERE typeof(body)='text'", skipInvalidUTF8: true) { row in
            let row = fields(row, 2)
            self.projectRows[row[0]] = row[1]
        }
        for (day, row) in entryRows {
            let name = "day." + day
            do {
                let known = try remember(name, row + pairKey([name])) {
                    let (body, blank) = try dayBody(day, row)
                    return SyncMemory.Row(key: "", hashes: [name: try SyncRecords.bodyHash(body)], blank: blank)
                }
                if !known.blank || base[name] != nil || files[name] != nil { hashes[name] = known.hashes[name] }
            } catch { damaged.insert(name) }
        }
        for (id, row) in projectRows {
            let name = "book." + id
            do {
                let known = try remember(name, row + (pairs.isEmpty ? "" : pairKey(pairs.keys.sorted()))) {
                    SyncMemory.Row(key: "", hashes: try projectBodies(project(id)).mapValues { try SyncRecords.bodyHash($0) })
                }
                for (name, hash) in known.hashes {
                    // Two manuscripts with one chapter can't both own its record.
                    if hashes[name] != nil { damaged.insert(name) }
                    hashes[name] = hash
                    if name != "book." + id { owners[name] = id }
                }
            } catch {
                damaged.insert(name)
                for (chapter, known) in base where known.book == id { damaged.insert(chapter) }
                for (chapter, known) in files where known.last?.body["book"] as? String == id { damaged.insert(chapter) }
            }
        }
        var drafts = [Record](), broken = Set<String>()
        try db.run("SELECT day||char(10)||projectId||char(10)||body FROM day_drafts WHERE typeof(body)='text' ORDER BY day,projectId,rowid",
                   skipInvalidUTF8: true) { row in
            let row = fields(row, 3)
            if let draft = try? Journal.dayDraft(self.journal.decode(row[2])) { drafts.append(draft) }
            else { broken.insert("bookday.\(row[0]).\(row[1])") }
        }
        damaged.formUnion(broken)
        for (name, body) in SyncRecords.bookdayBodies(drafts) where !broken.contains(name) {
            bodies[name] = body
            hashes[name] = try SyncRecords.bodyHash(body)
        }
        for name in damaged { hashes[name] = nil }
    }

    private func readSettings() throws {
        if let goal = try journal.configuredGoal(db) { try add("goal", ["goal": goal]) }
        let earned = try journal.earned(db)
        if !earned.isEmpty { try add("badges", ["earned": earned]) }
    }
    private func add(_ name: String, _ body: Record) throws {
        bodies[name] = body
        hashes[name] = try SyncRecords.bodyHash(body)
    }

    // A chapter iCloud may have, missing from a manuscript that can be read
    // here, was deleted. Its record is written down once. Made again later from
    // a newer version, it would no longer say what was deleted.
    private func findDeleted() {
        func held(_ name: String) -> Record? { sent(name).last?.body ?? versions(name).last?.body }
        for name in Set(base.filter { $0.key.hasPrefix("chapter.") && !$0.value.gone }.keys).union(sentNames.union(files.keys).filter { $0.hasPrefix("chapter.") })
        where hashes[name] == nil && !damaged.contains(name) && gone[name] == nil {
            guard let last = held(name), let book = last["book"] as? String, hashes["book." + book] != nil else { continue }
            // Deleted elsewhere, kept here for an edit, and then deleted here as
            // well. The next file has to say so, or its list of chapters has a gap.
            if last["gone"] as? Bool == true { newlyGone[name] = last; continue }
            let known = held("book." + book), order = known?["order"] as? [String] ?? []
            let before = order.firstIndex(of: SyncRecords.key(name)).flatMap { $0 > 0 ? order[$0 - 1] : nil }
            newlyGone[name] = SyncRecords.goneBody(last, after: before)
        }
        gone = gone.filter { hashes[$0.key] == nil }.merging(newlyGone) { $1 }
        for (name, body) in gone where !damaged.contains(name) {
            hashes[name] = try? SyncRecords.bodyHash(body)
            bodies[name] = body
        }
    }

    // MARK: Looking things up

    func body(_ name: String) throws -> Record? {
        if let known = bodies[name] { return known }
        guard hashes[name] != nil else { return nil }
        let key = SyncRecords.key(name)
        if name.hasPrefix("day."), let row = entryRows[key] { bodies[name] = try dayBody(key, row).0 }
        else if let id = name.hasPrefix("book.") ? key : owners[name] { bodies.merge(try projectBodies(project(id))) { $1 } }
        return bodies[name]
    }
    func isLive(_ name: String) -> Bool { hashes[name] != nil && gone[name] == nil }
    func entry(_ day: String) throws -> Record? { try entryRows[day].map { try Journal.storedEntry(journal.decode($0)) } }

    func envelope(_ name: String) -> Envelope? {
        if let known = bases[name] { return known }
        guard base[name] != nil, let json = try? db.scalar("SELECT envelope FROM sync_base WHERE name=?", [name]) else { return nil }
        bases[name] = Envelope(json)
        return bases[name]
    }
    func sent(_ name: String) -> [Envelope] {
        guard sentNames.contains(name) else { return [] }
        if let known = sentRows[name] { return known }
        var rows = [Envelope]()
        try? db.run("SELECT envelope FROM sync_sent WHERE name=? ORDER BY rowid", [name]) { if let row = Envelope($0) { rows.append(row) } }
        sentRows[name] = rows
        return rows
    }
    /// Names this journal had on other devices, as they are in a trail. Only until
    /// something newer has arrived: from then on, those are devices like any other.
    func earlierNames(_ name: String, files: Bool = false) -> Set<String> {
        guard let was = was[name] else { return [] }
        let base = base[name]?.batch, last = versions(name).last?.batch
        return Set(was.filter { $0.last == last || !files && $0.base == base }.map { SyncAncestry.short($0.writer) })
    }
    func versions(_ name: String) -> SyncVersions {
        SyncVersions(files: files[name] ?? [], base: envelope(name), sent: files[name] == nil ? [] : sent(name))
    }
    func revision(_ name: String) -> Int {
        let key = SyncRecords.key(name)
        let row = name.hasPrefix("day.") ? entryRows[key] : projectRows[name.hasPrefix("book.") ? key : owners[name] ?? ""]
        return row.flatMap { try? journal.decode($0)["revision"] as? Int } ?? 0
    }

    // MARK: Words of each day

    /// The words of the given days, read from the text. Without days, of all.
    func placed(_ days: Set<String>? = nil) throws -> [String: Places] {
        var result = [String: Places]()
        func wanted(_ row: String) -> Bool {
            guard let days else { return true }
            return days.count > 8 || days.contains { row.utf8.count > 0 && row.contains("\"\($0)\"") }
        }
        for (day, row) in entryRows where wanted(row) && !damaged.contains("day." + day) {
            for (date, words) in try starts(journal.decode(row)) where days?.contains(date) != false {
                result[date, default: Places()].page = SyncParts.union([result[date]?.page ?? [:], words])
            }
        }
        for (id, row) in projectRows where wanted(row) && !damaged.contains("book." + id) {
            var book = [String: [WordSet]]()
            for chapter in try SyncRecords.chapters(project(id)) {
                for (date, words) in try starts(chapter) where days?.contains(date) != false { book[date, default: []].append(words) }
            }
            for (date, sets) in book { result[date, default: Places()].books[id] = SyncParts.union(sets) }
        }
        return result
    }

    // Where each eligible word was born, by day. The same rules as projection()
    // in the store, for every day at once.
    private func starts(_ doc: Record) throws -> [String: WordSet] {
        guard let runs = doc["origins"] as? [[Any]], let text = doc["tokens"] as? String, !text.isEmpty else { return [:] }
        let tokens = try Journal.tokenSpans(text, limit: (doc["text"] as? String)?.utf16.count ?? 0), ids = doc["ids"] as? [String: [Any]] ?? [:]
        var result = [String: WordSet](), i = 0, begin = 0, first = 0, birth: String?
        for j in stride(from: 0, to: tokens.count, by: 2) {
            while runs.indices.contains(i), let right = runs[i][1] as? Int, right <= tokens[j] { i += 1 }
            if begin == j {
                first = i
                birth = runs.indices.contains(i) && runs[i].count == 4 ? runs[i][3] as? String : nil
            }
            while birth != nil {
                guard runs.indices.contains(i), let right = runs[i][1] as? Int else { throw JournalError.invalid }
                if runs[i].count != 4 || runs[i][3] as? String != birth || runs[i][2] as? String == "legacy" || ids[String(i)] == nil { birth = nil }
                if right >= abs(tokens[j + 1]) { break }
                i += 1
            }
            if tokens[j + 1] < 0 { continue }
            if let birth, let pair = ids[String(first)], let key = pair[0] as? String, let start = pair[1] as? Int, let left = runs[first][0] as? Int {
                let offset = start + tokens[begin] - left
                if offset <= 1_000_000_000 { result[birth, default: [:]][key, default: []].append(offset) }
            }
            begin = j + 2
        }
        return result.mapValues { $0.mapValues { Array(Set($0)).sorted() } }
    }

    /// The words of a day that is still open, as the store has counted them.
    static func live(_ entry: Record, _ projects: some Sequence<Record>) -> Places {
        let day = entry["date"] as? String
        var places = Places(page: entry["live"] as? WordSet ?? [:])
        for project in projects where (project["credit"] as? Record)?["date"] as? String == day {
            let sets = SyncRecords.chapters(project).compactMap { chapter -> WordSet? in
                guard let credit = chapter["credit"] as? Record, credit["date"] as? String == day else { return nil }
                return credit["live"] as? WordSet
            }
            let words = SyncParts.union(sets)
            if !words.isEmpty, let id = project["id"] as? String { places.books[id] = words }
        }
        return places
    }

    func others(_ day: String) -> [Part] {
        parts.values.filter { $0.part.date == day && $0.part.writer != writer }.map(\.part)
    }
    func mine(_ day: String) -> PartRow? { parts["part.\(day).\(writer)"] }
    func set(_ row: PartRow) {
        if let old = parts[row.part.name], old.part == row.part, old.live == row.live, old.shown?.all == row.shown?.all, old.shown?.own == row.shown?.own { return }
        parts[row.part.name] = row
        changedParts.insert(row.part.name)
    }

    /// Brings this device's own parts up to date with what is here.
    func countParts() throws {
        let decoded = try entryRows.filter { day, row in
            !damaged.contains("day." + day) && !row.contains("\"survivors\":")
        }.map { try Journal.storedEntry(journal.decode($0.value)) }
        for entry in decoded {
            let day = try entry.field("date"), old = mine(day), modern = entry["tokens"] != nil || (entry["manuscripts"] as? Record)?.keys.contains { $0 != "legacy" } == true
            if !modern, day < today || !(entry["origins"] is [Any]) { continue }
            let books = try projectRows.filter { $0.value.contains("\"\(day)\"") && !damaged.contains("book." + $0.key) }.map { try project($0.key) }
            var part = Part(date: day, writer: writer, closed: false, places: SyncParts.openWords(Self.live(entry, books), old?.part, others(day)),
                            times: SyncParts.ownTimes(entry, writer: writer, old?.shown))
            // The day can be open again here after a journal was put back.
            if let old, old.part.closed { part = SyncParts.merge(old.part, part) }
            if old != nil || !part.isEmpty { set(PartRow(part: part, live: old?.live, shown: old?.shown)) }
        }
        try claimClosedDays()
        try growClosedParts()
    }

    /// A closed day of ours only rises: words nobody claims any more come back to us.
    func growClosedParts(_ now: [String: Places]? = nil) throws {
        let loose = parts.values.filter { row in
            row.part.writer == writer && row.live.map { !SyncParts.loose(row.part, $0, others(row.part.date)).isEmpty } == true
        }
        if loose.isEmpty { return }
        let now = try now ?? placed(Set(loose.map(\.part.date)))
        for var row in loose {
            guard let closing = row.live else { continue }
            row.part.places = SyncParts.closedWords(row.part, closing, now: now[row.part.date] ?? Places(), others(row.part.date))
            set(row)
        }
    }

    // Days closed before sync, or by a version of the app that knows nothing of it.
    private func claimClosedDays() throws {
        let known = journal.syncMemory.withLock { $0.counted }
        var open = [(day: String, key: String, entry: Record)]()
        for (day, row) in entryRows where day < today && !damaged.contains("day." + day) {
            let key = SyncRecords.hash(row)
            if known[day] == key { continue }
            let entry = try Journal.storedEntry(journal.decode(row))
            let all = parts.values.filter { $0.part.date == day }
            if entry["survivors"] == nil {
                // An open day with word addresses is about to be closed.
                if entry["tokens"] != nil { continue }
                if all.isEmpty { open.append((day, key, entry)) } else { journal.syncMemory.withLock { $0.counted[day] = key } }
                continue
            }
            let loose = Part(date: day, writer: "", closed: true, places: Places(page: entry["survivors"] as? WordSet ?? [:]))
            if all.isEmpty || SyncParts.missing(loose, writer: "", all.map(\.part)) != nil || mine(day).map({ !$0.part.closed }) == true { open.append((day, key, entry)) }
            else { journal.syncMemory.withLock { $0.counted[day] = key } }
        }
        if open.isEmpty { return }
        let now = try placed(open.count > 8 ? nil : Set(open.map(\.day)))
        for (day, _, entry) in open {
            let part = SyncParts.before(entry, now: now[day] ?? Places()), old = mine(day), others = others(day)
            if old == nil, others.isEmpty {
                if part != Part(date: day, writer: "before", closed: true) { set(PartRow(part: part)) }
                continue
            }
            var next = old?.part ?? Part(date: day, writer: writer, closed: true)
            if let old {
                next.times = SyncParts.ownTimes(entry, writer: writer, old.shown)
                if !old.part.closed, let closing = entry["survivors"] as? WordSet { next.places = SyncParts.kept(next.places, closing) }
            }
            if let more = SyncParts.missing(part, writer: writer, others + [next]) { next = SyncParts.merge(next, more) }
            next.closed = true
            if old != nil || !next.isEmpty { set(PartRow(part: next, live: old?.live, shown: old?.shown)) }
        }
    }

    // A row holds what was shown before anything was written here. Such a part says nothing.
    func isSent(_ part: Part) -> Bool {
        base[part.name] != nil || !part.isEmpty || part.legacy != nil || part.times.activeMs > 0 || part.times.breaks > 0 || part.writer == "before"
    }
    /// The parts this device should send: its own, and any that iCloud lost.
    func sendableParts() -> [String: Part] {
        parts.filter { name, row in isSent(row.part) && (row.part.writer == writer || row.part.writer == "before" || base[name] == nil || knowsMore(row.part)) }.mapValues(\.part)
    }
    /// Another device can have lost words of a closed day that a file brought here
    /// before it was set back to an older copy. Or its last account of a day was
    /// kept here while iCloud's copy was made anew, from an earlier one. Nobody
    /// else would ever send them.
    private func knowsMore(_ part: Part) -> Bool {
        guard let sent = envelope(part.name).map({ Part($0.body) }) else { return false }
        if part.closed, sent.closed { return SyncParts.missing(part, writer: part.writer, [sent]) != nil }
        return !sent.closed && SyncParts.merge(sent, part) != sent
    }

    /// Writes down parts and deleted chapters found along the way.
    func keepFindings() throws {
        for name in changedParts.sorted() {
            guard let row = parts[name] else { continue }
            let live = try row.live.map { try SyncRecords.json($0.record) } ?? "", shown = try row.shown.map { try SyncRecords.json($0.record) } ?? ""
            try db.run("INSERT OR REPLACE INTO sync_part (day,writer,body,live,shown) VALUES (?,?,?,nullif(?,''),nullif(?,''))",
                       [row.part.date, row.part.writer, SyncRecords.json(row.part.record), live, shown])
        }
        changedParts = []
        for (name, body) in newlyGone { try db.run("INSERT OR IGNORE INTO sync_gone (name,body) VALUES (?,?)", [name, SyncRecords.json(body)]) }
        for name in try stored("SELECT name FROM sync_gone") where gone[name] == nil { try db.run("DELETE FROM sync_gone WHERE name=?", [name]) }
    }
    func stored(_ sql: String, _ values: [String] = []) throws -> [String] {
        var rows = [String]()
        try db.run(sql, values) { rows.append($0) }
        return rows
    }

    // MARK: Links

    /// These, and every document that exchanged text with one of them.
    func linked(to start: Set<String>, among names: Set<String>, _ body: (String) throws -> Record?,
                others: (String) -> Record? = { _ in nil }) throws -> Set<String> {
        var stuck = start
        if stuck.isEmpty { return [] }
        var addresses = [String: Set<String>](), users = [String: Set<String>]()
        for name in names.union(stuck) {
            var keys = Set<String>()
            for body in [try body(name), envelope(name)?.body, files[name]?.last?.body, others(name)] {
                if let body { keys.formUnion(Self.addresses(body)) }
            }
            // A manuscript can't arrive without its new chapters, or without one that is
            // deleted in iCloud and came back here. Others would only take it off the list.
            if name.hasPrefix("book."), names.contains(name) {
                for id in try body(name)?["order"] as? [String] ?? []
                    where base["chapter." + id] == nil || envelope("chapter." + id)?.body["gone"] as? Bool == true { keys.insert("chapter " + id) }
            } else if name.hasPrefix("chapter."), base[name] == nil, let book = try body(name)?["book"] as? String,
                      base["book." + book] == nil { keys.insert("book " + book) }
            if name.hasPrefix("book."), base[name] == nil { keys.insert("book " + SyncRecords.key(name)) }
            addresses[name] = keys
            for key in keys { users[key, default: []].insert(name) }
        }
        var next = Array(stuck)
        while let name = next.popLast() {
            for key in addresses[name] ?? [] { for other in users.removeValue(forKey: key) ?? [] where stuck.insert(other).inserted { next.append(other) } }
        }
        return stuck
    }

    /// Documents that share any of these gave text to each other.
    static func addresses(_ body: Record) -> Set<String> {
        var keys = Set<String>()
        for pair in (body["ids"] as? [String: [Any]] ?? [:]).values { if let key = pair.first as? String { keys.insert(key) } }
        if body["page"] is Record { // a part
            for set in Part(body).places.all { keys.formUnion(set.keys) }
            if let other = body["other"] as? Record, let words = other["words"] as? Record { keys.formUnion(words.keys) }
        }
        if body["gone"] != nil, let id = body["id"] as? String {
            keys.insert("chapter " + id)
            if let from = (body["split"] as? Record)?["from"] as? String { keys.insert("chapter " + from) }
            for id in body["joinedIds"] as? [String] ?? [] { keys.insert("chapter " + id) }
        }
        return keys
    }
}
