import Foundation

// How several devices share one day's words. Each device reports the words it
// was first to see, by address, so a word can be named twice and still count
// once. The page and the website do the same in src/parts.ts.
typealias WordSet = [String: [Int]]
private typealias Words = [String: Set<Int>]

private func gather(_ sets: [WordSet]) -> Words {
    var result = Words()
    for set in sets { for (id, offsets) in set { result[id, default: []].formUnion(offsets) } }
    return result
}
private func filter(_ set: WordSet, _ keep: (String, Int) -> Bool) -> WordSet {
    var result = WordSet()
    for (id, offsets) in set {
        let kept = offsets.filter { keep(id, $0) }
        if !kept.isEmpty { result[id] = kept }
    }
    return result
}

/// Where the eligible words of one day are now.
struct Places: Equatable {
    var page = WordSet(), books = [String: WordSet]()

    var all: [WordSet] { [page] + books.values }
    var isEmpty: Bool { all.allSatisfy(\.isEmpty) }
    fileprivate func filtered(_ keep: (String, Int) -> Bool) -> Places {
        Places(page: filter(page, keep), books: books.mapValues { filter($0, keep) }.filter { !$0.value.isEmpty })
    }
    fileprivate func joined(_ other: Places) -> Places {
        Places(page: SyncParts.union([page, other.page]), books: books.merging(other.books) { SyncParts.union([$0, $1]) })
    }

    var record: Journal.Record { ["page": page, "books": books] }
    init(page: WordSet = [:], books: [String: WordSet] = [:]) { (self.page, self.books) = (page, books) }
    init(_ record: Journal.Record) {
        page = record["page"] as? WordSet ?? [:]
        books = record["books"] as? [String: WordSet] ?? [:]
    }
}

/// Minutes and breaks, as one device or the whole day has them.
struct Times: Equatable {
    var startedAt: Int?
    var activeMs = 0, breaks = 0
    var timeline = [[Int]]()
    var sessionTimeline: [[Int]]?
    var peak = 0
    var badgeActiveMs: Int?, badgePeak: Int?, badgeTimeline: [[Int]]?
    var completedAt: Int?, breaksAtGoal: Int?, timeTo750Ms: Int?

    static let optional: [(String, WritableKeyPath<Times, Int?> & Sendable)] = [
        ("startedAt", \.startedAt), ("badgeActiveMs", \.badgeActiveMs), ("badgePeak", \.badgePeak), ("completedAt", \.completedAt),
        ("breaksAtGoal", \.breaksAtGoal), ("timeTo750Ms", \.timeTo750Ms),
    ]
    static let lines: [(String, WritableKeyPath<Times, [[Int]]?> & Sendable)] = [
        ("sessionTimeline", \.sessionTimeline), ("badgeTimeline", \.badgeTimeline),
    ]

    init() {}
    init(_ record: Journal.Record, peak key: String = "peak") {
        activeMs = record["activeMs"] as? Int ?? 0
        breaks = record["breaks"] as? Int ?? 0
        timeline = record["timeline"] as? [[Int]] ?? []
        peak = record[key] as? Int ?? 0
        for (name, path) in Self.optional { self[keyPath: path] = record[name] as? Int }
        for (name, path) in Self.lines { self[keyPath: path] = record[name] as? [[Int]] }
    }

    /// The minutes stored with a day, which are everybody's after a merge.
    init(entry: Journal.Record) {
        self.init(entry, peak: "peakWords")
        if !(entry["origins"] is [Any]), badgeActiveMs == nil {
            // An imported month has minutes and no writing session. They earn no badge.
            let imported = entry["entered"] as? Int == 0 && startedAt == nil && timeline.isEmpty && peak == 0 && entry["projectWords"] as? Int ?? 0 == 0
            if imported, activeMs != 0 { badgeActiveMs = 0 }
        }
    }

    var record: Journal.Record {
        var result: Journal.Record = ["activeMs": activeMs, "breaks": breaks, "timeline": timeline, "peak": peak]
        for (name, path) in Self.optional { result[name] = self[keyPath: path] }
        for (name, path) in Self.lines { result[name] = self[keyPath: path] }
        return result
    }
}

/// One device's account of one day.
struct Part: Equatable {
    struct Other: Equatable { var words = WordSet(), page = 0, books = [String: Int]() }
    struct Shares: Equatable { var page = 0, books = [String: Int]() }

