import Foundation

// The page has merged what arrived. Everything is checked again here and then
// stored in one transaction, or nothing is.
extension Journal {
    private enum Stop: Error {
        case stale
        case refused(String, [String])  // and which documents, if that is known
        case later(any Error)       // nothing is wrong with the writing
        case ask(Data)              // the questions, as JSON
    }

    func apply(_ body: Data) throws -> ApplyResult {
        guard let raw = SyncRecords.parse(body) else { throw JournalError.invalid }
        if raw["id"] == nil {
            guard let answers = raw["answers"] as? Record, !answers.isEmpty else { throw JournalError.invalid }
            try answer(answers)
            return .applied(Data("{}".utf8))
        }
        // The page itself couldn't combine these.
        if let failed = raw["failed"] as? [String] { return try putAside(raw, "failed", failed) }
        do {
            let reply = try write { db, snapshot in
                guard try SyncTables.exist(db) else { throw Stop.stale }
                do { return (200, try merge(db, raw, snapshot)) } catch let stop as Stop { throw stop } catch {
                    // It would fail again for the same reason, unless it was the disk.
                    throw db.unavailable ? error : Stop.refused("failed", [])
                }
            }.1
            // As after any save.
            for page in raw["entries"] as? [Record] ?? [] { if let day = page["date"] as? String { prune(day) } }
            for book in raw["projects"] as? [Record] ?? [] { if let id = book["id"] as? String { prune(id, project: true) } }
            return .applied(try JSONSerialization.data(withJSONObject: reply, options: .withoutEscapingSlashes))
        } catch Stop.stale { return .stale } catch Stop.refused(let reason, let names) {
            return try putAside(raw, reason, names)
        } catch Stop.ask(let questions) {
            return try putAside(raw, "ask", [], try JSONSerialization.jsonObject(with: questions) as? [Record] ?? [])
        } catch Stop.later(let error) { throw error }
    }

    /// Both versions stay as they are until one of them changes, or he decides.
    /// If nobody can say which document it was, smaller deliveries find it.
    private func putAside(_ raw: Record, _ reason: String, _ named: [String], _ questions: [Record] = []) throws -> ApplyResult {
        let db = try SQLite(path), names = raw["names"] as? [String] ?? []
        return try db.transaction {
            try checkIdentity(db)
            guard try SyncTables.exist(db) else { return .stale }
            let settings = try SyncSettings(db, clock), inbox = try SyncInbox(try SyncLibrary(self, db, writer: settings["writer"] ?? ""), settings)
            // Something was written in the meantime. That may already have helped.
            guard !names.isEmpty, Set(names).isSubset(of: inbox.ready), try inbox.identity(names) == raw["id"] as? String else { return .stale }
            var rows = [(name: String, with: [String], question: Record?)]()
            if reason == "ask" { rows = questions.compactMap { question in (question["name"] as? String).map { ($0, [], question) } } }
            else {
                rows = Set(named).intersection(names).sorted().map { ($0, [], nil) }
                if rows.isEmpty {
                    let groups = inbox.components.filter { !Set($0).isDisjoint(with: names) }
                    if groups.count > 1 {
                        try SyncTables.set(db, "together", String(groups.count / 2))
                        return .refused(reason)
                    }
                    // They only wait for each other because they were sent
                    // together. Try them one by one if no text moved between them.
                    if settings["apart"] == nil {
                        try SyncTables.set(db, "apart", "1")
                        let one = try SyncInbox(inbox.library, SyncSettings(db, clock))
                        if one.components.count(where: { !Set($0).isDisjoint(with: names) }) > 1 { return .refused(reason) }
                    }
                    rows = groups.flatMap { group in group.map { ($0, group, nil) } }
                    for name in ["together", "apart"] { try SyncTables.set(db, name, nil) }
                }
            }
            var stopped = settings.record("stopped").filter { inbox.candidates[$0.key] != nil }
            for (name, with, question) in rows {
                guard let item = inbox.candidates[name] else { continue }
                var row: Record = ["v": item.cloud.hash, "here": item.hereHash, "why": reason, "at": settings.now, "app": SyncTables.version]
                if with.count > 1 { row["with"] = with }
                row["question"] = question
                stopped[name] = row
            }
            try SyncTables.set(db, "stopped", SyncRecords.json(stopped))
            return .refused(reason)
        }
    }

