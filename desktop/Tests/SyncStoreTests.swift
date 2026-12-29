import Foundation
import os

typealias SyncRecord = [String: Any]

/// What Finder makes of a copy.
func unpacked(_ copy: URL) throws -> Data {
    let file = try FileHandle(forReadingFrom: copy)
    var bytes = Data()
    try Gzip.read(file) { bytes.append($0); return true }
    return bytes
}

func syncCheck(_ passed: @autoclosure () throws -> Bool, _ message: @autoclosure () throws -> String = "",
               file: StaticString = #file, line: UInt = #line) throws {
    let passed = try passed(), message = passed ? "" : try message()
    precondition(passed, message, file: file, line: line)
}

/// One device with invented writing, its own journal and its own clock.
final class SyncPhone: @unchecked Sendable {
    let journal: Journal, writer = UUID().uuidString.lowercased(), folder: URL
    private let time: OSAllocatedUnfairLock<Date>

    init(_ folder: URL, _ root: URL, now: String = "2027-01-10T10:00:00Z") throws {
        let time = OSAllocatedUnfairLock(initialState: try Date(now, strategy: .iso8601))
        self.time = time
        self.folder = folder.appending(component: "sync-" + UUID().uuidString)
        journal = try Journal(home: self.folder, publicRoot: root, clock: Clock(now: { time.withLock { $0 } }, zone: { .gmt }), keepsOriginals: false)
    }
    func move(to now: String) throws { let date = try Date(now, strategy: .iso8601); time.withLock { $0 = date } }
    func later(_ seconds: Double) { time.withLock { $0 += seconds } }

    func entry(_ day: String) throws -> SyncRecord? {
        (try journal.read()["entries"] as? [SyncRecord])?.first { $0["date"] as? String == day }
    }
    func project(_ id: String) throws -> SyncRecord? {
        (try journal.projects()["projects"] as? [SyncRecord])?.first { $0["id"] as? String == id }
    }
    /// Words typed one after another on one page, each with its own address.
    static func page(_ words: Int, key: String, day: String) -> SyncRecord {
        let text = Array(repeating: "rain", count: words).joined(separator: " ")
        let origins: [Any] = words == 0 ? [] : [[0, text.count, "typed", day] as [Any]]
        let ids: SyncRecord = words == 0 ? [:] : ["0": [key, 0] as [Any]]
        let tokens = (0..<words).map { $0 == 0 ? "0,4" : "1,4" }.joined(separator: ",")
        return ["text": text, "origins": origins, "ids": ids, "tokens": tokens]
    }
    func write(_ day: String, _ words: Int, key: String = "4a7b315f-70de-4b87-912d-000000000001") throws {
        var page = Self.page(words, key: key, day: day)
        page["revision"] = try entry(day)?["revision"] as? Int ?? 0
        page["pageWords"] = words
        page["peakWords"] = words
        page["live"] = [key: (0..<words).map { $0 * 5 }]
        let (status, _) = try journal.save(day, page)
        precondition(status == 200)
    }
    func saveBook(_ id: String, _ chapters: [(String, String)], title: String = "Rain") throws {
        let revision = try project(id)?["revision"] as? Int ?? 0
        let list = chapters.map { id, text -> SyncRecord in
            let origins: [Any] = text.isEmpty ? [] : [[0, text.utf16.count, "pasted"] as [Any]]
            return ["id": id, "title": "", "text": text, "frozen": 0, "origins": origins, "tokens": ""]
        }
        let reply = try journal.saveProject(id, ["id": id, "title": title, "kind": "book", "archived": false, "revision": revision, "frozen": 0, "chapters": list])
        precondition(reply.0 == 200, "\(reply)")
    }

    func query(_ sql: String) throws -> [String] {
        var rows = [String]()
        try SQLite(journal.path).run(sql) { rows.append($0) }
        return rows
    }
    func count(_ table: String) throws -> Int { Int(try query("SELECT count(*) FROM \(table)")[0])! }
    func work() throws -> SyncRecord { SyncRecords.parse(try journal.work())! }

    // Everything except what sync itself remembers.
    func documents() throws -> [String] {
        try query("SELECT day||body FROM entries ORDER BY day") + query("SELECT id||body FROM projects ORDER BY id") +
            query("SELECT day||body FROM day_drafts ORDER BY day,rowid") + query("SELECT name||value FROM settings ORDER BY name")
    }

    /// The page, for writing that only one side has. It takes the document as the other device shows it.
    func bring(from other: SyncPhone) throws -> ApplyResult {
        let work = try work(), items = work["items"] as! [SyncRecord]
        var entries = [SyncRecord](), projects = [String: SyncRecord](), gone = [SyncRecord](), drafts = [SyncRecord]()
        for item in items {
            let name = item["name"] as! String, body = (item["cloud"] as! SyncRecord)["body"] as! SyncRecord, key = SyncRecords.key(name)
            switch SyncRecords.kind(name) {
            case "day":
                var entry = try other.entry(key)!
                entry["revision"] = try self.entry(key)?["revision"] as? Int ?? 0
                entries.append(entry)
            case "book", "chapter":
                if body["gone"] as? Bool == true { gone.append(body) }
                let id = name.hasPrefix("book.") ? key : body["book"] as! String
                var project = try other.project(id)!
                project["revision"] = try self.project(id)?["revision"] as? Int ?? 0
                projects[id] = project
            case "bookday": drafts += SyncRecords.bookdayDrafts(body)
            default: break
            }
        }
        return try journal.apply(JSONSerialization.data(withJSONObject: [
            "id": work["id"]!, "names": items.map { $0["name"]! }, "entries": entries, "projects": Array(projects.values), "gone": gone, "dayDrafts": drafts,
        ]))
    }
}

