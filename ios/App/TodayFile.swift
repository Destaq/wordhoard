import Foundation

// What the widgets show. The app writes it to a small file in the App Group when
// the page tells it about the day. Never any writing. The one title in it is of
// the latest manuscript, and it is left out while the lock is on.
struct TodayFile: Codable, Equatable, Sendable {
    /// What a day came to. Its raw value is its place in `days`.
    enum Mark: Character { case blank = "0", some = "1", met = "2" }

    /// The day the numbers are from, such as 2026-12-30.
    var day: String
    var words: Int
    var goal: Int
    var met: Bool
    /// Goals met in a row through the day before.
    var streak: Int
    /// The days before, up to the last one. One character each.
    var days: String
    /// The goal of the days to come. It can differ from the goal of a day that has been left.
    var nextGoal: Int
    /// The paper chosen in Settings: day, cream, night or auto.
    var paper = "auto"
    /// The words of the days before, up to the last one.
    var year: [Int]?
    var book: Book?
    var badges: Badges?

    static let length = 34 // With today, the five weeks of the large widget.
    static let yearLength = 370 // With today, 53 weeks.

    struct Book: Codable, Equatable, Sendable {
        /// Empty while Wordhoard is locked.
        var title: String
        var words: Int
        var goal: Int?
        /// Its icon from the Library, as the shape of a picture.
        var icon: Data?
    }
    struct Badges: Codable, Equatable, Sendable {
        struct Badge: Codable, Equatable, Sendable {
            /// Its place in the drawings, collection.webp and the ones after it.
            var id: Int
            var name: String
        }
        /// The last ones earned, newest first.
        var earned: [Badge]
        var count: Int
        var total: Int
        /// The one that is closest, such as "391 of 1,000 words".
        var next: Badge?
        var progress: Double
        var left: String
    }

    // Every build says in its Info.plist which group it belongs to.
    static func url(in bundle: Bundle = .main) -> URL? {
        guard let group = bundle.object(forInfoDictionaryKey: "WordhoardGroup") as? String else { return nil }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?.appending(component: "today.json")
    }
    static func read(_ url: URL) throws -> TodayFile { try JSONDecoder().decode(Self.self, from: Data(contentsOf: url)) }
    // The Lock Screen draws while the device is locked, so the file can't be out of reach then.
    func write(to url: URL) throws {
        try JSONEncoder().encode(self).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}

/// What a widget says on one day.
struct Today: Equatable, Sendable {
    /// nil when Wordhoard hasn't been opened for so long that a number could be wrong.
    var words: Int?
    var goal: Int
    var met: Bool
    var streak: Int
    /// The last five weeks, today last. nil is a day the file knows nothing about.
    var marks: [TodayFile.Mark?]
    /// The words of each of the last 53 weeks’ days, today last. nil as above.
    var counts: [Int?]
    var date: Date
    var paper: String
    var book: TodayFile.Book?
    var badges: TodayFile.Badges?

    var progress: Double { met ? 1 : min(1, Double(words ?? 0) / Double(max(1, goal))) }

    // The file knows its own day. The next one starts with no words, and a
    // streak stands until that day is over. Nobody knows about the days after
    // that, because the writer may have written on another device.
    init(_ file: TodayFile?, on date: Date, calendar: Calendar = .local) {
        let today = calendar.noon(date)
        (self.date, paper, goal, met, streak) = (today, file?.paper ?? "auto", file?.goal ?? 0, false, 0)
        marks = Array(repeating: nil, count: TodayFile.length + 1)
        counts = Array(repeating: nil, count: TodayFile.yearLength + 1)
        // These stay true until the writer opens Wordhoard again.
        (book, badges) = (file?.book, file?.badges)
        guard let file, let written = calendar.day(file.day),
              var past = calendar.dateComponents([.day], from: written, to: today).day else { return }
        // After a flight west the page can be dated tomorrow. It is still today's.
        if past == -1 { (past, self.date) = (0, written) }
        guard past >= 0 else { return }
        let last: TodayFile.Mark = file.met ? .met : file.words > 0 ? .some : .blank
        let known = file.days.map(TodayFile.Mark.init) + [last]
        for (i, mark) in known.reversed().enumerated() where i + past < marks.count { marks[marks.count - 1 - i - past] = mark }
        for (i, words) in ((file.year ?? []) + [file.words]).reversed().enumerated() where i + past < counts.count { counts[counts.count - 1 - i - past] = words }
        if past == 1 { counts[counts.count - 1] = 0 }
        if past == 0 {
            (words, met, streak) = (file.words, file.met, file.streak + (file.met ? 1 : 0))
        } else {
            goal = file.nextGoal
            if past == 1 { (words, streak) = (0, file.met ? file.streak + 1 : 0) }
        }
    }

    /// The moments when something changes by itself: every midnight, until nothing is known.
    static func moments(from now: Date, calendar: Calendar = .local) -> [Date] {
        let today = calendar.noon(now)
        return [now] + (1...TodayFile.length + 1).compactMap { calendar.date(byAdding: .day, value: $0, to: today).map(calendar.startOfDay) }
    }
}

extension Calendar {
    /// As the page counts days, whatever calendar the device shows.
    static var local: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = english
        return calendar
    }
    /// The app speaks English everywhere, with a comma in 12,345.
    static let english = Locale(identifier: "en_US")
    /// Days are counted from noon to noon. In some countries the clocks change at
    /// midnight, and then a day has no midnight.
    func noon(_ date: Date) -> Date { self.date(bySettingHour: 12, minute: 0, second: 0, of: date) ?? date }
    func day(_ text: String) -> Date? {
        let parts = text.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12))
    }
}
