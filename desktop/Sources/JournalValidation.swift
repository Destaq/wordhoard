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
    static let maxWords = 10_000_000
    static let maxRevision = (1 << 53) - 2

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

    private static func offsets(_ value: Any?, limit: Int) throws -> [Any] {
        guard let values = value as? [Any] else { throw JournalError.invalid }
        var previous = -1
        for raw in values {
            let next = try integer(raw, limit)
            guard next > previous else { throw JournalError.invalid }
            previous = next
        }
        return values
    }

    private static func textRanges(_ raw: Record, _ result: inout Record, _ fields: [String]) throws {
        for key in fields where raw[key] != nil {
            let values = try offsets(raw[key], limit: (result["text"] as? String)?.utf16.count ?? 0)
            guard values.count.isMultiple(of: 2) else { throw JournalError.invalid }
            result[key] = values
        }
    }

    // Decimal gaps and signed lengths in UTF-16 units. A negative length
    // continues the same word around Markdown; zero is allowed only for gaps.
    static func tokenSpans(_ value: Any, limit: Int) throws -> [Int] {
        guard let text = value as? String else { throw JournalError.invalid }
        if text.isEmpty { return [] }
        var result = [Int](), end = 0, number = 0, digits = 0, negative = false
        for byte in (text + ",").utf8 {
            switch byte {
            case 45 where !result.count.isMultiple(of: 2) && !negative && digits == 0:
                negative = true
            case 48...57:
                guard digits == 0 || number > 0 else { throw JournalError.invalid }
                number = number * 10 + Int(byte - 48)
                guard number <= limit else { throw JournalError.invalid }
                digits += 1
            case 44:
                end += number
                guard digits > 0, number > 0 || result.count.isMultiple(of: 2), end <= limit else { throw JournalError.invalid }
                result.append(negative ? -end : end)
                number = 0
                digits = 0
                negative = false
            default: throw JournalError.invalid
            }
        }
        guard result.count.isMultiple(of: 2), (result.last ?? 0) > 0 else { throw JournalError.invalid }
        return result
    }

    static func encodeTokens(_ tokens: [Int]) -> String {
        var text = "", previous = 0
        for i in stride(from: 0, to: tokens.count, by: 2) {
            let start = tokens[i], end = tokens[i+1]
            if i > 0 { text += "," }
            text += "\(start - previous),\(end > 0 ? end - start : end + start)"
            previous = abs(end)
        }
        return text
    }

    static func textOrigins(_ raw: Record, _ result: inout Record, chapter: Bool = false, indexed: Bool = false) throws {
        if let value = raw["tokens"] {
            guard raw["origins"] is [Any], let text = result["text"] as? String else { throw JournalError.invalid }
            _ = try tokenSpans(value, limit: text.utf16.count)
            result["tokens"] = value
        }
        for field in chapter ? ["ids", "sources"] : ["ids"] where raw[field] != nil {
            guard let runs = raw["origins"] as? [Any], let refs = raw[field] as? Record else { throw JournalError.invalid }
            for (key, ref) in refs {
                guard let index = Int(key), String(index) == key, runs.indices.contains(index) else { throw JournalError.invalid }
                if field == "ids" {
                    guard let pair = ref as? [Any], pair.count == 2 else { throw JournalError.invalid }
                    _ = try identifier(pair[0])
                    _ = try integer(pair[1], 1_000_000_000)
                } else { _ = try identifier(ref) }
            }
            result[field] = refs
        }
        guard let value = raw["origins"] else { return }
        // The covering index supplies claims without the original page text.
        let limit = indexed ? textLimit : (result["text"] as? String)?.utf16.count ?? 0
        if chapter, let marks = value as? String {
            // The navigation build used one letter per visible word.
            guard marks.utf8.count <= maxWords, matches(marks, "[bpteg]*") else { throw JournalError.invalid }
        } else {
            guard let runs = value as? [[Any]] else { throw JournalError.invalid }
            var at = 0
            for run in runs {
                guard run.count == 3 || run.count == 4, try integer(run[0], limit) == at,
                      let kind = run[2] as? String else { throw JournalError.invalid }
                let end = try integer(run[1], limit)
                guard end > at else { throw JournalError.invalid }
                at = end
                if run.count == 4 {
                    guard ["typed", "dictated", "short paste", "legacy"].contains(kind) else { throw JournalError.invalid }
                    _ = try day(run[3])
                } else if !["pasted", "imported", "legacy"].contains(kind) {
                    throw JournalError.invalid
                }
            }
            guard indexed || at == limit else { throw JournalError.invalid }
        }
        result["origins"] = value
    }

    static func wordOffsets(_ value: Any) throws -> Record {
        guard let ids = value as? Record else { throw JournalError.invalid }
        for (key, raw) in ids {
            _ = try identifier(key)
            _ = try offsets(raw, limit: 1_000_000_000)
        }
        return ids
    }

    static func manuscriptTotals(_ value: Any) throws -> Record {
        guard let manuscripts = value as? Record else { throw JournalError.invalid }
        for (id, count) in manuscripts {
            if id != "legacy" { _ = try identifier(id) }
            _ = try integer(count, maxWords, minimum: 1)
        }
        return manuscripts
    }

    static func earnedData(_ raw: Any?) throws -> Record {
        guard let badges = raw as? Record, badges.count <= 256 else { throw JournalError.invalid }
        for (key, date) in badges {
            guard matches(key, "[a-z][a-z0-9-]{0,63}") else { throw JournalError.invalid }
            _ = try day(date)
        }
        return badges
    }

    static var now: Int { Int(Date.now.timeIntervalSince1970 * 1000) }

    private static func metadata(_ raw: Record, requireRevision: Bool) throws -> Record {
        if requireRevision && raw["revision"] == nil { throw JournalError.invalid }
        return [
            "revision": try integer(raw["revision"] ?? 0, maxRevision),
            "updatedAt": try integer(raw["updatedAt"] ?? now, maxTimestamp),
        ]
    }

    private static func uncredited(_ page: Record) -> Record {
        var copy = page
        let end = (page["text"] as? String)?.utf16.count ?? 0
        copy["origins"] = end == 0 ? [] : [[0, end, "pasted"] as [Any]]
        copy["tokens"] = ""
        return copy
    }

    static func saveEntry(_ value: Any, on day: String? = nil, requireRevision: Bool = true) throws -> (Record, Bool) {
        guard let raw = value as? Record else { throw JournalError.invalid }
        if let page = try? entry(raw, on: day, requireRevision: requireRevision) { return (page, false) }
        // Keep the prose and its preconditions even if its credit cannot be read.
        let keys = ["date", "text", "title", "revision", "updatedAt", "goal", "activeMs", "startedAt", "breaks"]
        let page = try entry(raw.filter { keys.contains($0.key) }, on: day, requireRevision: requireRevision)
        return (uncredited(page), true)
    }

    static func storedEntry(_ value: Any) throws -> Record {
        try saveEntry(value, requireRevision: false).0
    }

    // Also applied on read to supply defaults for older journals.
    static func entry(_ value: Any, on date: String? = nil, requireRevision: Bool = false) throws -> Record {
        guard let raw = value as? Record else { throw JournalError.invalid }
        let key = try day(raw["date"] ?? date)
        if let date, key != date { throw JournalError.invalid }
        var result = try metadata(raw, requireRevision: requireRevision)
        result["date"] = key
        result["text"] = try string(raw["text"], limit: textLimit)
        try textOrigins(raw, &result)
        try textRanges(raw, &result, ["typed", "importRanges"])
        if let value = raw["manuscripts"] { result["manuscripts"] = try manuscriptTotals(value) }
        result["goal"] = try integer(raw["goal"] ?? 750, 100_000, minimum: 1)
        result["projectWords"] = try integer(raw["projectWords"] ?? 0, maxWords)
        if let value = raw["live"] { result["live"] = try wordOffsets(value) }
        if let value = raw["survivors"] { result["survivors"] = try wordOffsets(value) }
        try counts(raw, &result, ["floor", "pageWords", "journalBulk", "projectDeficit", "legacyCredit", "entered",
                                  "projectEntered", "nonWriting", "projectNonWriting", "badgePeak"],
                   ["projectGrowth", "projectEdits", "journalEdits"])
        result["activeMs"] = try integer(raw["activeMs"] ?? 0, maxDuration)
        if let n = raw["badgeActiveMs"] { result["badgeActiveMs"] = try integer(n, maxDuration) }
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
        for name in ["timeline", "badgeTimeline", "sessionTimeline"] where name == "timeline" || raw[name] != nil {
            guard let timeline = (raw[name] ?? []) as? [[Any]], timeline.count <= 5000
            else { throw JournalError.invalid }
            for pair in timeline {
                guard pair.count == 2 else { throw JournalError.invalid }
                _ = try integer(pair[0], maxTimestamp)
                _ = try integer(pair[1], maxWords)
            }
            result[name] = timeline
        }
        return result
    }

    private static func chapterIDs(_ value: Any?, except chapterID: String) throws -> [String] {
        guard let ids = value as? [String], ids.count <= 10_000,
              Set(ids).count == ids.count, !ids.contains(chapterID) else { throw JournalError.invalid }
        return try ids.map(identifier)
    }

    // Pairs of names, up to 120 UTF-16 units each like the page counts them.
    private static func castEdits(_ value: Any) throws -> [[String]] {
        guard let edits = value as? [[String]], edits.count <= 200, edits.allSatisfy({ pair in
            pair.count == 2 && !pair[0].isEmpty && pair.allSatisfy { $0.utf16.count <= 120 }
        }) else { throw JournalError.invalid }
        return edits
    }

    private static func splitInfo(_ value: Any, chapterID: String) throws -> Record {
        guard let split = value as? Record else { throw JournalError.invalid }
        let from = try identifier(split["from"])
        guard from != chapterID else { throw JournalError.invalid }
        var info: Record = ["from": from, "date": try day(split["date"]),
                            "at": try integer(split["at"], maxTimestamp),
                            "before": try integer(split["before"], maxWords),
                            "words": try integer(split["words"], maxWords)]
        if let value = split["midWord"] {
            guard let flag = value as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID()
            else { throw JournalError.invalid }
            info["midWord"] = flag.boolValue
        }
        return info
    }

    private static func counts(_ raw: Record, _ result: inout Record, _ positive: [String], _ signed: [String] = []) throws {
        for key in positive + signed where raw[key] != nil {
            result[key] = try integer(raw[key], maxWords, minimum: signed.contains(key) ? -maxWords : 0)
        }
    }

    private static func credit(_ value: Any) throws -> Record {
        guard let raw = value as? Record else { throw JournalError.invalid }
        var result: Record = [
            "date": try day(raw["date"]),
            "words": try integer(raw["words"], maxWords),
        ]
        if let value = raw["live"] { result["live"] = try wordOffsets(value) }
        try counts(raw, &result, ["base", "baseActivity", "activity", "removed", "pasted", "cut", "entered", "imported",
                                  "remainingImport", "joinedCuts", "joinedRewrites", "chapterEntered", "nonWriting", "pastNonWriting"],
                   ["growth", "editGrowth", "chapterGrowth", "movedEntered", "movedGrowth"])
        for (key, prefix, length) in [("marks", "", 0), ("clipboard", "[0-9a-f]{16}:", 17)] {
            if let value = raw[key] {
                let marks = try string(value, limit: maxWords + length)
                guard matches(marks, prefix + "[012]*") else { throw JournalError.invalid }
                result[key] = marks
            }
        }
        return result
    }

    // Legacy empty books get the same first chapter on both stores, even
    // when opened twice before their next save. Never reuse a retired ID.
    static func withChapter(_ project: Record, retired: Any?) throws -> Record {
        guard (project["chapters"] as? [Record])?.isEmpty == true else { return project }
        var result = project, id = try identifier(project["id"])
        // The retired IDs still matter if repair dropped their counters.
        let rows = (retired as? [Any] ?? []).prefix(10_000)
        let removed = Set(rows.compactMap { ($0 as? Record)?["id"] as? String })
        while removed.contains(id) {
            guard let prefix = UInt16(id.prefix(4), radix: 16) else { throw JournalError.invalid }
            id = String(format: "%04x", prefix &+ 1) + id.dropFirst(4)
        }
        result["chapters"] = [["id": id, "title": "", "text": ""]]
        return result
    }

    // Only how a manuscript looks. A value this version can't use is left
    // out, and never stops the manuscript from opening or saving. The same
    // rules as isSceneMark and isIconName in src/types.ts.
    private static func look(_ raw: Record) -> Record {
        var clean = Record()
        if let mark = raw["sceneBreak"] as? String, (1...40).contains(mark.unicodeScalars.count),
           mark.unicodeScalars.first != " ", mark.unicodeScalars.last != " ", mark.unicodeScalars.allSatisfy({
               switch $0.value {
               case 0...0x1f, 0x7f...0x9f, 0x2028, 0x2029, 0x202a...0x202e, 0x2066...0x2069: false
               default: true
               }
           }) { clean["sceneBreak"] = mark }
        if let icon = raw["icon"] as? String, matches(icon, "[a-z0-9-]{1,40}") { clean["icon"] = icon }
        return clean
    }

    static func project(_ value: Any, id: String? = nil, stored: Bool = false) throws -> Record {
        guard let raw = value as? Record, let kind = raw["kind"] as? String, ["story", "book", "script"].contains(kind),
              let archived = raw["archived"] as? NSNumber, CFGetTypeID(archived) == CFBooleanGetTypeID(),
              let chapters = raw["chapters"] as? [Record], chapters.count <= 10_000
        else { throw JournalError.invalid }
        let key = try identifier(raw["id"])
        if let id, id != key { throw JournalError.invalid }
        var result = try metadata(raw, requireRevision: id != nil && !stored)
        result["id"] = key
        result["kind"] = kind
        result["title"] = try string(raw["title"])
        result["archived"] = archived.boolValue
        let ids = Set(chapters.compactMap { $0["id"] as? String })
        guard ids.count == chapters.count else { throw JournalError.invalid }
        var remaining = projectLimit, repaired = false
        result["chapters"] = try chapters.map { chapter -> Record in
            let chapterID = try identifier(chapter["id"])
            let text = try string(chapter["text"], limit: remaining)
            remaining -= text.utf8.count
            var clean: Record = ["id": chapterID, "title": try string(chapter["title"]), "text": text]
            if let value = chapter["split"] {
                let info = try splitInfo(value, chapterID: chapterID)
                guard let from = info["from"] as? String, ids.contains(from) else { throw JournalError.invalid }
                clean["split"] = info
            }
            if let value = chapter["joinedIds"] { clean["joinedIds"] = try chapterIDs(value, except: chapterID) }
            do {
                var fields = clean
                try textOrigins(chapter, &fields, chapter: true)
                try textRanges(chapter, &fields, ["typed", "writing", "importRanges"])
                if let frozen = chapter["frozen"] { fields["frozen"] = try integer(frozen, maxWords) }
                // Preserve legacy chapters with negative balances when reading backups.
                if let written = chapter["written"] { fields["written"] = try integer(written, maxWords, minimum: -maxWords) }
                if let value = chapter["startedHere"] {
                    guard let local = value as? NSNumber, CFGetTypeID(local) == CFBooleanGetTypeID()
                    else { throw JournalError.invalid }
                    fields["startedHere"] = local.boolValue
                }
                if let value = chapter["firstPaste"] {
                    guard let paste = value as? Record else { throw JournalError.invalid }
                    fields["firstPaste"] = ["date": try day(paste["date"]), "words": try integer(paste["words"], maxWords)]
                }
                if let value = chapter["credit"] { fields["credit"] = try credit(value) }
                return fields
            } catch where id != nil || stored {
                repaired = true
                return uncredited(clean)
            }
        }
        if let value = raw["target"] {
            guard let target = value as? Record, let mode = target["mode"] as? String,
                  mode == "atLeast" || mode == "atMost" else { throw JournalError.invalid }
            var clean: Record = ["words": try integer(target["words"], maxWords, minimum: 1), "mode": mode]
            if let deadline = target["deadline"] { clean["deadline"] = try day(deadline) }
            result["target"] = clean
        }
        if let value = raw["cast"] {
            // These only correct names in Stats. Never lock a manuscript over them.
            do { result["cast"] = try castEdits(value) } catch where stored {}
        }
        result.merge(look(raw)) { $1 }
        // Damage to one ledger must not discard the manuscript's migration marker.
        func field(_ name: String, _ validate: (Any) throws -> Any) throws {
            guard let value = raw[name] else { return }
            do { result[name] = try validate(value) }
            catch where id != nil || stored { repaired = true }
        }
        try field("removedChapters") { value in
            guard let removed = value as? [Record], removed.count <= 10_000 else { throw JournalError.invalid }
            var seen = ids
            return try removed.map { chapter -> Record in
                let chapterID = try identifier(chapter["id"])
                guard seen.insert(chapterID).inserted, let counters = chapter["credit"] else { throw JournalError.invalid }
                return ["id": chapterID, "written": try integer(chapter["written"], maxWords),
                        "credit": try credit(counters)]
            }
        }
        try field("credit", credit)
        try field("bank", wordOffsets)
        try field("legacyFloors") { value in
            guard let floors = value as? Record else { throw JournalError.invalid }
            // A version can bring a previously joined or removed chapter back.
            var clean = Record()
            for (key, amount) in floors { clean[try identifier(key)] = try credit(amount) }
            return clean
        }
        try field("written") { try integer($0, maxWords) }
        try field("frozen") { try integer($0, maxWords) }
        if repaired && !stored { result["settled"] = true }
        return try withChapter(result, retired: raw["removedChapters"])
    }

    static func storedProject(_ value: Record) throws -> Record {
        try project(value, stored: true)
    }

    // A damaged ledger cannot invalidate a dated copy. Keep its structural
    // fields and prose, and validate them again without any writing credit.
    static func storedDraft(_ raw: Record) throws -> Record? {
        if let draft = try? dayDraft(raw) { return draft }
        let keys = ["date", "projectId", "chapterId", "projectTitle", "title", "text", "updatedAt",
                    "kind", "split", "splitIds", "joinedIds", "chapterOrder"]
        var copy = raw.filter { keys.contains($0.key) }
        if raw["chapterId"] as? String == "" {
            // A total-only row has no text. Check its identity before omitting it.
            copy["projectWords"] = 1
            _ = try dayDraft(copy)
            return nil
        }
        copy["origins"] = uncredited(copy)["origins"]
        copy["chapterWords"] = 0
        if copy["kind"] as? String == "removal" { copy["projectSize"] = 0 }
        return try dayDraft(copy)
    }

    static func dayDraft(_ value: Any) throws -> Record {
        guard let raw = value as? Record else { throw JournalError.invalid }
        let chapterID = raw["chapterId"] as? String == "" ? "" : try identifier(raw["chapterId"])
        var result: Record = [
            "date": try day(raw["date"]),
            "projectId": try identifier(raw["projectId"]),
            "chapterId": chapterID,
            "projectTitle": try string(raw["projectTitle"]),
            "title": try string(raw["title"]),
            "text": try string(raw["text"], limit: projectLimit),
            "updatedAt": try integer(raw["updatedAt"], maxTimestamp),
        ]
        try textOrigins(raw, &result)
        try textRanges(raw, &result, ["typed"])
        if raw["entered"] != nil || raw["growth"] != nil {
            result["entered"] = try integer(raw["entered"], maxWords)
            result["growth"] = try integer(raw["growth"], maxWords, minimum: -maxWords)
        }
        try counts(raw, &result, ["activity", "projectSize", "joinedCuts", "joinedRewrites", "nonWriting", "remainingImport",
                                  "chapterWords", "projectWords"], ["editGrowth", "movedEntered", "movedGrowth"])
        if let value = raw["kind"] {
            let removal = result["entered"] != nil || (result["origins"] != nil && result["chapterWords"] as? Int == 0)
            guard let kind = value as? String, kind == "structure" ||
                  (kind == "removal" && result["text"] as? String == "" && removal && result["projectSize"] != nil)
            else { throw JournalError.invalid }
            result["kind"] = kind
        }
        // Older backups included provenance on each side of a split.
        if let split = raw["split"] { result["split"] = try splitInfo(split, chapterID: chapterID) }
        for key in ["splitIds", "joinedIds"] where raw[key] != nil {
            result[key] = try chapterIDs(raw[key], except: chapterID)
        }
        if let order = raw["chapterOrder"] { result["chapterOrder"] = try chapterIDs(order, except: "") }
        if chapterID.isEmpty {
            let allowed = ["date", "projectId", "projectTitle", "chapterId", "title", "text", "updatedAt", "projectWords"]
            guard let words = result["projectWords"] as? Int, words > 0, result["text"] as? String == "",
                  result["title"] as? String == "", Set(result.keys).isSubset(of: allowed)
            else { throw JournalError.invalid }
        }
        return result
    }
}