    /// What he chose: `first`, the date of a page from a wrong clock, tomorrow's
    /// page, or a large deletion by the name of its record.
    func answer(_ answers: Record) throws {
        let db = try SQLite(path)
        try db.transaction {
            try checkIdentity(db)
            guard try SyncTables.exist(db) else { throw JournalError.invalid }
            var stored = try SyncSettings(db, clock).record("answers")
            for (name, choice) in answers {
                guard let choice = choice as? String else { throw JournalError.invalid }
                switch name {
                case "first":
                    guard choice == "combine" else { continue }
                    let settings = try SyncSettings(db, clock)
                    if settings["first"] == nil { try SyncTables.keepDays(db, SyncLibrary(self, db, writer: settings["writer"] ?? "").writtenDays()) }
                    try SyncTables.set(db, "first", choice)
                case "ahead": try SyncTables.set(db, "ahead", Self.day(choice))
                case "bring": try SyncTables.set(db, "allowed", Self.day(choice))
                case "wait": try SyncTables.set(db, "waitFor", Self.day(choice))
                default:
                    guard choice == "take" || choice == "keep" else { throw JournalError.invalid }
                    let settings = try SyncSettings(db, clock), item = try SyncInbox(SyncLibrary(self, db, writer: settings["writer"] ?? ""), settings).candidates[name]
                    if let cloud = item?.cloud {
                        stored[name] = ["v": cloud.hash, "do": choice]
                    }
                }
            }
            try SyncTables.set(db, "answers", SyncRecords.json(stored))
        }
    }

    // MARK: One transaction

    private func merge(_ db: SQLite, _ raw: Record, _ snapshot: () throws -> Void) throws -> Record {
        // 1. Is this still what the page was given, and has nobody typed since?
        let settings = try SyncSettings(db, clock), names = raw["names"] as? [String] ?? []
        var library = try SyncLibrary(self, db, writer: settings["writer"] ?? "")
        let inbox = try SyncInbox(library, settings)
        guard inbox.filesOnly || settings.enabled && settings.pause == nil && settings["complete"] == "1" else { throw Stop.stale }
        guard inbox.pause == nil, !inbox.asksFirst, !names.isEmpty, Set(names).count == names.count,
              Set(names).isSubset(of: inbox.ready),
              inbox.components.allSatisfy({ Set($0).isDisjoint(with: names) || Set($0).isSubset(of: names) }),
              try inbox.identity(names) == raw["id"] as? String else { throw Stop.stale }
        let items = Dictionary(uniqueKeysWithValues: names.compactMap { name in inbox.candidates[name].map { (name, $0) } })
        try inbox.write(db)
        Checkpoint.hit("apply.checked")

        var result = try Merged(raw)
        for (day, entry) in result.entries where try entry["revision"] as? Int != currentEntry(db, day)?["revision"] as? Int ?? 0 { throw Stop.stale }
        for (id, project) in result.projects where project["revision"] as? Int != library.revision("book." + id) { throw Stop.stale }

        // 2. The copy of the day, as before any save.
        do { try snapshot() } catch { throw Stop.later(error) }

        // 3. Close the days that are over, with our parts for them. A manuscript
        // that has moved on to a new day would overwrite yesterday's words.
        let today = try writingDay(db)
        try closeDays(db, today, projects: Array(result.projects.values) + result.projects.keys.compactMap { try? library.project($0) })
        library = try SyncLibrary(self, db, writer: settings["writer"] ?? "")
        try library.countParts()
        try library.keepFindings()
        Checkpoint.hit("apply.closed")

        // 4. Nothing may be missing.
        try check(items, &result, library, settings)

        // 5. Keep every text that is about to be replaced.
        let copies = try result.replaced(library)
        for (name, title, body) in copies {
            try db.run("""
                INSERT INTO sync_copy (id,name,title,body,at,reason,opened) VALUES (?,?,?,?,?,'merge',\(SyncTables.opened))
                """, [UUID().uuidString.lowercased(), name, title, SyncRecords.json(body), String(settings.now)])
        }
        Checkpoint.hit("apply.copied")

        // 6. The documents, at the next local revision.
        let touched = try writeDocuments(db, result, items, library, today)
        Checkpoint.hit("apply.documents")

        // 7. Parts, closed days, and then every manuscript that holds their words.
        for item in items.values where item.name.hasPrefix("part.") {
            var part = Part(item.cloud.body)
            let old = library.parts[item.name]
            // Without a version in common, whoever made it, neither is the newer one.
            // The words of a closed day only grow. Fewer come from a journal that was
            // set back to an older copy, and doesn't know yet what it had.
            if let old, old.part.closed || part.writer == "before" ||
                item.answer.verdict != .base && (item.file || library.files[item.name] != nil || part.writer == library.writer) { part = SyncParts.merge(part, old.part) }
            library.set(SyncLibrary.PartRow(part: part, live: old?.live, shown: old?.shown))
        }
        try library.keepFindings()
        var changed = try settle(db, library, result, items, touched, today)
        changed.entries.formUnion(result.entries.keys)
        changed.projects.formUnion(result.projects.keys)
        Checkpoint.hit("apply.settled")

        // 8. Everything beside the text.
        let other = try writeOthers(db, raw, result, items, today, settings)
        Checkpoint.hit("apply.others")

        // 9. The text here is what was merged, byte for byte, or none of it counts.
        for (day, entry) in result.entries {
            guard let stored = try currentEntry(db, day), try SyncRecords.same(stored.field("text"), entry.field("text")) else { throw Stop.refused("failed", ["day." + day]) }
        }
        var reply: Record = ["names": names]
        for (id, project) in result.projects {
            let stored = try storedBook(db, id)
            guard try SyncRecords.chapters(stored).map({ try $0.field("id") + "\n" + $0.field("text") }).elementsEqual(
                SyncRecords.chapters(project).map { try $0.field("id") + "\n" + $0.field("text") }, by: SyncRecords.same) else { throw Stop.refused("failed", ["book." + id]) }
        }
        for item in items.values where !item.file { try SyncTables.setBase(db, item.name, item.cloud, item.tag, keeping: item.answer.sent) }
        try keepMerged(db, items.values.filter(\.file), library, settings)
        reply["entries"] = try changed.entries.sorted().compactMap { try currentEntry(db, $0) }
        reply["projects"] = try changed.projects.sorted().map { try storedBook(db, $0) }
        if other {
            var now = Record()
            now["goal"] = try configuredGoal(db)
            now["earned"] = try earned(db)
            reply["settings"] = now
        }
        Checkpoint.hit("apply.end")
        return reply
    }

