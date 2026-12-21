import Foundation

extension Journal {
    typealias Record = [String: Any]

    static let dayPattern = #"[0-9]{4}-[0-9]{2}-[0-9]{2}"#
    static let idPattern = #"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"#
    static let textLimit = 2 * 1024 * 1024
    static let importLimit = 64 * 1024 * 1024
    private static let projectLimit = 16 * 1024 * 1024
    private static let maxTimestamp = 253_402_300_799_999
    private static let maxDuration = 366 * 86_400_000
    private static let maxWords = 10_000_000

    static func matches(_ value: String, _ pattern: String) -> Bool {
        value.range(of: #"\A"# + pattern + #"\z"#, options: .regularExpression) != nil
    }

    static func day(_ value: Any?) throws -> String {
        guard let date = value as? String, matches(date, dayPattern) else { throw JournalError.invalid }
        // Match datetime.date's proleptic Gregorian calendar, including years before 1582.
        let parts = date.split(separator: "-").compactMap { Int($0) }
        let year = parts[0], month = parts[1], day = parts[2]
        let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
        let lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
        guard year > 0, (1...12).contains(month), (1...lengths[month - 1]).contains(day)
        else { throw JournalError.invalid }
        return date
    }

    static func identifier(_ value: Any?) throws -> String {
        guard let id = value as? String, matches(id, idPattern) else { throw JournalError.invalid }
        return id
    }

    // NSNumber bridges true to 1 and 1.0 to Int. Neither is a JSON integer.
    static func integer(_ value: Any?, _ maximum: Int, minimum: Int = 0) throws -> Int {
        guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
              !CFNumberIsFloatType(n), let i = n as? Int, (minimum...maximum).contains(i)
        else { throw JournalError.invalid }
        return i
    }

    private static func string(_ value: Any?, limit: Int = 4096) throws -> String {
        guard let text = value as? String, text.utf8.count <= limit else { throw JournalError.invalid }
        return text
    }

    static var now: Int { Int(Date.now.timeIntervalSince1970 * 1000) }

    private static func metadata(_ raw: Record, requireRevision: Bool) throws -> Record {
        if requireRevision && raw["revision"] == nil { throw JournalError.invalid }
        return [
            "revision": try integer(raw["revision"] ?? 0, (1 << 53) - 2),
            "updatedAt": try integer(raw["updatedAt"] ?? now, maxTimestamp),
        ]
    }

    // Also applied on read to supply defaults for older journals.
    static func entry(_ value: Any, on date: String? = nil, requireRevision: Bool = false) throws -> Record {
        guard let raw = value as? Record else { throw JournalError.invalid }
        let key = try day(raw["date"] ?? date)
        if let date, key != date { throw JournalError.invalid }
        var result = try metadata(raw, requireRevision: requireRevision)
        result["date"] = key
        result["text"] = try string(raw["text"], limit: textLimit)
        result["goal"] = try integer(raw["goal"] ?? 750, 100_000, minimum: 1)
        result["projectWords"] = try integer(raw["projectWords"] ?? 0, maxWords)
        for name in ["journalBulk", "projectDeficit", "legacyCredit", "entered", "projectEntered"] {
            if let n = raw[name] { result[name] = try integer(n, maxWords) }
        }
        if let n = raw["projectGrowth"] { result["projectGrowth"] = try integer(n, maxWords, minimum: -maxWords) }
        result["activeMs"] = try integer(raw["activeMs"] ?? 0, maxDuration)
        result["breaks"] = try integer(raw["breaks"] ?? 0, 1_000_000_000)
        if let count = raw["breaksAtGoal"] { result["breaksAtGoal"] = try integer(count, 1_000_000_000) }
        result["peakWords"] = try integer(raw["peakWords"] ?? 0, maxWords)
        for name in ["completedAt", "timeTo750Ms", "startedAt"] {
            if let n = raw[name], !(n is NSNull) {
                result[name] = try integer(n, name == "timeTo750Ms" ? maxDuration : maxTimestamp)
            } else {
                result[name] = NSNull()
            }
        }
        if let title = raw["title"] { result["title"] = try string(title) }
        guard let timeline = (raw["timeline"] ?? []) as? [[Any]], timeline.count <= 5000
        else { throw JournalError.invalid }
        for pair in timeline {
            guard pair.count == 2 else { throw JournalError.invalid }
            _ = try integer(pair[0], maxTimestamp)
            _ = try integer(pair[1], maxWords)
        }
        result["timeline"] = timeline
        return result
    }

    private static func credit(_ value: Any) throws -> Record {
        guard let raw = value as? Record else { throw JournalError.invalid }
        var result: Record = [
            "date": try day(raw["date"]),
            "words": try integer(raw["words"], maxWords),
        ]
        for key in ["removed", "pasted", "cut", "entered"] {
            if let value = raw[key] { result[key] = try integer(value, maxWords) }
        }
        if let n = raw["growth"] { result["growth"] = try integer(n, maxWords, minimum: -maxWords) }
        for (key, prefix, length) in [("marks", "", 0), ("clipboard", "[0-9a-f]{16}:", 17)] {
            if let value = raw[key] {
                let marks = try string(value, limit: maxWords + length)
                guard matches(marks, prefix + "[012]*") else { throw JournalError.invalid }
                result[key] = marks
            }
        }
        return result
    }

    static func project(_ value: Any, id: String? = nil) throws -> Record {
        guard let raw = value as? Record, let kind = raw["kind"] as? String, kind == "story" || kind == "book",
              let archived = raw["archived"] as? NSNumber, CFGetTypeID(archived) == CFBooleanGetTypeID(),
              let chapters = raw["chapters"] as? [Record], chapters.count <= 10_000
        else { throw JournalError.invalid }
        let key = try identifier(raw["id"])
        if let id, id != key { throw JournalError.invalid }
        var result = try metadata(raw, requireRevision: id != nil)
        result["id"] = key
        result["kind"] = kind
        result["title"] = try string(raw["title"])
        result["archived"] = archived.boolValue
        var seen = Set<String>(), remaining = projectLimit
        result["chapters"] = try chapters.map { chapter -> Record in
            let chapterID = try identifier(chapter["id"])
            guard seen.insert(chapterID).inserted else { throw JournalError.invalid }
            let text = try string(chapter["text"], limit: remaining)
            remaining -= text.utf8.count
            var clean: Record = ["id": chapterID, "title": try string(chapter["title"]), "text": text]
            // Preserve legacy chapters with negative balances when reading backups.
            if let written = chapter["written"] { clean["written"] = try integer(written, maxWords, minimum: -maxWords) }
            if let value = chapter["credit"] { clean["credit"] = try credit(value) }
            return clean
        }
        if let value = raw["removedChapters"] {
            guard let removed = value as? [Record], removed.count <= 10_000 else { throw JournalError.invalid }
            result["removedChapters"] = try removed.map { chapter -> Record in
                let chapterID = try identifier(chapter["id"])
                guard seen.insert(chapterID).inserted, let counters = chapter["credit"] else { throw JournalError.invalid }
                return ["id": chapterID, "written": try integer(chapter["written"], maxWords),
                        "credit": try credit(counters)]
            }
        }
        if let value = raw["credit"] { result["credit"] = try credit(value) }
        if let written = raw["written"] { result["written"] = try integer(written, maxWords) }
        return result
    }

    static func dayDraft(_ value: Any) throws -> Record {
        guard let raw = value as? Record else { throw JournalError.invalid }
        return [
            "date": try day(raw["date"]),
            "projectId": try identifier(raw["projectId"]),
            "chapterId": try identifier(raw["chapterId"]),
            "projectTitle": try string(raw["projectTitle"]),
            "title": try string(raw["title"]),
            "text": try string(raw["text"], limit: projectLimit),
            "updatedAt": try integer(raw["updatedAt"], maxTimestamp),
        ]
    }
}
