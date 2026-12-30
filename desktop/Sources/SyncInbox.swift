import Foundation

// What arrived from iCloud, and what can be done with it now. It is worked out
// anew each time from the tables, so a crash or a late answer can't leave a
// half-made decision behind.
final class SyncInbox {
    typealias Record = Journal.Record

    struct Candidate {
        let name: String, cloud: Envelope, tag: String
        let answer: SyncAncestry.Answer
        let base: Record?               // the version both sides started from, if it can be proved
        let here: Record?
        let hereHash: String
        let revision: Int
        var keep = false                // nothing here may be deleted
        var file = false                // from a file, or kept from an earlier library
        var mark: String?               // the name it has among the ones that were kept
        var asks = false                // he hasn't agreed to combine it yet
        var item: [Any] { [file ? name + " " + cloud.batch : name, cloud.line, cloud.n, cloud.hash, answer.verdict.rawValue, answer.base?.line ?? "", answer.base?.n ?? 0,
                           base.map { (try? SyncRecords.bodyHash($0)) ?? "?" } ?? "", hereHash, revision, keep] }
        func with(base: Record?) -> Candidate {
            var next = Candidate(name: name, cloud: cloud, tag: tag, answer: answer, base: base, here: here, hereHash: hereHash, revision: revision)
            (next.keep, next.file, next.mark, next.asks) = (keep, file, mark, asks)
            return next
        }
    }

    let library: SyncLibrary
    let settings: SyncSettings
    private(set) var candidates = [String: Candidate]()
    private(set) var held = [String: String]()
    // Rows that need nothing from the page, and what to write for them.
    private(set) var settled = [(SQLite) throws -> Void]()
    private(set) var pause: PauseReason?
    private(set) var newer = false
    private(set) var unreadable = [String]()
    private(set) var questions = [Record]()
    private(set) var components = [[String]]()
    private(set) var names = Set<String>()
    private(set) var bodies = [String: Record]()    // everything readable that is still waiting
    private(set) var adopted: String?
    private(set) var ahead: Record?
    /// Without iCloud, or while it can't go on, what came in a file still can.
    private(set) var filesOnly = false
    /// Kept from a library that is gone, and the page can't combine it now. iCloud
    /// has nothing under that name, so what is here goes up meanwhile.
    var refusedKept: Set<String> {
        Set(candidates.values.filter { $0.mark != nil && !closed.contains($0.name) && ["refused", "size"].contains(held[$0.name]) }.map(\.name))
    }
    private(set) var masked = [String]()            // from a file, behind another version of the same record
    private var arriving = Set<String>()            // the rest of its upload isn't here yet
    /// Something was given up, so what depended on it can be looked at again.
    private(set) var parted = false
    // Rows of sync_import that iCloud sent before its library was lost.
    private var marks: Record?
    private var asked = Set<String>()
    private(set) var behind = Set<String>()         // of these, a later one than what is looked at now
    private var differ = Set<String>()              // and it says something else, before he has answered
    // Something is there under this name, and can't be looked at now.
    private var closed = Set<String>()
    private var uploading = false                   // another device hasn't sent all of it yet
    private var columns = [String: String]()
    private var waiting = Record()
    private var received = [String: Envelope]()     // what iCloud sent and can be read

    private let db: SQLite
    private var id: String

    init(_ library: SyncLibrary, _ settings: SyncSettings) throws {
        (self.library, self.settings, db) = (library, settings, library.db)
        id = settings["library"] ?? ""
        try survey()
        for item in candidates.values {
            guard let key = item.mark, var mark = marks?[key] as? Record else { continue }
            mark["held"] = held[item.name]
            marks?[key] = mark
        }
    }

    // One version of each record at a time, the oldest first. What iCloud has
    // sent for the same record goes before it.
    private func considerFiles(_ taken: [String: Envelope?]) throws {
        var rows = [(name: String, version: Envelope, mark: String?)](), seen = Set(taken.keys)
        let kept = settings.record("kept"), unasked = settings["first"] == nil
        var marks = Record()
        try db.run("SELECT name||char(10)||batch||char(10)||envelope FROM sync_import ORDER BY rowid") { row in
            let row = row.split(separator: "\n", maxSplits: 2, omittingEmptySubsequences: false).map(String.init)
            let name = row[0], key = name + " " + row[1]
            guard var mark = kept[key] as? Record else {
                guard let version = Envelope(row[2]) else { throw JournalError.database }
                if seen.insert(name).inserted { rows.append((name, version, nil)) } else { self.masked.append(name) }
                return
            }
            mark["held"] = nil
            defer { marks[key] = mark }
            // Only a newer version of the app can read it.
            guard case .known(let version) = SyncRecords.read(name, row[2]) else {
                self.closed.insert(name)
                return mark["held"] = "format"
            }
            // Whoever sent the one in iCloud had it as well.
            if let cloud = taken[name] ?? nil, SyncVersions.batches(cloud).contains(version.batch) {
                self.settled.append { try SyncTables.dropImport($0, name, version.batch) }
                return
            }
            if !unasked { mark["ask"] = nil }
            if mark["ask"] != nil {
                // Without iCloud nobody has asked him, so nothing is combined.
                if self.filesOnly { return mark["held"] = "behind" }
                if version.body["gone"] as? Bool != true { self.asked.insert(name) }
            }
            if seen.insert(name).inserted { rows.append((name, version, key)) } else {
                // It is here whole, whatever it was given by another record. So
                // nothing has to wait for it.
                self.behind.insert(name)
                if mark["ask"] != nil, let first = (taken[name] ?? nil) ?? rows.first(where: { $0.name == name })?.version, self.disagree(version, first) { self.differ.insert(name) }
                mark["held"] = "behind"
            }
        }
        self.marks = marks
        for (name, version, key) in rows {
            let mark = key.flatMap { marks[$0] as? Record }
            // Older than what iCloud's own record had when it was last combined.
            if key != nil, let base = library.base[name], base.line == version.line, version.n <= base.n {
                settled.append { try SyncTables.dropImport($0, name, version.batch) }
                continue
            }
            try consider(name, version, "", file: true, asks: mark?["ask"] != nil)
            guard let key, candidates[name] != nil else { continue }
            candidates[name]?.mark = key
            if mark?["careful"] != nil { candidates[name]?.keep = true }
        }
    }

