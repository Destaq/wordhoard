import Foundation

/// The copy made before sync starts couldn't be written. Nothing has changed.
struct BackupFailure: Error {}

// Sync's side of the journal. No lock on the database is held during a
// request to iCloud, and long reading is done without one, so a save never
// waits for sync.
extension Journal: SyncStoring {
    // Reads and thinks without a lock, then writes only if nobody else wrote in
    // between. After a few tries it takes the lock first.
    func consistent<T>(_ prepare: (SQLite) throws -> (SQLite) throws -> T) throws -> T {
        let db = try SQLite(path)
        try checkIdentity(db)
        for _ in 0..<4 {
            let before = try db.scalar("PRAGMA data_version")
            do {
                let write = try prepare(db)
                let result = try db.transaction { () -> T? in
                    guard try db.scalar("PRAGMA data_version") == before else { return nil }
                    return try write(db)
                }
                if let result { return result }
            } catch {
                // What was read half before and half after a save can look damaged.
                if try db.scalar("PRAGMA data_version") == before { throw error }
            }
        }
        return try db.transaction { try prepare(db)(db) }
    }
    // The same for answers that write nothing.
    func reading<T>(_ action: (SQLite) throws -> T) throws -> T {
        let db = try SQLite(path)
        return try db.transaction(immediate: false) {
            try checkIdentity(db)
            return try action(db)
        }
    }
    private func changing(_ action: (SQLite) throws -> Void) throws {
        let db = try SQLite(path)
        try db.transaction {
            try checkIdentity(db)
            guard try SyncTables.exist(db) else { return }
            try action(db)
        }
    }

    // MARK: On and off

    func enable(library: String, account: String, writer: String) throws {
        _ = try Self.identifier(library)
        _ = try Self.identifier(writer)
        // If this copy can't be made, sync doesn't start.
        let copy = try copyBeforeSync()
        let db = try SQLite(path)
        try db.transaction {
            try checkIdentity(db)
            let old = try SyncSettings(db, clock)
            try SyncTables.make(db)
            try note(db, copy: copy)
            // It was connected to another account, or to another place in iCloud, as
            // after a version for trying sync. Only restart puts the journal there,
            // once the writer has said so.
            if let question = CloudAccount.question(from: old["account"] ?? "", to: account) {
                try SyncTables.set(db, "enabled", "1")
                try SyncTables.set(db, "pause", question.rawValue)
                return
            }
            // The same journal, turned on again for the same account, goes on where it stopped.
            if old["account"] != account || old["library"] == nil {
                try reset(db, library: library, account: account)
            }
            try SyncTables.setWriter(db, writer)
            try SyncTables.set(db, "enabled", "1")
            // Whatever stopped it before is looked at again.
            try SyncTables.set(db, "pause", nil)
            try SyncTables.set(db, "format", "1")
            Checkpoint.hit("enable")
        }
    }

    /// Combine with this account, or upload everything again. What was agreed
    /// with the earlier library no longer counts. Everybody's parts stay.
    func restart(library: String, account: String, copied: Bool = false) throws {
        _ = try Self.identifier(library)
        if !copied { try copyBeforeRestart() }
        try changing { db in
            try reset(db, library: library, account: account)
        }
    }

    private func reset(_ db: SQLite, library: String, account: String) throws {
        try keepInbox(db, account)
        try SyncTables.dropBase(db)
        for table in ["sync_sent", "sync_inbox", "sync_day"] { try db.run("DELETE FROM \(table)") }
        for name in ["token", "complete", "pause", "group", "stopped", "answers", "waiting", "together", "apart", "rejected", "rejectedOn", "failures", "first", "waitFor", "deleted", "unseen", "whole", "had", "lost", "others", "changes", "lastSent", "lastReceived"] {
            try SyncTables.set(db, name, nil)
        }
        try SyncTables.set(db, "library", library)
        try SyncTables.set(db, "account", account)
    }

