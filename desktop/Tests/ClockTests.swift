import Foundation
import os

// A clock the test can move, in any time zone.
private final class TestClock: Sendable {
    private let state: OSAllocatedUnfairLock<(now: Date, zone: TimeZone)>

    init(_ now: String, _ zone: String) {
        state = OSAllocatedUnfairLock(initialState: (Self.date(now), TimeZone(identifier: zone)!))
    }

    static func date(_ value: String) -> Date { try! Date(value, strategy: .iso8601) }

    func move(to now: String? = nil, _ zone: String? = nil) {
        state.withLock {
            if let now { $0.now = Self.date(now) }
            if let zone { $0.zone = TimeZone(identifier: zone)! }
        }
    }

    var clock: Clock { Clock(now: { self.state.withLock { $0.now } }, zone: { self.state.withLock { $0.zone } }) }
}

// precondition doesn't accept an expression that throws.
private func check(_ passed: @autoclosure () throws -> Bool, _ message: String = "", line: UInt = #line) throws {
    let passed = try passed()
    precondition(passed, message, line: line)
}

func testClock() {
    for (day, next) in [("2027-01-10", "2027-01-11"), ("2026-12-31", "2027-01-01"), ("2028-02-28", "2028-02-29"),
                        ("2027-02-28", "2027-03-01"), ("2100-02-28", "2100-03-01"), ("9999-12-31", "9999-12-31")] {
        precondition(WritingDay.next(after: day) == next, day)
        precondition(WritingDay.resolve(local: day, nextIsUsed: false) == day)
        precondition(WritingDay.resolve(local: day, nextIsUsed: true) == next)
    }

    // The same moment is the 10th in Delhi and the 9th in New York.
    let test = TestClock("2027-01-09T20:00:00Z", "Asia/Kolkata")
    precondition(test.clock.localDate() == "2027-01-10")
    test.move("America/New_York")
    precondition(test.clock.localDate() == "2027-01-09")

    // Days that are 23 or 25 hours long, and one with no midnight.
    for (now, zone, day) in [("2027-03-28T21:59:59Z", "Europe/Prague", "2027-03-28"),
                             ("2027-03-28T22:00:00Z", "Europe/Prague", "2027-03-29"),
                             ("2027-10-31T22:59:59Z", "Europe/Prague", "2027-10-31"),
                             ("2027-10-31T23:00:00Z", "Europe/Prague", "2027-11-01"),
                             ("2018-11-04T02:59:59Z", "America/Sao_Paulo", "2018-11-03"),
                             ("2018-11-04T03:00:00Z", "America/Sao_Paulo", "2018-11-04")] {
        test.move(to: now, zone)
        precondition(test.clock.localDate() == day, "\(now) in \(zone)")
    }
}

private let bookID = "64f81d73-dff9-4442-8ab3-60913d25cb5d"
private let chapterID = "a35466c2-8db4-48ef-bcdb-c825017b8648"