    /// Two versions of a page or a chapter that both say something, and not the same.
    private func disagree(_ a: Envelope, _ b: Envelope) -> Bool {
        let texts = [a.body, b.body].map(SyncRecords.textHash)
        return texts[0] != texts[1] && !texts.contains { ["", SyncRecords.hash("")].contains($0) }
    }

    // Its manuscript never came, and nothing more comes from a library that is
    // gone. The text goes where he can read it.
    private func giveUp(_ item: Candidate) {
        let now = settings.now, name = item.name
        settled.append {
            try SyncTables.keepText($0, name, item.cloud.body, now: now)
            try SyncTables.dropImport($0, name, item.cloud.batch)
        }
        candidates[name] = nil
        bodies[name] = nil
        held[name] = nil
        parted = true
    }
    // A manuscript of which some chapters never came is still one with the others.
    private func shorten(_ item: Candidate, _ order: [String], _ key: String) throws {
        let cloud = item.cloud, now = settings.now
        let sender = SyncAncestry.Sender(library: cloud.library, writer: cloud.writer, from: cloud.from, at: cloud.at, day: cloud.trail.last?.day ?? library.today,
                                         batch: UUID().uuidString.lowercased())
        let next = try SyncAncestry.nextVersion(cloud.body.merging(["order": order]) { $1 }, cloud, unanswered: [], sender)
        settled.append { db in
            try SyncTables.dropImport(db, item.name, cloud.batch)
            try db.run("INSERT INTO sync_import (name,batch,envelope,at) VALUES (?,?,?,CAST(? AS INTEGER))", [item.name, next.batch, next.json, String(now)])
        }
        let mark = marks?[key]
        marks?[item.name + " " + next.batch] = mark
        candidates[item.name] = nil
        bodies[item.name] = nil
        held[item.name] = nil
        parted = true
    }

    private func settle(_ name: String, _ cloud: Envelope, _ tag: String, _ sent: [Envelope]) {
        settled.append { try SyncTables.setBase($0, name, cloud, tag, keeping: sent) }
    }