    // What has arrived and isn't combined yet may be nowhere else: iCloud's copy
    // is gone, and perhaps the device that wrote it as well.
    private func keepInbox(_ db: SQLite, _ account: String) throws {
        let settings = try SyncSettings(db, clock), agreed = settings["first"] != nil
        var marks = settings.record("kept")
        func asks(_ mark: Any) -> Bool { (mark as? Record)?["ask"] != nil }
        // He never agreed to combine this, and now he signs in somewhere else. It
        // may be another person's, so it doesn't go there. It is still in the
        // account it came from, unless that one has lost it. Then he can read it.
        if !agreed, settings["account"] != account {
            var last = [(name: String, json: String)]()
            func read(_ sql: String, _ values: [String] = []) throws {
                try db.run(sql, values) { row in
                    let row = row.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
                    last.append((row[0], row[1]))
                }
            }
            if settings["lost"] != nil { try read("SELECT name||char(10)||envelope FROM sync_inbox WHERE envelope<>'' ORDER BY name") }
            for key in marks.filter({ asks($0.value) }).keys.sorted() {
                let key = key.split(separator: " ", maxSplits: 1).map(String.init)
                try read("SELECT name||char(10)||envelope FROM sync_import WHERE name=? AND batch=?", key)
                try SyncTables.dropImport(db, key[0], key[1])
            }
            for (name, json) in last { if case .known(let version) = SyncRecords.read(name, json) { try SyncTables.keepText(db, name, version.body, now: settings.now) } }
            return try SyncTables.set(db, "kept", nil)
        }
        if agreed { marks = marks.mapValues { ($0 as? Record ?? [:]).filter { $0.key != "ask" } } }
        var rows = [(name: String, json: String)](), whole = settings["complete"] == "1" || settings["had"] == "1", groups = Set<String>(), closed = Set<String>()
        for table in ["sync_base", "sync_inbox"] {
            try db.run("SELECT name||char(10)||envelope FROM \(table) WHERE name>'group.' AND name<'group/' OR \(table == "sync_inbox") ORDER BY name") { row in
                let row = row.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
                if row[0].hasPrefix("group.") {
                    if Envelope(row[1])?.body["open"] as? Bool == false { closed.insert(SyncRecords.key(row[0])) } else { closed.remove(SyncRecords.key(row[0])) }
                } else { rows.append((row[0], row[1])) }
            }
        }
        for (name, json) in rows {
            if case .known(let version) = SyncRecords.read(name, json) { if let group = version.group { groups.insert(group) } } else { whole = false }
        }
        whole = whole && groups.isSubset(of: closed)
        for (name, json) in rows { try SyncTables.setAside(db, name, json, &marks, careful: !whole, agreed: agreed, now: settings.now) }
        try SyncTables.set(db, "kept", marks.isEmpty ? nil : SyncRecords.json(marks))
    }

    /// Readable text that has arrived and isn't in the journal yet, for the copy
    /// made before anything changes.
    private func waitingText() throws -> [Record] {
        try reading { db in
            var found = [Record]()
            guard try SyncTables.exist(db) else { return found }
            for table in ["sync_inbox", "sync_import"] {
                try db.run("SELECT name||char(10)||envelope FROM \(table) WHERE envelope<>'' ORDER BY rowid") { row in
                    let row = row.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
                    guard !["library", "group"].contains(SyncRecords.kind(row[0])), let value = SyncRecords.parse(row[1]), let body = value["body"] as? Record else { return }
                    found.append(["name": row[0], "from": value["from"] as? String ?? "", "at": value["at"] as? Int ?? 0, "body": body])
                }
            }
            return found
        }
    }

    func copyBeforeRestart() throws {
        let copy = try copyBeforeSync()
        try changing { try note($0, copy: copy) }
    }
    /// Its name, in the folder `backups`.
    @discardableResult func copyBeforeSync(_ kind: String = "before-icloud") throws -> String {
        do { return try writeCopy(kind) } catch { throw BackupFailure() }
    }
    // Settings says where it is.
    private func note(_ db: SQLite, copy: String) throws { try SyncTables.set(db, "copy", copy) }
    /// The last copy made before sync started, if it is still there.
    func copyFile(_ name: String?) -> URL? {
        guard let name else { return nil }
        let file = home.appending(components: "backups", name)
        return FileManager.default.fileExists(atPath: file.path) ? file : nil
    }
    private func writeCopy(_ kind: String) throws -> String {
        let files = FileManager.default, folder = home.appending(component: "backups")
        try files.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var copy = try backup()
        let waiting = try waitingText()
        if !waiting.isEmpty { copy["waiting"] = waiting }
        let day = clock.localDate(), bytes = try Data(encode(copy).utf8)
        // Unpacked next to it, a copy must not meet one from an earlier version.
        var plain = "\(kind)-\(day).json", number = 2
        while ["", ".gz"].contains(where: { files.fileExists(atPath: folder.appending(component: plain + $0).path) }) {
            plain = "\(kind)-\(day)-\(number).json"
            number += 1
        }
        let name = plain + ".gz"
        let partial = folder.appending(component: ".\(name).partial")
        defer { try? files.removeItem(at: partial) }
        try? files.removeItem(at: partial)
        guard files.createFile(atPath: partial.path, contents: nil, attributes: [.posixPermissions: 0o600]) else { throw JournalError.database }
        let file = try FileHandle(forUpdating: partial)
        let gzip = try Gzip.Writer(to: file)
        try gzip.write(bytes)
        try gzip.finish()
        try file.synchronize()
        try file.seek(toOffset: 0)
        var read = Data()
        try Gzip.read(file) { read.append($0); return true }
        guard read == bytes else { throw JournalError.database }
        try file.close()
        try files.moveItem(at: partial, to: folder.appending(component: name))
        return name
    }