    let date: String, writer: String
    var closed: Bool
    var places = Places()
    var other: Other?, legacy: Shares?
    var times = Times()
    var removedOld = 0

    var name: String { "part.\(date).\(writer)" }
    fileprivate var everyWord: [WordSet] { places.all + (other.map { [$0.words] } ?? []) }
    var isEmpty: Bool { everyWord.allSatisfy(\.isEmpty) && times.timeline.isEmpty }

    init(date: String, writer: String, closed: Bool, places: Places = Places(), times: Times = Times()) {
        (self.date, self.writer, self.closed, self.places, self.times) = (date, writer, closed, places, times)
    }
    init(_ body: Journal.Record) {
        date = body["date"] as? String ?? ""
        writer = body["writer"] as? String ?? ""
        closed = body["closed"] as? Bool ?? false
        places = Places(body)
        times = Times(body)
        removedOld = body["removedOld"] as? Int ?? 0
        if let value = body["other"] as? Journal.Record {
            other = Other(words: value["words"] as? WordSet ?? [:], page: value["page"] as? Int ?? 0, books: value["books"] as? [String: Int] ?? [:])
        }
        if let value = body["legacy"] as? Journal.Record {
            legacy = Shares(page: value["page"] as? Int ?? 0, books: value["books"] as? [String: Int] ?? [:])
        }
    }
    var record: Journal.Record {
        var body = times.record.merging(places.record) { $1 }
        body["date"] = date
        body["writer"] = writer
        body["closed"] = closed
        body["removedOld"] = removedOld
        if let other { body["other"] = ["words": other.words, "page": other.page, "books": other.books] as Journal.Record }
        if let legacy { body["legacy"] = ["page": legacy.page, "books": legacy.books] as Journal.Record }
        return body
    }
}

enum SyncParts {
    static func union(_ sets: [WordSet]) -> WordSet { gather(sets).mapValues { $0.sorted() } }
    static func count(_ set: WordSet) -> Int { set.values.reduce(0) { $0 + $1.count } }
    private static func has(_ words: Words, _ id: String, _ at: Int) -> Bool { words[id]?.contains(at) == true }

    /// An open day: what is live here, unless another device reported it first.
    static func openWords(_ live: Places, _ mine: Part?, _ others: [Part]) -> Places {
        let own = gather(mine?.everyWord ?? []), taken = gather(others.flatMap(\.everyWord))
        return live.filtered { has(own, $0, $1) || !has(taken, $0, $1) }
    }

    /// What an open day's part keeps when a save closes the day: the last edit can have deleted some of it.
    static func kept(_ places: Places, _ closing: WordSet) -> Places {
        let words = gather([closing])
        return places.filtered { has(words, $0, $1) }
    }

    /// The words that were live here at closing and are in nobody's part now.
    static func loose(_ mine: Part, _ closing: Places, _ others: [Part]) -> Places {
        let taken = gather((others + [mine]).flatMap(\.everyWord))
        return closing.filtered { !has(taken, $0, $1) }
    }
    /// A closed day only grows. A word that is loose and still in the text would
    /// otherwise count nowhere.
    static func closedWords(_ mine: Part, _ closing: Places, now: Places, _ others: [Part]) -> Places {
        let loose = gather(loose(mine, closing, others).all)
        return mine.places.joined(now.filtered { has(loose, $0, $1) })
    }

    struct Day: Equatable { var survivors = WordSet(), page = 0, books = [String: Int]() }