    private func survey() throws {
        var rows = [(name: String, tag: String, reading: SyncRecords.Reading)]()
        try db.run("SELECT name||char(10)||tag||char(10)||coalesce(held,'')||char(10)||envelope FROM sync_inbox ORDER BY name") { row in
            let row = row.split(separator: "\n", maxSplits: 3, omittingEmptySubsequences: false).map(String.init)
            self.names.insert(row[0])
            self.columns[row[0]] = row[2]
            if row[3].isEmpty { self.unreadable.append(row[0]) }
            rows.append((row[0], row[1], row[3].isEmpty ? .damaged : SyncRecords.read(row[0], row[3])))
        }
        filesOnly = try (!settings.enabled || settings.pause != nil) && db.scalar("SELECT 1 FROM sync_import LIMIT 1") != nil
        if filesOnly {
            // Rows from iCloud stay as they are until it can go on.
            waiting = settings.waiting.filter { names.contains($0.key) }
            (names, columns, unreadable) = ([], [:], [])
            closed = Set(rows.map(\.name))
            try considerFiles([:])
            hold([], [])
            return try link(masked)
        }
        // Half a fetch is never merged. The other half may hold the paragraph
        // that is missing from this one.
        guard settings["complete"] == "1" else { return }

        var known = library.base["library"] != nil
        if let row = rows.first(where: { $0.name == "library" }) {
            guard case .known(let cloud) = row.reading, let theirs = cloud.body["id"] as? String else {
                held["library"] = if case .damaged = row.reading { "damaged" } else { "format" }
                newer = held["library"] == "format"
                return
            }
            if known, theirs != id { pause = .otherLibrary; return }
            if !known, theirs != id {
                // Another device was first. Nothing of ours has been accepted,
                // because the library record travels with the first upload.
                id = theirs
                adopted = theirs
                settled.append { try $0.run("DELETE FROM sync_sent") }
            }
            known = true
            settle("library", cloud, row.tag, [])
            names.remove("library")
        }
        guard known || rows.isEmpty else { return }
        for case (let name, _, .known(let cloud)) in rows { received[name] = cloud }

        var open = Set(library.base.filter { $0.key.hasPrefix("group.") && $0.value.open }.map { SyncRecords.key($0.key) })
        var found = Set(library.base.keys.filter { $0.hasPrefix("group.") }.map(SyncRecords.key))
        // The library record says whose zone this is. A single record can still
        // carry another library: a save that was on its way when the zone was
        // deleted and made again, and landed in the new one. It holds writing, so
        // it is combined like one that never had a common version.
        for (name, tag, reading) in rows where name != "library" {
            guard case .known(let cloud) = reading else {
                held[name] = switch reading { case .damaged: "damaged"; default: "format" }
                if case .newer = reading { newer = true }
                continue
            }
            if name.hasPrefix("group.") {
                let group = SyncRecords.key(name)
                found.insert(group)
                if cloud.body["open"] as? Bool == true { open.insert(group) } else { open.remove(group) }
                settle(name, cloud, tag, [])
                names.remove(name)
            } else if name.hasPrefix("copy.") {
                settled.append { try SyncTables.receiveCopy($0, name, cloud) }
                names.remove(name)
            } else {
                try consider(name, cloud, tag)
            }
        }
        var taken = [String: Envelope?]()
        for (name, _, reading) in rows {
            let version: Envelope? = if case .known(let cloud) = reading { cloud } else { nil }
            taken.updateValue(version, forKey: name)
            if version == nil { closed.insert(name) }
        }
        uploading = !open.isEmpty
        if !uploading, received.values.allSatisfy({ $0.group.map(found.contains) ?? true }) { try findParting() }
        try considerFiles(taken)
        hold(open, found)
        try link(rows.filter { if case .known = $0.reading { false } else { $0.name != "library" } }.map(\.name) + masked)
        guard settings["first"] == nil else { return }
        // What came before iCloud's library was lost counts as well, if he had
        // never agreed to combine it.
        let empty = !hasWriting(), arrived = Set(candidates.filter { !$0.value.file || $0.value.asks }.keys)
            .union(held.keys.filter { candidates[$0]?.file != true }).union(asked.intersection(behind))
        if arrived.isEmpty || empty {
            // With writing here and nothing there, wait for the first upload:
            // another device may still be faster.
            if known || empty { settled.append { try SyncTables.set($0, "first", "combine") } }
            return
        }
        // Both sides have writing. Nothing is combined before he agrees.
        // What is the same here has been settled already, and is in iCloud all the same.
        var cloud = Set(library.base.filter { !$0.value.gone }.keys), both = differ.count
        for case (let name, _, .known(let there)) in rows {
            if there.body["gone"] as? Bool == true { cloud.remove(name) } else { cloud.insert(name) }
        }
        cloud.formUnion(asked)
        for item in candidates.values where (!item.file || item.asks) && !differ.contains(item.name) && (item.name.hasPrefix("day.") || item.name.hasPrefix("chapter.")) {
            // An empty page or chapter takes nothing from the other one.
            let texts = [item.cloud.body, item.here ?? [:]].map(SyncRecords.textHash), empty = ["", SyncRecords.hash("")]
            if texts[0] != texts[1], !texts.contains(where: empty.contains), !texts.contains(item.base.map(SyncRecords.textHash) ?? "") { both += 1 }
        }
        let mine = library.hashes.keys.filter(library.isLive)
        func count(_ names: some Sequence<String>) -> Record {
            ["days": names.count { $0.hasPrefix("day.") }, "books": names.count { $0.hasPrefix("book.") }]
        }
        var question: Record = ["kind": "first", "cloud": count(cloud), "here": count(mine), "together": count(cloud.union(mine)), "both": both]
        if !asked.isEmpty { question["kept"] = true }
        // A few pages may be only a try, on this device or on another. Then he
        // sees which ones they are before he agrees.
        let listed = cloud.filter { $0.hasPrefix("day.") || $0.hasPrefix("book.") }.sorted()
        if listed.count <= Self.fewDocuments {
            question["there"] = listed.compactMap { name -> Record? in
                guard let body = bodies[name] ?? library.envelope(name)?.body else { return nil }
                return ["name": name, "title": body["title"] as? String ?? "", "start": String((body["text"] as? String ?? "").prefix(120))]
            }
        }
        questions = [question]
    }
    static let fewDocuments = 8
    private func hasWriting() -> Bool {
        library.hashes.keys.contains { name in
            name.hasPrefix("book.") || name.hasPrefix("day.") && (try? library.body(name)).map { ($0?["text"] as? String)?.isEmpty == false || $0?["legacy"] != nil } == true
        }
    }