    func disable() throws { try changing { try SyncTables.set($0, "enabled", "0") } }

    func state() throws -> SyncState {
        try reading { db in
            let settings = try SyncSettings(db, clock)
            return SyncState(enabled: settings.enabled, library: settings["library"] ?? "", account: settings["account"] ?? "",
                             writer: settings["writer"] ?? "", token: settings["token"].flatMap { Data(base64Encoded: $0) },
                             complete: settings["complete"] == "1", pause: settings.pause,
                             lastSent: settings["lastSent"].flatMap(Int.init), lastReceived: settings["lastReceived"].flatMap(Int.init))
        }
    }

    /// What the notes on other devices call this one: mac, iphone or ipad.
    func setPlace(_ place: String) throws { try changing { try SyncTables.set($0, "place", place) } }

    func pause(_ reason: PauseReason?) throws { try changing { try pause($0, reason) } }
    private func pause(_ db: SQLite, _ reason: PauseReason?) throws {
        try SyncTables.set(db, "pause", reason?.rawValue)
        // Still so if he signs in somewhere else after that.
        if reason == .zoneLost { try SyncTables.set(db, "lost", "1") }
    }

    // Single values, for what is decided outside of a pass.
    func syncValue(_ name: String) throws -> String? { try reading { try SyncTables.exist($0) ? SyncSettings($0, clock)[name] : nil } }
    func setSyncValue(_ name: String, _ value: String?) throws { try changing { try SyncTables.set($0, name, value) } }
    func setWriter(_ writer: String) throws { try changing { try SyncTables.setWriter($0, writer) } }
    func makeSyncTables() throws {
        let db = try SQLite(path)
        try db.transaction {
            try checkIdentity(db)
            try SyncTables.make(db)
        }
    }

    // MARK: Receiving

    @discardableResult func receive(_ page: CloudPage, after token: Data?) throws -> Bool {
        var moved = false
        try changing { db in
            let settings = try SyncSettings(db, clock)
            // Someone else has moved on since this was asked.
            guard settings.enabled, settings["token"].flatMap({ Data(base64Encoded: $0) }) == token else { return }
            if token == nil {
                // Everything comes again. What is still here from an earlier
                // fetch counts only if it does.
                try db.run("DELETE FROM sync_inbox WHERE envelope=''")
                try db.run("UPDATE sync_inbox SET tag=''")
                try SyncTables.set(db, "whole", "1")
            }
            if !page.items.isEmpty || !page.deleted.isEmpty || !page.failed.isEmpty { try SyncTables.set(db, "had", nil) }
            var marks = settings.record("kept")
            for item in page.items { try arrive(db, item, &marks) }
            try meet(db, page.items, settings)
            Checkpoint.hit("receive.items")
            for name in page.deleted { try forget(db, name) }
            if !page.deleted.isEmpty {
                let old = (settings.record("deleted")["names"] as? [String] ?? []).filter { !page.deleted.contains($0) }
                try SyncTables.set(db, "deleted", SyncRecords.json(["names": Array((old + page.deleted).suffix(200))]))
            }
            try SyncTables.set(db, "lastReceived", String(settings.now))
            if !page.failed.isEmpty {
                // Ask twice more for the same page. Then go on without them.
                let mark = SyncRecords.hash(token ?? Data()), old = settings.record("failures")
                let passes = (old["at"] as? String == mark ? old["passes"] as? Int ?? 0 : 0) + 1
                if passes < 3 {
                    try SyncTables.set(db, "failures", SyncRecords.json(["at": mark, "passes": passes]))
                    try SyncTables.set(db, "complete", nil)
                    return try keep(db, marks, settings)
                }
                for name in page.failed {
                    try setAside(db, name, for: nil, &marks)
                    try db.run("INSERT OR REPLACE INTO sync_inbox (name,envelope,tag,held) VALUES (?,'','','damaged')", [name])
                }
            }
            try keep(db, marks, settings)
            try SyncTables.set(db, "failures", nil)
            // Fetching from the beginning brings the library record as well. If
            // it doesn't, the zone was deleted and made again, and is empty but
            // for later changes. Without this check, everything here would
            // count as sent, and nobody would ever send it again.
            var unseen = try token == nil ? db.scalar("SELECT 1 FROM sync_base WHERE name='library'") != nil : settings["unseen"] != nil
            if (page.items.map(\.name) + page.failed).contains("library") { unseen = false }
            try SyncTables.set(db, "unseen", unseen && page.more ? "1" : nil)
            if unseen, !page.more {
                try pause(db, .zoneLost)
                // Look again from the beginning when he comes back to it.
                for name in ["token", "complete"] { try SyncTables.set(db, name, nil) }
                moved = true
                return
            }
            // Only in our own library. Somebody else's says nothing about ours.
            if token == nil || settings["whole"] != nil, !page.more, try db.scalar("SELECT json_extract(envelope,'$.library') FROM sync_inbox WHERE name='library' AND envelope<>''") == settings["library"] {
                // iCloud no longer says what was deleted that long ago. What it
                // didn't send isn't there, and is sent again.
                var lost = [String]()
                try db.run("SELECT name FROM sync_base WHERE name NOT IN (SELECT name FROM sync_inbox WHERE tag<>'' OR envelope='')") { lost.append($0) }
                for name in lost { try forget(db, name) }
            }
            if !page.more { try SyncTables.set(db, "whole", nil) }
            try SyncTables.set(db, "lost", nil)
            try SyncTables.set(db, "token", page.token.base64EncodedString())
            try SyncTables.set(db, "complete", page.more ? nil : "1")
            Checkpoint.hit("receive.token")
            moved = true
        }
        return moved
    }

