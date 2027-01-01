#if os(macOS)
import AppKit
#else
import UIKit
#endif
import UserNotifications

struct ReminderProgress: Equatable {
    let words: Int
    let goal: Int
    let streak: Int  // Consecutive completed days through yesterday.
    let day: String
    let met: Bool    // Still true after cutting words from a completed page.
    let wrote: Bool

    var completed: Bool { met || words >= goal }
    var started: Bool { wrote || words > 0 || completed }

    static let evening = 21 * 60 + 30
    static let streakTitle = "Keep your streak going"

    private static func content(_ title: String, _ body: String) -> UNNotificationContent {
        let content = UNMutableNotificationContent()
        (content.title, content.body) = (title, body)
        return content
    }
    private static var streakContent: UNNotificationContent { content(streakTitle, "There’s still time to reach today’s goal.") }
    /// For a day without any words yet. The next day says something else, in the next month too.
    static func empty(_ date: DateComponents) -> UNNotificationContent {
        let all = [("Today’s page", "It’s ready when you are."), ("Time to write", "Start with one line and see where it goes."),
                   ("A few words today?", "Your journal and your manuscripts both count.")]
        let (title, body) = all[((date.day ?? 0) + (date.month ?? 0)) % all.count]
        return content(title, body)
    }
    private var soFar: UNNotificationContent {
        func plural(_ n: Int) -> String { n.formatted(.number.locale(Locale(identifier: "en_US"))) + (n == 1 ? " word" : " words") }
        return words == 0 ? Self.content("You’ve started today’s page", "Today’s goal is \(plural(goal)).") :
            Self.content("\(plural(words)) so far", "\(plural(goal - words)) to go today.")
    }

    // While he writes. The other reminders stay as they are.
    func refreshing(_ request: UNNotificationRequest) -> UNNotificationRequest {
        guard started, !completed else { return request }
        return UNNotificationRequest(identifier: request.identifier, content: soFar, trigger: request.trigger)
    }

    func requests(minutes: Int, nudge: Bool, now: Date = Date(),
                  calendar: Calendar = Calendar(identifier: .gregorian)) -> [UNNotificationRequest] {
        let iso = Date.ISO8601FormatStyle(timeZone: calendar.timeZone).year().month().day()
        let today = calendar.startOfDay(for: now)
        // After flying west the page can be dated tomorrow. Today's page is then
        // finished, so its reminders are skipped and tomorrow is current.
        let ahead = WritingDay.next(after: today.formatted(iso)) == day ? 1 : 0
        let current = ahead == 1 || today.formatted(iso) == day
        let yesterday = calendar.date(byAdding: .day, value: -1, to: today)?.formatted(iso) == day
        let evening = Self.evening

        // Only one streak reminder is predictable. Completing a third day
        // earns tomorrow's reminder, even if Wordhoard quits before midnight.
        // The native day change can arrive before WebKit updates its counts.
        var streakDay: Int?
        if nudge && current && !started && streak >= 3 { streakDay = ahead }
        if nudge && completed && streak >= 2 {
            if current { streakDay = ahead + 1 }
            if yesterday { streakDay = 0 }
        }

        func request(_ offset: Int, at time: Int, forStreak: Bool) -> UNNotificationRequest? {
            guard let date = calendar.date(byAdding: .day, value: offset, to: today),
                  let fire = calendar.date(bySettingHour: time / 60, minute: time % 60, second: 0, of: date),
                  fire > now else { return nil }
            // A combined reminder replaces the daily request in place.
            let kind = forStreak && minutes != evening ? "streak" : "daily"
            let id = "reminder.\(kind).\(date.formatted(iso))"
            let content = forStreak ? Self.streakContent : current && offset == ahead && started ? soFar : Self.empty(calendar.dateComponents([.month, .day], from: date))
            let parts = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: fire)
            let trigger = UNCalendarNotificationTrigger(dateMatching: parts, repeats: false)
            return UNNotificationRequest(identifier: id, content: content, trigger: trigger)
        }

