import Foundation

// Tests supply their own time and zone. Ask for both every time, because the
// zone can change while Wordhoard is open.
struct Clock: Sendable {
    var now: @Sendable () -> Date
    var zone: @Sendable () -> TimeZone

    static let system = Clock(now: { .now }, zone: { .current })

    func localDate() -> String {
        now().formatted(Date.ISO8601FormatStyle(timeZone: zone()).year().month().day())
    }
}

// After flying west past midnight, the page he is writing is dated tomorrow.
// It stays the current page until the local date reaches it. Only tomorrow's
// page counts, so a stray page from a wrong clock can't hold the date.
enum WritingDay {
    static func next(after local: String) -> String {
        let style = Date.ISO8601FormatStyle().year().month().day()
        guard local < "9999-12-31", let date = try? style.parse(local) else { return local }
        return date.addingTimeInterval(86_400).formatted(style)
    }

    static func resolve(local: String, nextIsUsed: Bool) -> String {
        nextIsUsed ? next(after: local) : local
    }
}