    func receive(named names: [String], _ items: [CloudItem]) throws {
        try changing { db in
            let settings = try SyncSettings(db, clock)
            guard settings.enabled else { return }
            var marks = settings.record("kept")
            for item in items where names.contains(item.name) { try arrive(db, item, &marks) }
            try meet(db, items, settings)
            try keep(db, marks, settings)
            for name in names where !items.contains(where: { $0.name == name }) {
                // A record that still can't be read stays where it is.
                if try db.scalar("SELECT 1 FROM sync_inbox WHERE name=? AND envelope=''", [name]) == nil { try forget(db, name) }
            }
        }
    }

    // Whether another device has ever sent something. Until then this one is
    // alone, and Settings says what to do on the others.
    private func meet(_ db: SQLite, _ items: [CloudItem], _ settings: SyncSettings) throws {
        guard settings["others"] == nil, items.contains(where: {
            guard let writer = SyncRecords.parse($0.envelope)?["writer"] as? String else { return false }
            return writer != settings["writer"]
        }) else { return }
        try SyncTables.set(db, "others", "1")
    }
    private func keep(_ db: SQLite, _ marks: Record, _ settings: SyncSettings) throws {
        if marks.count != settings.record("kept").count { try SyncTables.set(db, "kept", SyncRecords.json(marks)) }
    }
    // A version that still waits here gives its place only to one that contains
    // it: a later one of the same record, or one that names it. Any other comes
    // from a record that was made anew, by someone who may never have seen it.
    private func setAside(_ db: SQLite, _ name: String, for next: String?, _ marks: inout Record) throws {
        guard let json = try db.scalar("SELECT envelope FROM sync_inbox WHERE name=? AND envelope<>''", [name]), json != next else { return }
        if let next {
            let line = SyncRecords.parse(json)?["line"] as? String
            switch SyncRecords.read(name, next) {
            case .known(let next): if line == next.line || Envelope(json).map({ SyncVersions.batches(next).contains($0.batch) }) == true { return }
            // From a newer version of the app, like the one before it. They would pile
            // up here until the update, and then bring back what was deleted.
            case .newer, .unknownKind: if let line, line == SyncRecords.parse(next)?["line"] as? String, SyncRecords.isNewer(name, json) { return }
            case .damaged: break
            }
        }
        let settings = try SyncSettings(db, clock)
        try SyncTables.setAside(db, name, json, &marks, careful: true, agreed: settings["first"] != nil, now: settings.now)
        // If it couldn't be combined before, it is tried once more, in its new place.
        var stopped = settings.record("stopped")
        if stopped.removeValue(forKey: name) != nil { try SyncTables.set(db, "stopped", stopped.isEmpty ? nil : SyncRecords.json(stopped)) }
    }
    private func arrive(_ db: SQLite, _ item: CloudItem, _ marks: inout Record) throws {
        let text = String(data: item.envelope, encoding: .utf8) ?? "", value = SyncRecords.parse(item.envelope)
        if let old = try db.scalar("SELECT envelope FROM sync_inbox WHERE name=?", [item.name]), let old = SyncRecords.parse(old), let value,
           old["line"] as? String == value["line"] as? String, let before = old["n"] as? Int, let n = value["n"] as? Int, n < before { return }
        // Zero bytes can't be bound as text, and no record of ours has one.
        let envelope = value == nil || text.utf8.contains(0) ? "" : text
        try setAside(db, item.name, for: envelope, &marks)
        try db.run("INSERT OR REPLACE INTO sync_inbox (name,envelope,tag,held) VALUES (?,?,?,nullif(?,''))",
                   [item.name, envelope, (item.tag ?? Data()).base64EncodedString(), envelope.isEmpty ? "damaged" : ""])
    }