    private func storedBook(_ db: SQLite, _ id: String) throws -> Record {
        guard let row = try db.scalar("SELECT body FROM projects WHERE id=?", [id]) else { throw JournalError.database }
        return try Self.project(decode(row), id: id, stored: true)
    }

    // MARK: What the page sent

    private struct Merged {
        var entries = [String: Record](), projects = [String: Record](), gone = [String: Record]()
        var drafts = [Record](), pairs = [String: [Any]](), notes = [Record](), answers = Record()
        var chapters = [String: Record](), books = [String: String]()

        // Every document is looked at, so one bad one is put aside and not all.
        init(_ raw: Record) throws {
            func list(_ key: String) throws -> [Record] {
                guard let value = raw[key] else { return [] }
                guard let list = value as? [Record] else { throw Stop.refused("invalid", []) }
                return list
            }
            func size(_ texts: [Record]) -> Int { texts.reduce(0) { $0 + (($1["text"] as? String)?.utf8.count ?? 0) } }
            var large = [String](), invalid = [String]()
            // Take nothing that would need repair. A page that lost its word
            // credit on the way must not replace one that has it.
            for page in try list("entries") {
                let day = page["date"] as? String ?? ""
                if size([page]) > Journal.textLimit { large.append("day." + day) }
                else if let entry = try? Journal.entry(page), entries[day] == nil { entries[day] = entry }
                else { invalid.append("day." + day) }
            }
            for book in try list("projects") {
                let id = book["id"] as? String ?? "", list = SyncRecords.chapters(book)
                if size(list) > 16 * 1024 * 1024 { large.append("book." + id) }
                else if let project = try? Journal.project(book), projects[id] == nil { projects[id] = project }
                else {
                    // One of its chapters, or the manuscript itself.
                    let bad = list.filter { chapter in (try? Journal.project(book.merging(["chapters": [chapter]]) { $1 })) == nil }
                    invalid += bad.isEmpty || bad.count == list.count ? ["book." + id] : bad.map { "chapter." + ($0["id"] as? String ?? "") }
                }
            }
            for body in try list("gone") {
                let name = "chapter." + (body["id"] as? String ?? "")
                if body["gone"] as? Bool == true, SyncRecords.isValid(name, body) { gone[name] = body } else { invalid.append(name) }
            }
            for row in try list("dayDrafts") {
                if let draft = try? Journal.dayDraft(row) { drafts.append(draft) }
                else { invalid.append("bookday.\(row["date"] as? String ?? "").\(row["projectId"] as? String ?? "")") }
            }
            for note in try list("notes") {
                if (try? Journal.identifier(note["id"])) != nil { notes.append(note) } else { invalid.append(note["of"] as? String ?? "") }
            }
            for (name, value) in raw["pairs"] as? Record ?? [:] { if let value = value as? [Any] { pairs[name] = value } else { invalid.append(name) } }
            if !large.isEmpty { throw Stop.refused("size", large) }
            if !invalid.isEmpty { throw Stop.refused("invalid", invalid) }
            answers = raw["answers"] as? Record ?? [:]
            for (id, project) in projects {
                for chapter in SyncRecords.chapters(project) {
                    let name = try "chapter." + chapter.field("id")
                    if chapters[name] != nil || gone[name] != nil { throw Stop.refused("invalid", [name]) }
                    chapters[name] = chapter
                    self.books[name] = id
                }
            }
        }

