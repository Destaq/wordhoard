import WidgetKit

// Keeps the file of the widgets up to date. iOS draws them again when the
// writer leaves, since nobody sees them before that.
@MainActor
final class WidgetNews {
    private let url: URL?, hidden: () -> Bool, redraw: () -> Void
    private var file: TodayFile?
    // With the title, which the file leaves out while the lock is on.
    private var book: TodayFile.Book?
    private var paper: String
    // The app may have ended before the widgets heard of the last words.
    private var changed = true, away = false
    private var zone = TimeZone.current.identifier // They were drawn for the days of this one.

    init(url: URL?, redraw: @escaping () -> Void = { WidgetCenter.shared.reloadAllTimelines() }, hidden: @escaping () -> Bool = { false }) {
        (self.url, self.hidden, self.redraw) = (url, hidden, redraw)
        file = url.flatMap { try? TodayFile.read($0) }
        paper = file?.paper ?? "auto"
        book = file?.book
    }

    /// False if the file couldn't be written. The page then sends the day again.
    func update(_ day: TodayFile) -> Bool {
        var next = day
        next.paper = paper
        // The page counts them after the day, so they can be missing at first.
        next.badges = day.badges ?? file?.badges
        book = day.book
        return save(next)
    }
    func paint(_ theme: String) {
        paper = theme
        guard var next = file else { return }
        next.paper = theme
        _ = save(next)
    }
    /// The lock was turned on or off.
    func locked() {
        if let file { _ = save(file) }
    }
    private func save(_ day: TodayFile) -> Bool {
        var next = day
        next.book = book
        if hidden(), let book { next.book = .init(title: "", words: book.words, goal: book.goal) }
        guard let url, next != file else { return true }
        do { try next.write(to: url) } catch { return false }
        file = next
        changed = true
        // Such as words from another device, just before iOS stops the app.
        if away { draw() }
        return true
    }

    func left() {
        // The lock can also end by itself, and a file may not have been written.
        locked()
        away = true
        if changed || zone != TimeZone.current.identifier { draw() }
    }
    func returned() { away = false }
    private func draw() {
        (changed, zone) = (false, TimeZone.current.identifier)
        if file != nil { redraw() }
    }
}

extension TodayFile {
    /// What the page sends as "widget". nil if anything in it is odd.
    init?(_ message: [String: Any]) {
        func number(_ name: String, _ range: ClosedRange<Int>) -> Int? {
            guard let n = message[name] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), let i = n as? Int, range.contains(i) else { return nil }
            return i
        }
        guard let day = try? Journal.day(message["day"]), let words = number("words", 0...20_000_000), let goal = number("goal", 1...100_000),
              let next = number("next", 1...100_000), let streak = number("streak", 0...1_000_000), let met = message["met"] as? Bool,
              let days = message["days"] as? String, days.count == Self.length, days.allSatisfy({ Mark(rawValue: $0) != nil }) else { return nil }
        self.init(day: day, words: words, goal: goal, met: met, streak: streak, days: days, nextGoal: next)
        if let value = message["year"] {
            guard let year = value as? [Int], year.count == Self.yearLength, year.allSatisfy((0...20_000_000).contains) else { return nil }
            self.year = year
        }
        if let value = message["book"] {
            guard let book = value as? [String: Any], let title = book["title"] as? String, title.count <= 200, let words = book["words"] as? Int, words >= 0 else { return nil }
            let icon = (book["icon"] as? String).flatMap { $0.utf8.count < 60_000 ? Data(base64Encoded: $0) : nil }
            self.book = Book(title: title, words: words, goal: (book["goal"] as? Int).flatMap { $0 > 0 ? $0 : nil }, icon: icon)
        }
        if let value = message["badges"] {
            func badge(_ value: Any?) -> Badges.Badge? {
                guard let badge = value as? [String: Any], let id = badge["id"] as? Int, (0..<1_000).contains(id), let name = badge["name"] as? String, name.count <= 100 else { return nil }
                return Badges.Badge(id: id, name: name)
            }
            guard let badges = value as? [String: Any], let earned = badges["earned"] as? [Any], earned.count <= 9, let count = badges["count"] as? Int, let total = badges["total"] as? Int,
                  count >= 0, total >= count else { return nil }
            self.badges = Badges(earned: earned.compactMap(badge), count: count, total: total, next: badge(badges["next"]),
                                 progress: min(1, max(0, badges["progress"] as? Double ?? 0)), left: String((badges["left"] as? String ?? "").prefix(100)))
        }
    }
}