    // iCloud says the record is gone. The writing stays, and is sent again as a
    // new record. A version that hadn't been merged yet is still merged.
    private func forget(_ db: SQLite, _ name: String) throws {
        try SyncTables.dropBase(db, name)
        try db.run("DELETE FROM sync_sent WHERE name=?", [name])
        try db.run("DELETE FROM sync_inbox WHERE name=? AND envelope=''", [name])
        try db.run("UPDATE sync_inbox SET tag='' WHERE name=?", [name])
    }

    func forgetToken(_ token: Data?) throws {
        try changing { db in
            guard try SyncSettings(db, clock)["token"].flatMap({ Data(base64Encoded: $0) }) == token else { return }
            // What is here was whole, until the first answer to the next question.
            if try SyncSettings(db, clock)["complete"] == "1" { try SyncTables.set(db, "had", "1") }
            for name in ["token", "complete", "failures"] { try SyncTables.set(db, name, nil) }
        }
    }

    private func survey(_ db: SQLite) throws -> SyncInbox {
        let settings = try SyncSettings(db, clock)
        return try SyncInbox(SyncLibrary(self, db, writer: settings["writer"] ?? ""), settings)
    }

    func sortInbox() throws -> InboxSummary {
        while true {
            let (summary, again) = try sortOnce()
            if !again { return summary }
        }
    }
    // Again if something else from a file had been waiting behind what is settled now.
    private func sortOnce() throws -> (InboxSummary, Bool) {
        guard try state().enabled || importsWaiting() > 0 else { return (InboxSummary(), false) }
        return try consistent { db in
            let inbox = try survey(db), today = clock.localDate(), settings = inbox.settings
            var summary = InboxSummary(ready: inbox.ready.count, unreadable: inbox.unreadable, question: !inbox.questions.isEmpty, first: inbox.asksFirst,
                                       newer: inbox.newer, closed: inbox.held["library"] != nil)
            for reason in inbox.held.values { summary.held[reason, default: 0] += 1 }
            let again = inbox.pause == nil && (!inbox.masked.isEmpty || !inbox.behind.isEmpty || inbox.parted) && !inbox.settled.isEmpty
            return { db in
                if let pause = inbox.pause { try SyncTables.set(db, "pause", pause.rawValue) }
                else {
                    if inbox.changes { try inbox.write(db) }
                    let questions = inbox.questions.isEmpty ? nil : try SyncRecords.json(["list": inbox.questions])
                    if (settings["newer"] != nil) != inbox.newer { try SyncTables.set(db, "newer", inbox.newer ? "1" : nil) }
                    if settings["questions"] != questions { try SyncTables.set(db, "questions", questions) }
                    let ahead = try inbox.ahead.map { try SyncRecords.json($0) }
                    if inbox.ready.isEmpty { for name in ["together", "apart"] where settings[name] != nil { try SyncTables.set(db, name, nil) } }
                    if settings["aheadOffer"] != ahead { try SyncTables.set(db, "aheadOffer", ahead) }
                }
                if settings["openedDate"] != today { try SyncTables.prune(db, now: settings.now, today: today) }
                Checkpoint.hit("sort")
                return (summary, again)
            }
        }
    }

    // MARK: Merging

    static let workDocuments = 40, workBytes = 4 * 1024 * 1024

