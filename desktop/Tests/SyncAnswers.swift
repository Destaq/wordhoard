import Foundation

// The rules that both languages have, asked one at a time. tests/sync-same.test.ts
// gives the page's code the same questions and compares every answer.
func syncAnswer(_ question: [String: Any]) throws -> Any {
    typealias Record = [String: Any]
    func record(_ key: String) -> Record { question[key] as? Record ?? [:] }
    func text(_ key: String) -> String { question[key] as? String ?? "" }
    func part(_ key: String) -> Part? { (question[key] as? Record).map { Part($0) } }
    func parts(_ key: String) -> [Part] { (question[key] as? [Record] ?? []).map { Part($0) } }
    func places(_ key: String) -> Places { Places(record(key)) }
    func envelope(_ value: Any?) throws -> Envelope? { try (value as? Record).flatMap { Envelope($0, json: try SyncRecords.json($0)) } }
    func envelopes(_ key: String) throws -> [Envelope] { try (question[key] as? [Any] ?? []).compactMap { try envelope($0) } }

    switch text("call") {
    case "write":
        let json = try SyncRecords.json(record("body"))
        return ["json": json, "hash": SyncRecords.hash(json), "text": SyncRecords.textHash(record("body"))]
    case "read":
        return switch SyncRecords.read(text("name"), text("json")) {
        case .known: "known"
        case .newer, .unknownKind: "format"
        case .damaged: "damaged"
        }
    case "next":
        let from = record("sender")
        let sender = SyncAncestry.Sender(library: from["library"] as! String, writer: from["writer"] as! String, from: from["from"] as! String,
                                         at: from["at"] as! Int, day: from["day"] as! String, batch: from["batch"] as! String, group: from["group"] as? String)
        return try SyncAncestry.nextVersion(record("body"), envelope(question["base"]), unanswered: envelopes("sent"), sender,
                                            newLine: { text("line") }).json
    case "compare":
        let answer = SyncAncestry.compare(try envelope(question["cloud"])!, writer: text("writer"), was: Set((question["was"] as? [String] ?? []).map(SyncAncestry.short)), library: text("library"), base: try envelope(question["base"]),
                                          sent: try envelopes("sent"), unchanged: question["unchanged"] as? Bool == true) { (question["stands"] as? [String] ?? []).contains($0.batch) }
        return ["verdict": answer.verdict.rawValue, "base": answer.base?.json ?? "", "sent": answer.sent.map(\.json)] as Record
    case "stands":
        let base = question["base"] as? Record, here = question["here"] as? Record
        return [SyncAncestry.standsFor(record("sent"), base: base, here: here, cloud: record("cloud")) { question["complete"] as? Bool == true },
                SyncAncestry.stillMade(record("sent"), base: base, here: here), SyncAncestry.holds(record("cloud"), record("sent")),
                SyncAncestry.keepsAdded(record("cloud"), record("sent"), base: base)]
    case "reordered":
        let places = record("places")
        return SyncAncestry.reordered(question["texts"] as! [String]) { places[$0] as? [Int] }
    case "open": return SyncParts.openWords(places("live"), part("mine"), parts("others")).record
    case "closed": return SyncParts.closedWords(part("mine")!, places("closing"), now: places("now"), parts("others")).record
    case "merge": return SyncParts.merge(part("a")!, part("b")!).record
    case "show": return SyncParts.show(parts("parts"), in: record("entry"), now: places("now"))
    case "own": return SyncParts.ownTimes(record("entry"), writer: text("writer"), SyncParts.Shown(question["shown"] as? Record)).record
    case "before": return SyncParts.before(record("entry"), now: places("now")).record
    case "missing":
        let mine = part("mine")!
        return SyncParts.missing(mine, writer: mine.writer, parts("others"))?.record ?? NSNull()
    case "lines":
        return SyncLineCheck.missing(base: question["base"] as? String, cloud: text("cloud"), local: text("local"), results: question["results"] as! [String])
    case "bodies":
        // Every document as the records it would be.
        var bodies = Record()
        for entry in question["entries"] as? [Record] ?? [] { bodies["day.\(entry["date"]!)"] = SyncRecords.dayBody(entry) }
        for project in question["projects"] as? [Record] ?? [] {
            bodies["book.\(project["id"]!)"] = SyncRecords.bookBody(project)
            for chapter in SyncRecords.chapters(project) { bodies["chapter.\(chapter["id"]!)"] = SyncRecords.chapterBody(project["id"] as! String, chapter) }
        }
        bodies.merge(SyncRecords.bookdayBodies(question["drafts"] as? [Record] ?? [])) { $1 }
        return try bodies.mapValues { try SyncRecords.json($0) }
    default: throw JournalError.invalid
    }
}
