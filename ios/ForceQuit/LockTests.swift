import notify
import SQLite3
import XCTest

// The lock with the simulator's own Face ID or Touch ID, the app switcher, the
// share sheet and a real reminder. Simulator only. It empties the journal of the
// debug app first, like the force quits. ios/force-quit.sh runs it:
//   ios/force-quit.sh <simulator> LockTests/testLock
@MainActor
final class LockTests: XCTestCase {
    private let app = XCUIApplication(), springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private var home: URL!
    private var page: XCUIElement { app.webViews.textViews.firstMatch }
    private var unlock: XCUIElement { app.buttons["Unlock"] }

    override func setUp() async throws {
        continueAfterFailure = false
        #if !targetEnvironment(simulator)
        throw XCTSkip("Only on a simulator.")
        #endif
        app.launchArguments = ["-lockEnabled", "NO", "-dailyReminder", "NO"]
        app.launch()
        app.terminate()
        let all = URL(filePath: NSHomeDirectory()).deletingLastPathComponent()
        let mine = try FileManager.default.contentsOfDirectory(at: all, includingPropertiesForKeys: nil).first {
            NSDictionary(contentsOf: $0.appending(component: ".com.apple.mobile_container_manager.metadata.plist"))?["MCMMetadataIdentifier"] as? String
                == "com.simonilincev.wordhoard.dev"
        }
        let library = try XCTUnwrap(mine).appending(component: "Library")
        home = library.appending(path: "Application Support/Wordhoard")
        for folder in [home!, library.appending(component: "WebKit")] { try? FileManager.default.removeItem(at: folder) }
        try enroll(true)
    }

    override func tearDown() async throws {
        app.terminate()
        app.launchArguments = ["-lockEnabled", "NO"]
    }

    // MARK: The simulator's sensor, as its Features menu does it

    private func post(_ name: String) { XCTAssertEqual(notify_post(name), UInt32(NOTIFY_STATUS_OK)) }
    private func enroll(_ on: Bool) throws {
        var token: Int32 = 0
        let name = "com.apple.BiometricKit.enrollmentChanged"
        XCTAssertEqual(notify_register_check(name, &token), UInt32(NOTIFY_STATUS_OK))
        notify_set_state(token, on ? 1 : 0)
        post(name)
        notify_cancel(token)
    }
    private func show(_ right: Bool) {
        for sensor in ["pearl", "fingerTouch"] { post("com.apple.BiometricKit_Sim.\(sensor).\(right ? "match" : "nomatch")") }
    }