    private func consider(_ name: String, _ cloud: Envelope, _ tag: String, file: Bool = false, asks: Bool = false) throws {
        let mine = library.envelope(name), sent = library.sent(name), part = name.hasPrefix("part.")
        let stored = part ? library.parts[name]?.part.record : nil
        // A row that only remembers what was shown is no part of ours yet.
        let blank = part && library.parts[name].map { !library.isSent($0.part) } == true
        let hash = part ? try stored.map { blank ? "" : try SyncRecords.bodyHash($0) } ?? "" : library.hashes[name] ?? ""
        var answer: SyncAncestry.Answer
        if file { answer = library.versions(name).compare(cloud, writers: library.earlierNames(name, files: true).union([library.writer]), hash: hash) }
        else {
            answer = SyncAncestry.compare(cloud, writer: library.writer, was: library.earlierNames(name), library: cloud.library, base: mine, sent: sent, unchanged: mine?.hash == hash) { row in
                guard let here = part ? stored : try? self.library.body(name) else { return false }
                return SyncAncestry.standsFor(row.body, base: mine?.body, here: here, cloud: cloud.body) { self.onlyBehind }
            }
            if library.files[name] != nil { answer = library.versions(name).compare(cloud, writers: library.earlierNames(name).union([library.writer]), after: answer) }
        }
        switch answer.verdict {
        case .otherLibrary: pause = .otherLibrary; return
        case .ignore:
            if asks { return }
            if file { return settled.append { try SyncTables.dropImport($0, name, cloud.batch) } }
            names.remove(name)
            settled.append { try $0.run("DELETE FROM sync_inbox WHERE name=?", [name]) }
            return
        default: break
        }
        // Our own upload coming back, or the same change made on both devices.
        if answer.verdict == .base && answer.base?.hash == cloud.hash || hash == cloud.hash {
            // It stays until he has answered, so that the numbers he sees are right.
            if asks { return }
            if file {
                let now = settings.now
                return settled.append {
                    try SyncTables.keepFile($0, name, cloud, now: now)
                    try SyncTables.dropImport($0, name, cloud.batch)
                }
            }
            names.remove(name)
            settle(name, cloud, tag, answer.sent)
            return
        }
        bodies[name] = cloud.body
        if !part, answer.verdict == .base || answer.verdict == .otherLine, hash != answer.base?.hash {
            let known = library.versions(name).known, from = answer.base?.line == cloud.line ? answer.base?.n ?? 0 : 0
            let steps = cloud.trail.filter { file ? !known.contains($0.batch) : $0.n > from }
            if steps.count > 1, SyncAncestry.reordered(steps.reversed().map(\.text), { places(name, $0, mine, sent) }) { (answer.verdict, answer.base) = (.none, nil) }
        }
        var here = part ? stored : try library.body(name), base = answer.verdict == .base ? answer.base?.body : nil
        if answer.verdict == .otherLine { base = SyncAncestry.textBase(cloud) { find(name, $0, here, mine, sent) } }
        // The text shows that they were one, and says nothing about the title. Two
        // devices can have the same words, and only one of them a title.
        if answer.verdict == .otherLine, let old = base, ![cloud.body, here ?? [:]].contains(where: { $0["gone"] as? Bool == true }),
           old["title"] as? String ?? "" != cloud.body["title"] as? String ?? "" { base?["title"] = name.hasPrefix("chapter.") ? "" : nil }
        // What was deleted is always the version it is compared with, never another one.
        if let gone = here, gone["gone"] as? Bool == true, let old = base { here = SyncRecords.goneBody(old, after: gone["after"] as? String) }
        candidates[name] = Candidate(name: name, cloud: cloud, tag: tag, answer: answer, base: base, here: here, hereHash: hash,
                                     revision: library.revision(name), keep: settings.answer(name, cloud) == "keep", file: file, asks: asks)
    }

    /// The first meeting of two journals that were one before either had sync. What a
    /// chapter said when they parted can't be told from its text alone, which may have
    /// been here twice. The copies of each day say more. All of them have to be here.
    private func findParting() throws {
        let open = candidates.values.filter {
            $0.name.hasPrefix("chapter.") && [.otherLine, .none].contains($0.answer.verdict) && $0.cloud.library == id && $0.cloud.merged.isEmpty &&
                library.base[$0.name] == nil && library.past[$0.name] == nil && library.files[$0.name] == nil && library.sent($0.name).isEmpty
        }
        if open.isEmpty { return }
        let now = try settings["first"] == nil ? library.writtenDays() : nil
        var books = [String: [Envelope]]()
        for item in open {
            guard let book = item.cloud.body["book"] as? String else { continue }
            let mine = try now.map { $0[item.name] ?? [:] } ?? library.keptDays(item.name)
            if books[book] == nil {
                books[book] = Set(library.base.keys).union(received.keys).filter { $0.hasPrefix("bookday.") && $0.hasSuffix("." + book) }
                    .compactMap { received[$0] ?? library.envelope($0) }
            }
            let theirs = copies(item, books[book] ?? [])
            // One that can't be read may hide a later day.
            let whole = !closed.union(library.damaged).contains { $0.hasPrefix("bookday.") && $0.hasSuffix("." + book) }
            if whole, let base = parting(item, mine, theirs) { candidates[item.name] = item.with(base: base) }
            else if item.base != nil, cameBack(item, mine, theirs) { candidates[item.name] = item.with(base: nil) }
        }
    }
    /// The first device's copies of this chapter. `pure` if no other device has had a part in them.
    private typealias Dated = (day: String, at: Int, row: Record, text: String, pure: Bool)
    private func copies(_ item: Candidate, _ books: [Envelope]) -> [Dated] {
        guard let writer = item.cloud.trail.first?.writer else { return [] }
        let key = SyncRecords.key(item.name)
        return books.compactMap { copy in
            guard let day = copy.body["date"] as? String, let row = (copy.body["rows"] as? [Record])?.first(where: { $0["chapterId"] as? String == key }) else { return nil }
            return (day, row["updatedAt"] as? Int ?? 0, row, SyncRecords.textHash(row), isPure(copy, writer))
        }
    }
    private func isPure(_ version: Envelope, _ writer: String) -> Bool {
        version.merged.isEmpty && version.trail.first?.n == 1 && version.trail.allSatisfy { $0.writer == writer }
    }