func testWritingDay(in folder: URL, root: URL) throws {
    // Each case gets its own journal. Clocks move only through TestClock.
    func start(_ now: String, _ zone: String) throws -> (Journal, TestClock) {
        let test = TestClock(now, zone)
        let home = folder.appending(component: "clock-" + UUID().uuidString)
        return (try Journal(home: home, publicRoot: root, clock: test.clock), test)
    }
    func entry(_ journal: Journal, _ day: String) throws -> Journal.Record? {
        (try journal.read()["entries"] as? [Journal.Record])?.first { $0["date"] as? String == day }
    }
    func closed(_ journal: Journal, _ day: String) throws -> Bool { try entry(journal, day)?["survivors"] != nil }

    // Write this many four-letter words by hand. Returns the words credited.
    @discardableResult
    func write(_ journal: Journal, _ day: String, _ words: Int) throws -> Int {
        let revision = try entry(journal, day)?["revision"] as? Int ?? 0
        let key = "4a7b315f-70de-4b87-912d-" + day.filter(\.isNumber) + "0000"
        let text = Array(repeating: "rain", count: words).joined(separator: " ")
        let tokens = (0..<words).map { $0 == 0 ? "0,4" : "1,4" }.joined(separator: ",")
        let page: Journal.Record = ["text": text, "revision": revision, "origins": [[0, text.count, "typed", day]],
                                    "ids": ["0": [key, 0]], "tokens": tokens, "pageWords": words, "peakWords": words,
                                    "live": [key: (0..<words).map { $0 * 5 }]]
        let (status, saved) = try journal.save(day, page)
        precondition(status == 200 && saved["text"] as? String == text)
        return saved["pageWords"] as? Int ?? 0
    }
    func book(_ title: String, _ revision: Int) -> Journal.Record {
        ["id": bookID, "title": title, "kind": "book", "archived": false, "revision": revision, "frozen": 0,
         "chapters": [["id": chapterID, "title": "", "text": "Old", "frozen": 0, "origins": [[0, 3, "pasted"]], "tokens": ""]]]
    }
    func rename(_ journal: Journal, _ title: String, _ revision: Int) throws {
        let status = try journal.saveProject(bookID, book(title, revision)).0
        precondition(status == 200)
    }
    let ninth = "2027-01-09", tenth = "2027-01-10", eleventh = "2027-01-11"

    // West: writes on the 10th in Delhi, lands where it is still the 9th.
    var (journal, test) = try start("2027-01-09T20:00:00Z", "Asia/Kolkata")
    try check(write(journal, ninth, 2) == 2)
    try check(write(journal, tenth, 2) == 2)
    try check(closed(journal, ninth))
    test.move(to: "2027-01-09T23:00:00Z", "America/New_York")
    try rename(journal, "One", 0)
    try check(!closed(journal, tenth), "Renaming a manuscript closed the day he is writing")
    try check(write(journal, tenth, 5) == 5)
    // The local date catches up, then passes it.
    test.move(to: "2027-01-10T15:00:00Z")
    try rename(journal, "Two", 1)
    try check(write(journal, tenth, 7) == 7)
    test.move(to: "2027-01-11T06:00:00Z")
    try rename(journal, "Three", 2)
    try check(closed(journal, tenth))
    try check(write(journal, eleventh, 1) == 1)
    try check(entry(journal, tenth)?["pageWords"] as? Int == 7)
    // The backup takes the real local date.
    let copies = try FileManager.default.contentsOfDirectory(atPath: journal.home.appending(component: "backups").path)
    precondition(Set(copies).isSuperset(of: [ninth + ".json.gz", tenth + ".json.gz", eleventh + ".json.gz"]), "\(copies)")

    // East: the date moves on as before.
    (journal, test) = try start("2027-01-09T20:00:00Z", "America/New_York")
    try write(journal, ninth, 3)
    test.move("Asia/Kolkata")
    try rename(journal, "One", 0)
    try check(closed(journal, ninth))
    try check(write(journal, tenth, 1) == 1)

    // Both ways, twice.
    (journal, test) = try start("2027-01-09T20:00:00Z", "Asia/Kolkata")
    var words = 1
    try write(journal, tenth, words)
    for (index, zone) in ["America/New_York", "Asia/Kolkata", "America/New_York", "Asia/Kolkata"].enumerated() {
        test.move(zone)
        try rename(journal, zone, index)
        words += 1
        try check(write(journal, tenth, words) == words, zone)
    }

    // Clocks going back repeat an hour, not a day.
    (journal, test) = try start("2027-10-31T00:30:00Z", "Europe/Prague")
    try write(journal, "2027-10-31", 1)
    test.move(to: "2027-10-31T22:30:00Z")
    try rename(journal, "One", 0)
    try check(write(journal, "2027-10-31", 2) == 2)
    test.move(to: "2027-10-31T23:30:00Z")
    try rename(journal, "Two", 1)
    try check(closed(journal, "2027-10-31"))

    // A clock a year ahead closes today, as before. Once it's fixed, writing
    // returns to the real day and the stray page neither closes nor counts.
    (journal, test) = try start("2027-01-10T12:00:00Z", "Europe/Prague")
    try write(journal, tenth, 2)
    test.move(to: "2028-01-10T12:00:00Z")
    try check(write(journal, "2028-01-10", 3) == 3)
    try check(closed(journal, tenth))
    test.move(to: "2027-01-11T12:00:00Z")
    try check(write(journal, eleventh, 4) == 4)
    try rename(journal, "One", 0)
    try check(write(journal, eleventh, 5) == 5)
    try check(!closed(journal, "2028-01-10"))
    try check(entry(journal, "2028-01-10")?["pageWords"] as? Int == 3)
    test.move(to: "2027-01-12T12:00:00Z")
    try rename(journal, "Two", 1)
    try check(closed(journal, eleventh), "A stray page switched the rule off")

    // A manuscript keeps the words written under a wrong clock.
    (journal, test) = try start("2027-01-20T12:00:00Z", "Europe/Prague")
    let credit: Journal.Record = ["date": "2027-01-20", "words": 3]
    var chapter: Journal.Record = ["id": chapterID, "title": "", "text": "rain rain rain", "frozen": 0, "written": 3,
                                   "origins": [[0, 14, "typed", "2027-01-20"]], "ids": ["0": [bookID, 0]], "tokens": "0,4,1,4,1,4"]
    chapter["credit"] = ["date": "2027-01-20", "words": 3, "live": [bookID: [0, 5, 10]]]
    var novel = book("One", 0)
    novel["written"] = 3
    novel["credit"] = credit
    novel["chapters"] = [chapter]
    var first = novel
    first["activity"] = ["date": "2027-01-20", "text": "", "origins": [], "tokens": "", "revision": 0,
                         "manuscripts": [bookID: 3], "projectWords": 3, "peakWords": 3]
    try check(journal.saveProject(bookID, first).1["written"] as? Int == 3)
    for (index, day) in ["2027-01-10", "2027-01-19", "2027-01-20", "2027-01-21", "2027-02-01"].enumerated() {
        test.move(to: day + "T12:00:00Z")
        novel["title"] = day
        novel["revision"] = index + 1
        try check(journal.saveProject(bookID, novel).1["written"] as? Int == 3, day)
    }

    // An unused page for tomorrow doesn't move the day. A title does.
    (journal, test) = try start("2027-01-10T12:00:00Z", "Europe/Prague")
    try write(journal, tenth, 2)
    try check(journal.save(eleventh, ["text": "", "revision": 0]).0 == 200)
    try rename(journal, "One", 0)
    try check(!closed(journal, tenth))
    try check(journal.save(eleventh, ["text": "", "title": "Landing", "revision": 1]).0 == 200)
    try rename(journal, "Two", 1)
    try check(closed(journal, tenth))

    // A damaged page for tomorrow blocks nothing and holds nothing.
    test.move(to: "2027-01-11T12:00:00Z")
    try check(write(journal, eleventh, 3) == 3)
    let db = try SQLite(journal.home.appending(component: "journal.sqlite3").path)
    for (index, body) in ["[]", #"{"date":"2027-01-12","text":3}"#, #"{"date":"2027-01-13","text":"Elsewhere"}"#].enumerated() {
        try db.run("INSERT INTO entries VALUES ('2027-01-12',?)", [body])
        try rename(journal, "Damaged", index + 2)
        try check(db.scalar("SELECT body FROM entries WHERE day='2027-01-12'") == body)
        try db.run("DELETE FROM entries WHERE day='2027-01-12'")
        try check(!closed(journal, eleventh))
    }
}
