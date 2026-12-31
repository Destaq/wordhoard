import UserNotifications
import WebKit
import XCTest
@testable import Wordhoard

// Reminders, the lock's switch, alerts and leftover copies, through the page.
final class SettingsTests: PageTestCase {
    private func openSettings(_ web: WebHost) async throws {
        try await waitForEditor(web)
        _ = try await call(web, "document.querySelector('[data-go=settings]').click(); return ''")
        try await wait(for: "the answer from the app") {
            try await call(web, "const lock = document.querySelector('#lock'); return String(!!lock && !lock.disabled)") == "true"
        }
    }
    private func shown(_ web: WebHost, _ selector: String) async throws -> Bool {
        try await call(web, "const part = document.querySelector('\(selector)'); return String(!!part && !part.hidden && !part.closest('[hidden]'))") == "true"
    }
    private func tap(_ web: WebHost, _ selector: String) async throws {
        _ = try await call(web, "document.querySelector('\(selector)').click(); return ''")
    }
    private func settled(_ web: WebHost) async throws {
        try await wait(for: "the switches") { try await call(web, "return String(document.querySelector('#lock').disabled)") == "false" }
    }

    // iOS asks about notifications when the writer turns a reminder on, never before.
    func testRemindersAskOnlyWhenTurnedOn() async throws {
        let (web, _) = try await openPage()
        try await openSettings(web)
        _ = try await call(web, "window.dispatchEvent(new Event('focus')); return ''")
        try controller.returned()
        try controller.leave()
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(center.asked, 0)
        XCTAssertTrue(center.pending.isEmpty)
        var options = try await shown(web, "#reminder-time")
        XCTAssertFalse(options)

        try await tap(web, "#reminder")
        try await wait(for: "the reminders") { !center.pending.isEmpty }
        try await settled(web)
        XCTAssertEqual(center.asked, 1)
        options = try await shown(web, "#reminder-time")
        let denied = try await shown(web, "#permission")
        XCTAssertTrue(options && !denied)
        XCTAssertLessThanOrEqual(center.pending.count, 64) // iOS keeps no more.
        for request in center.pending.values {
            let trigger = try XCTUnwrap(request.trigger as? UNCalendarNotificationTrigger)
            XCTAssertEqual([trigger.dateComponents.hour, trigger.dateComponents.minute], [19, 0])
            // Seven in the evening wherever the writer is by then.
            XCTAssertNil(trigger.dateComponents.timeZone)
        }

        try await tap(web, "#reminder")
        try await wait(for: "no reminders") { center.pending.isEmpty }
        try await settled(web)
        XCTAssertFalse(defaults.bool(forKey: "dailyReminder"))
        XCTAssertEqual(center.asked, 1)
    }

    func testDeclinedNotifications() async throws {
        center.allows = false
        let (web, _) = try await openPage()
        try await openSettings(web)
        try await tap(web, "#reminder")
        try await wait(for: "the advice") { try await shown(web, "#permission") }
        XCTAssertTrue(center.pending.isEmpty)
        // Allowed in Settings, then back to the app.
        center.allows = true
        try controller.returned()
        try await wait(for: "the advice to go") { try await !shown(web, "#permission") }
    }

    // Words of today stop the reminder for today.
    func testProgressReachesTheReminders() async throws {
        defaults.set(true, forKey: "dailyReminder")
        defaults.set(23 * 60 + 59, forKey: "reminderMinutes")
        center.answered = true
        startServices()
        reminders.launch()
        let (web, _) = try await openPage()
        try await waitForEditor(web)
        func today() -> UNNotificationRequest? {
            center.pending["reminder.daily." + Date.now.formatted(Date.ISO8601FormatStyle(timeZone: .current).year().month().day())]
        }
        try await wait(for: "today's reminder") { today() != nil }
        _ = try await call(web, "document.querySelector('#editor').insertText('Fog on the quay.'); return ''")
        try await wait(for: "today's words") { today()?.content.body == "4 of 750 words so far." }
        XCTAssertFalse(center.pending.values.contains { $0.content.body.contains("Fog") || $0.content.title.contains("Fog") })
        _ = try await call(web, "document.querySelector('#editor').insertText(' tide'.repeat(750)); return ''")
        try await wait(for: "no reminder today") { today() == nil }
        XCTAssertEqual(center.asked, 0)
    }

    // A tapped reminder opens today's page, after the writer has unlocked it.
    func testReminderOpensToday() async throws {
        defaults.set(true, forKey: "lockEnabled")
        startServices()
        person.answer = .nothing
        let service = try WebService(home: folder.appending(component: "Wordhoard"), publicRoot: WebService.assets())
        let controller = WriterController(offscreen: true, reminders: reminders, lock: lock) { service }
        try await show(controller)
        lock.attach(to: try XCTUnwrap(window))
        lock.returned()
        controller.openToday() // Before there is a page.
        try await wait(for: "the page") { controller.web?.isReady == true }
        let web = try XCTUnwrap(controller.web)
        try await waitForEditor(web)
        _ = try await call(web, "window.wordhoard.go('library'); return ''")
        func page() async throws -> String { try await call(web, "return document.querySelector('nav [aria-current]')?.dataset.go ?? ''") }
        try await wait(for: "the library") { try await page() == "library" }
        try await Task.sleep(for: .milliseconds(400))
        var now = try await page()
        XCTAssertEqual(now, "library")
        person.answer = .yes
        lock.authenticate()
        try await wait(for: "today") { try await call(web, "return String(!!document.querySelector('#editor'))") == "true" }
        now = try await page()
        XCTAssertNotEqual(now, "library")
    }