        /// What was here before and won't be any more.
        func replaced(_ library: SyncLibrary) throws -> [(String, String, Record)] {
            var copies = [(String, String, Record)]()
            func compare(_ name: String, _ next: Record?) throws {
                guard library.isLive(name), let old = try library.body(name), let text = old["text"] as? String else { return }
                let title = old["title"] as? String ?? ""
                if let next, SyncRecords.same(text, next["text"] as? String ?? ""), SyncRecords.same(title, next["title"] as? String ?? "") { return }
                if !text.isEmpty || !title.isEmpty { copies.append((name, title, old)) }
            }
            for (day, entry) in entries { try compare("day." + day, entry) }
            for (name, chapter) in chapters { try compare(name, chapter) }
            for name in gone.keys { try compare(name, nil) }
            return copies
        }
    }

    // MARK: Checks

    private func check(_ items: [String: SyncInbox.Candidate], _ result: inout Merged, _ library: SyncLibrary, _ settings: SyncSettings) throws {
        func refuse(_ names: [String] = []) -> Stop { Stop.refused("lines", names) }
        func text(_ body: Record?) -> String { body?["text"] as? String ?? "" }
        func current(_ name: String) throws -> Record? { library.isLive(name) ? try library.body(name) : nil }

        // Every manuscript that arrives has to be in the answer, whole.
        for (name, item) in items where name.hasPrefix("book.") {
            let id = SyncRecords.key(name)
            guard result.projects[id] != nil else { throw refuse([name]) }
            for chapter in item.cloud.body["order"] as? [String] ?? [] {
                let key = "chapter." + chapter
                guard result.books[key] == id || result.gone[key] != nil || library.gone[key] != nil else { throw refuse([name]) }
            }
        }
        // Only what arrived may change. A chapter that is new here has to be the
        // second version of one that did.
        for (day, entry) in result.entries where items["day." + day] == nil {
            guard let old = try current("day." + day), SyncRecords.same(text(old), text(entry)),
                  SyncRecords.same(old["title"] as? String ?? "", entry["title"] as? String ?? ""), old["goal"] as? Int == entry["goal"] as? Int
            else { throw refuse() }
        }
        var beside = [String: [String]]()
        for (name, chapter) in result.chapters where items[name] == nil {
            if let old = try current(name) {
                guard SyncRecords.same(text(old), text(chapter)), SyncRecords.same(old["title"] as? String ?? "", chapter["title"] as? String ?? ""),
                      old["book"] as? String == result.books[name] else { throw refuse() }
            } else if let old = library.gone[name] {
                guard SyncRecords.same(text(old), text(chapter)) else { throw refuse() }
            } else {
                guard items.values.contains(where: { $0.name.hasPrefix("chapter.") && $0.base == nil && SyncRecords.same(text($0.here), text(chapter)) })
                else { throw refuse() }
                beside[result.books[name] ?? "", default: []].append(text(chapter))
            }
        }
        for (id, project) in result.projects {
            let name = "book." + id
            if items[name] == nil {
                guard let old = try current(name), SyncRecords.same(old["title"] as? String ?? "", project["title"] as? String ?? ""),
                      old["kind"] as? String == project["kind"] as? String, old["archived"] as? Bool == project["archived"] as? Bool,
                      (Journal.look(old) as NSDictionary).isEqual(Journal.look(project)) else { throw refuse() }
            }
            // A chapter can't vanish because a list leaves it out.
            guard let old = library.projectRows[id] == nil ? nil : try library.project(id) else { continue }
            for chapter in SyncRecords.chapters(old) {
                let key = try "chapter." + chapter.field("id")
                guard result.books[key] == id || result.gone[key] != nil && items[key] != nil else { throw refuse() }
            }
        }

        var missing = [String]()
        for (name, item) in items where name.hasPrefix("day.") || name.hasPrefix("chapter.") {
            let day = name.hasPrefix("day."), cloud = item.cloud.body, here = item.here
            let cloudGone = cloud["gone"] as? Bool == true, hereGone = here?["gone"] as? Bool == true
            let extra = day ? [] : beside[result.books[name] ?? cloud["book"] as? String ?? ""] ?? []
            guard let next = day ? result.entries[SyncRecords.key(name)] : result.chapters[name] else {
                // Deleted. Only if the other side had left it as it was, or its
                // text goes on in a chapter of its own.
                let untouched = cloudGone && (here == nil || hereGone || item.base != nil && !item.keep && SyncRecords.same(text(here), text(item.base))) ||
                    hereGone && item.base != nil && !item.keep && SyncRecords.same(text(cloud), text(item.base)) ||
                    cloudGone && item.base == nil && extra.contains { SyncRecords.same($0, text(here)) }
                if day || !untouched || result.gone[name] == nil { missing.append(name) }
                continue
            }
            // What was deleted here already isn't lost when the cloud's version comes back.
            let mine = hereGone && item.base == nil ? "" : text(here)
            if !SyncLineCheck.missing(base: item.base.map { text($0) }, cloud: text(cloud), local: mine, results: [text(next)] + extra).isEmpty {
                missing.append(name)
            }
        }
        if !missing.isEmpty { throw refuse(missing.sorted()) }
        try brake(items, result, library, settings)
    }

