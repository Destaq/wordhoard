import Foundation
import UserNotifications

// Keep the user's notification center and preferences out of these checks.
private final class ReminderDefaults: UserDefaults {
    var enabled = true
    var nudge = false
    var minutes = 1140
    override func bool(forKey key: String) -> Bool {
        key == "dailyReminder" ? enabled : key == "streakReminder" && nudge
    }
    override func set(_ value: Bool, forKey key: String) {
        if key == "dailyReminder" { enabled = value }
        if key == "streakReminder" { nudge = value }
    }
    override func integer(forKey key: String) -> Int { minutes }
    override func set(_ value: Int, forKey key: String) { minutes = value }
}

@MainActor
private final class TestCenter: ReminderCenter {
    let defaults = ReminderDefaults()
    weak var delegate: (any UNUserNotificationCenterDelegate)?
    var pending: [String: UNNotificationRequest] = [:]
    var removedDelivered = Set<String>()
    var queries = 0
    var allowed = true
    var cancellations: [Bool] = []
    var cancelledStreak: (beforeSave: Bool, queries: Int)?
    var duringAuthorization: (() async throws -> Void)?
    var duringAdd: (() async throws -> Void)?
    func removeAllPendingNotificationRequests() {
        cancellations.append(defaults.enabled)
        pending.removeAll()
    }
    func permitted() async -> Bool { queries += 1; return allowed }
    func pendingNotificationRequests() async -> [UNNotificationRequest] { queries += 1; return Array(pending.values) }
    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool {
        try await duringAuthorization?()
        return true
    }
    func add(_ request: UNNotificationRequest) async throws {
        try await duringAdd?()
        pending[request.identifier] = request
    }
    func removePendingNotificationRequests(withIdentifiers identifiers: [String]) {
        for id in identifiers {
            if pending.removeValue(forKey: id) != nil, id.hasPrefix("reminder.streak.") {
                cancelledStreak = (defaults.nudge, queries)
            }
        }
    }
    func removeDeliveredNotifications(withIdentifiers identifiers: [String]) {
        removedDelivered.formUnion(identifiers)
    }
}

@MainActor
func testDeclinedNotifications() async throws {
    let center = TestCenter()
    center.defaults.enabled = false
    center.allowed = false
    center.duringAuthorization = { throw UNError(.notificationsNotAllowed) }
    let reminders = Reminders(center: center, defaults: center.defaults) {}
    reminders.update(words: 0, goal: 750, streak: 0, day: "2026-03-28", met: false, wrote: false)
    let declined = try await reminders.configure(enabled: true, minutes: 1140, nudge: false)
    precondition(declined["reminder"] as? Bool == true && declined["denied"] as? Bool == true)
    precondition(declined["reminderError"] as? Bool == false)
    precondition(center.defaults.enabled && center.pending.isEmpty)

    // Allowing it in System Settings is enough. No need to turn it on again.
    center.allowed = true
    let allowed = try await reminders.configure(enabled: true, minutes: 1140, nudge: false)
    precondition(allowed["denied"] as? Bool == false && !center.pending.isEmpty)

    // Other failures still leave the reminder off.
    center.defaults.enabled = false
    center.duringAuthorization = { throw CancellationError() }
    do {
        _ = try await reminders.configure(enabled: true, minutes: 1140, nudge: false)
        preconditionFailure()
    } catch is CancellationError {}
    precondition(!center.defaults.enabled)
}

