import AppKit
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
    static let streakTitle = "Your streak ends at midnight"
    private static let empty = "Nothing yet today. One sentence counts."
    private var body: String { started ? "\(words) of \(goal) words so far." : Self.empty }

    static func dailyTitle(_ day: Int) -> String {
        let titles = ["Your page is waiting", "A moment to write", "Time for a few words"]
        return titles[day % titles.count]
    }

    func refreshing(_ request: UNNotificationRequest) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = request.content.title
        content.body = body
        return UNNotificationRequest(identifier: request.identifier, content: content, trigger: request.trigger)
    }

    func requests(minutes: Int, nudge: Bool, now: Date = Date(),
                  calendar: Calendar = Calendar(identifier: .gregorian)) -> [UNNotificationRequest] {
        let iso = Date.ISO8601FormatStyle(timeZone: calendar.timeZone).year().month().day()
        let today = calendar.startOfDay(for: now)
        let current = today.formatted(iso) == day
        let yesterday = calendar.date(byAdding: .day, value: -1, to: today)?.formatted(iso) == day
        let evening = Self.evening

        // Only one streak reminder is predictable. Completing a third day
        // earns tomorrow's reminder, even if Wordhoard quits before midnight.
        // The native day change can arrive before WebKit updates its counts.
        var streakDay: Int?
        if nudge && current && !started && streak >= 3 { streakDay = 0 }
        if nudge && completed && streak >= 2 {
            if current { streakDay = 1 }
            if yesterday { streakDay = 0 }
        }

        func request(_ offset: Int, at time: Int, forStreak: Bool) -> UNNotificationRequest? {
            guard let date = calendar.date(byAdding: .day, value: offset, to: today),
                  let fire = calendar.date(bySettingHour: time / 60, minute: time % 60, second: 0, of: date),
                  fire > now else { return nil }
            // A combined reminder replaces the daily request in place.
            let kind = forStreak && minutes != evening ? "streak" : "daily"
            let id = "reminder.\(kind).\(date.formatted(iso))"
            let content = UNMutableNotificationContent()
            content.title = forStreak ? Self.streakTitle : Self.dailyTitle(calendar.component(.day, from: date))
            content.body = current && offset == 0 ? body : Self.empty
            let parts = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: fire)
            let trigger = UNCalendarNotificationTrigger(dateMatching: parts, repeats: false)
            return UNNotificationRequest(identifier: id, content: content, trigger: trigger)
        }

        var requests: [UNNotificationRequest] = []
        for offset in (current && completed ? 1 : 0)...30 {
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
    private var pending: [UNNotificationRequest] = []
    private var updates: [UUID: Task<Void, Error>] = [:]

    init(center: any ReminderCenter = UNUserNotificationCenter.current(), defaults: UserDefaults = .standard,
         openToday: @escaping @MainActor () -> Void) {
        self.center = center
        self.defaults = defaults
        self.openToday = openToday
        super.init()
        defaults.register(defaults: ["reminderMinutes": 19 * 60])
    }

    func launch() {
        center.delegate = self
        for name in [NSApplication.didBecomeActiveNotification, .NSCalendarDayChanged, .NSSystemTimeZoneDidChange] {
            NotificationCenter.default.addObserver(self, selector: #selector(refresh(_:)), name: name, object: nil)
        }
        if enabled { enqueue() }
        else { cancelPending() }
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
            defer { updates[id] = nil }
            if let changes { try await schedule(changes) }
            else { try await refreshSchedule() }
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
        pending = requests.filter { $0.identifier.hasPrefix("reminder.") }
        try await schedule(reconcile())
    }

    // Both progress and preference changes can race a previous add.
    private func schedule(_ requests: [UNNotificationRequest]) async throws {
        for request in requests where pending.contains(request) {
            let id = request.identifier
            var next = request
            while true {
                try await center.add(next)
                if !enabled { return cancelPending() }
                guard let desired = pending.first(where: { $0.identifier == id }) else {
                    center.removePendingNotificationRequests(withIdentifiers: [id])
                    break
                }
                if next == desired { break }
                next = desired
            }
        }
    }

    private func values(denied: Bool) -> [String: Any] {
        ["reminder": enabled, "minutes": minutes, "nudge": nudge, "denied": denied]
    }

    func settings() async -> [String: Any] {
        let denied = enabled ? !(await center.permitted()) : false
        return values(denied: denied)
    }

    // Reminders are Wordhoard's only scheduled notifications. Clear even
    // requests from a previous launch, without waiting on notificationd.
    private func cancelPending() {
        center.removeAllPendingNotificationRequests()
        pending.removeAll()
        allowed = false
    }

    // Today's requests can predate the launch query that fills our cache.
    private func cancel(_ ids: [String]) {
        center.removePendingNotificationRequests(withIdentifiers: ids)
        center.removeDeliveredNotifications(withIdentifiers: ids)
        pending.removeAll { ids.contains($0.identifier) }
    }

    private func save(_ enabled: Bool, _ minutes: Int, _ nudge: Bool) {
        if !enabled { cancelPending() }
        else if self.nudge && !nudge {
            // Today's or tomorrow's nudge may predate the launch query.
            let calendar = Calendar(identifier: .gregorian)
            let iso = Date.ISO8601FormatStyle(timeZone: calendar.timeZone).year().month().day()
            let now = Date()
            var ids = Set(pending.map(\.identifier).filter { $0.hasPrefix("reminder.streak.") })
            for offset in 0...1 {
                if let date = calendar.date(byAdding: .day, value: offset, to: now) {
                    ids.insert("reminder.streak.\(date.formatted(iso))")
                }
            }
            center.removePendingNotificationRequests(withIdentifiers: Array(ids))
            pending.removeAll { ids.contains($0.identifier) }
        }
        defaults.set(minutes, forKey: "reminderMinutes")
        defaults.set(nudge, forKey: "streakReminder")
        defaults.set(enabled, forKey: "dailyReminder")
    }

    func configure(enabled: Bool, minutes: Int, nudge: Bool) async throws -> [String: Any] {
        configuration += 1
        let change = configuration
        if enabled && !self.enabled {
            _ = try await center.requestAuthorization(options: [.alert])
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
        guard previous != next else { return }
        progress = next
        guard enabled else { return }
        // While writing, only the text of today's request can change.
        if let previous, previous.day == day, previous.streak == streak,
           previous.completed == next.completed, previous.started == next.started {
            if let i = pending.firstIndex(where: { $0.identifier == "reminder.daily.\(day)" }),
               let trigger = pending[i].trigger as? UNCalendarNotificationTrigger, trigger.nextTriggerDate() != nil {
                let request = next.refreshing(pending[i])
                pending[i] = request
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
        let changes = reconcile()
        if !changes.isEmpty { enqueue(changes) }
    }

    private func reconcile() -> [UNNotificationRequest] {
        let desired: [UNNotificationRequest]
        if let progress {
            desired = enabled && allowed ? progress.requests(minutes: minutes, nudge: nudge) : []
        } else {
            // Before the first count, keep the existing schedule. Turning
            // nudges off still restores today's or tomorrow's ordinary title.
            guard !nudge else { return [] }
            desired = pending.map { request in
                guard request.identifier.hasPrefix("reminder.daily."), request.content.title == ReminderProgress.streakTitle,
                      let trigger = request.trigger as? UNCalendarNotificationTrigger, let day = trigger.dateComponents.day
                else { return request }
                let content = UNMutableNotificationContent()
                content.title = ReminderProgress.dailyTitle(day)
                content.body = request.content.body
                return UNNotificationRequest(identifier: request.identifier, content: content, trigger: trigger)
            }
        }
        let ids = Set(desired.map(\.identifier))
        let obsolete = pending.map(\.identifier).filter { !ids.contains($0) }
        if !obsolete.isEmpty { center.removePendingNotificationRequests(withIdentifiers: obsolete) }
        // Adding the same identifier replaces the day's progress in place.
        let changes = desired.filter { !pending.contains($0) }
        pending = desired
        return changes
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        let id = notification.request.identifier
        let streak = id.hasPrefix("reminder.streak.") || notification.request.content.title == ReminderProgress.streakTitle
        return await MainActor.run {
            guard enabled, id.hasPrefix("reminder.") else { return [] }
            if streak && !nudge { return [] }
            if let progress, id.hasSuffix(progress.day) {
                if progress.completed || (streak && (progress.started || progress.streak < 3)) { return [] }
            }
            return [.banner, .list]
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              response.notification.request.identifier.hasPrefix("reminder.") else { return }
        await openToday()
    }
}