/// Two journals without a cloud: what one sends goes straight into the other's inbox.
private struct Post {
    var records = [String: (item: CloudItem, tag: Data)](), seq = 0
    mutating func send(_ phone: SyncPhone, answer: Bool = true) throws -> Outgoing {
        let batch = try phone.journal.outgoing(limit: 200, inlineBytes: 1_200_000)
        var tags = [String: Data]()
        for item in batch.items {
            precondition(records[item.name]?.tag == item.tag, item.name)
            seq += 1
            tags[item.name] = Data("t\(seq)".utf8)
            records[item.name] = (item, tags[item.name]!)
        }
        if answer { try phone.journal.accepted(batch.batch, tags: tags) }
        return batch
    }
    func receive(_ phone: SyncPhone, _ names: [String]? = nil, more: Bool = false, token: String = "") throws {
        let items = records.filter { names?.contains($0.key) ?? true }.map { name, record in
            CloudItem(name: name, kind: record.item.kind, format: 1, envelope: record.item.envelope, tag: record.tag)
        }
        try phone.journal.receive(CloudPage(items: items, token: Data("\(seq)\(token)".utf8), more: more), after: phone.journal.state().token)
        _ = try phone.journal.sortInbox()
    }
}

private let bookID = "64f81d73-dff9-4442-8ab3-60913d25cb5d", one = "a35466c2-8db4-48ef-bcdb-c825017b8648", two = "4a7b315f-70de-4b87-912d-46ea36520370"
private let tenth = "2027-01-10", eleventh = "2027-01-11"
let syncLibrary = "0f0f0f0f-1111-4222-8333-444444444444"

private func fixtures(_ name: String) throws -> [(String, SyncRecord)] {
    // desktop/build.sh runs the tests in the folder desktop.
    let folder = URL(filePath: FileManager.default.currentDirectoryPath).deletingLastPathComponent().appending(path: "tests/fixtures/" + name)
    return try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil).filter { $0.pathExtension == "json" }
        .map { ($0.lastPathComponent, SyncRecords.parse(try Data(contentsOf: $0))!) }.sorted { $0.0 < $1.0 }
}

func testSyncStore(in folder: URL, root: URL) async throws {
    try testSyncRules()
    try testSyncOff(folder, root)
    try testSending(folder, root)
    try testReceiving(folder, root)
    try testApplying(folder, root)
    try testParts(folder, root)
    try testHolding(folder, root)
    try testCopies(folder, root)
    try testKeeping(folder, root)
}

private func testSyncRules() throws {
    let canonical = try fixtures("canonical")
    precondition(canonical.count > 10)
    for (file, value) in canonical {
        let body = value["body"] as? SyncRecord ?? value["value"] as! SyncRecord
        try syncCheck(SyncRecords.same(SyncRecords.json(body), value["canonical"] as! String), file)
        if let hash = value["hash"] as? String { try syncCheck(SyncRecords.bodyHash(body) == hash, file) }
        if let text = value["textHash"] as? String { precondition(SyncRecords.textHash(body) == text, file) }
        if let name = value["name"] as? String { precondition(SyncRecords.isValid(name, body), file) }
    }
    // The same files refuse the same broken merges in both languages.
    let merges = try fixtures("merges")
    precondition(merges.contains { $0.1["ok"] as? Bool == false } && merges.contains { $0.1["ok"] as? Bool == true })
    for (file, value) in merges {
        let results = [value["result"] as! String] + [value["extra"] as? String].compactMap { $0 }
        let missing = SyncLineCheck.missing(base: value["base"] as? String, cloud: value["cloud"] as! String, local: value["local"] as! String, results: results)
        precondition(missing.isEmpty == value["ok"] as? Bool, "\(file): \(missing)")
    }

    // A record holds its envelope, or @ and the envelope in a file. An old file can stay behind.
    let envelope = Data("{\"n\":1}".utf8), old = Data("{\"n\":0}".utf8)
    let small = CloudFields.encode(CloudItem(name: "goal", kind: "goal", format: 1, envelope: envelope))
    precondition(small.data == envelope && small.file == nil)
    let large = CloudFields.encode(CloudItem(name: "goal", kind: "goal", format: 1, envelope: envelope, inline: false))
    precondition(large.data == Data("@".utf8) && large.file == envelope)
    precondition(CloudFields.decode(data: envelope, file: old) == envelope && CloudFields.decode(data: Data("@".utf8), file: envelope) == envelope)
    precondition(CloudFields.decode(data: Data("@".utf8), file: nil) == nil && CloudFields.decode(data: nil, file: envelope) == nil)

    // The look of a manuscript is checked as in the journal itself, and as in the page.
    let looks = SyncRecords.parse(try Data(contentsOf: URL(filePath: FileManager.default.currentDirectoryPath).deletingLastPathComponent()
        .appending(path: "tests/looks.json")))!
    for (key, values) in looks as! [String: [String: [Any]]] {
        let plain: SyncRecord = ["id": bookID, "title": "Rain", "kind": "book", "archived": false, "order": [one]], name = "book." + bookID
        for value in values["good"]! {
            let body = plain.merging([key: value]) { $1 }, made = SyncRecords.bookBody(body.merging(["chapters": [["id": one]]]) { $1 })
            precondition(SyncRecords.isValid(name, body), "\(value)")
            try syncCheck(SyncRecords.same(SyncRecords.json(made), SyncRecords.json(body)), "\(value)")
        }
        for value in values["bad"]! {
            precondition(!SyncRecords.isValid(name, plain.merging([key: value]) { $1 }), "\(value)")
            precondition(SyncRecords.bookBody(plain.merging([key: value]) { $1 })[key] == nil)
        }
    }

    // An unknown field waits for an update. It is never dropped.
    func envelopeJSON(_ body: SyncRecord, _ name: String) throws -> SyncRecord {
        let sender = SyncAncestry.Sender(library: syncLibrary, writer: one, from: "mac", at: 1, day: tenth, batch: two)
        return SyncRecords.parse(try SyncAncestry.nextVersion(body, nil, unanswered: [], sender).json)!
    }
    var goal = try envelopeJSON(["goal": 500], "goal")
    func reading(_ name: String, _ value: SyncRecord) throws -> String {
        switch SyncRecords.read(name, try SyncRecords.json(value)) { case .known: "known"; case .newer: "newer"; case .unknownKind: "kind"; case .damaged: "damaged" }
    }
    try syncCheck(reading("goal", goal) == "known")
    try syncCheck(reading("mood", goal) == "kind")
    goal["later"] = 1
    try syncCheck(reading("goal", goal) == "newer")
    goal["later"] = nil
    goal["format"] = 2
    try syncCheck(reading("goal", goal) == "newer")
    try syncCheck(reading("goal", envelopeJSON(["goal": 500, "unit": "pages"], "goal")) == "newer")
    goal["format"] = 1
    goal["body"] = ["goal": 501]
    try syncCheck(reading("goal", goal) == "damaged")
}