    /// A closed day from all its parts. One word belongs to one place.
    static func totals(_ parts: [Part], now: Places) -> Day {
        let onPage = gather([now.page]), inBook = now.books.sorted { $0.key < $1.key }.map { ($0.key, gather([$0.value])) }
        let paged = gather(parts.map(\.places.page))
        let booked = Set(parts.flatMap(\.places.books.keys)).sorted().map { id in (id, gather(parts.compactMap { $0.places.books[id] })) }
        var day = Day(), left = 0
        day.survivors = union(parts.flatMap(\.everyWord))
        func add(_ id: String, _ n: Int) { if n > 0 { day.books[id, default: 0] += n } }
        for (id, offsets) in day.survivors { for at in offsets {
            if has(onPage, id, at) { day.page += 1 }
            else if let book = inBook.first(where: { has($0.1, id, at) })?.0 { add(book, 1) }
            else if has(paged, id, at) { day.page += 1 }
            else if let book = booked.first(where: { has($0.1, id, at) })?.0 { add(book, 1) }
            else { left += 1 }
        } }
        // Two devices can both have counted the same untraceable words.
        func most(_ n: (Part) -> Int?) -> Int { parts.reduce(0) { max($0, n($1) ?? 0) } }
        func fill(_ wanted: Int) -> Int {
            let n = min(wanted, left)
            left -= n
            return n
        }
        day.page += fill(most { $0.other?.page }) + most { $0.legacy?.page }
        for id in Set(parts.flatMap { $0.other.map { Array($0.books.keys) } ?? [] }).sorted() { add(id, fill(most { $0.other?.books[id] })) }
        for id in Set(parts.flatMap { $0.legacy.map { Array($0.books.keys) } ?? [] }).sorted() { add(id, most { $0.legacy?.books[id] }) }
        return day
    }

    /// A day closed before this device could sync, for the shared part named "before".
    static func before(_ entry: Journal.Record, now: Places) -> Part {
        var part = Part(date: entry["date"] as? String ?? "", writer: "before", closed: true, times: Times(entry: entry))
        let page = entry["pageWords"] as? Int ?? 0
        let books = (entry["manuscripts"] as? [String: Int] ?? [:]).filter { $0.key != "legacy" }
        guard let survivors = entry["survivors"] as? WordSet else {
            // A page without word addresses has only numbers. The rest travels in the body.
            if entry["origins"] is [Any], page > 0 || !books.isEmpty { part.legacy = Part.Shares(page: page, books: books) }
            return part
        }
        let closing = gather([survivors])
        part.places = now.filtered { has(closing, $0, $1) }
        let found = gather(part.places.all), words = filter(survivors) { !has(found, $0, $1) }
        if words.isEmpty { return part }
        var rest = [String: Int]()
        for (id, n) in books { rest[id] = max(0, n - count(part.places.books[id] ?? [:])) }
        part.other = Part.Other(words: words, page: max(0, page - count(part.places.page)), books: rest.filter { $0.value > 0 })
        return part
    }

    /// What this device still has to add to a day that others reported already.
    static func missing(_ mine: Part, writer: String, _ others: [Part]) -> Part? {
        let taken = gather(others.flatMap(\.everyWord))
        var part = Part(date: mine.date, writer: writer, closed: true, places: mine.places.filtered { !has(taken, $0, $1) })
        let words = filter(mine.other?.words ?? [:]) { !has(taken, $0, $1) }
        if !words.isEmpty { part.other = mine.other; part.other?.words = words }
        return part.isEmpty ? nil : part
    }

    // MARK: Minutes

    // After a merge the day shows everybody's minutes. They can't be read back
    // as this device's own, or each sync would add the others' again.
    struct Shown {
        var all: Times, own: Times
        var record: Journal.Record { ["all": all.record, "own": own.record] }
        init(all: Times, own: Times) { (self.all, self.own) = (all, own) }
        init?(_ record: Journal.Record?) {
            guard let all = record?["all"] as? Journal.Record, let own = record?["own"] as? Journal.Record else { return nil }
            (self.all, self.own) = (Times(all), Times(own))
        }
    }

    private static func continued(_ own: [[Int]], _ shown: [[Int]], _ now: [[Int]]) -> [[Int]] {
        let last = shown.last, level = last?[1] ?? 0, mine = own.last?[1] ?? 0
        // The newest point of a minute is replaced, not followed by another.
        let point = shown.isEmpty || shown.count > now.count ? nil : now[shown.count - 1]
        let from = last != nil && point != nil && point != last ? shown.count - 1 : shown.count
        return own + now.dropFirst(from).map { [$0[0], max(0, mine + $0[1] - level)] }
    }