    func work() throws -> Data {
        // The page asks at every start, also on a device that has never had sync on.
        if let today = try reading({ try SyncTables.exist($0) ? nil : writingDay($0) }) {
            return try JSONSerialization.data(withJSONObject: ["id": "", "items": [Record](), "more": false, "today": today, "pairs": Record(), "gone": [Record](), "parts": [Record]()] as Record)
        }
        // Read again if a save came in between, but write nothing.
        return try consistent { db in
            let inbox = try survey(db), library = inbox.library
            let (names, more) = inbox.pause == nil ? inbox.selection(documents: Self.workDocuments, bytes: Self.workBytes, groups: inbox.together) : ([], false)
            var items = [Record]()
            for name in names {
                guard let item = inbox.candidates[name] else { continue }
                var row: Record = ["name": name, "cloud": SyncRecords.parse(item.cloud.json) ?? [:], "ancestry": item.base == nil ? "none" : "base"]
                row["base"] = item.base
                row["local"] = item.here
                if item.revision > 0 { row["revision"] = item.revision }
                if item.keep { row["keep"] = true }
                items.append(row)
            }
            var reply: Record = ["id": names.isEmpty ? "" : try inbox.identity(names), "items": items, "more": more, "today": library.today]
            // Everything the page doesn't hold itself, but has to know to merge.
            reply["pairs"] = library.pairs.filter { !$0.value.isEmpty }
            reply["gone"] = library.gone.values.sorted { ($0["id"] as? String ?? "") < ($1["id"] as? String ?? "") }
            let days = Set(items.compactMap { ($0["cloud"] as? Record)?["body"] as? Record }.compactMap { $0["date"] as? String })
            reply["parts"] = library.parts.values.filter { days.contains($0.part.date) && library.isSent($0.part) }.map(\.part.record)
                .sorted { "\($0["date"] ?? "") \($0["writer"] ?? "")" < "\($1["date"] ?? "") \($1["writer"] ?? "")" }
            if inbox.asksFirst { reply["first"] = true }
            let data = try JSONSerialization.data(withJSONObject: reply, options: .withoutEscapingSlashes)
            return { _ in data }
        }
    }

    // MARK: Sending

    func outgoing(limit: Int, inlineBytes: Int) throws -> Outgoing {
        guard try state().enabled else { return Outgoing() }
        let limit = max(2, min(limit, 200))
        return try consistent { db in
            let inbox = try survey(db), library = inbox.library, settings = inbox.settings
            // Only with everything read, nothing undecided and no newer format in sight.
            guard inbox.pause == nil, settings["complete"] == "1", !inbox.newer, !inbox.asksFirst, inbox.held["library"] == nil
            else { return { _ in Outgoing() } }
            // What came back by itself is written first. Then ask again.
            guard inbox.settled.isEmpty else { return { try inbox.write($0); return Outgoing(more: true) } }
            try library.countParts()
            let batch = try Send(self, db, inbox).batch(limit: limit, inlineBytes: inlineBytes)
            return { db in
                try inbox.write(db)
                for (name, value) in batch.settings where settings[name] != value { try SyncTables.set(db, name, value) }
                for (item, version) in zip(batch.outgoing.items, batch.versions) {
                    try db.run("INSERT OR IGNORE INTO sync_sent (name,line,n,envelope) VALUES (?,?,CAST(? AS INTEGER),?)",
                               [item.name, version.line, String(version.n), version.json])
                }
                Checkpoint.hit("outgoing")
                return batch.outgoing
            }
        }
    }

    /// How much iCloud doesn't have yet, for Settings. It needs no network.
    func countWaiting() throws {
        guard try state().enabled else { return }
        try consistent { db in
            let library = try survey(db).library
            try library.countParts()
            let count = String(try Self.changed(library, library.sendableParts()).names.count)
            return { db in if try db.scalar("SELECT value FROM sync_state WHERE name='changes'") != count { try SyncTables.set(db, "changes", count) } }
        }
    }
    private static func changed(_ library: SyncLibrary, _ parts: [String: Part]) throws -> (hashes: [String: String], names: Set<String>) {
        var hashes = library.hashes
        for (name, part) in parts { hashes[name] = try SyncRecords.bodyHash(part.record) }
        return (hashes, Set(hashes.filter { library.base[$0.key]?.hash != $0.value }.keys))
    }

    // One atomic save, or the next piece of a larger one.
    private struct Send {
        let journal: Journal, db: SQLite, inbox: SyncInbox, library: SyncLibrary, settings: SyncSettings
        struct Batch { var outgoing = Outgoing(), versions = [Envelope](), settings = [(String, String?)]() }

        init(_ journal: Journal, _ db: SQLite, _ inbox: SyncInbox) {
            (self.journal, self.db, self.inbox, library, settings) = (journal, db, inbox, inbox.library, inbox.settings)
        }

        func body(_ name: String, _ parts: [String: Part]) throws -> Record? { try parts[name]?.record ?? library.body(name) }