@MainActor
func testReminderCancellation() async throws {
    let center = TestCenter()
    let old = UNNotificationRequest(identifier: "old", content: UNMutableNotificationContent(), trigger: nil)
    center.pending[old.identifier] = old
    let reminders = Reminders(center: center, defaults: center.defaults) {}
    _ = try await reminders.configure(enabled: false, minutes: 1140, nudge: false)
    // Quit may interrupt any await. Cancel before writing the preference.
    precondition(center.cancellations == [true] && center.pending.isEmpty && center.queries == 0)
    precondition(!center.defaults.enabled)
    // A previous launch might have persisted 'off' but left requests behind.
    center.pending[old.identifier] = old
    let relaunched = Reminders(center: center, defaults: center.defaults) {}
    relaunched.launch()
    precondition(center.cancellations == [true, false] && center.pending.isEmpty && center.queries == 0)

    // Turning off while the permission prompt is open must also win.
    let disable = {
        _ = try await relaunched.configure(enabled: false, minutes: 1140, nudge: false)
    }
    center.duringAuthorization = disable
    _ = try await relaunched.configure(enabled: true, minutes: 1140, nudge: false)
    center.duringAuthorization = nil
    precondition(!center.defaults.enabled && center.queries == 0)

    // An add already sent to the service may complete after disabling.
    relaunched.update(words: 1, goal: 750, streak: 0, day: "2026-03-28", met: false, wrote: true)
    center.duringAdd = disable
    let settings = try await relaunched.configure(enabled: true, minutes: 1140, nudge: false)
    center.duringAdd = nil
    precondition(!center.defaults.enabled && center.pending.isEmpty)
    precondition(settings["denied"] as? Bool == false)

    // Keep today's evening reminders in the future, even when testing at night.
    let zone = NSTimeZone.default
    defer { NSTimeZone.default = zone }
    let hourUTC = Int(Date.now.timeIntervalSince1970 / 3600) % 24
    NSTimeZone.default = TimeZone(secondsFromGMT: (12 - hourUTC) * 3600)!
    let day = Date.now.formatted(Date.ISO8601FormatStyle(timeZone: NSTimeZone.default).year().month().day())
    await testReminderFailures(day)
    try await testLateAddition(day, words: 750)
    try await testLateAddition(day, words: 748)
    try await testDisableStreak(day, minutes: 1140)
    try await testDisableStreak(day, minutes: 21 * 60 + 30)
    try await testFirstWordAtLaunch(day, minutes: 1140)
    try await testFirstWordAtLaunch(day, minutes: 21 * 60 + 30)
}

@MainActor
private func testReminderFailures(_ day: String) async {
    let center = TestCenter()
    let reminders = Reminders(center: center, defaults: center.defaults) {}
    func write(_ words: Int) async {
        reminders.update(words: words, goal: 750, streak: 0, day: day, met: false, wrote: words > 0)
        await reminders.finish()
    }
    center.duringAdd = {
        center.duringAdd = nil
        throw URLError(.timedOut)
    }
    reminders.launch()
    await write(0)
    precondition(center.pending.count == 30, "A timed-out add needs an immediate retry")
    await write(1)
    precondition(center.pending.count == 30, "A failed first add lost the rest of the schedule")
    precondition(center.pending["reminder.daily.\(day)"]?.content.title == "1 word so far")

    // Lose part of the schedule at the center, then fail every replacement.
    guard let missing = center.pending.keys.first(where: { !$0.hasSuffix(day) }) else { preconditionFailure() }
    center.pending[missing] = nil
    center.duringAdd = { throw URLError(.timedOut) }
    var changes = 0
    let relaunched = Reminders(center: center, defaults: center.defaults, scheduleChanged: { changes += 1 }) {}
    relaunched.launch()
    relaunched.update(words: 1, goal: 750, streak: 0, day: day, met: false, wrote: true)
    await relaunched.finish()
    let failed = await relaunched.settings()
    precondition(failed["reminderError"] as? Bool == true && failed["denied"] as? Bool == false)
    precondition(changes == 1)

    // Normal typing must retry the missing date as well as today's progress.
    var additions = 0
    center.duringAdd = { additions += 1 }
    relaunched.update(words: 2, goal: 750, streak: 0, day: day, met: false, wrote: true)
    await relaunched.finish()
    let recovered = await relaunched.settings()
    precondition(recovered["reminderError"] as? Bool == false && changes == 2)
    precondition(additions == 2 && center.pending[missing] != nil && center.pending.count == 30)
    precondition(center.pending["reminder.daily.\(day)"]?.content.title == "2 words so far")
}