    /// The chapter when the two parted, if that is certain. A change leaves a copy on
    /// its day. One made while they were still one left it on both sides, where only
    /// a later change on the same day can have replaced it. So if there is no day of
    /// which they have different copies, the newest that both have was the last change.
    private func parting(_ item: Candidate, _ mine: [String: Int], _ theirs: [Dated]) -> Record? {
        let cloud = item.cloud, name = item.name
        guard let here = item.here, let writer = cloud.trail.first?.writer, writer != SyncAncestry.short(library.writer), isPure(cloud, writer),
              ![here, cloud.body].contains(where: { $0["gone"] as? Bool == true || !($0["origins"] is [Any]) }),
              let book = cloud.body["book"] as? String, here["book"] as? String == book else { return nil }
        // Written in on both sides on one day. Did they part before that, or between?
        let both = theirs.filter { mine[$0.day] != nil }
        guard both.allSatisfy({ $0.pure && $0.at > 0 && abs(mine[$0.day] ?? 0) == $0.at }), let last = both.max(by: { $0.at < $1.at }),
              mine[last.day] ?? 0 > 0, last.row["kind"] == nil, last.row["origins"] is [Any],
              // Text can also come without a copy, there
              theirs.filter(\.pure).max(by: { $0.at < $1.at })?.text == SyncRecords.textHash(cloud.body) else { return nil }
        // or here. And a clock may have been wrong.
        let saves = earlier(name).saves, days = Array(mine.mapValues(abs)) + theirs.map { ($0.day, $0.at) }
        let next = mine.filter { abs($0.value) > last.at }.keys.min() ?? "9999", date = Date.ISO8601FormatStyle(timeZone: library.journal.clock.zone()).year().month().day()
        if days.contains(where: { $0.1 > last.at ? $0.0 <= last.day : $0.0 > last.day }) || zip(saves, saves.dropFirst()).contains(where: { $0.at < $1.at }) ||
            saves.contains(where: { $0.at > last.at && $0.text != last.text && Date(timeIntervalSince1970: Double($0.at) / 1000).formatted(date) < next }) { return nil }
        func joined(_ body: Record) -> Set<String> { Set(body["joinedIds"] as? [String] ?? []) }
        guard joined(here) == joined(last.row), joined(cloud.body) == joined(last.row) else { return nil }
        var base = SyncRecords.chapterBody(book, last.row.merging(["id": SyncRecords.key(name)]) { $1 })
        if !SyncRecords.same(base["title"] as? String ?? "", cloud.body["title"] as? String ?? "") { base["title"] = "" }
        return base
    }

    /// The text that seems to be the common version was here, but perhaps not when the
    /// two parted. It can have been cut before that, and put back on one of them after
    /// it. Compared with that text, it would look deleted on the other one.
    private func cameBack(_ item: Candidate, _ mine: [String: Int], _ theirs: [Dated]) -> Bool {
        guard let text = item.base.map(SyncRecords.textHash) else { return false }
        let known = earlier(item.name), sent = item.cloud.trail.first { $0.text == text }?.day
        let backup = (try? library.imported(item.name, text, "book." + (item.cloud.body["book"] as? String ?? ""))) ?? nil
        let shared = theirs.filter { copy in abs(mine[copy.day] ?? 0) == copy.at || known.saves.contains { $0.at == copy.at } }.max { $0.at < $1.at }
        let since = shared?.at ?? 0
        // The first device saved it again after they had parted, or had by then saved
        // something else. What was saved before a backup was made was in both.
        if theirs.contains(where: { copy in
            copy.at > max(since, backup?.saved ?? 0) && (copy.text == text || sent.map { copy.day < $0 } == true)
        }) { return true }
        // Or it was here, then something else, when they may have parted, and then it again.
        let places = (known.places[text] ?? []).sorted(), until = known.saves.filter { $0.at >= since }.map(\.age).max() ?? 0
        if zip(places, places.dropFirst()).contains(where: { $1 - $0 > 1 && $0 < until }) { return true }
        // Or they were still one with something else, and it wasn't here after that.
        return shared.map { $0.text != text } == true && places.first != 0 && backup?.at ?? 0 < since && !known.saves.contains { $0.text == text && $0.at > since }
    }