        func batch(limit: Int, inlineBytes: Int) throws -> Batch {
            let parts = library.sendableParts()
            var (hashes, changed) = try Journal.changed(library, parts)
            // The ones refused for their own sake, unless they changed since.
            let refused = settings.record("rejected")
            let rejected = Set(changed.filter { refused[$0] as? String == hashes[$0] })
            // Counted with the ones that are held back: they aren't in iCloud yet.
            var result = Batch()
            result.settings = [("changes", String(changed.count))]
            // What can't be read here is never sent, and Settings says so.
            let unread = library.damaged.sorted().prefix(100)
            result.settings.append(("unread", unread.isEmpty ? nil : try SyncRecords.json(["names": Array(unread)])))
            // Changed or merged since. Settings must not go on naming them.
            if rejected.count < refused.count {
                let left = refused.filter { rejected.contains($0.key) }
                result.settings.append(("rejected", left.isEmpty ? nil : try SyncRecords.json(left)))
            }
            changed.subtract(try blocked(changed, rejected, parts))
            var group = settings["group"].flatMap { SyncRecords.parse($0) }
            if let id = group?["id"] as? String, library.base["group." + id]?.open == false { group = nil }
            if changed.isEmpty, group == nil { return result }
            let fresh = library.base["library"] == nil
            let room = limit - (fresh ? 1 : 0)
            var names = changed.sorted { Self.order($0, hashes, library) < Self.order($1, hashes, library) }, last = true
            if group == nil, names.count > room { group = ["id": UUID().uuidString.lowercased(), "total": names.count] }
            var id: String?
            if let group {
                id = group["id"] as? String
                last = names.count < room
                if !last { names = Array(names.prefix(room - 1)) }
            }
            var records = [(String, Record)]()
            if fresh { records.append(("library", ["id": settings["library"] ?? "", "created": settings.now])) }
            if let id, let total = group?["total"] as? Int {
                let name = "group." + id
                let body: Record = ["total": total, "open": !last]
                // Written at the start and at the end. The pieces between don't touch it.
                if library.base[name].map({ $0.open == last }) ?? true { records.append((name, body)) }
            }
            for name in names { if let body = try body(name, parts) { records.append((name, body)) } }
            if records.isEmpty { return result }
            result.outgoing.more = !last
            result.settings.append(("group", try group.map { try SyncRecords.json($0) }))
            try fill(&result, records, group: id, inlineBytes: inlineBytes)
            return result
        }

        private func fill(_ result: inout Batch, _ records: [(String, Record)], group: String?, inlineBytes: Int) throws {
            let unanswered = Dictionary(uniqueKeysWithValues: records.map { ($0.0, library.sent($0.0)) })
            // The very same save again, if it got no answer and nothing changed.
            // It may still arrive, and then it is the same version.
            func again() throws -> [Envelope]? {
                guard let batch = unanswered[records[0].0]?.last?.batch,
                      try db.scalar("SELECT count(*) FROM sync_sent WHERE json_extract(envelope,'$.batch')=?", [batch]) == String(records.count)
                else { return nil }
                var rows = [Envelope]()
                for (name, body) in records {
                    guard let row = unanswered[name]?.last(where: { $0.batch == batch }), try row.hash == SyncRecords.bodyHash(body),
                          row.n == (library.base[name]?.n ?? 0) + 1, library.base[name].map({ $0.line == row.line }) ?? true, row.group == group,
                          row.library == settings["library"] else { return nil }
                    rows.append(row)
                }
                return rows
            }
            let batch: String
            if let rows = try again() {
                result.versions = rows
                result.outgoing.again = true
                batch = rows[0].batch
            } else {
                batch = UUID().uuidString.lowercased()
                let sender = SyncAncestry.Sender(library: settings["library"] ?? "", writer: library.writer,
                                                 from: settings["place"] ?? SyncTables.device, at: settings.now,
                                                 day: journal.clock.localDate(), batch: batch, group: group)
                result.versions = try records.map { name, body in
                    let base = library.envelope(name), files = library.files[name] == nil ? nil : library.versions(name)
                    return try SyncAncestry.nextVersion(body, base, unanswered: unanswered[name] ?? [], sender,
                                                        root: base == nil ? (files == nil ? library.agreed[name] : nil) ?? library.root(name) : nil, merged: SyncVersions.merged(files, base, library.past[name] ?? []))
                }
            }
            var inline = Set(records.indices), size = result.versions.reduce(0) { $0 + $1.json.utf8.count }
            for i in records.indices.sorted(by: { result.versions[$0].json.utf8.count > result.versions[$1].json.utf8.count }) {
                let bytes = result.versions[i].json.utf8.count
                guard size > inlineBytes || bytes > SyncLoop.recordBytes else { break }
                inline.remove(i)
                size -= bytes
            }
            result.outgoing.batch = batch
            result.outgoing.items = zip(records, result.versions).enumerated().map { i, pair in
                let (name, version) = (pair.0.0, pair.1)
                return CloudItem(name: name, kind: SyncRecords.kind(name), format: 1, envelope: Data(version.json.utf8),
                                 tag: library.base[name].flatMap { Data(base64Encoded: $0.tag) }, inline: inline.contains(i))
            }
        }

