import CryptoKit
import Foundation

// What travels between devices, and how it is written down. This has to agree
// with src/records.ts on every byte.
enum SyncRecords {
    typealias Record = Journal.Record

    static func hash(_ text: String) -> String { hash(Data(text.utf8)) }
    static func hash(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).prefix(16).map { ($0 < 16 ? "0" : "") + String($0, radix: 16) }.joined()
    }

    // Swift finds two spellings of the same letter equal. A writer's text must
    // be compared by its bytes.
    static func same(_ a: String, _ b: String) -> Bool { a.utf8.elementsEqual(b.utf8) }

    // MARK: Canonical JSON

    static func canonical(_ value: Any) throws -> Data {
        var bytes = [UInt8]()
        try write(value, to: &bytes)
        return Data(bytes)
    }

    private static func write(_ value: Any, to bytes: inout [UInt8]) throws {
        switch value {
        case let text as String: write(text, to: &bytes)
        case let number as NSNumber:
            if CFGetTypeID(number) == CFBooleanGetTypeID() {
                bytes.append(contentsOf: (number.boolValue ? "true" : "false").utf8)
            } else {
                guard !CFNumberIsFloatType(number), let n = Int(exactly: number), abs(n) < 1 << 53 else { throw JournalError.invalid }
                bytes.append(contentsOf: String(n).utf8)
            }
        case let list as [Any]:
            bytes.append(UInt8(ascii: "["))
            for (i, item) in list.enumerated() {
                if i > 0 { bytes.append(UInt8(ascii: ",")) }
                try write(item, to: &bytes)
            }
            bytes.append(UInt8(ascii: "]"))
        case let record as Record:
            bytes.append(UInt8(ascii: "{"))
            for (i, key) in record.keys.sorted(by: { $0.utf8.lexicographicallyPrecedes($1.utf8) }).enumerated() {
                if i > 0 { bytes.append(UInt8(ascii: ",")) }
                write(key, to: &bytes)
                bytes.append(UInt8(ascii: ":"))
                try write(record[key] ?? NSNull(), to: &bytes)
            }
            bytes.append(UInt8(ascii: "}"))
        default: throw JournalError.invalid
        }
    }

    // The same escapes as JSON.stringify, and no others.
    private static func write(_ text: String, to bytes: inout [UInt8]) {
        bytes.append(UInt8(ascii: "\""))
        for byte in text.utf8 {
            switch byte {
            case 0x22: bytes.append(contentsOf: [0x5c, 0x22])
            case 0x5c: bytes.append(contentsOf: [0x5c, 0x5c])
            case 0x08: bytes.append(contentsOf: [0x5c, UInt8(ascii: "b")])
            case 0x0c: bytes.append(contentsOf: [0x5c, UInt8(ascii: "f")])
            case 0x0a: bytes.append(contentsOf: [0x5c, UInt8(ascii: "n")])
            case 0x0d: bytes.append(contentsOf: [0x5c, UInt8(ascii: "r")])
            case 0x09: bytes.append(contentsOf: [0x5c, UInt8(ascii: "t")])
            case 0..<0x20: bytes.append(contentsOf: ("\\u00" + (byte < 16 ? "0" : "") + String(byte, radix: 16)).utf8)
            default: bytes.append(byte)
            }
        }
        bytes.append(UInt8(ascii: "\""))
    }

    static func json(_ value: Any) throws -> String { String(decoding: try canonical(value), as: UTF8.self) }
    static func bodyHash(_ body: Record) throws -> String { hash(try canonical(body)) }
    static func textHash(_ body: Record) -> String { (body["text"] as? String).map(hash) ?? "" }
    static func same(_ a: Record?, _ b: Record?) -> Bool {
        guard let a, let b, let left = try? canonical(a), let right = try? canonical(b) else { return a == nil && b == nil }
        return left == right
    }

    // Strict UTF-8 JSON, as iCloud, the page and the tables hold it.
    static func parse(_ bytes: Data) -> Record? {
        guard String(data: bytes, encoding: .utf8) != nil else { return nil }
        return try? JSONSerialization.jsonObject(with: bytes) as? Record
    }
    static func parse(_ text: String) -> Record? { try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? Record }

    // MARK: Bodies

    private static let oldDay = ["typed", "importRanges", "floor", "legacyCredit", "pageWords", "projectWords", "manuscripts", "projectDeficit",
                                 "journalBulk", "entered", "projectEntered", "projectGrowth", "projectEdits", "journalEdits", "nonWriting",
                                 "projectNonWriting", "peakWords"]
    private static let oldChapter = ["typed", "writing", "importRanges", "written", "credit"]

    private static func some(_ value: Any?) -> Any? {
        if let record = value as? Record, record.isEmpty { return nil }
        if let list = value as? [Any], list.isEmpty { return nil }
        return value
    }

    private static func addProvenance(_ doc: Record, to body: inout Record) {
        guard doc["origins"] is [Any] else { return }
        body["origins"] = doc["origins"]
        body["ids"] = some(doc["ids"])
        body["sources"] = some(doc["sources"])
    }

    static func dayBody(_ entry: Record, pairs: [Any] = []) -> Record {
        let modern = entry["origins"] is [Any]
        var old = Record()
        for key in modern ? ["floor"] : oldDay { old[key] = entry[key] }
        // These are 0 on every empty page. An entered of 0 does mean something.
        for key in ["projectWords", "pageWords", "peakWords", "floor"] where old[key] as? Int == 0 { old[key] = nil }
        if modern, let words = (entry["manuscripts"] as? Record)?["legacy"] { old["manuscripts"] = ["legacy": words] }
        var body: Record = [:]
        for key in ["date", "title", "text", "goal"] { body[key] = entry[key] }
        addProvenance(entry, to: &body)
        // A page that was only opened gets its empty list of origins at some point.
        if !modern, entry["text"] as? String == "", old.isEmpty { body["origins"] = [Any]() }
        body["legacy"] = some(old)
        body["pairs"] = some(pairs)
        return body
    }

    static func chapterBody(_ book: String, _ chapter: Record, pairs: [Any] = []) -> Record {
        var body: Record = ["book": book, "gone": false], old = Record()
        for key in ["id", "title", "text", "split", "firstPaste", "startedHere"] { body[key] = chapter[key] }
        addProvenance(chapter, to: &body)
        body["joinedIds"] = some(chapter["joinedIds"])
        if let frozen = chapter["frozen"] as? Int, frozen != 0 { body["frozen"] = frozen }
        if !(chapter["origins"] is [Any]) {
            for key in oldChapter + ["origins"] { old[key] = chapter[key] }
        }
        body["legacy"] = some(old)
        body["pairs"] = some(pairs)
        return body
    }

    /// A deleted chapter keeps its last text in its own record.
    static func goneBody(_ last: Record, after: String?) -> Record {
        if last["gone"] as? Bool == true { return last }
        var body = last
        body["gone"] = true
        body["after"] = after
        return body
    }

    static func bookBody(_ project: Record) -> Record {
        var body = Record(), old = Record()
        for key in ["id", "title", "kind", "archived", "target", "frozen"] { body[key] = project[key] }
        body["cast"] = some(project["cast"])
        body.merge(Journal.look(project)) { $1 }
        body["order"] = chapters(project).compactMap { $0["id"] }
        body["legacyFloors"] = some(project["legacyFloors"])
        if project["frozen"] == nil {
            for key in ["written", "credit", "removedChapters"] { old[key] = project[key] }
        }
        body["legacy"] = some(old)
        return body
    }

    static func chapters(_ project: Record) -> [Record] { project["chapters"] as? [Record] ?? [] }

    /// One record per book and date. The order travels once, not on a row.
    static func bookdayBodies(_ drafts: [Record]) -> [String: Record] {
        var found = [String: Record]()
        for draft in drafts {
            guard let date = draft["date"] as? String, let book = draft["projectId"] as? String else { continue }
            var row = draft
            for key in ["date", "projectId", "chapterOrder"] { row[key] = nil }
            var body = found["bookday.\(date).\(book)"] ?? ["date": date, "book": book, "rows": [Record]()]
            body["rows"] = (body["rows"] as? [Record] ?? []) + [row]
            if let order = draft["chapterOrder"] { body["order"] = order }
            found["bookday.\(date).\(book)"] = body
        }
        for (name, body) in found {
            let rows = (body["rows"] as? [Record] ?? []).sorted {
                ($0["chapterId"] as? String ?? "").utf8.lexicographicallyPrecedes(($1["chapterId"] as? String ?? "").utf8)
            }
            found[name]?["rows"] = rows
        }
        return found
    }

    static func bookdayDrafts(_ body: Record) -> [Record] {
        (body["rows"] as? [Record] ?? []).enumerated().map { i, row in
            var draft = row
            draft["date"] = body["date"]
            draft["projectId"] = body["book"]
            if i == 0 { draft["chapterOrder"] = body["order"] }
            return draft
        }
    }

    static func kind(_ name: String) -> String { String(name.prefix { $0 != "." }) }
    static func key(_ name: String) -> String { String(name.drop { $0 != "." }.dropFirst()) }

    // MARK: Reading a record

    // A field we don't know belongs to a newer version of the app. The record
    // is then put aside whole. Writing it back without the field would lose it.
    private struct NewerField: Error {}
    private typealias Check = @Sendable (Any, Record) throws -> Bool
    private typealias Fields = [(String, Check)]

    private static func number(_ value: Any) -> Int? {
        guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), !CFNumberIsFloatType(n),
              let i = Int(exactly: n), abs(i) < 1 << 53 else { return nil }
        return i
    }
    private static let text: Check = { v, _ in v is String }
    private static let flag: Check = { v, _ in (v as? NSNumber).map { CFGetTypeID($0) == CFBooleanGetTypeID() } ?? false }
    private static let count: Check = { v, _ in (number(v) ?? -1) >= 0 }
    private static let whole: Check = { v, _ in number(v) != nil }
    private static func isID(_ value: Any?) -> Bool {
        guard let id = value as? String, id.utf8.count == 36 else { return false }
        for (i, byte) in id.utf8.enumerated() {
            switch i {
            case 8, 13, 18, 23: if byte != UInt8(ascii: "-") { return false }
            case 14: if byte != UInt8(ascii: "4") { return false }
            case 19: if !"89ab".utf8.contains(byte) { return false }
            default: if !(48...57).contains(byte) && !(97...102).contains(byte) { return false }
            }
        }
        return true
    }
    private static let id: Check = { v, _ in isID(v) }
    private static let day: Check = { v, _ in (try? Journal.day(v)) != nil }
    private static func list(_ check: @escaping Check) -> Check {
        { v, _ in try (v as? [Any])?.allSatisfy { try check($0, [:]) } ?? false }
    }
    private static func byID(_ check: @escaping Check) -> Check {
        { v, _ in try (v as? Record)?.allSatisfy { try isID($0.key) && check($0.value, [:]) } ?? false }
    }
    private static let set: Check = { v, _ in
        (v as? Record)?.allSatisfy { key, value in
            var previous = -1
            return isID(key) && (value as? [Any])?.allSatisfy {
                guard let n = number($0), n > previous, n <= 1_000_000_000 else { return false }
                previous = n
                return true
            } ?? false
        } ?? false
    }
    private static let samples: Check = { v, _ in
        (v as? [Any])?.allSatisfy { ($0 as? [Any]).map { $0.count == 2 && $0.allSatisfy { (number($0) ?? -1) >= 0 } } ?? false } ?? false
    }
    private static func shaped(_ must: Fields, _ may: Fields = []) -> Check {
        let known = Set(must.map(\.0) + may.map(\.0))
        return { v, _ in
            guard let record = v as? Record else { return false }
            if record.keys.contains(where: { !known.contains($0) }) { throw NewerField() }
            for (key, check) in must { guard let value = record[key], try check(value, record) else { return false } }
            for (key, check) in may { if let value = record[key], try !check(value, record) { return false } }
            return true
        }
    }

    private static func runs(_ value: Any, length: Int) -> Bool {
        guard let runs = value as? [Any] else { return false }
        var at = 0
        for item in runs {
            guard let run = item as? [Any], run.count == 3 || run.count == 4, number(run[0]) == at, let end = number(run[1]), end > at,
                  end <= length, let kind = run[2] as? String else { return false }
            at = end
            if run.count == 3 { if !["pasted", "imported", "legacy"].contains(kind) { return false } }
            else if !["typed", "dictated", "short paste", "legacy"].contains(kind) || (try? Journal.day(run[3])) == nil { return false }
        }
        return at == length
    }
    private static let origins: Check = { v, body in (body["text"] as? String).map { runs(v, length: $0.utf16.count) } ?? false }
    private static func byRun(_ value: Any, _ body: Record, _ check: (Any) -> Bool) -> Bool {
        guard let refs = value as? Record, let runs = body["origins"] as? [Any] else { return false }
        return refs.allSatisfy { key, ref in Int(key).map { String($0) == key && runs.indices.contains($0) } ?? false && check(ref) }
    }
    private static let ids: Check = { v, body in
        byRun(v, body) { ($0 as? [Any]).map { $0.count == 2 && isID($0[0]) && (0...1_000_000_000).contains(number($0[1]) ?? -1) } ?? false }
    }
    private static let sources: Check = { v, body in byRun(v, body, isID) }
    private static let document: Fields = [("origins", origins), ("ids", ids), ("sources", sources)]
    private static let loose: Fields = [
        ("origins", { v, _ in runs(v, length: ((v as? [Any])?.last as? [Any]).flatMap { $0.count > 1 ? number($0[1]) : nil } ?? 0) }),
        ("ids", ids), ("sources", sources),
    ]
    private static let pairs = list(shaped([("id", id), ("a", text), ("b", text), ("second", shaped([], loose))]))
    private static let credit = shaped([("date", day), ("words", count)], [("live", set)] +
        ["base", "activity", "baseActivity", "imported", "pastNonWriting", "chapterEntered", "removed", "pasted", "cut", "entered",
         "remainingImport", "nonWriting", "joinedCuts", "joinedRewrites"].map { ($0, count) } +
        ["chapterGrowth", "editGrowth", "growth", "movedEntered", "movedGrowth"].map { ($0, whole) } + [("marks", text), ("clipboard", text)])
    private static let removed = list(shaped([("id", id), ("written", count), ("credit", credit)]))
    private static let split = shaped([("from", id), ("date", day), ("at", count), ("before", count), ("words", count)], [("midWord", flag)])
    private static let totals: Check = { v, _ in
        (v as? Record)?.allSatisfy { ($0.key == "legacy" || isID($0.key)) && (number($0.value) ?? -1) >= 0 } ?? false
    }
    private static let shares = shaped([("page", count), ("books", byID(count))])
    private static func signed(_ value: Any?, _ range: ClosedRange<Int>) -> Bool { value.map { number($0).map(range.contains) ?? false } ?? true }
    private static let row: Check = { v, _ in
        let fields: Fields = document + [("typed", list(count)), ("split", split), ("splitIds", list(id)), ("joinedIds", list(id)),
                                         ("kind", { v, _ in v as? String == "structure" || v as? String == "removal" })] +
            ["activity", "chapterWords", "projectWords", "projectSize", "entered", "remainingImport", "nonWriting", "joinedCuts",
             "joinedRewrites"].map { ($0, count) } + ["editGrowth", "growth", "movedEntered", "movedGrowth"].map { ($0, whole) }
        guard try shaped([("chapterId", { v, _ in v as? String == "" || isID(v) }), ("projectTitle", text), ("title", text), ("text", text),
                          ("updatedAt", count)], fields)(v, [:]), let row = v as? Record else { return false }
        let most = 10_000_000
        guard ["chapterWords", "activity", "projectSize", "remainingImport", "nonWriting", "joinedCuts", "joinedRewrites"]
            .allSatisfy({ signed(row[$0], 0...most) }),
            ["editGrowth", "movedEntered", "movedGrowth"].allSatisfy({ signed(row[$0], -most...most) }) else { return false }
        if row["entered"] != nil || row["growth"] != nil {
            guard row["entered"] != nil, row["growth"] != nil, signed(row["entered"], 0...most), signed(row["growth"], -most...most)
            else { return false }
        }
        return row["kind"] as? String != "removal" || row["text"] as? String == "" && row["projectSize"] != nil &&
            (row["entered"] != nil || row["origins"] is [Any] && row["chapterWords"] as? Int == 0)
    }
    private static let goal: Check = { v, _ in (number(v) ?? 0) > 0 }
    private static let target: Check = { v, _ in
        guard let target = v as? Record, let words = number(target["words"] ?? 0), (1...10_000_000).contains(words),
              ["atLeast", "atMost"].contains(target["mode"] as? String) else { return false }
        return target["deadline"].map { (try? Journal.day($0)) != nil } ?? true
    }
    private static func look(_ key: String) -> Check {{ v, _ in Journal.look([key: v])[key] != nil }}
    private static let cast: Check = { v, _ in
        guard let edits = v as? [Any], edits.count <= 200 else { return false }
        return edits.allSatisfy { ($0 as? [String]).map { $0.count == 2 && !$0[0].isEmpty && $0.allSatisfy { $0.utf16.count <= 120 } } ?? false }
    }

    private static func body(_ kind: String, _ value: Any) throws -> Bool {
        switch kind {
        case "library": try shaped([("id", id), ("created", count)])(value, [:])
        case "day": try shaped([("date", day), ("text", text), ("goal", goal)], [("title", text)] + document + [("pairs", pairs), ("legacy", shaped([],
            [("typed", list(count)), ("importRanges", list(count)), ("manuscripts", totals)] +
            ["projectGrowth", "projectEdits", "journalEdits"].map { ($0, whole) } +
            ["floor", "legacyCredit", "pageWords", "projectWords", "projectDeficit", "journalBulk", "entered", "projectEntered", "nonWriting",
             "projectNonWriting", "peakWords"].map { ($0, count) }))])(value, [:])
        case "part": try shaped([("date", day), ("writer", { v, _ in v as? String == "before" || isID(v) }), ("closed", flag), ("page", set),
                                 ("books", byID(set)), ("activeMs", count), ("breaks", count), ("timeline", samples), ("peak", count),
                                 ("removedOld", count)],
                                [("other", shaped([("words", set), ("page", count), ("books", byID(count))])), ("legacy", shares),
                                 ("startedAt", count), ("sessionTimeline", samples), ("badgeActiveMs", count), ("badgePeak", count),
                                 ("badgeTimeline", samples), ("completedAt", count), ("breaksAtGoal", count), ("timeTo750Ms", count)])(value, [:])
        case "book": try shaped([("id", id), ("title", text), ("kind", { v, _ in ["book", "story", "script"].contains(v as? String) }),
                                 ("archived", flag), ("order", { v, _ in
                                     (v as? [Any]).map { $0.allSatisfy(isID) && Set($0.compactMap { $0 as? String }).count == $0.count } ?? false })],
                                [("target", target), ("cast", cast), ("sceneBreak", look("sceneBreak")), ("icon", look("icon")), ("frozen", count), ("legacyFloors", byID(credit)),
                                 ("legacy", shaped([], [("written", whole), ("credit", credit), ("removedChapters", removed)]))])(value, [:])
        case "chapter": try shaped([("id", id), ("book", id), ("title", text), ("text", text), ("gone", flag)], document +
            [("split", split), ("joinedIds", list(id)), ("frozen", count), ("pairs", pairs), ("firstPaste", shaped([("date", day), ("words", count)])),
             ("startedHere", flag), ("after", id), ("legacy", shaped([], [("typed", list(count)), ("writing", list(count)),
                ("importRanges", list(count)), ("written", whole), ("credit", credit), ("origins", { v, _ in
                    (v as? String).map { $0.utf8.count <= 10_000_000 && $0.utf8.allSatisfy("bpteg".utf8.contains) } ?? false })]))])(value, [:])
        case "bookday": try shaped([("date", day), ("book", id), ("rows", list(row))], [("order", list(id))])(value, [:])
        case "goal": try shaped([("goal", goal)])(value, [:])
        case "badges": try shaped([("earned", { v, _ in (v as? Record)?.values.allSatisfy { (try? Journal.day($0)) != nil } ?? false })])(value, [:])
        case "group": try shaped([("total", count), ("open", flag)])(value, [:])
        case "copy": try shaped([("id", id), ("of", text), ("title", text), ("at", count), ("reason", text)], [("body", { v, copy in
            let of = SyncRecords.kind(copy["of"] as? String ?? "")
            return try of != "copy" && kinds.contains(of) && body(of, v)
        })])(value, [:])
        default: false
        }
    }
    private static let kinds = ["library", "day", "part", "book", "chapter", "bookday", "goal", "badges", "group", "copy"]

    private static func name(_ kind: String, _ body: Record) -> String? {
        func field(_ key: String) -> String { body[key] as? String ?? "" }
        return switch kind {
        case "day": "day." + field("date")
        case "part": "part.\(field("date")).\(field("writer"))"
        case "book", "chapter", "copy": kind + "." + field("id")
        case "bookday": "bookday.\(field("date")).\(field("book"))"
        case "group": nil
        default: kind
        }
    }
    private static let envelope: Check = shaped([
        ("format", { v, _ in number(v) == 1 }), ("library", text), ("line", id), ("n", goal), ("batch", id), ("writer", text),
        ("trail", { v, _ in
            var previous = 0
            return (v as? [Any])?.allSatisfy { item in
                guard let step = item as? [Any], step.count == 6, let n = number(step[0]), n > previous, step.dropFirst().allSatisfy({ $0 is String })
                else { return false }
                previous = n
                return true
            } ?? false
        }),
        ("from", { v, _ in ["iphone", "ipad", "mac", "web"].contains(v as? String) }), ("at", count), ("body", { v, _ in v is Record }),
    ], [("merged", list(id)), ("root", text), ("group", id)])

    /// A body made here, checked as if it had arrived.
    static func isValid(_ name: String, _ content: Record) -> Bool {
        (try? body(kind(name), content)) == true && Self.name(kind(name), content).map { $0 == name } ?? true
    }
    static func areValid(pairs value: [Any]) -> Bool { (try? pairs(value, [:])) == true }

    enum Reading {
        case known(Envelope)
        case newer          // made by a newer version of the app
        case unknownKind    // the same, but nothing here can depend on it
        case damaged
    }

    /// Only a newer version of the app can read it.
    static func isNewer(_ name: String, _ json: String) -> Bool {
        switch read(name, json) { case .newer, .unknownKind: true; case .known, .damaged: false }
    }

    /// Reads one record, or says why it has to wait.
    static func read(_ name: String, _ json: String) -> Reading {
        guard let value = parse(json) else { return .damaged }
        if let format = value["format"] as? NSNumber, CFGetTypeID(format) != CFBooleanGetTypeID(), format.doubleValue > 1 { return .newer }
        let kind = kind(name)
        guard kinds.contains(kind) else { return .unknownKind }
        do {
            guard try envelope(value, [:]), let content = value["body"], try body(kind, content) else { return .damaged }
        } catch is NewerField { return .newer } catch { return .damaged }
        guard let known = Envelope(value, json: json), Self.name(kind, known.body).map({ $0 == name }) ?? true,
              // The last step of the trail is this version, or the record can't be trusted.
              let last = known.trail.last, last.n == known.n, (try? bodyHash(known.body)) == last.body, textHash(known.body) == last.text
        else { return .damaged }
        return .known(known)
    }
}