        var requests: [UNNotificationRequest] = []
        for offset in (ahead + (current && completed ? 1 : 0))...(ahead + 30) {
            // Combine the two when the writer chose 9:30 pm.
            if let daily = request(offset, at: minutes, forStreak: offset == streakDay && minutes == evening) {
                requests.append(daily)
                if requests.count == 30 { break }
            }
        }
        if let streakDay, minutes != evening, let extra = request(streakDay, at: evening, forStreak: true) {
            requests.append(extra)
        }
        return requests
    }
}

@MainActor
protocol ReminderCenter: AnyObject {
    var delegate: (any UNUserNotificationCenterDelegate)? { get set }
    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool
    func permitted() async -> Bool
    func pendingNotificationRequests() async -> [UNNotificationRequest]
    func add(_ request: UNNotificationRequest) async throws
    func removeAllPendingNotificationRequests()
    func removePendingNotificationRequests(withIdentifiers identifiers: [String])
    func removeDeliveredNotifications(withIdentifiers identifiers: [String])
}

extension UNUserNotificationCenter: ReminderCenter {
    func permitted() async -> Bool {
        let status = await notificationSettings().authorizationStatus
        return status == .authorized || status == .provisional
    }
}

@MainActor
final class Reminders: NSObject, UNUserNotificationCenterDelegate {
    private let openToday: @MainActor () -> Void
    private let center: any ReminderCenter
    private let defaults: UserDefaults
    private var enabled: Bool { defaults.bool(forKey: "dailyReminder") }
    private var minutes: Int { defaults.integer(forKey: "reminderMinutes") }
    private var nudge: Bool { defaults.bool(forKey: "streakReminder") }
    private var allowed = false
    private var configuration = 0
    private var progress: ReminderProgress?
    private var desired: [UNNotificationRequest] = []
    private var confirmed: [String: UNNotificationRequest] = [:]
    private var updates: [UUID: Task<Void, Error>] = [:]
    private let scheduleChanged: @MainActor () -> Void
    private var reminderError = false {
        didSet { if reminderError != oldValue { scheduleChanged() } }
    }

    init(center: any ReminderCenter = UNUserNotificationCenter.current(), defaults: UserDefaults = .standard,
         scheduleChanged: @escaping @MainActor () -> Void = {},
         openToday: @escaping @MainActor () -> Void) {
        self.center = center
        self.defaults = defaults
        self.scheduleChanged = scheduleChanged
        self.openToday = openToday
        super.init()
        defaults.register(defaults: ["reminderMinutes": 19 * 60])
    }