    // iOS ends an app that answers from another thread.
    func testTappedReminderAnswersOnTheMainThread() async throws {
        // They have no public initializer.
        let note = try XCTUnwrap(class_createInstance(UNNotification.self, 0) as? UNNotification)
        let response = try XCTUnwrap(class_createInstance(UNNotificationResponse.self, 0) as? UNNotificationResponse)
        note.setValue(UNNotificationRequest(identifier: "reminder.daily.2026-12-24", content: .init(), trigger: nil), forKey: "request")
        response.setValue(note, forKey: "notification")
        response.setValue(UNNotificationDefaultActionIdentifier, forKey: "actionIdentifier")
        var opened = false
        reminders = Reminders(center: center, defaults: defaults) { opened = true }
        let delegate: any UNUserNotificationCenterDelegate = reminders
        for _ in 0..<20 {
            opened = false
            let onMain = await withCheckedContinuation { done in
                delegate.userNotificationCenter?(.current(), didReceive: response) { done.resume(returning: Thread.isMainThread) }
            }
            XCTAssertTrue(onMain && opened)
        }
    }

    func testLockSwitch() async throws {
        person.biometrics = .success(.touchID)
        let (web, _) = try await openPage()
        lock.attach(to: try XCTUnwrap(window))
        lock.returned()
        try await openSettings(web)
        var text = try await call(web, "return document.querySelector('#lock').closest('label').textContent")
        XCTAssertTrue(text.contains("Lock Wordhoard with Touch ID"), text)
        person.answer = .no(.userCancel)
        try await tap(web, "#lock")
        try await wait(for: "the reason") { try await call(web, "return document.querySelector('#toast').textContent") == "The lock is still off." }
        try await settled(web)
        text = try await call(web, "return String(document.querySelector('#lock').checked)")
        XCTAssertEqual(text, "false")
        person.answer = .yes
        try await tap(web, "#lock")
        try await wait(for: "the delay") { try await shown(web, "#lock-delay") }
        XCTAssertTrue(lock.enabled)
        _ = try await call(web, "const delay = document.querySelector('#lock-delay'); delay.value = '15'; delay.dispatchEvent(new Event('change', {bubbles: true})); return ''")
        try await wait(for: "15 minutes") { lock.delay == 15 }
    }

    func testAlertsAndConfirms() async throws {
        // Xcode 26 describes the method for confirms differently, so an app built
        // with it never hears of one. Xcode 27 can't run iOS 18, so tests there
        // are built with 26.
        #if compiler(<6.4)
        throw XCTSkip("The app answers confirms only if Xcode 27 or later built it.")
        #else
        let (web, _) = try await openPage()
        let root = try controller
        func press(_ name: String) async throws {
            try await wait(for: "the alert") { (root.presentedViewController as? UIAlertController)?.isBeingPresented == false }
            let alert = try XCTUnwrap(root.presentedViewController as? UIAlertController)
            XCTAssertEqual(alert.title, "Keep the tide?")
            let action = try XCTUnwrap(alert.actions.first { $0.title == name })
            typealias Handler = @convention(block) (UIAlertAction) -> Void
            let handler = unsafeBitCast(action.value(forKey: "handler") as AnyObject, to: Handler.self)
            await withCheckedContinuation { done in alert.dismiss(animated: false) { done.resume() } }
            handler(action)
        }
        for (script, name, expected) in [("String(confirm('Keep the tide?'))", "OK", "true"), ("String(confirm('Keep the tide?'))", "Cancel", "false"),
                                         ("String(alert('Keep the tide?'))", "OK", "undefined")] {
            let answer = Task { try await self.call(web, "return " + script) }
            try await press(name)
            let value = try await answer.value
            XCTAssertEqual(value, expected)
        }
        #endif
    }

    // Copies of the writing don't pile up, and none goes while it may be read.
    func testOldCopiesAreRemoved() throws {
        let files = FileManager.default, temporary = files.temporaryDirectory
        TemporaryCopies.remove()
        let old = try TemporaryCopies.newFolder(), new = try TemporaryCopies.newFolder()
        let oldImport = temporary.appending(component: "WKFileUploadPanel-old"), newImport = temporary.appending(component: "WKFileUploadPanel-new")
        let other = temporary.appending(component: "other-" + UUID().uuidString)
        for folder in [oldImport, newImport, other] { try files.createDirectory(at: folder, withIntermediateDirectories: true) }
        defer { try? files.removeItem(at: other) }
        for folder in [old, new, oldImport, newImport, other] { try Data("Low water".utf8).write(to: folder.appending(component: "backup.json")) }
        for folder in [old, oldImport, other] { try files.setAttributes([.modificationDate: Date.now - 90_000], ofItemAtPath: folder.path) }
        func left() -> [Bool] { [old, new, oldImport, newImport, other].map { files.fileExists(atPath: $0.path) } }
        TemporaryCopies.remove(olderThan: 86_400)
        XCTAssertEqual(left(), [false, true, false, true, true])
        TemporaryCopies.remove()
        XCTAssertEqual(left(), [false, false, false, false, true])
    }
}