struct TrailStep: Equatable {
    let n: Int, body: String, text: String, batch: String, writer: String, day: String
    var json: [Any] { [n, body, text, batch, writer, day] }
    init(n: Int, body: String, text: String, batch: String, writer: String, day: String) {
        (self.n, self.body, self.text, self.batch, self.writer, self.day) = (n, body, text, batch, writer, day)
    }
    init?(_ value: Any) {
        guard let step = value as? [Any], step.count == 6, let n = step[0] as? Int else { return nil }
        let texts = step.dropFirst().compactMap { $0 as? String }
        guard texts.count == 5 else { return nil }
        self.init(n: n, body: texts[0], text: texts[1], batch: texts[2], writer: texts[3], day: texts[4])
    }
}

/// One version of one record.
struct Envelope {
    let json: String
    let library: String, line: String, n: Int
    let trail: [TrailStep]
    let merged: [String], root: String?
    let batch: String, group: String?
    let writer: String, from: String, at: Int
    let body: Journal.Record

    // The last step of the trail holds the hash. Every envelope here was checked.
    var hash: String { trail.last?.body ?? "" }

    init?(_ value: Journal.Record, json: String) {
        guard let library = value["library"] as? String, let line = value["line"] as? String, let n = value["n"] as? Int,
              let steps = value["trail"] as? [Any], let batch = value["batch"] as? String, let writer = value["writer"] as? String,
              let from = value["from"] as? String, let at = value["at"] as? Int, let body = value["body"] as? Journal.Record else { return nil }
        (self.json, self.library, self.line, self.n, self.batch) = (json, library, line, n, batch)
        (self.writer, self.from, self.at, self.body) = (writer, from, at, body)
        trail = steps.compactMap(TrailStep.init)
        merged = value["merged"] as? [String] ?? []
        root = value["root"] as? String
        group = value["group"] as? String
    }

    /// An envelope kept in one of our own tables. It was checked when it was stored.
    init?(_ json: String) {
        guard let value = SyncRecords.parse(json) else { return nil }
        self.init(value, json: json)
    }

    init(library: String, line: String, n: Int, trail: [TrailStep], merged: [String], root: String?, batch: String, group: String?,
         writer: String, from: String, at: Int, body: Journal.Record) throws {
        var value: Journal.Record = ["format": 1, "library": library, "line": line, "n": n, "trail": trail.map(\.json), "batch": batch,
                                     "writer": writer, "from": from, "at": at, "body": body]
        if !merged.isEmpty { value["merged"] = Array(merged.suffix(64)) }
        value["root"] = root
        value["group"] = group
        guard let read = Envelope(value, json: try SyncRecords.json(value)) else { throw JournalError.invalid }
        self = read
    }
}