    // Ask before a large part of a page or chapter goes. Words that arrive
    // somewhere else in the same delivery have only moved.
    private func brake(_ items: [String: SyncInbox.Candidate], _ result: Merged, _ library: SyncLibrary, _ settings: SyncSettings) throws {
        var added = [String: Int](), cuts = [(item: SyncInbox.Candidate, words: Int, lost: [String: Int], title: String)]()
        let joined = Set(result.chapters.values.flatMap { $0["joinedIds"] as? [String] ?? [] })
        var next = [String: Record?]()
        for (day, entry) in result.entries { next["day." + day] = .some(entry) }
        for (name, chapter) in result.chapters { next[name] = .some(chapter) }
        for name in result.gone.keys { next[name] = .some(nil) }
        for (name, document) in next {
            let old = library.isLive(name) ? try library.body(name) : nil
            let before = SyncLineCheck.words(old?["text"] as? String ?? ""), after = SyncLineCheck.words(document?["text"] as? String ?? "")
            for (word, n) in after where n > before[word] ?? 0 { added[word, default: 0] += n - (before[word] ?? 0) }
            let lost = before.merging(after) { max(0, $0 - $1) }.filter { before[$0.key] != nil && $0.value > 0 }
            guard !lost.isEmpty, let item = items[name] else { continue }
            let total = before.values.reduce(0, +)
            if total <= 200 || document == nil && joined.contains(SyncRecords.key(name)) { continue }
            cuts.append((item, total, lost, old?["title"] as? String ?? ""))
        }
        var questions = [Record]()
        for (item, total, lost, title) in cuts {
            let gone = lost.reduce(0) { $0 + max(0, $1.value - (added[$1.key] ?? 0)) }, chapter = result.gone[item.name] != nil
            guard chapter ? gone > 200 : gone * 10 > total * 3 else { continue }
            if settings.answer(item.name, item.cloud) == "take" || result.answers[item.name] as? String == "take" { continue }
            questions.append(["kind": chapter ? "deleted" : "shortened", "name": item.name, "title": title, "words": gone, "from": item.cloud.from])
        }
        questions.sort { ($0["name"] as? String ?? "") < ($1["name"] as? String ?? "") }
        if !questions.isEmpty { throw Stop.ask(try JSONSerialization.data(withJSONObject: questions)) }
    }

    // MARK: Writing