    private func picture(_ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["PICTURES"] else { return }
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(component: name + ".png"))
    }
    private func text() throws -> String {
        var db: OpaquePointer?, statement: OpaquePointer?
        guard sqlite3_open_v2(home.appending(component: "journal.sqlite3").path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else { return "" }
        defer { sqlite3_close(db) }
        guard sqlite3_prepare_v2(db, "SELECT json_extract(body,'$.text') FROM entries ORDER BY day DESC LIMIT 1", -1, &statement, nil) == SQLITE_OK else { return "" }
        defer { sqlite3_finalize(statement) }
        return sqlite3_step(statement) == SQLITE_ROW ? sqlite3_column_text(statement, 0).map { String(cString: $0) } ?? "" : ""
    }
    private func waitForText(_ expected: String) throws {
        let end = ContinuousClock.now + .seconds(15)
        while try text() != expected, .now < end { usleep(200_000) }
        XCTAssertEqual(try text(), expected)
    }

    private func reach(_ element: XCUIElement) {
        for _ in 0..<30 where !element.isHittable {
            if element.exists && element.frame.minY < 100 { app.swipeDown(velocity: .slow) } else { app.swipeUp(velocity: .slow) }
        }
        XCTAssertTrue(element.isHittable, element.debugDescription)
    }
    // The panel takes a moment to appear, and a face it isn't looking for is lost.
    private func passFaceID() {
        for _ in 0..<12 where unlock.exists || !page.exists {
            sleep(1)
            show(true)
            if unlock.waitForNonExistence(timeout: 2) { return }
            if unlock.isHittable { unlock.tap() }
        }
        XCTAssertFalse(unlock.exists)
    }
    // Below the words. XCTest taps the first letter of a text otherwise, and
    // what it types before the keyboard is ready goes nowhere.
    private func tapPage() {
        // With the keyboard up, a badge can lie there on a small phone.
        let keys = app.keyboards.keys.firstMatch
        for turn in 0..<3 where !keys.exists {
            if turn > 0 { print("LOCK a tap went nowhere") } // One of iOS's own banners can come up under it.
            page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            _ = keys.waitForExistence(timeout: 20)
        }
        XCTAssertTrue(keys.exists)
        // A new simulator first shows how to slide over the letters.
        let tip = app.buttons["Continue"].firstMatch
        if tip.waitForExistence(timeout: 3) { tip.tap() }
        sleep(1)
    }
    // It opens on the last tab.
    private func openToday() {
        for _ in 0..<5 where !page.exists {
            if !app.buttons["Write"].firstMatch.waitForExistence(timeout: 20) { continue }
            for _ in 0..<30 where !app.buttons["Write"].firstMatch.isHittable { app.swipeDown(velocity: .fast) }
            app.buttons["Write"].firstMatch.tap()
            _ = page.waitForExistence(timeout: 5)
        }
        XCTAssertTrue(page.exists)
    }
    // A tap while the keyboard is still coming up goes nowhere.
    private func hideKeyboard() {
        let hide = app.buttons["hide-keyboard"].firstMatch
        for _ in 0..<5 where hide.exists {
            if hide.isHittable { hide.tap() }
            _ = hide.waitForNonExistence(timeout: 3)
        }
    }
    private func leaveToday() {
        hideKeyboard()
        app.buttons["Library"].firstMatch.tap()
        XCTAssertTrue(page.waitForNonExistence(timeout: 10))
    }
    private func openSettings() {
        hideKeyboard()
        let title = app.webViews.staticTexts["Daily writing"]
        for _ in 0..<5 where !title.exists {
            app.buttons["Settings"].firstMatch.tap()
            _ = title.waitForExistence(timeout: 5)
        }
    }
    private var lockSwitch: XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Lock Wordhoard with' AND elementType IN %@",
            [XCUIElement.ElementType.checkBox, .switch].map { NSNumber(value: $0.rawValue) })).firstMatch
    }
    private func openSwitcher() {
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.999))
            .press(forDuration: 0.05, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.55)),
                   withVelocity: .slow, thenHoldForDuration: 1.5)
        sleep(2)
    }

    // MARK: Tests

    // The writer turns the lock on in Settings and comes back to it from the home
    // screen, the app switcher and the share sheet.
    func testLock() throws {
        app.launchArguments = []
        app.launch()
        if unlock.waitForExistence(timeout: 5) { passFaceID() } // Left on by an earlier run.
        openToday()
        tapPage()
        app.typeText("The tide went out before anyone woke. ")
        try waitForText("The tide went out before anyone woke. ")
        openSettings()
        reach(lockSwitch)
        picture("lock-settings-off")
        print("LOCK label:", lockSwitch.label)
        if lockSwitch.value as? String == "1" { lockSwitch.tap(); sleep(1) }
        lockSwitch.tap()
        // iOS asks once whether the app may use Face ID. Touch ID needs no permission.
        let allow = springboard.alerts.buttons.matching(NSPredicate(format: "label IN {'OK', 'Allow'}")).firstMatch
        if allow.waitForExistence(timeout: 5) {
            print("LOCK iOS asked:", springboard.alerts.firstMatch.label)
            picture("lock-permission")
            allow.tap()
        }
        sleep(2)
        picture("lock-turning-on")
        show(true)
        sleep(1)
        show(true)
        let delay = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Lock after'")).firstMatch
        XCTAssertTrue(delay.waitForExistence(timeout: 10))
        XCTAssertFalse(unlock.exists)
        picture("lock-settings-on")

        // Within five minutes it opens by itself. The switcher never shows the page.
        openToday()
        tapPage()
        app.typeText("Ilse counted")
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        openSwitcher()
        picture("lock-switcher")
        app.activate()
        XCTAssertTrue(page.waitForExistence(timeout: 10))
        XCTAssertFalse(unlock.exists)
        sleep(2)
        picture("lock-back-in-time")
        print("LOCK keyboard after a short absence:", app.keyboards.firstMatch.exists)
        tapPage()
        // XCTest's typing can go nowhere after the switcher, with the lock off
        // too. The keys on the screen are what a writer uses.
        for key in " four boats" {
            // An iPad with iOS 26 has no name for the space bar.
            let names = key == " " ? ["space", " "] : [String(key)]
            app.keyboards.keys.matching(NSPredicate(format: "label IN %@", names)).firstMatch.tap()
        }
        try waitForText("The tide went out before anyone woke. Ilse counted four boats")

        // Started again, it asks at once, and a wrong face leaves a way in.
        app.terminate()
        app.launch()
        sleep(3)
        picture("lock-face")
        show(false)
        sleep(2)
        picture("lock-face-wrong")
        let cancel = springboard.buttons["Cancel"].firstMatch
        if cancel.waitForExistence(timeout: 3) { cancel.tap() }
        XCTAssertTrue(unlock.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Wordhoard is locked"].exists)
        XCTAssertFalse(app.webViews.firstMatch.exists, "VoiceOver could still read the page")
        sleep(1)
        picture("lock-locked")
        unlock.tap()
        passFaceID()
        openToday()
        XCTAssertEqual(page.value as? String, "The tide went out before anyone woke. Ilse counted four boats")

        // The share sheet with a backup in it.
        openSettings()
        let backup = app.webViews.buttons["Full backup"].firstMatch
        reach(backup)
        backup.tap()
        let sheet = app.otherElements["ActivityListView"].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 30))
        sleep(2)
        picture("lock-share")
        openSwitcher()
        picture("lock-share-switcher")
        app.activate()
        sleep(2)
        XCTAssertTrue(sheet.waitForExistence(timeout: 10))
        picture("lock-share-back")
        app.terminate()

        // The cover on a dark device, at the usual and the largest text. It has
        // the color of the paper, so on White it stays light.
        XCUIDevice.shared.appearance = .dark
        defer { XCUIDevice.shared.appearance = .light }
        for size in ["L", "AccessibilityXXXL"] {
            app.launchArguments = ["-lockEnabled", "YES", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategory" + size]
            app.launch()
            XCTAssertTrue(unlock.waitForExistence(timeout: 20))
            sleep(3)
            show(false)
            sleep(2)
            if cancel.waitForExistence(timeout: 3) { cancel.tap() }
            sleep(1)
            XCTAssertTrue(unlock.isHittable)
            picture("lock-dark-device-\(size)")
            app.terminate()
        }
    }

    // The delay is "Immediately": every way out locks it, and words typed just
    // before leaving are saved underneath.
    func testLocksImmediately() throws {
        app.launchArguments = ["-lockEnabled", "YES", "-lockMinutes", "<integer>0</integer>"]
        app.launch()
        passFaceID()
        openToday()
        var expected = ""
        for (round, part) in ["The tide ", "went out ", "before anyone ", "woke"].enumerated() {
            tapPage()
            app.typeText(part)
            expected += part
            XCUIDevice.shared.press(.home)
            // Saved while nobody has unlocked anything.
            try waitForText(expected)
            app.activate()
            sleep(2)
            picture("lock-immediately-\(round)")
            XCTAssertFalse(app.keyboards.firstMatch.exists && app.keyboards.firstMatch.isHittable, "A keyboard over the lock")
            passFaceID()
            XCTAssertEqual(page.value as? String, expected)
            sleep(1)
        }
        // Killed on the way out.
        tapPage()
        app.typeText(" all at once")
        expected += " all at once"
        XCUIDevice.shared.press(.home)
        usleep(500_000)
        app.terminate()
        XCTAssertEqual(try text(), expected)
        app.launch()
        passFaceID()
        openToday()
        XCTAssertEqual(page.value as? String, expected)
        // Notifications over the whole screen put the app in the background.
        let top = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.001))
        top.press(forDuration: 0.05, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.8)))
        sleep(2)
        picture("lock-notifications")
        springboard.swipeUp()
        app.activate()
        sleep(2)
        print("LOCK after the notifications:", unlock.exists)
        passFaceID()
        XCTAssertEqual(page.value as? String, expected)
    }

    // Changing his mind inside the share sheet doesn't lose track of the backup.
    func testSaveAfterCancelling() throws {
        app.launchArguments = ["-lockEnabled", "NO"]
        app.launch()
        XCTAssertTrue(app.buttons["Settings"].firstMatch.waitForExistence(timeout: 60))
        openSettings()
        let backup = app.webViews.buttons["Full backup"].firstMatch
        reach(backup)
        let start = ContinuousClock.now
        backup.tap()
        let sheet = app.otherElements["ActivityListView"].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 30))
        print("SHARE sheet after", ContinuousClock.now - start)
        func files() {
            let choice = app.cells.matching(NSPredicate(format: "label CONTAINS 'Save to Files'")).firstMatch
            for _ in 0..<4 where !choice.isHittable { sheet.swipeUp() }
            choice.tap()
        }
        files()
        let save = app.navigationBars.buttons["Save"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 20))
        sleep(1)
        picture("share-files")
        // Back to the list of places, which has the button to close it.
        for _ in 0..<5 where !sheet.isHittable && app.navigationBars.firstMatch.exists {
            let buttons = app.navigationBars.buttons.allElementsBoundByIndex.map { $0.label + "/" + $0.identifier }
            print("SHARE buttons:", buttons)
            let close = app.buttons.matching(NSPredicate(format: "label IN[c] {'Cancel', 'Close'} OR identifier CONTAINS[c] 'close' OR identifier CONTAINS[c] 'cancel'")).firstMatch
            if close.exists { close.tap() } else { app.navigationBars.buttons.firstMatch.tap() }
            sleep(2)
        }
        picture("share-cancelled")
        print("SHARE sheet still open after cancelling Files:", sheet.exists)
        if !sheet.exists { backup.tap(); XCTAssertTrue(sheet.waitForExistence(timeout: 30)) }
        // Then twice in one day to the same place, which starts without one.
        // The Files sheet of iOS 27.0's simulator refuses a name it already has
        // without a word, so each backup has its own.
        let shared = home.path.components(separatedBy: "/Containers/Data/")[0] + "/Containers/Shared/AppGroup"
        func saved() throws -> [String] {
            try FileManager.default.contentsOfDirectory(atPath: shared).flatMap { group in
                let folder = "\(shared)/\(group)/File Provider Storage/"
                return ((try? FileManager.default.contentsOfDirectory(atPath: folder)) ?? []).filter { $0.hasPrefix("wordhoard-backup-") }.map { folder + $0 }
            }
        }
        for file in try saved() { try FileManager.default.removeItem(atPath: file) }
        let last = app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Last full backup'")).firstMatch
        for again in [false, true] {
            if !sheet.exists { reach(backup); backup.tap(); XCTAssertTrue(sheet.waitForExistence(timeout: 30)) }
            files()
            XCTAssertTrue(save.waitForExistence(timeout: 20))
            sleep(1)
            save.tap()
            let replace = app.descendants(matching: .button).matching(NSPredicate(format: "label BEGINSWITH 'Replace'")).firstMatch
            let start = ContinuousClock.now
            while save.exists || sheet.exists, ContinuousClock.now - start < .seconds(again ? 15 : 60) {
                if replace.exists { print("SHARE asks to replace:", again); picture("share-replace"); replace.tap() }
                sleep(1)
            }
            print("SHARE saved, again: \(again), after", ContinuousClock.now - start, "Files still open:", save.exists)
            picture(again ? "share-saved-again" : "share-saved-first")
            XCTAssertTrue(last.waitForExistence(timeout: 10), "The backup was saved but not recorded")
            XCTAssertFalse(save.exists)
            XCTAssertEqual(try saved().count, again ? 2 : 1)
        }
        picture("share-saved")
    }

    // The question about notifications comes from the switch, and the reminder
    // itself opens today's page.
    func testReminder() throws {
        app.launchArguments = ["-lockEnabled", "NO"]
        app.launch()
        openToday()
        XCTAssertFalse(springboard.alerts.firstMatch.waitForExistence(timeout: 4), "Asked before the writer turned anything on")
        openSettings()
        let reminder = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Daily reminder' AND elementType IN %@",
            [XCUIElement.ElementType.checkBox, .switch].map { NSNumber(value: $0.rawValue) })).firstMatch
        reach(reminder)
        if reminder.value as? String == "1" { reminder.tap(); sleep(1) } // From an earlier run.
        reminder.tap()
        let alert = springboard.alerts.firstMatch
        if alert.waitForExistence(timeout: 10) {
            print("REMINDER iOS asked:", alert.label)
            picture("reminder-permission")
            alert.buttons["Allow"].tap()
        } else { print("REMINDER allowed in an earlier run") }
        let time = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Remind me at'")).firstMatch
        XCTAssertTrue(time.waitForExistence(timeout: 10))
        sleep(1)
        picture("reminder-on")

        // Again with a time that comes in a minute or two, leaving from the
        // Library. The second time the app is closed when it comes, and the
        // third time it is open.
        for (closed, open) in [(false, false), (true, false), (false, true)] {
            app.terminate()
            let next = Calendar.current.dateComponents([.hour, .minute], from: .now + 100)
            app.launchArguments = ["-dailyReminder", "YES", "-reminderMinutes", "<integer>\(next.hour! * 60 + next.minute!)</integer>", "-lockEnabled", "NO"]
            app.launch()
            openToday()
            leaveToday()
            sleep(2)
            if !open { XCUIDevice.shared.press(.home) }
            if closed { sleep(2); app.terminate() }
            let banner = springboard.descendants(matching: .any).matching(NSPredicate(format: "label MATCHES %@",
                ".*(It’s ready when you are|Start with one line|Your journal and your manuscripts).*")).firstMatch
            XCTAssertTrue(banner.waitForExistence(timeout: 150))
            picture(open ? "reminder-banner-open" : "reminder-banner")
            print("REMINDER banner:", banner.label)
            if open { XCTAssertEqual(app.state, .runningForeground, "The reminder ended the app") }
            banner.tap()
            XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
            // Opened by iOS, it has its own settings, perhaps with the lock on.
            if closed && unlock.waitForExistence(timeout: 8) { passFaceID() }
            XCTAssertTrue(page.waitForExistence(timeout: 30), "The reminder didn't open today's page")
            picture(closed ? "reminder-opened-closed" : open ? "reminder-opened-open" : "reminder-opened")
        }
    }
}