    func launch() {
        center.delegate = self
        #if os(macOS)
        let active = NSApplication.didBecomeActiveNotification
        #else
        let active = UIApplication.didBecomeActiveNotification
        #endif
        // Someone who is here doesn't need them any more.
        NotificationCenter.default.addObserver(self, selector: #selector(tidy), name: active, object: nil)
        for name in [active, .NSCalendarDayChanged, .NSSystemTimeZoneDidChange] {
            NotificationCenter.default.addObserver(self, selector: #selector(refresh(_:)), name: name, object: nil)
        }
        if enabled { enqueue() }
        else { cancelPending() }
    }

    // Reminders of this month that iOS or macOS still lists.
    @objc nonisolated private func tidy() {
        Task { @MainActor in
            let calendar = Calendar(identifier: .gregorian), iso = Date.ISO8601FormatStyle(timeZone: calendar.timeZone).year().month().day()
            center.removeDeliveredNotifications(withIdentifiers: (-31...0).compactMap { calendar.date(byAdding: .day, value: $0, to: .now)?.formatted(iso) }
                .flatMap { ["reminder.daily.\($0)", "reminder.streak.\($0)"] })
        }
    }

    @objc nonisolated private func refresh(_ notification: Notification?) {
        Task { @MainActor in enqueue() }
    }

    // Register work before yielding. Even a launch query or an older add
    // still in flight may need to replace a combined reminder before quit.
    @discardableResult
    private func enqueue(_ changes: [UNNotificationRequest]? = nil) -> Task<Void, Error> {
        let id = UUID()
        let task = Task {
            defer {
                updates[id] = nil
                if updates.isEmpty {
                    reminderError = desired.contains { confirmed[$0.identifier] != $0 }
                }
            }
            do {
                if let changes { try await schedule(changes) }
                else { try await refreshSchedule() }
            } catch {
                // An add can time out after reaching the center. Check its
                // pending requests before trying once more.
                if !enabled { return cancelPending() }
                try await refreshSchedule()
            }
        }
        updates[id] = task
        return task
    }

    func finish() async {
        while let update = updates.values.first { _ = await update.result }
    }

    private func refreshSchedule() async throws {
        guard enabled else { return }
        let change = configuration
        let permitted = await center.permitted()
        let requests = await center.pendingNotificationRequests()
        guard change == configuration else { return }
        allowed = permitted
        confirmed.removeAll()
        for request in requests where request.identifier.hasPrefix("reminder.") {
            confirmed[request.identifier] = request
        }
        try await schedule(reconcile())
    }

    // Both progress and preference changes can race a previous add.
    private func schedule(_ requests: [UNNotificationRequest]) async throws {
        for request in requests where desired.contains(request) && confirmed[request.identifier] != request {
            let id = request.identifier
            var next = request
            while true {
                try await center.add(next)
                if !enabled { return cancelPending() }
                confirmed[id] = next
                guard let current = desired.first(where: { $0.identifier == id }) else {
                    removePending([id])
                    break
                }
                if next == current { break }
                next = current
            }
        }
    }

    private func values(denied: Bool) -> [String: Any] {
        ["reminder": enabled, "minutes": minutes, "nudge": nudge, "denied": denied,
         "reminderError": reminderError]
    }

    func settings() async -> [String: Any] {
        let denied = enabled ? !(await center.permitted()) : false
        return values(denied: denied)
    }

    // Reminders are Wordhoard's only scheduled notifications. Clear even
    // requests from a previous launch, without waiting on notificationd.
    private func cancelPending() {
        center.removeAllPendingNotificationRequests()
        desired.removeAll()
        confirmed.removeAll()
        reminderError = false
        allowed = false
    }

    private func removePending(_ ids: [String]) {
        guard !ids.isEmpty else { return }
        center.removePendingNotificationRequests(withIdentifiers: ids)
        desired.removeAll { ids.contains($0.identifier) }
        for id in ids { confirmed[id] = nil }
    }

    // Today's requests can predate the launch query that fills our cache.
    private func cancel(_ ids: [String]) {
        removePending(ids)
        center.removeDeliveredNotifications(withIdentifiers: ids)
    }

    private func save(_ enabled: Bool, _ minutes: Int, _ nudge: Bool) {
        if !enabled { cancelPending() }
        else if self.nudge && !nudge {
            // A nudge may predate the launch query. It can be two days away
            // when the current page is dated tomorrow.
            let calendar = Calendar(identifier: .gregorian)
            let iso = Date.ISO8601FormatStyle(timeZone: calendar.timeZone).year().month().day()
            let now = Date()
            var ids = Set(confirmed.keys.filter { $0.hasPrefix("reminder.streak.") })
            for offset in 0...2 {
                if let date = calendar.date(byAdding: .day, value: offset, to: now) {
                    ids.insert("reminder.streak.\(date.formatted(iso))")
                }
            }
            removePending(Array(ids))
        }
        defaults.set(minutes, forKey: "reminderMinutes")
        defaults.set(nudge, forKey: "streakReminder")
        defaults.set(enabled, forKey: "dailyReminder")
    }

    func configure(enabled: Bool, minutes: Int, nudge: Bool) async throws -> [String: Any] {
        configuration += 1
        let change = configuration
        if enabled && !self.enabled {
            do {
                _ = try await center.requestAuthorization(options: [.alert])
            } catch let error as UNError where error.code == .notificationsNotAllowed {
                // Declining the prompt throws, now and on every later request.
                // Keep the choice so Settings can explain how to allow it.
            }
            guard change == configuration else { return values(denied: self.enabled && !allowed) }
        }
        let previous = (enabled: self.enabled, minutes: self.minutes, nudge: self.nudge)
        save(enabled, minutes, nudge)
        do {
            try await enqueue().value
        } catch {
            guard change == configuration else { throw error }
            save(previous.enabled, previous.minutes, previous.nudge)
            try? await enqueue().value
            throw error
        }
        return values(denied: self.enabled && !allowed)
    }

    func update(words: Int, goal: Int, streak: Int, day: String, met: Bool, wrote: Bool) {
        let next = ReminderProgress(words: words, goal: goal, streak: streak, day: day, met: met, wrote: wrote)
        let previous = progress
        guard previous != next || reminderError else { return }
        progress = next
        guard enabled else { return }
        // While writing, only the text of today's request can change.
        if !reminderError, let previous, previous.day == day, previous.streak == streak,
           previous.completed == next.completed, previous.started == next.started {
            if let i = desired.firstIndex(where: { $0.identifier == "reminder.daily.\(day)" }),
               let trigger = desired[i].trigger as? UNCalendarNotificationTrigger, trigger.nextTriggerDate() != nil {
                let request = next.refreshing(desired[i])
                desired[i] = request
                enqueue([request])
            }
            return
        }
        if next.completed && (previous?.day != day || previous?.completed == false) {
            cancel(["reminder.daily.\(day)", "reminder.streak.\(day)"])
        } else if next.started && (previous?.day != day || previous?.started == false) {
            var ids = ["reminder.streak.\(day)"]
            if nudge && minutes == ReminderProgress.evening { ids.append("reminder.daily.\(day)") }
            cancel(ids)
        }
        if reminderError {
            enqueue()
            return
        }
        let changes = reconcile()
        if !changes.isEmpty { enqueue(changes) }
    }

    private func reconcile() -> [UNNotificationRequest] {
        if let progress {
            desired = enabled && allowed ? progress.requests(minutes: minutes, nudge: nudge) : []
        } else {
            // Before the first count, keep the existing schedule. Turning
            // nudges off still restores today's or tomorrow's ordinary words.
            desired = confirmed.values.map { request in
                guard !nudge, request.identifier.hasPrefix("reminder.daily."), request.content.title == ReminderProgress.streakTitle,
                      let trigger = request.trigger as? UNCalendarNotificationTrigger
                else { return request }
                return UNNotificationRequest(identifier: request.identifier, content: ReminderProgress.empty(trigger.dateComponents), trigger: trigger)
            }
        }
        let ids = Set(desired.map(\.identifier))
        removePending(confirmed.keys.filter { !ids.contains($0) })
        // Adding the same identifier replaces the day's progress in place.
        return desired.filter { confirmed[$0.identifier] != $0 }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        let id = notification.request.identifier
        let streak = id.hasPrefix("reminder.streak.") || notification.request.content.title == ReminderProgress.streakTitle
        return await MainActor.run {
            guard enabled, id.hasPrefix("reminder.") else { return [] }
            if streak && !nudge { return [] }
            if let progress, id.hasSuffix(progress.day) {
                // Wordhoard is in front. Someone who is writing needs no reminder.
                if progress.started || (streak && progress.streak < 3) { return [] }
            }
            return [.banner, .list]
        }
    }

    // iOS stops the app unless the handler is called on the main thread. An async
    // version of this method would call it anywhere.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let opens = response.actionIdentifier == UNNotificationDefaultActionIdentifier &&
            response.notification.request.identifier.hasPrefix("reminder.")
        nonisolated(unsafe) let done = completionHandler
        Task { @MainActor in
            if opens { openToday() }
            done()
        }
    }
}