        // Additions come before removals, for a reader who sees only half of them.
        private static func order(_ name: String, _ hashes: [String: String], _ library: SyncLibrary) -> String {
            let key = SyncRecords.key(name)
            return switch SyncRecords.kind(name) {
            case "day": "1 \(key)"
            case "part": "1 \(key)"
            case "chapter": library.gone[name] == nil ? "2 \(key)" : "4 \(key)"
            default: "3 \(name)"
            }
        }

        // A document that can't be sent holds back the ones that exchanged text
        // with it. Alone, they would take a paragraph away everywhere else.
        private func blocked(_ changed: Set<String>, _ rejected: Set<String>, _ parts: [String: Part]) throws -> Set<String> {
            let waiting = inbox.names.subtracting(inbox.refusedKept)
            var stuck = waiting.union(library.damaged).union(rejected)
            stuck.formIntersection(changed.union(waiting).union(library.damaged))
            return try library.linked(to: stuck, among: changed) { name in try body(name, parts) } others: { inbox.bodies[$0] }
        }
    }

    // MARK: Answers

    private func rows(_ db: SQLite, _ batch: String) throws -> [(name: String, version: Envelope)] {
        var rows = [(name: String, version: Envelope)]()
        try db.run("SELECT name||char(10)||envelope FROM sync_sent WHERE json_extract(envelope,'$.batch')=?", [batch]) { row in
            let row = row.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
            if let version = Envelope(row[1]) { rows.append((row[0], version)) }
        }
        return rows
    }

    func accepted(_ batch: String, tags: [String: Data]) throws {
        try changing { db in
            for (name, version) in try rows(db, batch) {
                guard let tag = tags[name], !tag.isEmpty else { continue }
                // A late answer never moves the base backwards. With an older
                // one, a paragraph that was put back would be deleted again.
                let base = try db.scalar("SELECT envelope FROM sync_base WHERE name=?", [name]).flatMap { Envelope($0) }
                if base == nil || base?.line != version.line || version.n > base?.n ?? 0 {
                    try db.run("INSERT OR REPLACE INTO sync_base (name,envelope,tag) VALUES (?,?,?)", [name, version.json, tag.base64EncodedString()])
                }
                try db.run("DELETE FROM sync_sent WHERE name=? AND envelope=?", [name, version.json])
                if name.hasPrefix("group."), version.body["open"] as? Bool == false { try SyncTables.set(db, "group", nil) }
                Checkpoint.hit("accepted")
            }
            let settings = try SyncSettings(db, clock)
            try SyncTables.set(db, "lastSent", String(settings.now))
            if settings["first"] == nil { try SyncTables.set(db, "first", "combine") }
        }
    }

    func refused(_ batch: String) throws {
        try changing { db in try db.run("DELETE FROM sync_sent WHERE json_extract(envelope,'$.batch')=?", [batch]) }
    }

    func reject(_ names: [String], in batch: String) throws {
        try changing { db in
            var rejected = try SyncSettings(db, clock).record("rejected")
            for (name, version) in try rows(db, batch) where names.contains(name) { rejected[name] = version.hash }
            try SyncTables.set(db, "rejected", SyncRecords.json(rejected))
            try SyncTables.set(db, "rejectedOn", clock.localDate())
        }
    }
    /// iCloud may take today, or from a newer app, what it refused before.
    func retryRejected(after update: Bool = false) throws {
        guard try syncValue("rejected") != nil, try update || syncValue("rejectedOn") != clock.localDate() else { return }
        try setSyncValue("rejected", nil)
    }

    func tags(_ names: [String]) throws -> [String: Data] {
        try reading { db in
            var tags = [String: Data]()
            guard try SyncTables.exist(db) else { return tags }
            for name in names {
                // Something new is waiting in the inbox: that is news as well.
                let tag = try db.scalar("SELECT coalesce((SELECT 'inbox '||tag FROM sync_inbox WHERE name=?),(SELECT tag FROM sync_base WHERE name=?),'')", [name, name])
                tags[name] = Data((tag ?? "").utf8)
            }
            return tags
        }
    }
}