// With sync off, nothing is there: no table, no address, no difference in a save.
private func testSyncOff(_ folder: URL, _ root: URL) throws {
    let phone = try SyncPhone(folder, root)
    try phone.write(tenth, 5)
    try phone.saveBook(bookID, [(one, "One"), (two, "Two")])
    try syncCheck(phone.query("SELECT name FROM sqlite_master WHERE name LIKE 'sync%'").isEmpty)
    let home = folder.appending(component: "routes")
    let off = try WebService(home: home, publicRoot: root), on = try WebService(home: home, publicRoot: root, syncs: true)
    let json = [("Content-Type", "application/json"), ("Content-Length", "2")]
    for path in ["status", "work", "notes", "copies", "copies/" + one] {
        precondition(off.respond(to: Request(method: "GET", target: "/api/sync/" + path, headers: [])).status == 404)
    }
    for path in ["apply", "notes/" + one] {
        precondition(off.respond(to: Request(method: "PUT", target: "/api/sync/" + path, headers: json), body: Data("{}".utf8)).status == 404)
        precondition(off.respond(to: Request(method: "PUT", target: "/api/sync/" + path, headers: []), body: Data()).status == 404)
    }
    // A journal that could sync but doesn't, says so and stays as it is.
    let status = on.respond(to: Request(method: "GET", target: "/api/sync/status", headers: []))
    precondition(status.status == 200 && SyncRecords.parse(status.body)?["state"] as? String == "off")
    try syncCheck(on.journal.state() == SyncState())
    precondition(on.respond(to: Request(method: "GET", target: "/api/sync/copies", headers: [])).status == 200)
    try syncCheck(on.journal.outgoing(limit: 200, inlineBytes: 1000).items.isEmpty)
    var names = 0
    try SQLite(on.journal.path).run("SELECT name FROM sqlite_master WHERE name LIKE 'sync%'") { _ in names += 1 }
    precondition(names == 0)
}

private func testSending(_ folder: URL, _ root: URL) throws {
    let phone = try SyncPhone(folder, root)
    try phone.write(tenth, 5)
    try phone.saveBook(bookID, [(one, "The bus was late."), (two, "Rain.")])
    let before = try phone.documents()
    try phone.journal.enable(library: syncLibrary, account: "a1", writer: phone.writer)
    // A whole copy first, outside the daily ones.
    let copy = phone.folder.appending(path: "backups/before-icloud-\(tenth).json.gz")
    try syncCheck((SyncRecords.parse(unpacked(copy))?["entries"] as? [Any])?.count == 1)
    // Nothing goes out before the first complete fetch.
    try syncCheck(phone.journal.outgoing(limit: 200, inlineBytes: 1_200_000).items.isEmpty)
    var post = Post()
    try post.receive(phone, more: true)
    try syncCheck(phone.journal.outgoing(limit: 200, inlineBytes: 1_200_000).items.isEmpty)
    try post.receive(phone, token: "end")

    let first = try post.send(phone, answer: false)
    let names = Set(first.items.map(\.name))
    let expected = ["library", "day.\(tenth)", "part.\(tenth).\(phone.writer)", "book.\(bookID)", "chapter.\(one)", "chapter.\(two)"]
    precondition(names.subtracting(["bookday.\(tenth).\(bookID)"]) == Set(expected), "\(names)")
    try syncCheck(phone.count("sync_sent") == first.items.count && phone.count("sync_base") == 0)
    // No answer, and nothing changed: the very same save again, or it would be two versions.
    let again = try phone.journal.outgoing(limit: 200, inlineBytes: 1_200_000)
    precondition(again.batch == first.batch && Set(again.items.map(\.envelope)) == Set(first.items.map(\.envelope)))
    try syncCheck(phone.count("sync_sent") == first.items.count)
    // Large bodies travel in files, so the size alone never splits a set.
    let filed = try phone.journal.outgoing(limit: 200, inlineBytes: 1500)
    precondition(filed.items.contains { !$0.inline } && filed.items.reduce(0) { $0 + ($1.inline ? $1.envelope.count : 0) } <= 1500)

    let tags = post.records.mapValues(\.tag)
    try phone.journal.accepted(first.batch, tags: tags)
    try syncCheck(phone.count("sync_sent") == 0 && phone.count("sync_base") == first.items.count)
    try syncCheck(phone.journal.outgoing(limit: 200, inlineBytes: 1_200_000).items.isEmpty)
    // Asked twice, a late answer changes nothing.
    let base = try phone.query("SELECT name||envelope||tag FROM sync_base ORDER BY name")
    try phone.journal.accepted(first.batch, tags: tags.mapValues { _ in Data("late".utf8) })
    try syncCheck(phone.query("SELECT name||envelope||tag FROM sync_base ORDER BY name") == base)
    try syncCheck(phone.documents() == before)

    // Two uploads, and the answer to the older one comes last. The base stays at the newer.
    try phone.write(tenth, 6)
    let sixth = try phone.journal.outgoing(limit: 200, inlineBytes: 1_200_000)
    try phone.write(tenth, 7)
    let seventh = try phone.journal.outgoing(limit: 200, inlineBytes: 1_200_000)
    precondition(sixth.batch != seventh.batch && sixth.items.count == 2)
    let day = "day." + tenth
    func hash() throws -> String { Envelope(try phone.query("SELECT envelope FROM sync_base WHERE name='\(day)'")[0])!.hash }
    try phone.journal.accepted(seventh.batch, tags: Dictionary(uniqueKeysWithValues: seventh.items.map { ($0.name, Data("s7".utf8)) }))
    let newer = try hash()
    try phone.journal.accepted(sixth.batch, tags: Dictionary(uniqueKeysWithValues: sixth.items.map { ($0.name, Data("s6".utf8)) }))
    try syncCheck(hash() == newer)

    // Full: these rows can't arrive any more.
    try phone.write(tenth, 8)
    let full = try phone.journal.outgoing(limit: 200, inlineBytes: 1_200_000)
    try phone.journal.refused(full.batch)
    try syncCheck(phone.count("sync_sent") == 0)

    // iCloud refuses one record for its own sake. The day and its part go
    // together or not at all, and the manuscript goes on alone.
    let next = try phone.journal.outgoing(limit: 200, inlineBytes: 1_200_000)
    try phone.journal.reject([day], in: next.batch)
    try phone.saveBook(bookID, [(one, "The bus was very late."), (two, "Rain.")])
    let rest = try phone.journal.outgoing(limit: 200, inlineBytes: 1_200_000).items.map(\.name)
    precondition(rest.contains("chapter." + one) && !rest.contains(day) && !rest.contains("part.\(tenth).\(phone.writer)"), "\(rest)")
    // Changed since, it is worth another try.
    try phone.write(tenth, 9)
    try syncCheck(phone.journal.outgoing(limit: 200, inlineBytes: 1_200_000).items.contains { $0.name == day })

    // More than fit in one save: additions first, and the group ends with the last piece.
    let large = try SyncPhone(folder, root), names40 = (0..<40).map { String(format: "4a7b315f-70de-4b87-912d-%012d", $0) }
    try large.saveBook(bookID, names40.map { ($0, "Line \($0)") })
    try large.journal.enable(library: syncLibrary, account: "a1", writer: large.writer)
    var far = Post()
    try far.receive(large)
    var pieces = [[String]]()
    while true {
        let batch = try large.journal.outgoing(limit: 10, inlineBytes: 1_200_000)
        if batch.items.isEmpty { break }
        precondition(batch.items.count <= 10)
        pieces.append(batch.items.map(\.name))
        var tags = [String: Data]()
        for item in batch.items {
            far.seq += 1
            tags[item.name] = Data("t\(far.seq)".utf8)
            far.records[item.name] = (item, tags[item.name]!)
        }
        // Whoever sees only this much knows that more is coming.
        let open = far.records.first { $0.key.hasPrefix("group.") }.map { (SyncRecords.parse($0.value.item.envelope)!["body"] as! SyncRecord)["open"] as! Bool }
        precondition(open == batch.more, "\(pieces.count)")
        try large.journal.accepted(batch.batch, tags: tags)
        precondition(pieces.count < 20)
    }
    precondition(pieces.count > 4 && pieces.last!.contains { $0.hasPrefix("book.") } && Set(pieces.joined()).count == 40 + 3, "\(pieces)")
}