    // Returns the days whose words are in any changed document, before or after.
    private func writeDocuments(_ db: SQLite, _ result: Merged, _ items: [String: SyncInbox.Candidate], _ library: SyncLibrary,
                                _ today: String) throws -> Set<String> {
        var days = Set(items.values.compactMap { $0.cloud.body["date"] as? String }).union(result.entries.keys)
        func note(_ document: Record?) { for run in document?["origins"] as? [[Any]] ?? [] where run.count == 4 { if let day = run[3] as? String { days.insert(day) } } }
        // The page has given every address one owner. Check it against the rest
        // of the library, as for any save.
        let active = try currentEntry(db, today)?["survivors"] == nil ? today : nil
        var owner = try ownership(db, Set(result.entries.keys), Set(result.projects.keys), active)
        for (day, incoming) in result.entries.sorted(by: { $0.key < $1.key }) {
            let current = try currentEntry(db, day)
            note(current)
            note(incoming)
            var entry = Self.merged(incoming, into: current, today)
            _ = try settlePage(&entry, &owner)
            try writeEntry(db, &entry, current)
        }
        for (id, incoming) in result.projects.sorted(by: { $0.key < $1.key }) {
            var project = incoming, chapters = SyncRecords.chapters(incoming)
            for i in chapters.indices { _ = try claimDocument(&chapters[i], &owner.claimed); note(chapters[i]) }
            project["chapters"] = chapters
            // As in saveProject: an icon chosen on another device doesn't move the
            // manuscript to the top here. Neither does one that both have chosen.
            var updated: Any?
            if let row = library.projectRows[id] {
                let current = try library.project(id)
                SyncRecords.chapters(current).forEach(note)
                try archive(db, current, key: id, projectBody: row, keep: false)
                if Self.sameWriting(current, project) { updated = current["updatedAt"] }
            }
            try db.run("INSERT OR REPLACE INTO projects (id,body) VALUES (?,?)", [id, savedVersion(&project, updated: updated)])
        }
        return days
    }

    // Text, title, goal and older counts travel. Minutes and today's counts are
    // this device's own business.
    private static func merged(_ entry: Record, into current: Record?, _ today: String) -> Record {
        // A past day this device never opened, or never closed because it had no
        // word addresses. Only its parts say what counts.
        let past = entry["date"] as? String ?? "" < today && entry["origins"] is [Any]
        guard var next = current else {
            var next = entry
            if past { next["survivors"] = WordOffsets(); next["live"] = nil }
            return next
        }
        for key in ["text", "title", "origins", "ids", "tokens", "goal", "floor", "typed", "importRanges", "legacyCredit", "journalBulk", "projectDeficit",
                    "entered", "projectEntered", "projectGrowth", "projectEdits", "journalEdits", "nonWriting", "projectNonWriting"] { next[key] = entry[key] }
        if next["survivors"] != nil {
            var books = next["manuscripts"] as? Record ?? [:]
            books["legacy"] = (entry["manuscripts"] as? Record)?["legacy"]
            next["manuscripts"] = books
        } else {
            for key in ["live", "pageWords", "projectWords", "manuscripts"] { next[key] = entry[key] }
            if past { next["survivors"] = WordOffsets(); next["live"] = nil }
        }
        return next
    }

    private func settle(_ db: SQLite, _ before: SyncLibrary, _ result: Merged, _ items: [String: SyncInbox.Candidate], _ days: Set<String>,
                        _ today: String) throws -> (entries: Set<String>, projects: Set<String>) {
        var changed = (entries: Set<String>(), projects: Set<String>())
        let library = try SyncLibrary(self, db, writer: before.writer)
        let now = try library.placed(days.union(library.parts.values.filter { $0.live != nil }.map(\.part.date)))
        try library.growClosedParts(now)
        func show(_ entry: Record, _ day: String, _ places: Places) throws -> Record {
            let parts = library.parts.values.filter { $0.part.date == day }.map(\.part).sorted { $0.writer < $1.writer }
            guard parts.contains(where: library.isSent) else { return entry }
            let next = SyncParts.show(parts, in: entry, now: places)
            // Counts that nobody could read must not hide the day's writing.
            guard (try? Self.entry(next)) != nil else { return entry }
            var row = library.mine(day) ?? SyncLibrary.PartRow(part: Part(date: day, writer: library.writer, closed: false))
            row.shown = SyncParts.Shown(all: Times(entry: next), own: row.part.times)
            library.set(row)
            return next
        }
        let shown = days.union(library.changedParts.compactMap { library.parts[$0]?.part.date })
        for day in shown.sorted() {
            guard let entry = try currentEntry(db, day) else { continue }
            // Around midnight, and after a flight west, today can be closed already.
            if day == today, entry["survivors"] == nil { continue }
            let next = try show(entry, day, now[day] ?? Places())
            if (next as NSDictionary).isEqual(entry) { continue }
            try db.run("UPDATE entries SET body=? WHERE day=?", [encode(next), day])
            changed.entries.insert(day)
        }
        Checkpoint.hit("apply.days")

        // The manuscripts whose words the changed days count, then the open day.
        let current = try currentEntry(db, today), active = current?["survivors"] == nil ? today : nil
        let books = Set(result.projects.keys).union(library.projectRows.filter { id, row in
            changed.entries.contains { row.contains("\"\($0)\"") } && !library.damaged.contains("book." + id)
        }.keys)
        var owner = try ownership(db, [], books, active)
        for id in books.sorted() {
            guard let row = try db.scalar("SELECT body FROM projects WHERE id=?", [id]) else { throw JournalError.database }
            var project = try Self.project(decode(row))
            guard try settleBook(db, &owner, &project) else { continue }
            try db.run("UPDATE projects SET body=? WHERE id=?", [encode(project), id])
            changed.projects.insert(id)
        }
        if active != nil, current != nil || !books.isEmpty {
            var entry = try current ?? Self.entry(["date": today, "text": "", "origins": [], "tokens": "", "goal": configuredGoal(db) ?? 750])
            let moment = ["completedAt", "timeTo750Ms", "breaksAtGoal"].map { ($0, entry[$0]) }
            _ = try settleDaily(&entry, current, owner, false, importing: true)
            // A merge is no moment of writing. The day counts as met by its words.
            for (key, value) in moment { entry[key] = value }
            if var row = library.mine(today) {
                row.part.places = SyncParts.openWords(SyncLibrary.live(entry, owner.books.values), row.part, library.others(today))
                library.set(row)
            }
            entry = try show(entry, today, Places())
            if current.map({ !($0 as NSDictionary).isEqual(entry) }) ?? !placeholder(entry) {
                try db.run("INSERT OR REPLACE INTO entries (day,body) VALUES (?,?)", [today, current == nil ? savedVersion(&entry) : encode(entry)])
                changed.entries.insert(today)
            }
        }
        try library.keepFindings()
        return changed
    }