    /// No text was taken out of any document here that iCloud doesn't know of. So
    /// what is gone from its version of one of them is not the other half of
    /// something that was only cut here, or put back only where it was cut.
    private lazy var onlyBehind = library.damaged.isEmpty && Set(library.base.keys).union(library.hashes.keys).allSatisfy { name in
        guard name.hasPrefix("day.") || name.hasPrefix("chapter."), let base = library.base[name], !base.gone else { return true }
        let sent = library.sent(name)
        if library.hashes[name] == base.hash, sent.isEmpty { return true }
        guard let hash = library.hashes[name] else { return false }
        if hash != base.hash, let cloud = received[name], sent.contains(where: { row in
            row.line == cloud.line && row.hash == hash && cloud.trail.contains { $0.n == row.n && $0.body == hash }
        }) { return true }
        return (try? library.body(name)).map { SyncAncestry.onlyAdded($0, sent, base: library.envelope(name)?.body) } ?? false
    }
    /// Any version we still hold with exactly this text.
    private func find(_ name: String, _ hash: String, _ here: Record?, _ base: Envelope?, _ sent: [Envelope]) -> Record? {
        guard name.hasPrefix("day.") || name.hasPrefix("chapter.") else { return nil }
        for body in [here, base?.body] + sent.map(\.body) { if let body, SyncRecords.textHash(body) == hash { return body } }
        return earlier(name).bodies[hash]?()
    }
    /// When it was here, the newest first. Empty if that isn't known, nil if it never was.
    private func places(_ name: String, _ hash: String, _ base: Envelope?, _ sent: [Envelope]) -> [Int]? {
        guard name.hasPrefix("day.") || name.hasPrefix("chapter."), !hash.isEmpty, hash != SyncRecords.hash("") else { return nil }
        if let known = earlier(name).places[hash] { return known }
        return ([base?.body] + sent.map(\.body)).contains { $0.map { SyncRecords.textHash($0) == hash } == true } ? [] : nil
    }
    private func earlier(_ name: String) -> SyncLibrary.Earlier {
        if let known = versions[name] { return known }
        let found = (try? library.earlier(name)) ?? SyncLibrary.Earlier()
        versions[name] = found
        return found
    }
    private var versions = [String: SyncLibrary.Earlier]()

    // MARK: Waiting

    private func hold(_ open: Set<String>, _ found: Set<String>) {
        let local = library.journal.clock.localDate(), tomorrow = WritingDay.next(after: local), last = WritingDay.next(after: tomorrow)
        let limit = [library.today, settings["ahead"] ?? "", settings["allowed"] ?? ""].max() ?? library.today
        for (name, item) in candidates {
            // A local copy that can't be read whole must not look like none.
            if library.damaged.contains(name) || library.damaged.contains("book." + (item.cloud.body["book"] as? String ?? "")) {
                held[name] = "damaged"
                continue
            }
            if let stopped = stopped(name), (stopped["with"] as? [String] ?? []).allSatisfy({ self.stopped($0) != nil }) {
                let why = stopped["why"] as? String ?? "refused"
                if why != "ask" { held[name] = why == "size" ? why : "refused"; continue }
                if settings.answer(name, item.cloud) == nil {
                    held[name] = "ask"
                    if let question = stopped["question"] as? Record { questions.append(question) }
                    continue
                }
            }
            if let date = Self.lastDate(item.cloud.body), date > limit {
                held[name] = "later"
                // Two places on earth are never more than two dates apart. A
                // later date comes from a wrong clock, here or there.
                if date > last {
                    if settings["waitFor"] != date, !questions.contains(where: { $0["kind"] as? String == "clock" }) {
                        questions.append(["kind": "clock", "name": name, "date": date, "from": item.cloud.from])
                    }
                } else if date == tomorrow { ahead = ["date": date, "from": item.cloud.from] }
                continue
            }
            // The rest of its upload went elsewhere, and doesn't come any more.
            if !item.file, item.cloud.library != id, item.cloud.group != nil { candidates[name]?.keep = true; continue }
            if !item.file, let group = item.cloud.group, open.contains(group) || !found.contains(group) {
                arriving.insert(name)
                if waitedLong(name, for: group) { candidates[name]?.keep = true } else { held[name] = "group" }
            }
        }
        // Everything waits for tomorrow's page together, so one answer is enough.
        questions.sort { ($0["name"] as? String ?? "", $0["kind"] as? String ?? "") < ($1["name"] as? String ?? "", $1["kind"] as? String ?? "") }
    }

    /// Why this row was put aside, if it is still true. Neither side has changed,
    /// and what a disk or an older version of the app got wrong is tried again.
    private func stopped(_ name: String) -> Record? {
        guard let item = candidates[name], let row = settings.stopped(name), row["v"] as? String == item.cloud.hash,
              row["here"] as? String == item.hereHash else { return nil }
        if row["why"] as? String == "ask" { return row }
        return row["app"] as? String == SyncTables.version && abs(settings.now - (row["at"] as? Int ?? 0)) < 86_400_000 ? row : nil
    }

    static func lastDate(_ body: Record) -> String? {
        if let date = body["date"] as? String { return date }
        guard body["gone"] != nil else { return nil }
        return (body["origins"] as? [[Any]] ?? []).compactMap { $0.count == 4 ? $0[3] as? String : nil }.max()
    }

    // Remembers when a row began to wait. A new version doesn't start again:
    // someone who writes in the same chapter every day would never get it here.
    // Another large upload does. Half of it would go in while it still arrives.
    private func waitedLong(_ name: String, for group: String? = nil) -> Bool {
        let now = settings.now
        var row = waiting[name] as? Record ?? settings.waiting[name] as? Record ?? [:]
        // A time that hasn't come yet is from a clock that was wrong.
        var since = min(row["at"] as? Int ?? now, now)
        if let group, row["group"] as? String != group { (since, row["group"]) = (now, group) }
        row["at"] = since
        row["incomplete"] = nil
        waiting[name] = row
        return now - since >= 86_400_000
    }