private func testReceiving(_ folder: URL, _ root: URL) throws {
    let mac = try SyncPhone(folder, root), phone = try SyncPhone(folder, root)
    try mac.write(tenth, 5)
    try mac.journal.enable(library: syncLibrary, account: "a1", writer: mac.writer)
    try phone.journal.enable(library: two, account: "a1", writer: phone.writer)
    var post = Post()
    try post.receive(mac)
    _ = try post.send(mac)
    let page = CloudPage(items: post.records.map { name, record in
        CloudItem(name: name, kind: record.item.kind, format: 1, envelope: record.item.envelope, tag: record.tag)
    }, token: Data("one".utf8), more: true)
    try syncCheck(phone.journal.receive(page, after: nil))
    // Half a fetch: nothing to merge yet, and nothing sorted.
    try syncCheck((phone.work()["items"] as! [Any]).isEmpty && phone.journal.sortInbox().ready == 0)
    // An answer from before someone else moved on.
    try syncCheck(!phone.journal.receive(CloudPage(deleted: ["day." + tenth], token: Data("late".utf8)), after: nil))
    try syncCheck(phone.journal.state().token == Data("one".utf8) && phone.count("sync_inbox") == page.items.count)
    try syncCheck(phone.journal.receive(CloudPage(token: Data("two".utf8)), after: Data("one".utf8)))
    // The library that was there first becomes this device's, and its page waits for the page.
    try syncCheck(phone.journal.sortInbox().ready == 2)
    try syncCheck(phone.journal.state().library == syncLibrary)

    // A record that can't be read: twice more, then go on without it, and never send its name.
    let name = "day.2027-01-09"
    for pass in 1...3 {
        let moved = try phone.journal.receive(CloudPage(failed: [name], token: Data("three".utf8)), after: Data("two".utf8))
        precondition(moved == (pass == 3))
        try syncCheck(phone.journal.state().complete == (pass == 3))
    }
    try syncCheck(phone.journal.sortInbox().unreadable == [name] && phone.journal.sortInbox().held["damaged"] == 1)
    // Read at last.
    try phone.journal.receive(named: [name], [])
    try syncCheck(phone.journal.sortInbox().unreadable == [name])

    // The same line never goes back, whatever order the answers come in.
    let item = post.records["day." + tenth]!.item
    try mac.write(tenth, 6)
    let newer = try mac.journal.outgoing(limit: 200, inlineBytes: 1_200_000).items.first { $0.name == item.name }!
    func receive(_ item: CloudItem, _ tag: String) throws {
        try phone.journal.receive(named: [item.name], [CloudItem(name: item.name, kind: item.kind, format: 1, envelope: item.envelope, tag: Data(tag.utf8))])
    }
    try receive(newer, "new")
    try receive(item, "old")
    try syncCheck(phone.query("SELECT tag FROM sync_inbox WHERE name='\(item.name)'") == [Data("new".utf8).base64EncodedString()])

    // An old answer that its token is no good says nothing about the one that came since.
    try phone.journal.forgetToken(Data("two".utf8))
    try syncCheck(phone.journal.state().token == Data("three".utf8) && phone.journal.state().complete)
    try phone.journal.forgetToken(Data("three".utf8))
    try syncCheck(phone.journal.state().token == nil && !phone.journal.state().complete)

    // Another library is never merged by itself.
    let other = try SyncPhone(folder, root)
    try other.write(tenth, 3)
    try other.journal.enable(library: bookID, account: "a1", writer: other.writer)
    var elsewhere = Post()
    try elsewhere.receive(other)
    _ = try elsewhere.send(other)
    try post.receive(other)
    try syncCheck(other.journal.state().pause == .otherLibrary && (other.work()["items"] as! [Any]).isEmpty)
    try syncCheck(other.journal.outgoing(limit: 200, inlineBytes: 1_200_000).items.isEmpty)
}