@MainActor
private func testFirstWordAtLaunch(_ day: String, minutes: Int) async throws {
    let center = TestCenter()
    let streak = "reminder.streak.\(day)", daily = "reminder.daily.\(day)"
    let reminders = Reminders(center: center, defaults: center.defaults) {}
    reminders.update(words: 0, goal: 750, streak: 3, day: day, met: false, wrote: false)
    _ = try await reminders.configure(enabled: true, minutes: minutes, nudge: true)
    let queries = center.queries, pending = center.pending
    let combined = minutes == 21 * 60 + 30
    precondition((pending[daily]?.content.title == "Keep your streak going") == combined)

    let relaunched = Reminders(center: center, defaults: center.defaults) {}
    relaunched.launch()
    relaunched.update(words: 0, goal: 750, streak: 3, day: day, met: false, wrote: false)
    precondition(center.pending == pending && center.removedDelivered.isEmpty)
    relaunched.update(words: 1, goal: 750, streak: 3, day: day, met: false, wrote: true)
    // Quit can happen before the launch query or any replacement finishes.
    precondition(center.queries == queries)
    precondition(center.pending[streak] == nil && center.removedDelivered == (combined ? [streak, daily] : [streak]))
    precondition(center.pending[daily]?.content.title != "Keep your streak going")
    if !combined { precondition(center.pending[daily] != nil, "First word cancelled the daily reminder") }
    let bridge = NativeBridge()
    bridge.reminders = relaunched
    center.duringAdd = { await Task.yield() }
    let saved = await withCheckedContinuation { reply in
        bridge.finishWriting { reply.resume(returning: $0) }
    }
    precondition(saved && center.pending.count == 30)
    precondition(center.pending[daily]?.content.title == "1 word so far")
    precondition(center.pending[daily]?.content.title != "Keep your streak going")
    relaunched.update(words: 750, goal: 750, streak: 3, day: day, met: true, wrote: true)
    precondition(center.pending[daily] == nil && center.pending[streak] == nil)
}

@MainActor
private func testLateAddition(_ day: String, words: Int) async throws {
    let center = TestCenter()
    let reminders = Reminders(center: center, defaults: center.defaults) {}
    reminders.update(words: 749, goal: 750, streak: 0, day: day, met: false, wrote: true)
    center.duringAdd = {
        center.duringAdd = nil
        reminders.update(words: words, goal: 750, streak: 0, day: day, met: words == 750, wrote: true)
        // Let a changed reminder finish replacing this one before this add returns.
        if words < 750 { _ = try await reminders.configure(enabled: true, minutes: 1140, nudge: false) }
    }
    _ = try await reminders.configure(enabled: true, minutes: 1140, nudge: false)
    let request = center.pending["reminder.daily.\(day)"]
    if words == 750 { precondition(request == nil, "A late add restored today's reminder") }
    else { precondition(request?.content.title == "748 words so far", "A late add restored stale progress") }
    precondition(!center.pending.isEmpty, "Future reminders must survive")
}

@MainActor
private func testDisableStreak(_ day: String, minutes: Int) async throws {
    let center = TestCenter()
    let reminders = Reminders(center: center, defaults: center.defaults) {}
    reminders.update(words: 0, goal: 750, streak: 3, day: day, met: false, wrote: false)
    // Also disable before a new instance has learned of the existing requests.
    let relaunched = Reminders(center: center, defaults: center.defaults) {}
    for app in [reminders, relaunched] {
        _ = try await reminders.configure(enabled: true, minutes: minutes, nudge: true)
        let queries = center.queries
        center.cancelledStreak = nil
        let combined = minutes == 21 * 60 + 30
        let id = combined ? "reminder.daily.\(day)" : "reminder.streak.\(day)"
        precondition(center.pending[id]?.content.title == "Keep your streak going")
        _ = try await app.configure(enabled: true, minutes: minutes, nudge: false)
        if !combined {
            precondition(center.cancelledStreak?.beforeSave == true && center.cancelledStreak?.queries == queries,
                         "The streak nudge must be cancelled before saving or awaiting a query")
        }
        precondition(!center.defaults.nudge && center.pending["reminder.streak.\(day)"] == nil)
        precondition(center.pending["reminder.daily.\(day)"] != nil)
        precondition(center.pending["reminder.daily.\(day)"]?.content.title != "Keep your streak going")
    }
}