    // A chapter whose manuscript isn't here, and a manuscript whose list names a
    // chapter that isn't. They can't go in, however long they wait. Like records
    // that can't be read, they don't keep back everything that was sent with them.
    private func setApart() throws -> Set<String> {
        var apart = Set<String>()
        let found = Set(candidates.keys)
        for (name, item) in candidates {
            let needs = switch SyncRecords.kind(name) {
            case "chapter": (item.cloud.body["book"] as? String).map { ["book." + $0] } ?? []
            case "book": (item.cloud.body["order"] as? [String] ?? []).map { "chapter." + $0 }
            default: [String]()
            }
            func missing(_ name: String) -> Bool { library.hashes[name] == nil && !found.contains(name) }
            guard needs.contains(where: missing) else { continue }
            apart.insert(name)
            if let key = item.mark, !item.asks {
                let order = needs.filter { !missing($0) }
                // Its manuscript is here and can't be read yet, or another device is
                // still sending, and manuscripts go up last.
                if order.isEmpty, name.hasPrefix("chapter."), !closed.isDisjoint(with: needs) || uploading && !waitedLong(name) {
                    held[name] = "linked"
                    _ = waitedLong(name)
                    waiting[name] = (waiting[name] as? Record ?? [:]).merging(["incomplete": true]) { $1 }
                    continue
                }
                if order.isEmpty { giveUp(item) } else { try shorten(item, order.map(SyncRecords.key), key) }
                continue
            }
            if arriving.contains(name) {
                held[name] = "group"
                _ = waitedLong(name)
                waiting[name] = (waiting[name] as? Record ?? [:]).merging(["incomplete": true]) { $1 }
            } else { held[name] = held[name] ?? "damaged" }
        }
        // Without the list, a new chapter has no place.
        for (name, item) in candidates where item.here == nil && !apart.contains(name) && SyncRecords.kind(name) == "chapter" {
            guard let book = item.cloud.body["book"] as? String, apart.contains("book." + book) else { continue }
            apart.insert(name)
            held[name] = held[name] ?? "linked"
        }
        return apart
    }

    // Rows travel together if they share a batch since our base: a paragraph
    // may have moved from one to the other.
    private func link(_ unread: [String]) throws {
        let alone = try setApart(), damaged = unread + alone
        var parent = Dictionary(uniqueKeysWithValues: candidates.keys.map { ($0, $0) })
        func root(_ name: String) -> String {
            var name = name
            while let next = parent[name], next != name { name = next }
            return name
        }
        func join(_ a: String, _ b: String) { if parent[a] != nil, parent[b] != nil { parent[root(a)] = root(b) } }
        // What can't be combined may stay that way for long. It keeps back only
        // what it exchanged text with, not everything sent on the same evening.
        let aside = candidates.keys.filter { ["refused", "size"].contains(held[$0]) }.sorted(), apart = settings["apart"] != nil
        let books = Set(aside.compactMap { $0.hasPrefix("book.") ? SyncRecords.key($0) : candidates[$0]?.cloud.body["book"] as? String })
        var batches = [String: [String]](), added = [String: [String]](), gaps = Set<String>()
        for (name, item) in candidates.sorted(by: { $0.key < $1.key }) where !alone.contains(name) {
            let kind = SyncRecords.kind(name), body = item.cloud.body
            if kind == "chapter", let book = body["book"] as? String {
                if !alone.contains("book." + book) { join(name, "book." + book) }
            } else if kind == "book" {
                for id in body["order"] as? [String] ?? [] { join(name, "chapter." + id) }
            } else if kind == "bookday", let book = body["book"] as? String, books.contains(book) {
                // It holds that day's copy of the same chapters.
                for other in aside where other == "book." + book || candidates[other]?.cloud.body["book"] as? String == book { join(name, other) }
            } else if kind == "part" || kind == "bookday", let day = body["date"] as? String {
                join(name, "day." + day)
                if kind == "bookday", let book = body["book"] as? String, library.hashes["book." + book] == nil { join(name, "book." + book) }
            }
            // Nothing was here before, so nothing can seem to be deleted. It may
            // still hold what another document lost.
            if item.here == nil, item.base == nil {
                for step in item.cloud.trail { added[step.batch, default: []].append(name) }
                continue
            }
            let from = item.answer.base?.line == item.cloud.line ? item.answer.base?.n ?? 0 : 0
            var since = item.cloud.trail.filter { $0.n > from }
            if item.file {
                // Numbers can be left out in files. The versions known here say more.
                let known = library.versions(name).known
                since = item.cloud.trail.filter { !known.contains($0.batch) }
                if since.count == item.cloud.trail.count { gaps.insert(name) }
            }
            for step in since { batches[step.batch, default: []].append(name) }
            if !item.file, since.count != item.cloud.n - from { gaps.insert(name) }
        }
        if apart || !aside.isEmpty { for (a, b) in exchanges() { join(a, b) } }
        let kept = Set(aside.map(root)), waits = Set(candidates.keys.filter { kept.contains(root($0)) })
        for (batch, names) in batches where !apart {
            let names = (names + (added[batch] ?? [])).filter { !waits.contains($0) }
            for name in names { join(name, names[0]) }
        }
        // A chapter that lost a paragraph may have given it to a record that
        // can't be read. Say nothing was deleted until that is known.
        if !damaged.isEmpty {
            let found = bodies.filter { !alone.contains($0.key) }.values
            let arrived = Set(found.flatMap(SyncLibrary.addresses)), texts = found.reduce(into: Set<String>()) { $0.formUnion(Self.lines($1)) }
            for (name, item) in candidates where held[name] == nil {
                guard let here = item.here else { continue }
                if !SyncLibrary.addresses(here).isSubset(of: arrived.union(SyncLibrary.addresses(item.cloud.body))) || Self.left(here, item.cloud.body, texts) { gaps.insert(name) }
            }
        }
        let blocked = !held.isEmpty || !damaged.isEmpty
        if blocked {
            for name in gaps where held[name] == nil {
                if waitedLong(name) { candidates[name]?.keep = true } else { held[name] = "linked" }
            }
        }
        var groups = [String: [String]]()
        for name in candidates.keys.sorted() { groups[root(name), default: []].append(name) }
        for (_, group) in groups {
            if group.contains(where: { held[$0] != nil }) { for name in group where held[name] == nil { held[name] = "linked" } }
            else { components.append(group) }
        }
        components.sort { $0[0] < $1[0] }
    }