    private func writeOthers(_ db: SQLite, _ raw: Record, _ result: Merged, _ items: [String: SyncInbox.Candidate], _ today: String,
                             _ settings: SyncSettings) throws -> Bool {
        var others = false
        for item in items.values where item.name.hasPrefix("bookday.") {
            let body = item.cloud.body, day = try body.field("date"), book = try body.field("book")
            let mine = result.drafts.filter { $0["date"] as? String == day && $0["projectId"] as? String == book }
            // Rows are merged one by one, so none that either side has can be missing.
            let have = Set(mine.compactMap { $0["chapterId"] as? String })
            for side in [body, item.here ?? [:]] {
                for row in side["rows"] as? [Record] ?? [] where !have.contains(row["chapterId"] as? String ?? "") {
                    let kept = item.base == nil || item.keep || !(item.base?["rows"] as? [Record] ?? []).contains { $0["chapterId"] as? String == row["chapterId"] as? String }
                    if kept { throw Stop.refused("lines", [item.name]) }
                }
            }
            if let here = item.here {
                for row in here["rows"] as? [Record] ?? [] {
                    let next = mine.first { $0["chapterId"] as? String == row["chapterId"] as? String }, text = row["text"] as? String ?? ""
                    if text.isEmpty || next.map({ SyncRecords.same(text, $0["text"] as? String ?? "") }) == true { continue }
                    var body = here
                    body["rows"] = [row]
                    try db.run("""
                        INSERT INTO sync_copy (id,name,title,body,at,reason,opened) VALUES (?,?,?,?,?,'merge',\(SyncTables.opened))
                        """, [UUID().uuidString.lowercased(), item.name, row["title"] as? String ?? "", SyncRecords.json(body), String(settings.now)])
                }
            }
            try db.run("DELETE FROM day_drafts WHERE day=? AND projectId=?", [day, book])
            for draft in mine {
                // Only with a chapter that is merged right now. One that waits, or that
                // can't be sent, differs between two devices, and each would write its own
                // text into the copy and send it again, without end.
                let follows = try day == today && items["chapter." + draft.field("chapterId")] != nil
                try writeDraft(db, follows ? refreshed(draft, db) : draft)
            }
        }
        for item in items.values {
            if item.name == "goal", let goal = item.cloud.body["goal"] as? Int {
                try db.run("INSERT OR REPLACE INTO settings (name,value) VALUES ('goal',?)", [String(goal)])
                others = true
            } else if item.name == "badges" {
                // The earliest date anyone earned it.
                for (key, date) in try Self.earnedData(item.cloud.body["earned"]) {
                    guard let date = date as? String else { continue }
                    try db.run("INSERT INTO settings (name,value) VALUES (?,?) ON CONFLICT (name) DO UPDATE SET value=min(value,excluded.value)", ["badge:" + key, date])
                }
                _ = try earned(db)
                others = true
            }
        }
        for name in Set(items.keys).union(result.pairs.keys) where name.hasPrefix("day.") || name.hasPrefix("chapter.") {
            try setPairs(db, name, result.pairs[name] ?? [])
        }
        for (name, body) in result.gone { try db.run("INSERT OR REPLACE INTO sync_gone (name,body) VALUES (?,?)", [name, SyncRecords.json(body)]) }
        for name in result.chapters.keys { try db.run("DELETE FROM sync_gone WHERE name=?", [name]) }
        for note in result.notes {
            try db.run("INSERT OR REPLACE INTO sync_note (id,body,at) VALUES (?,?,?)", [note.field("id"), SyncRecords.json(note), String(settings.now)])
        }
        return others
    }