    static func ownTimes(_ entry: Journal.Record, writer: String, _ shown: Shown?) -> Times {
        let now = Times(entry: entry)
        guard let all = shown?.all, let own = shown?.own else { return now }
        func more(_ a: Int, _ b: Int) -> Int { max(0, a - b) }
        var result = own
        result.activeMs += more(now.activeMs, all.activeMs)
        result.breaks += more(now.breaks, all.breaks)
        result.timeline = continued(own.timeline, all.timeline, now.timeline)
        result.peak = max(own.peak, now.peak > all.peak ? now.peak : 0)
        if let line = now.sessionTimeline {
            result.sessionTimeline = continued(own.sessionTimeline ?? own.timeline, all.sessionTimeline ?? all.timeline, line)
        }
        if let active = now.badgeActiveMs {
            result.badgeActiveMs = (own.badgeActiveMs ?? own.activeMs) + more(active, all.badgeActiveMs ?? all.activeMs)
        }
        if result.startedAt == nil {
            // The day had begun elsewhere, so only the minute is known. Two devices
            // can begin in the same minute, and the same start would mean one
            // copied session.
            if all.startedAt == nil { result.startedAt = now.startedAt }
            else if let first = result.timeline.first?[0], first != 0 {
                result.startedAt = first + (Int(SyncRecords.hash(writer).prefix(8), radix: 16) ?? 0) % 60_000
            }
        }
        if now.completedAt != nil, all.completedAt == nil {
            result.completedAt = now.completedAt
            if let breaks = now.breaksAtGoal { result.breaksAtGoal = breaks }
            if let time = now.timeTo750Ms { result.timeTo750Ms = time }
        }
        return result
    }

    // Running totals become steps, in the order of time, and are added up again.
    private static func addTimelines(_ lines: [[[Int]]]) -> [[Int]] {
        let used = lines.filter { !$0.isEmpty }
        if used.count < 2 { return used.first ?? [] }
        var steps = [(time: Int, words: Int, line: Int, at: Int)]()
        for (i, line) in used.enumerated() {
            for (j, point) in line.enumerated() { steps.append((point[0], point[1] - (j > 0 ? line[j - 1][1] : 0), i, j)) }
        }
        steps.sort { ($0.time, $0.line, $0.at) < ($1.time, $1.line, $1.at) }
        var result = [[Int]](), total = 0
        for step in steps {
            // After a clock was set back, a line can lose words before it gets
            // them. No point may be below zero, or the day can't be read again.
            total += step.words
            let point = [step.time, max(0, total)]
            if result.last?[0] == step.time { result[result.count - 1] = point } else { result.append(point) }
        }
        // Both stores take 5,000 points at most. Keep the first and last of each stretch.
        var every = 2
        while result.count > 5000 {
            let kept = result.enumerated().filter { $0.offset % every == 0 || $0.offset == result.count - 1 }.map(\.element)
            if kept.count <= 5000 { return kept }
            every *= 2
        }
        return result
    }

    private static func longer(_ a: Times, _ b: Times) -> Times {
        var result = Times()
        result.activeMs = max(a.activeMs, b.activeMs)
        result.breaks = max(a.breaks, b.breaks)
        result.peak = max(a.peak, b.peak)
        // The same one on every device, whichever it had first.
        func line(_ x: [[Int]]?, _ y: [[Int]]?) -> [[Int]]? {
            func size(_ line: [[Int]]?) -> [Int] { [line?.count ?? 0, line?.last?[1] ?? 0] + (line ?? []).flatMap { $0 } }
            return size(x).lexicographicallyPrecedes(size(y)) ? y : x
        }
        func most(_ x: Int?, _ y: Int?) -> Int? { x.map { max($0, y ?? $0) } ?? y }
        result.timeline = line(a.timeline, b.timeline) ?? []
        result.sessionTimeline = line(a.sessionTimeline, b.sessionTimeline)
        result.badgeTimeline = line(a.badgeTimeline, b.badgeTimeline)
        result.startedAt = a.startedAt.map { min($0, b.startedAt ?? $0) } ?? b.startedAt
        if a.badgeActiveMs != nil || b.badgeActiveMs != nil {
            result.badgeActiveMs = max(a.badgeActiveMs ?? a.activeMs, b.badgeActiveMs ?? b.activeMs)
        }
        result.badgePeak = most(a.badgePeak, b.badgePeak)
        let early = b.completedAt.map { $0 < a.completedAt ?? .max } == true ? b : a
        (result.completedAt, result.breaksAtGoal, result.timeTo750Ms) = (early.completedAt, early.breaksAtGoal, early.timeTo750Ms)
        return result
    }