    private static func lines(_ body: Record?) -> Set<String> {
        let text = body?["gone"] as? Bool == true ? "" : body?["text"] as? String ?? ""
        return Set(text.split(whereSeparator: \.isNewline).map(String.init).filter { $0.contains { $0.isLetter || $0.isNumber } })
    }
    // A whole paragraph is gone, and not only written differently. Its words can
    // have the same address as those before and after it.
    private static func left(_ here: Record, _ cloud: Record, _ arrived: Set<String>) -> Bool {
        let before = lines(here), after = lines(cloud), gained = after.subtracting(before).map { Set(SyncLineCheck.words($0).keys) }
        return before.subtracting(after).subtracting(arrived).contains { line in
            let words = Set(SyncLineCheck.words(line).keys)
            return !gained.contains { $0.intersection(words).count * 2 >= words.count }
        }
    }

    // Which documents gave text to each other, as far as the text itself shows.
    private func exchanges() -> [(String, String)] {
        var owner = [String: String](), lost = [String: [String]](), gained = [String: [String]](), pairs = [(String, String)]()
        for (name, item) in candidates.sorted(by: { $0.key < $1.key }) where name.hasPrefix("day.") || name.hasPrefix("chapter.") {
            for key in [item.cloud.body, item.here, item.base].compactMap({ $0 }).reduce(into: Set<String>(), { $0.formUnion(SyncLibrary.addresses($1)) }) {
                if let other = owner[key] { pairs.append((name, other)) } else { owner[key] = name }
            }
            let before = Self.lines(item.here), after = Self.lines(item.cloud.body)
            for line in before.subtracting(after) { lost[line, default: []].append(name) }
            for line in after.subtracting(before) { gained[line, default: []].append(name) }
        }
        for (line, names) in gained { if let from = lost[line] { for name in names + from { pairs.append((name, from[0])) } } }
        return pairs
    }

    // MARK: Results

    var asksFirst: Bool { questions.contains { $0["kind"] as? String == "first" } }
    var ready: [String] { pause == nil && !asksFirst ? components.flatMap { $0 } : [] }

    /// How many components go to the page at once, while one that can't be
    /// combined is being looked for.
    var together: Int { settings["together"].flatMap(Int.init) ?? .max }

    /// What the page gets in one go: whole components, up to a size.
    func selection(documents: Int, bytes: Int, groups: Int) -> (names: [String], more: Bool) {
        var chosen = [String](), size = 0, count = 0
        for group in components where count < groups {
            let weight = group.reduce(0) { $0 + (candidates[$1]?.cloud.json.utf8.count ?? 0) }
            if !chosen.isEmpty && (chosen.count + group.count > documents || size + weight > bytes) { continue }
            chosen += group
            size += weight
            count += 1
        }
        return (chosen, chosen.count < components.reduce(0) { $0 + $1.count })
    }
    func identity(_ names: some Sequence<String>) throws -> String {
        // A new day in between changes what the page has to count.
        SyncRecords.hash(try SyncRecords.canonical([library.today] + names.sorted().compactMap { candidates[$0]?.item } as [Any]))
    }

    /// True if there is something to write down.
    var changes: Bool {
        !settled.isEmpty || marks.map { !($0 as NSDictionary).isEqual(settings.record("kept")) } == true || adopted != nil || !library.newlyGone.isEmpty || !(waiting as NSDictionary).isEqual(settings.waiting) ||
            columns.contains { names.contains($0.key) && $0.value != held[$0.key] ?? "" }
    }
    func write(_ db: SQLite) throws {
        if let adopted { try SyncTables.set(db, "library", adopted) }
        for step in settled { try step(db) }
        try library.keepFindings()
        for (name, old) in columns where names.contains(name) && old != held[name] ?? "" {
            try db.run("UPDATE sync_inbox SET held=nullif(?,'') WHERE name=?", [held[name] ?? "", name])
        }
        if let marks { try SyncTables.set(db, "kept", marks.isEmpty ? nil : SyncRecords.json(marks)) }
        try SyncTables.set(db, "waiting", waiting.isEmpty ? nil : SyncRecords.json(waiting))
    }
}