func testReminders() {
    // Build requests without talking to notificationd or changing defaults.
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Europe/Prague")!
    func date(_ day: Int, _ hour: Int, _ minute: Int = 0) -> Date {
        calendar.date(from: DateComponents(year: 2026, month: 3, day: day, hour: hour, minute: minute))!
    }
    func progress(_ words: Int, streak: Int = 3, met: Bool = false, wrote: Bool = false) -> ReminderProgress {
        ReminderProgress(words: words, goal: 750, streak: streak, day: "2026-03-28", met: met, wrote: wrote)
    }
    func schedule(_ p: ReminderProgress, _ now: Date, nudge: Bool = true, time: Int = 19 * 60) -> [UNNotificationRequest] {
        p.requests(minutes: time, nudge: nudge, now: now, calendar: calendar)
    }
    func parts(_ request: UNNotificationRequest) -> DateComponents {
        let trigger = request.trigger as! UNCalendarNotificationTrigger
        precondition(!trigger.repeats)
        return trigger.dateComponents
    }
    let morning = date(28, 8)
    let writing = schedule(progress(312), morning)
    precondition(writing.count == 30 && Set(writing.map(\.identifier)).count == 30)
    precondition(Set(writing.map { $0.content.title }).count > 1)
    precondition(writing[0].content.title == "312 words so far" && writing[0].content.body == "438 words to go today.")
    // The days to come have no numbers, and two in a row never say the same.
    precondition(writing.dropFirst().allSatisfy { $0.content.body.rangeOfCharacter(from: .decimalDigits) == nil })
    precondition(zip(writing.dropFirst(), writing.dropFirst(2)).allSatisfy { $0.content.title != $1.content.title })
    precondition(writing.allSatisfy { parts($0).hour == 19 && parts($0).minute == 0 })
    // With no zone of its own, 7 pm is 7 pm wherever he has traveled.
    precondition(writing.allSatisfy { parts($0).timeZone == nil && parts($0).calendar == nil })
    // Crossing into daylight saving keeps the reminder at the same local hour.
    precondition(calendar.date(from: parts(writing[1])) == date(29, 19))
    let more = schedule(progress(313), morning)
    precondition(writing[0] != more[0] && writing.dropFirst() == more.dropFirst())
    precondition(progress(313).refreshing(writing[0]) == more[0])

    let empty = schedule(progress(0), morning)
    precondition(empty.count == 31 && empty[30].identifier == "reminder.streak.2026-03-28")
    precondition(parts(empty[30]).hour == 21 && parts(empty[30]).minute == 30)
    precondition(schedule(progress(0, streak: 2), morning).count == 30)
    let started = schedule(progress(0, wrote: true), morning)
    precondition(started.count == 30 && started[0].content.title == "You’ve started today’s page" && started[0].content.body == "Today’s goal is 750 words.")
    precondition(schedule(progress(0), morning, nudge: false).count == 30)
    let sameTime = schedule(progress(0), morning, time: 21 * 60 + 30)
    precondition(sameTime.count == 30 && sameTime[0].identifier == empty[0].identifier)
    precondition(sameTime[0].content == empty[30].content && parts(sameTime[0]) == parts(empty[30]))
    let dailyOnly = schedule(progress(0), morning, nudge: false, time: 21 * 60 + 30)
    precondition(dailyOnly.count == 30 && dailyOnly[0].identifier == sameTime[0].identifier)
    precondition(dailyOnly[0].content == empty[0].content && parts(dailyOnly[0]) == parts(sameTime[0]))
    let evening = schedule(progress(0), date(28, 19))
    precondition(evening.count == 31 && evening[0].identifier == "reminder.daily.2026-03-29")
    precondition(schedule(progress(0), date(28, 21, 30)).count == 30)

    let third = progress(750, streak: 2)
    let finished = schedule(third, morning)
    precondition(finished.count == 31 && finished[30].identifier == "reminder.streak.2026-03-29")
    precondition(!finished.contains { $0.identifier.hasSuffix("2026-03-28") })
    precondition(schedule(progress(42, streak: 2, met: true), morning) == finished)
    precondition(schedule(progress(750, streak: 1), morning).count == 30)
    // A stale progress message can justify a nudge the next day only.
    precondition(schedule(third, date(29, 0)) == finished)
    precondition(schedule(third, date(30, 0)).count == 30)
    precondition(schedule(progress(312), date(29, 0))[0].content == writing[1].content)

    // After flying west, it's the 27th here and he is writing the 28th.
    func shifted(_ p: ReminderProgress, _ now: Date, time: Int = 19 * 60) -> [UNNotificationRequest] {
        let requests = schedule(p, now, time: time)
        precondition(!requests.contains { $0.identifier.hasSuffix("2026-03-27") }, "Reminded about a finished day")
        return requests
    }
    precondition(shifted(progress(312), date(27, 8)) == schedule(progress(312), date(28, 0)))
    precondition(shifted(progress(312), date(27, 23))[0].content.title == "312 words so far")
    precondition(shifted(progress(0), date(27, 8)) == schedule(progress(0), date(28, 0)))
    precondition(shifted(third, date(27, 8)) == finished)
    let combined = shifted(progress(0), date(27, 8), time: 21 * 60 + 30)
    precondition(combined.count == 30 && combined[0] == sameTime[0])
    // Two days ahead means a wrong clock, not a flight.
    precondition(schedule(progress(312), date(26, 8))[0].identifier == "reminder.daily.2026-03-26")
}