    // Today's copy of a chapter follows the merged chapter. Its time stays, or
    // two devices would go on correcting each other.
    private func refreshed(_ draft: Record, _ db: SQLite) throws -> Record {
        guard draft["kind"] as? String != "removal", let id = draft["projectId"] as? String, let row = try db.scalar("SELECT body FROM projects WHERE id=?", [id]) else { return draft }
        let project = try Self.project(decode(row), id: id, stored: true)
        guard let chapter = SyncRecords.chapters(project).first(where: { $0["id"] as? String == draft["chapterId"] as? String }), chapter["origins"] is [Any],
              !SyncRecords.same(chapter["text"] as? String ?? "", draft["text"] as? String ?? "") else { return draft }
        var next = try datedChapter(project, chapter, draft.field("date"))
        for key in ["updatedAt", "chapterOrder", "kind", "projectSize"] { next[key] = draft[key] }
        return next
    }

    // MARK: Called by the store itself

    private func setPairs(_ db: SQLite, _ name: String, _ pairs: [Any]) throws {
        if pairs.isEmpty { try db.run("DELETE FROM sync_pair WHERE name=?", [name]) }
        else { try db.run("INSERT OR REPLACE INTO sync_pair (name,body) VALUES (?,?)", [name, SyncRecords.json(pairs)]) }
    }

    // Sync must never be the reason that a save fails.
    private func aside(_ db: SQLite, _ action: () throws -> Void) throws {
        try db.run("SAVEPOINT sync")
        do { try action() } catch { try db.run("ROLLBACK TO sync") }
        try db.run("RELEASE sync")
    }

    /// A page sends the paragraphs still kept twice, when he has chosen one.
    func keepPairs(_ db: SQLite, _ pairs: [String: Any?]) throws {
        let sent = pairs.compactMapValues { $0 as? [Any] }
        guard !sent.isEmpty, try SyncTables.exist(db) else { return }
        try aside(db) {
            for (name, value) in sent where SyncRecords.areValid(pairs: value) { try setPairs(db, name, value) }
        }
    }

    /// A day closes here. The words it holds can only be told apart by page and
    /// manuscript now, and other devices may have counted some of them.
    func closePart(_ db: SQLite, _ entry: inout Record, _ open: Record, _ projects: [Record]) throws {
        guard try SyncTables.exist(db), let day = entry["date"] as? String else { return }
        var closed = entry
        try aside(db) {
            guard let writer = try SyncSettings(db, clock)["writer"] else { return }
            let library = try SyncLibrary(self, db, writer: writer), old = library.mine(day), live = SyncLibrary.live(open, projects)
            var part = Part(date: day, writer: writer, closed: true, places: SyncParts.openWords(live, old?.part, library.others(day)),
                            times: SyncParts.ownTimes(open, writer: writer, old?.shown))
            if let old, old.part.closed { part = SyncParts.merge(old.part, part) }
            var row = SyncLibrary.PartRow(part: part, live: live, shown: old?.shown)
            library.set(row)
            let parts = library.parts.values.filter { $0.part.date == day }.map(\.part).sorted { $0.writer < $1.writer }
            if parts.contains(where: library.isSent) {
                closed = try SyncParts.show(parts, in: closed, now: library.placed([day])[day] ?? Places())
                _ = try Self.entry(closed)
                row.shown = SyncParts.Shown(all: Times(entry: closed), own: part.times)
                library.set(row)
                try db.run("UPDATE entries SET body=? WHERE day=?", [encode(closed), day])
            }
            try library.keepFindings()
            Checkpoint.hit("close")
        }
        // Read it back. If the step above was undone, the day is as it was.
        if let stored = try currentEntry(db, day) { entry = stored }
    }
}