    /// Everybody's minutes. Two parts of one session, copied by a restore, count once.
    static func allTimes(_ parts: [Part]) -> Times {
        var sessions = [Times](), at = [String: Int]()
        for part in parts {
            let key = part.times.startedAt.map(String.init) ?? "part " + part.writer
            if let i = at[key] { sessions[i] = longer(sessions[i], part.times) }
            else { at[key] = sessions.count; sessions.append(part.times) }
        }
        let each = sessions.enumerated().sorted { ($0.element.startedAt ?? 0, $0.offset) < ($1.element.startedAt ?? 0, $1.offset) }.map(\.element)
        var result = Times()
        result.activeMs = each.reduce(0) { $0 + $1.activeMs }
        result.breaks = each.reduce(0) { $0 + $1.breaks }
        result.timeline = addTimelines(each.map(\.timeline))
        result.peak = each.map(\.peak).max() ?? 0
        result.startedAt = each.compactMap(\.startedAt).min()
        if each.contains(where: { $0.sessionTimeline != nil }) { result.sessionTimeline = addTimelines(each.map { $0.sessionTimeline ?? $0.timeline }) }
        if each.contains(where: { $0.badgeActiveMs != nil }) { result.badgeActiveMs = each.reduce(0) { $0 + ($1.badgeActiveMs ?? $1.activeMs) } }
        result.badgePeak = each.compactMap(\.badgePeak).max()
        if each.contains(where: { $0.badgeTimeline != nil }) { result.badgeTimeline = addTimelines(each.map { $0.badgeTimeline ?? [] }) }
        var first: Times?
        for times in each { if let done = times.completedAt, done < first?.completedAt ?? .max { first = times } }
        (result.completedAt, result.breaksAtGoal, result.timeTo750Ms) = (first?.completedAt, first?.breaksAtGoal, first?.timeTo750Ms)
        return result
    }

    /// Two versions of one part, after a journal was put back from an older copy.
    static func merge(_ a: Part, _ b: Part) -> Part {
        func most(_ x: [String: Int]?, _ y: [String: Int]?) -> [String: Int] { (x ?? [:]).merging(y ?? [:], uniquingKeysWith: max) }
        var part = Part(date: a.date, writer: a.writer, closed: a.closed || b.closed, places: a.places.joined(b.places), times: longer(a.times, b.times))
        if a.other != nil || b.other != nil {
            part.other = Part.Other(words: union([a.other?.words ?? [:], b.other?.words ?? [:]]), page: max(a.other?.page ?? 0, b.other?.page ?? 0),
                                    books: most(a.other?.books, b.other?.books))
        }
        if a.legacy != nil || b.legacy != nil {
            part.legacy = Part.Shares(page: max(a.legacy?.page ?? 0, b.legacy?.page ?? 0), books: most(a.legacy?.books, b.legacy?.books))
        }
        part.removedOld = max(a.removedOld, b.removedOld)
        return part
    }

    /// Writes everybody's minutes into the day, and into a closed day its words as well.
    static func show(_ parts: [Part], in entry: Journal.Record, now: @autoclosure () throws -> Places) rethrows -> Journal.Record {
        let all = allTimes(parts)
        var next = entry
        next["activeMs"] = all.activeMs
        next["breaks"] = all.breaks
        next["timeline"] = all.timeline
        for key in ["startedAt", "completedAt", "timeTo750Ms"] { next[key] = NSNull() }
        for key in ["badgeActiveMs", "sessionTimeline", "breaksAtGoal", "badgePeak", "badgeTimeline"] { next[key] = nil }
        for (name, path) in Times.optional { if let value = all[keyPath: path] { next[name] = value } }
        for (name, path) in Times.lines { if let value = all[keyPath: path] { next[name] = value } }
        let legacy = (entry["manuscripts"] as? Journal.Record)?["legacy"] as? Int ?? 0, modern = entry["origins"] is [Any]
        if entry["survivors"] != nil {
            let day = totals(parts, now: try now())
            var books = day.books
            if legacy > 0 { books["legacy"] = legacy }
            next["survivors"] = day.survivors
            next["pageWords"] = day.page
            next["manuscripts"] = books
            if modern { next["projectWords"] = min(books.values.reduce(0, +), Journal.maxWords) }
        }
        let books = (next["manuscripts"] as? [String: Int] ?? [:]).values.reduce(0, +)
        let count = (next["floor"] as? Int ?? 0) + (next["pageWords"] as? Int ?? 0) + books - legacy
        next["peakWords"] = min(max(all.peak, modern ? count : 0), Journal.maxWords)
        return next
    }
}