private func testApplying(_ folder: URL, _ root: URL) throws {
    let mac = try SyncPhone(folder, root), phone = try SyncPhone(folder, root)
    try mac.write(tenth, 5)
    try mac.saveBook(bookID, [(one, "The bus was late.\n\nNobody minded."), (two, "Rain.")])
    try mac.journal.enable(library: syncLibrary, account: "a1", writer: mac.writer)
    try phone.journal.enable(library: two, account: "a1", writer: phone.writer)
    var post = Post()
    try post.receive(mac)
    _ = try post.send(mac)
    try post.receive(phone)
    let work = try phone.work(), id = work["id"] as! String, names = (work["items"] as! [SyncRecord]).map { $0["name"] as! String }
    precondition(names.count == post.records.count - 1)

    func body(_ change: (inout SyncRecord, inout [SyncRecord]) -> Void) throws -> Data {
        var entry = try mac.entry(tenth)!, project = try mac.project(bookID)!
        entry["revision"] = 0
        project["revision"] = 0
        var body: SyncRecord = ["id": id, "names": names, "gone": [Any](), "notes": [Any]()]
        body["dayDrafts"] = names.filter { $0.hasPrefix("bookday.") }.flatMap { name in
            SyncRecords.bookdayDrafts(SyncRecords.parse(post.records[name]!.item.envelope)!["body"] as! SyncRecord)
        }
        var documents = [entry, project]
        change(&body, &documents)
        body["entries"] = documents.filter { $0["chapters"] == nil }
        body["projects"] = documents.filter { $0["chapters"] != nil }
        return try JSONSerialization.data(withJSONObject: body)
    }
    func apply(_ change: (inout SyncRecord, inout [SyncRecord]) -> Void) throws -> String {
        let before = try phone.documents(), base = try phone.count("sync_base")
        switch try phone.journal.apply(body(change)) {
        case .applied: return "applied"
        case .stale:
            try syncCheck(phone.documents() == before && phone.count("sync_base") == base)
            return "stale"
        case .refused(let reason):
            try syncCheck(phone.documents() == before && phone.count("sync_base") == base)
            return reason
        }
    }
    try syncCheck(apply { body, _ in body["id"] = SyncRecords.hash("other") } == "stale")
    try syncCheck(apply { body, _ in body["names"] = Array(names.dropFirst()) } == "stale")
    try syncCheck(apply { _, documents in documents[0]["revision"] = 3 } == "stale")
    // A chapter left out, a paragraph left out, a chapter cut off, a page not named.
    func refusal(_ change: @escaping (inout [SyncRecord]) -> Void) throws {
        let answer = try apply { _, documents in change(&documents) }
        precondition(answer == "lines" || answer == "invalid", answer)
        // Until something changes, these rows wait. Undo that for the next try.
        try SQLite(phone.journal.path).run("DELETE FROM sync_state WHERE name='stopped'")
        _ = try phone.journal.sortInbox()
    }
    try refusal { $0.remove(at: 1) }
    try refusal { $0.remove(at: 0) }
    try refusal { documents in
        var chapters = documents[1]["chapters"] as! [SyncRecord]
        chapters.removeLast()
        documents[1]["chapters"] = chapters
    }
    try refusal { documents in
        var chapters = documents[1]["chapters"] as! [SyncRecord]
        chapters[0]["text"] = "The bus was late."
        chapters[0]["origins"] = [[0, 17, "pasted"]]
        documents[1]["chapters"] = chapters
    }
    let answer = try apply { _, documents in documents[0]["text"] = "half" }
    precondition(answer == "invalid" || answer == "lines")
    // Refused, both versions wait and nothing of theirs is sent. Only that
    // page is put aside, by name, and the rest can go on.
    let aside = try phone.journal.sortInbox(), status = try phone.journal.syncStatus()
    precondition(aside.held["refused"] == 1 && aside.ready > 0, "\(aside)")
    try syncCheck((status["stopped"] as? [SyncRecord])?.first { $0["why"] as? String == "refused" }?["name"] as? String == "day." + tenth)
    try syncCheck(!(phone.work()["items"] as! [SyncRecord]).contains { $0["name"] as? String == "day." + tenth })
    try syncCheck(phone.journal.outgoing(limit: 200, inlineBytes: 1_200_000).items.isEmpty)
    // Another version of the app gets another try.
    let db = try SQLite(phone.journal.path), row = try db.scalar("SELECT value FROM sync_state WHERE name='stopped'")!
    try db.run("UPDATE sync_state SET value=? WHERE name='stopped'", [row.replacing(#""app":""#, with: #""app":"older"#)])
    try syncCheck(phone.journal.sortInbox().held.isEmpty)
    // The page can put one aside as well, but only while it was given this work.
    func failed(_ id: String) throws -> ApplyResult {
        try phone.journal.apply(JSONSerialization.data(withJSONObject: ["id": id, "names": names, "failed": ["day." + tenth]]))
    }
    guard case .stale = try failed(SyncRecords.hash("other")), case .refused("failed") = try failed(id) else { preconditionFailure() }
    try syncCheck(phone.journal.sortInbox().held["refused"] == 1)
    try SQLite(phone.journal.path).run("DELETE FROM sync_state WHERE name='stopped'")
    _ = try phone.journal.sortInbox()

    try syncCheck(apply { _, _ in } == "applied")
    try syncCheck(phone.entry(tenth)?["text"] as? String == mac.entry(tenth)?["text"] as? String)
    try syncCheck(phone.entry(tenth)?["revision"] as? Int == 1 && phone.project(bookID)?["revision"] as? Int == 1)
    try syncCheck(SyncRecords.chapters(phone.project(bookID)!).map { $0["text"] as! String } == ["The bus was late.\n\nNobody minded.", "Rain."])
    try syncCheck(phone.count("sync_inbox") == 0 && phone.count("sync_base") == post.records.count)
    // The same answer once more, from a page that was asleep.
    try syncCheck(apply { _, _ in } == "stale")
    // Nothing is left to send, except this device's own part if it has one.
    try syncCheck(phone.journal.outgoing(limit: 200, inlineBytes: 1_200_000).items.isEmpty)

    // A chapter deleted there and untouched here goes, and a copy stays.
    try mac.saveBook(bookID, [(one, "The bus was late.\n\nNobody minded.")])
    let batch = try post.send(mac)
    precondition(batch.items.contains { $0.name == "chapter." + two })
    try post.receive(phone, token: "gone")
    guard case .applied = try phone.bring(from: mac) else { preconditionFailure() }
    try syncCheck(SyncRecords.chapters(phone.project(bookID)!).count == 1)
    try syncCheck(phone.query("SELECT json_extract(body,'$.text') FROM sync_copy WHERE name='chapter.\(two)'") == ["Rain."])
    try syncCheck(phone.query("SELECT name FROM sync_gone") == ["chapter." + two])
    try syncCheck(phone.journal.outgoing(limit: 200, inlineBytes: 1_200_000).items.isEmpty)

    // More than 200 words gone: he is asked, and either answer works.
    let long = (0..<300).map { "word\($0)" }.joined(separator: " ")
    try mac.saveBook(bookID, [(one, long), (two + "", "Rain again.")])
    _ = try post.send(mac)
    try post.receive(phone, token: "long")
    guard case .applied = try phone.bring(from: mac) else { preconditionFailure() }
    try mac.saveBook(bookID, [(two, "Rain again.")])
    _ = try post.send(mac)
    try post.receive(phone, token: "cut")
    guard case .refused("ask") = try phone.bring(from: mac) else { preconditionFailure() }
    let summary = try phone.journal.sortInbox()
    precondition(summary.held["ask"] == 1 && summary.question, "\(summary)")
    let question = try phone.journal.syncStatus()["question"] as? SyncRecord
    precondition(question?["kind"] as? String == "deleted" && question?["words"] as? Int == 300 && question?["name"] as? String == "chapter." + one)
    guard case .applied = try phone.journal.apply(Data(#"{"answers":{"chapter.\#(one)":"keep"}}"#.utf8)) else { preconditionFailure() }
    _ = try phone.journal.sortInbox()
    try syncCheck((phone.work()["items"] as! [SyncRecord]).contains { $0["name"] as? String == "chapter." + one && $0["keep"] as? Bool == true })
    guard case .applied = try phone.journal.apply(Data(#"{"answers":{"chapter.\#(one)":"take"}}"#.utf8)) else { preconditionFailure() }
    _ = try phone.journal.sortInbox()
    guard case .applied = try phone.bring(from: mac) else { preconditionFailure() }
    try syncCheck(SyncRecords.chapters(phone.project(bookID)!).count == 1)
}

// Examples 1 to 3 of the parts, through two real journals.
private func testParts(_ folder: URL, _ root: URL) throws {
    let mac = try SyncPhone(folder, root), phone = try SyncPhone(folder, root)
    try mac.write(tenth, 400)
    try mac.journal.enable(library: syncLibrary, account: "a1", writer: mac.writer)
    try phone.journal.enable(library: two, account: "a1", writer: phone.writer)
    var post = Post(), turn = 0
    func exchange(_ from: SyncPhone, _ to: SyncPhone) throws {
        turn += 1
        try post.receive(from, [], token: "s\(turn)")
        _ = try post.send(from)
        try post.receive(to, token: "r\(turn)")
        if try to.journal.sortInbox().ready > 0 {
            guard case .applied = try to.bring(from: from) else { preconditionFailure() }
        }
    }
    try exchange(mac, phone)
    func words(_ phone: SyncPhone) throws -> Int { try phone.entry(tenth)?["pageWords"] as? Int ?? 0 }
    try syncCheck(words(phone) == 400)

    // 350 more on the iPhone meet the goal on both.
    let key = "4a7b315f-70de-4b87-912d-000000000001", late = "4a7b315f-70de-4b87-912d-000000000002"
    var entry = try phone.entry(tenth)!
    let old = entry["text"] as! String, added = Array(repeating: "wind", count: 350).joined(separator: " ")
    entry["text"] = old + " " + added
    entry["origins"] = [[0, old.count, "typed", tenth], [old.count, old.count + 1 + added.count, "typed", tenth]] as [[Any]]
    entry["ids"] = ["0": [key, 0], "1": [late, 0]] as SyncRecord
    entry["tokens"] = (0..<750).map { $0 == 0 ? "0,4" : "1,4" }.joined(separator: ",")
    entry["live"] = [key: (0..<400).map { $0 * 5 }, late: (0..<350).map { $0 * 5 + 1 }]
    for key in ["pageWords", "peakWords"] { entry[key] = 750 }
    let status = try phone.journal.save(tenth, entry).0
    precondition(status == 200)
    try syncCheck(words(phone) == 750, "\(words(phone))")
    try exchange(phone, mac)
    try syncCheck(words(mac) == 750 && mac.count("sync_part") == 2, "\(words(mac))")
    let mine = SyncRecords.parse(try mac.query("SELECT body FROM sync_part WHERE writer='\(mac.writer)'")[0])!
    let theirs = SyncRecords.parse(try mac.query("SELECT body FROM sync_part WHERE writer='\(phone.writer)'")[0])!
    precondition(SyncParts.count(Part(mine).places.page) == 400 && SyncParts.count(Part(theirs).places.page) == 350)

    // The day ends on both. It can be sent ten times without a change.
    for device in [mac, phone] { try device.move(to: "2027-01-11T09:00:00Z"); try device.write(eleventh, 1, key: device === mac ? one : two) }
    try syncCheck(mac.entry(tenth)?["survivors"] != nil && words(mac) == 750 && words(phone) == 750)
    func times(_ phone: SyncPhone) throws -> String {
        let entry = try phone.entry(tenth)!
        return try SyncRecords.json(Times(entry: entry).record) + SyncRecords.json(["w": entry["pageWords"]!, "s": SyncParts.count(entry["survivors"] as! WordSet)])
    }
    let before = try times(mac)
    try syncCheck(times(phone) == before)
    let days = "DELETE FROM entries WHERE day='\(eleventh)'"
    for device in [mac, phone] { try SQLite(device.journal.path).run(days) }
    for _ in 0..<10 {
        try exchange(mac, phone)
        try exchange(phone, mac)
        try syncCheck(times(mac) == before && times(phone) == before)
    }
    try syncCheck(mac.journal.outgoing(limit: 200, inlineBytes: 1_200_000).items.isEmpty && phone.journal.outgoing(limit: 200, inlineBytes: 1_200_000).items.isEmpty)

    // One of them closes the day a moment before it is over. The other's words still count.
    let last = "2027-01-12"
    for device in [mac, phone] { try device.move(to: last + "T09:00:00Z") }
    try mac.write(last, 3, key: one)
    try exchange(mac, phone)
    _ = try mac.journal.closeDay(last, [String: Any]())
    try phone.write(last, 5, key: one)
    try exchange(phone, mac)
    let closed = try mac.entry(last)
    precondition(closed?["pageWords"] as? Int == 5 && SyncParts.count(closed?["survivors"] as? WordSet ?? [:]) == 5, "\(closed ?? [:])")
}

private func testHolding(_ folder: URL, _ root: URL) throws {
    // Example L: a page from the 11th waits on a device that is on the 10th, with its part.
    let far = try SyncPhone(folder, root, now: "2027-01-10T23:00:00Z"), mac = try SyncPhone(folder, root, now: "2027-01-10T10:00:00Z")
    try far.move(to: "2027-01-11T01:00:00Z")
    try far.write(eleventh, 5)
    try far.journal.enable(library: syncLibrary, account: "a1", writer: far.writer)
    try mac.journal.enable(library: two, account: "a1", writer: mac.writer)
    var post = Post()
    try post.receive(far)
    _ = try post.send(far)
    try post.receive(mac)
    var summary = try mac.journal.sortInbox()
    precondition(summary.held["later"] == 2 && summary.ready == 0 && !summary.question)
    try syncCheck((mac.journal.syncStatus()["ahead"] as? SyncRecord)?["date"] as? String == eleventh)
    try syncCheck(mac.entry(eleventh) == nil)
    // The Mac still sends its own day.
    try mac.write(tenth, 4, key: two)
    try syncCheck(mac.journal.outgoing(limit: 200, inlineBytes: 1_200_000).items.contains { $0.name == "day." + tenth })
    // Example M: he chooses to go on with tomorrow's page.
    guard case .applied = try mac.journal.apply(Data(#"{"answers":{"ahead":"2027-01-11"}}"#.utf8)) else { preconditionFailure() }
    try syncCheck(mac.journal.sortInbox().ready == 2)
    guard case .applied = try mac.bring(from: far) else { preconditionFailure() }
    try syncCheck(mac.entry(eleventh) != nil)
    // The entry for tomorrow is here, so his next save there closes the 10th.
    try mac.write(eleventh, 6)
    try syncCheck(mac.entry(tenth)?["survivors"] != nil && mac.entry(eleventh)?["pageWords"] as? Int == 6)

    // A date a year away comes from a wrong clock. Ask, never wait for it.
    let wrong = try SyncPhone(folder, root, now: "2028-01-10T10:00:00Z"), home = try SyncPhone(folder, root)
    try wrong.write("2028-01-10", 5)
    try wrong.journal.enable(library: syncLibrary, account: "a1", writer: wrong.writer)
    try home.journal.enable(library: two, account: "a1", writer: home.writer)
    var second = Post()
    try second.receive(wrong)
    _ = try second.send(wrong)
    try second.receive(home)
    summary = try home.journal.sortInbox()
    precondition(summary.question && summary.held["later"] == 2)
    try syncCheck((home.journal.syncStatus()["question"] as? SyncRecord)?["date"] as? String == "2028-01-10")
    guard case .applied = try home.journal.apply(Data(#"{"answers":{"bring":"2028-01-10"}}"#.utf8)) else { preconditionFailure() }
    try syncCheck(home.journal.sortInbox().ready == 2)
    guard case .applied = try home.bring(from: wrong) else { preconditionFailure() }
    // The page is here, and the date here is still today's.
    try home.write(tenth, 3)
    try syncCheck(home.entry(tenth)?["survivors"] == nil && home.entry("2028-01-10") != nil)
}

/// What waits here when everything starts again. Nobody else may have it.
private func testKeeping(_ folder: URL, _ root: URL) throws {
    let mac = try SyncPhone(folder, root), phone = try SyncPhone(folder, root)
    try mac.write(tenth, 5)
    try mac.journal.enable(library: syncLibrary, account: "a1", writer: mac.writer)
    try phone.journal.enable(library: two, account: "a1", writer: phone.writer)
    var post = Post()
    try post.receive(mac)
    _ = try post.send(mac)
    try post.receive(phone, token: "one")
    guard case .applied = try phone.bring(from: mac) else { preconditionFailure() }
    // A longer page, one by a newer version of the app, and one that is damaged.
    try mac.write(tenth, 6)
    try mac.write("2027-01-09", 3)
    try mac.write("2027-01-08", 3)
    try post.receive(mac, [], token: "own")
    _ = try post.send(mac)
    let newer = "day.2027-01-09", broken = "day.2027-01-08"
    var value = SyncRecords.parse(post.records[newer]!.item.envelope)!
    value["format"] = 2
    for (name, data) in [(newer, Data(try SyncRecords.json(value).utf8)), (broken, Data("{".utf8))] {
        post.records[name]!.item = CloudItem(name: name, kind: "day", format: 1, envelope: data, tag: nil)
    }
    try post.receive(phone, ["day." + tenth, newer, broken], token: "two")
    try syncCheck(phone.query("SELECT name FROM sync_inbox ORDER BY name") == [broken, newer, "day." + tenth])
    try phone.journal.restart(library: one, account: "a1")
    try syncCheck(phone.count("sync_inbox") == 0 && phone.query("SELECT name FROM sync_import ORDER BY name") == [newer, "day." + tenth])
    // The backup before it has all that can be read, also with more to come.
    let backups = phone.folder.appending(component: "backups"), name = "before-icloud-\(tenth)-2.json.gz"
    let waiting = try SyncRecords.parse(unpacked(backups.appending(component: name)))?["waiting"] as? [SyncRecord] ?? []
    precondition(Set(waiting.compactMap { $0["name"] as? String }).isSuperset(of: ["day." + tenth, newer]))
    precondition(waiting.contains { (($0["body"] as? SyncRecord)?["text"] as? String)?.split(separator: " ").count == 6 })
    // Again, before anything could happen: once more, and only once.
    try phone.journal.restart(library: two, account: "a1")
    try syncCheck(phone.count("sync_import") == 2)
    let empty = Post()
    try empty.receive(phone)
    let summary = try phone.journal.sortInbox()
    precondition(summary.ready == 1 && !summary.newer, "\(summary)")
    let status = try phone.journal.syncStatus()
    precondition((status["held"] as? SyncRecord)?["format"] as? Int == 1 && status["ready"] as? Int == 1 && status["state"] as? String == "idle", "\(status)")
    guard case .applied = try phone.bring(from: mac) else { preconditionFailure() }
    try syncCheck(phone.entry(tenth)?["pageWords"] as? Int == 6)
    try syncCheck(phone.query("SELECT name FROM sync_import") == [newer])
    // An update reads it.
    value["format"] = 1
    try SQLite(phone.journal.path).run("UPDATE sync_import SET envelope=?", [SyncRecords.json(value)])
    _ = try phone.journal.sortInbox()
    guard case .applied = try phone.bring(from: mac) else { preconditionFailure() }
    try syncCheck(phone.entry("2027-01-09") != nil && phone.count("sync_import") == 0)
    _ = try phone.journal.sortInbox()
    try syncCheck(phone.journal.syncValue("kept") == nil)
}

private func testCopies(_ folder: URL, _ root: URL) throws {
    let phone = try SyncPhone(folder, root)
    try phone.write(tenth, 2)
    try phone.journal.enable(library: syncLibrary, account: "a1", writer: phone.writer)
    var post = Post()
    try post.receive(phone)
    _ = try post.send(phone)
    let before = try phone.documents(), id = "9d0a2f5c-5c7e-4a38-8a3c-0a4a55d1c001"
    func copy(_ n: Int, _ text: String?) throws {
        let sender = SyncAncestry.Sender(library: syncLibrary, writer: two, from: "web", at: 1, day: tenth, batch: one)
        var body: SyncRecord = ["id": id, "of": "day." + tenth, "title": "", "at": Int(phone.journal.clock.now().timeIntervalSince1970 * 1000), "reason": "merge"]
        if let text { body["body"] = ["date": tenth, "text": text, "goal": 750, "origins": [[0, text.count, "pasted"]]] as SyncRecord }
        var base: Envelope?
        for _ in 1..<n { base = try SyncAncestry.nextVersion(["id": id, "of": "goal", "title": "", "at": 0, "reason": ""], base, unanswered: [], sender, newLine: { two }) }
        let envelope = try SyncAncestry.nextVersion(body, base, unanswered: [], sender, newLine: { two })
        try phone.journal.receive(CloudPage(items: [CloudItem(name: "copy." + id, kind: "copy", format: 1, envelope: Data(envelope.json.utf8), tag: Data("c\(n)".utf8))],
                                            token: Data("c\(n)".utf8)), after: phone.journal.state().token)
        let summary = try phone.journal.sortInbox()
        precondition(summary.ready == 0 && summary.held.isEmpty)
        try syncCheck(phone.count("sync_inbox") == 0)
    }
    try copy(1, "Typed in a browser.")
    try syncCheck(phone.documents() == before && phone.count("sync_copy") == 1 && phone.count("sync_note") == 0)
    let shown = try phone.journal.syncResponse(Request(method: "GET", target: "/api/sync/copies/" + id, headers: []))
    precondition(((SyncRecords.parse(shown.body)?["body"] as? SyncRecord)?["text"] as? String) == "Typed in a browser.")
    try copy(2, "Typed later in a browser.")
    try syncCheck(phone.query("SELECT json_extract(body,'$.text') FROM sync_copy") == ["Typed later in a browser."])
    // The browser lets it go. This device decides for itself.
    try copy(3, nil)
    try syncCheck(phone.count("sync_copy") == 1)
    // A clock set a year ahead for one opening removes nothing.
    try phone.move(to: "2028-01-10T10:00:00Z")
    _ = try phone.journal.sortInbox()
    try phone.move(to: "2027-01-10T11:00:00Z")
    _ = try phone.journal.sortInbox()
    try syncCheck(phone.count("sync_copy") == 1)
    // Thirty days of use, and thirty by the clock.
    for day in 0..<33 {
        try phone.move(to: day < 21 ? String(format: "2027-01-%02dT12:00:00Z", 11 + day) : String(format: "2027-02-%02dT12:00:00Z", day - 20))
        if day == 25 { try syncCheck(phone.count("sync_copy") == 1) }
        _ = try phone.journal.sortInbox()
    }
    try syncCheck(phone.count("sync_copy") == 0)
    try syncCheck(phone.documents() == before)
}
