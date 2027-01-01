import XCTest

// The real widgets on the simulator's own Home Screen: added from the gallery,
// drawn with today's words, and tapped. Simulator only. It writes in the journal
// of the debug app and leaves the widgets behind, so take a simulator that can be
// erased. PICTURES keeps a picture of every step.
//   PICTURES=<folder> ios/force-quit.sh <simulator> WidgetScreenTests/testHomeScreen WidgetScreenTests/testTints
@MainActor
final class WidgetScreenTests: XCTestCase {
    private let app = XCUIApplication(), home = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private var page: XCUIElement { app.webViews.textViews.firstMatch }

    override func setUp() async throws {
        continueAfterFailure = false
        #if !targetEnvironment(simulator)
        throw XCTSkip("Only on a simulator.")
        #endif
        app.launchArguments = ["-lockEnabled", "NO", "-dailyReminder", "NO"]
    }
    private func picture(_ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["PICTURES"] else { return }
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(component: name + ".png"))
    }
    // Returns how many words the page has then. Other tests may have written on it.
    @discardableResult
    private func write(_ words: String) -> Int {
        app.launch()
        // It opens on the last tab.
        let write = app.buttons["Write"].firstMatch
        XCTAssertTrue(write.waitForExistence(timeout: 60))
        if !page.exists { write.tap() }
        XCTAssertTrue(page.waitForExistence(timeout: 20))
        for _ in 0..<3 where !app.keyboards.keys.firstMatch.exists {
            // The middle of a long day can be above or below the screen.
            let frame = page.frame, y = app.frame.height * 0.45
            app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.midX, dy: frame.minY + 10 < y && y < frame.maxY - 10 ? y : frame.midY)).tap()
            _ = app.keyboards.keys.firstMatch.waitForExistence(timeout: 10)
        }
        XCTAssertTrue(app.keyboards.keys.firstMatch.exists)
        sleep(1)
        app.typeText(" " + words + " ")
        // A slow Mac goes on typing for a while after this returns.
        func count() -> Int { (page.value as? String ?? "").split(whereSeparator: \.isWhitespace).count }
        var written = -1, now = count()
        for _ in 0..<40 where written != now { sleep(3); (written, now) = (now, count()) }
        XCUIDevice.shared.press(.home)
        sleep(2)
        return written
    }
    // iOS decides which page the widgets end up on, and which one it shows after the app.
    private func widget(_ text: String) -> XCUIElement { widget(text, NSPredicate(format: "label CONTAINS %@", text)) }
    // Today's words, however many the other tests wrote. The moon says them too, after its name.
    private func metGoal() -> XCUIElement { widget("Goal met.", NSPredicate(format: "label MATCHES '[0-9][0-9,]* of 750 words today[.] Goal met[.].*'")) }
    private func widget(_ text: String, _ says: NSPredicate) -> XCUIElement {
        let found = home.descendants(matching: .any).matching(says).firstMatch
        // On a slow Mac, iOS can take a while to say what is in a widget it draws again.
        for round in 0..<3 {
            XCUIDevice.shared.press(.home)
            sleep(2)
            XCUIDevice.shared.press(.home)
            for turn in 0..<4 {
                // It exists before the page has stopped moving, and can be tapped only after that.
                if found.waitForExistence(timeout: 5) {
                    for _ in 0..<5 {
                        if found.exists, found.isHittable { return found }
                        sleep(1)
                    }
                }
                picture("missing-\(round)-\(turn)")
                home.swipeLeft()
            }
        }
        let said = home.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'words today'")).allElementsBoundByIndex.map(\.label)
        XCTFail("No widget says: \(text), but \(said)\n\(home.debugDescription)")
        return found
    }
    private func press(_ names: String..., in place: XCUIApplication? = nil) {
        let button = (place ?? home).buttons.matching(NSPredicate(format: "label IN %@", names)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10), home.debugDescription)
        button.tap()
    }
    // On the second page of the Home Screen, where there is room.
    private func edit() {
        XCUIDevice.shared.press(.home)
        sleep(1)
        home.swipeLeft()
        sleep(1)
        home.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.62)).press(forDuration: 2)
        // There may be a widget by now, which has a menu.
        let menu = home.buttons["Edit Home Screen"].firstMatch, edit = home.buttons["Edit"].firstMatch
        _ = menu.waitForExistence(timeout: 2)
        // It can miss a tap while iOS is still moving something.
        for _ in 0..<5 where !edit.exists {
            if menu.exists { menu.tap() }
            _ = edit.waitForExistence(timeout: 5)
        }
        press("Edit")
    }
    // All of them, in the order of the bundle and then by size.
    private func gallery() {
        edit()
        press("Add Widget")
        // The App Library behind it has a search field too.
        let search = home.searchFields.matching(NSPredicate(format: "identifier != 'dewey-search-field'")).firstMatch, found = home.collectionViews.cells.matching(NSPredicate(format: "label CONTAINS 'Wordhoard'")).firstMatch
        // A new simulator takes a while to hear about the widgets of a new app.
        for _ in 0..<6 {
            XCTAssertTrue(search.waitForExistence(timeout: 20), home.debugDescription)
            search.tap()
            search.typeText("Wordhoard")
            if found.waitForExistence(timeout: 15) { break }
            search.buttons.firstMatch.tap()
            sleep(10)
        }
        XCTAssertTrue(found.exists, home.debugDescription)
        found.tap()
        sleep(3)
    }
    private func add(_ size: Int) {
        gallery()
        for _ in 0..<size { home.swipeLeft(); sleep(1) }
        picture("gallery-\(size)")
        let add = home.buttons.matching(NSPredicate(format: "label CONTAINS 'Add Widget'")).allElementsBoundByIndex.last { $0.isHittable }
        XCTAssertNotNil(add, home.debugDescription)
        add?.tap()
        sleep(2)
        // A small iPhone has no Done. The Home button ends it everywhere.
        let done = home.buttons["Done"].firstMatch
        if done.waitForExistence(timeout: 5) { done.tap() } else { XCUIDevice.shared.press(.home) }
        sleep(3)
        picture("home-\(size)")
    }

    func testHomeScreen() throws {
        let first = write("The tide went out slowly")
        XCTAssertTrue((5..<750).contains(first), "\(first) words")
        for size in 0..<3 { add(size) }
        _ = widget("\(first) of 750 words today")
        // The rest of the goal, and the widgets know them when the writer is back on the Home Screen.
        write(Array(repeating: "a", count: 750 - first).joined(separator: " "))
        _ = widget("750 of 750 words today. Goal met.")
        // They stay when the app is gone, and open it again.
        app.terminate()
        let met = widget("750 of 750 words today. Goal met.")
        picture("home-more")
        met.tap()
        // On iOS 18 a tap can come too soon after the page was turned.
        if !app.wait(for: .runningForeground, timeout: 20) { widget("750 of 750 words today. Goal met.").tap() }
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
        XCTAssertTrue(page.waitForExistence(timeout: 30))
        picture("tapped")
    }
    func testGallery() throws {
        write("A lamp on the jetty")
        gallery()
        let names = [("Today’s words", 3), ("Moon", 2), ("Last 7 days", 2), ("Calendar", 2), ("Bookshelf", 2), ("Badges", 3), ("Manuscript", 2), ("Writing idea", 3)]
        for (page, name) in names.flatMap({ Array(repeating: $0.0, count: $0.1) }).enumerated() {
            picture(String(format: "every-%02d", page))
            XCTAssertTrue(home.staticTexts[name].firstMatch.exists, "\(page) isn’t \(name)")
            home.swipeLeft()
            sleep(1)
        }
        // Out of the gallery, and then out of editing.
        XCUIDevice.shared.press(.home)
        sleep(2)
        XCUIDevice.shared.press(.home)
        sleep(1)
    }
    // The moon, the shelf, the manuscript and an idea, with its button and what a tap does.
    func testOthers() throws {
        // Longer than the screen, with the cursor at the end.
        write(Array(repeating: "The lamp was out again and nobody had said so.", count: 30).joined(separator: " "))
        for page in [3, 9, 14, 17] { add(page) }
        _ = widget("Moon: ")
        _ = widget("Bookshelf: ")
        picture("others")
        let another = home.buttons["Another idea"].firstMatch
        // No app has a name this long.
        func idea() -> String { (try? home.staticTexts.matching(NSPredicate(format: "label MATCHES '.{30,}'")).firstMatch.snapshot())?.label ?? "" }
        XCUIDevice.shared.press(.home)
        for _ in 0..<5 where !(another.exists && another.isHittable) { home.swipeLeft(); sleep(1) }
        XCTAssertTrue(another.isHittable, home.debugDescription)
        let first = idea()
        another.tap()
        for _ in 0..<15 where [first, ""].contains(idea()) { sleep(1) }
        let second = idea()
        picture("another")
        XCTAssertFalse(first.isEmpty || second.isEmpty || first == second, "\(first) / \(second)")
        home.staticTexts[second].firstMatch.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
        XCTAssertTrue(app.webViews.staticTexts[second].firstMatch.waitForExistence(timeout: 30), app.debugDescription)
        sleep(2)
        picture("idea")
        XCTAssertTrue(app.webViews.staticTexts[second].firstMatch.isHittable)
    }
    // A Home Screen for the App Store. STORE is a today.json with an invented year.
    func testStorePicture() throws {
        guard let day = ProcessInfo.processInfo.environment["STORE"] else { throw XCTSkip("STORE has no file.") }
        write("The lamp was out again")
        app.terminate()
        let device = try XCTUnwrap(NSHomeDirectory().range(of: "/data/Containers").map { NSHomeDirectory()[..<$0.lowerBound] })
        let groups = URL(filePath: device + "/data/Containers/Shared/AppGroup")
        let files = try FileManager.default.contentsOfDirectory(at: groups, includingPropertiesForKeys: nil).map { $0.appending(component: "today.json") }.filter { FileManager.default.fileExists(atPath: $0.path) }
        XCTAssertEqual(files.count, 1)
        try Data(contentsOf: URL(filePath: day)).write(to: files[0])
        // On a pad, as many as it takes to send the other icons to the next page.
        for page in home.frame.width > 700 ? [18, 8, 13, 10, 15, 4] : [17, 9, 14, 3] { add(page) }
        _ = widget("Moon: ")
        sleep(5)
        picture("store")
    }
    // With the widgets that testHomeScreen left. The last one, because the simulator
    // of iOS 18 can't read any widget, Apple's included, once the icons are tinted.
    func testTints() throws {
        options()
        looks()
    }

    // The other page a tap can open, from the widget's own menu.
    private func options() {
        metGoal().press(forDuration: 1.5)
        press("Edit Widget")
        // It opens slowly, and a tap before it is open does nothing.
        sleep(5)
        press("Today’s page")
        sleep(2)
        picture("option")
        press("Latest manuscript")
        sleep(1)
        XCUIDevice.shared.press(.home)
        sleep(2)
    }
    // Every look of the Home Screen that this iOS offers.
    private func looks() {
        for look in ["Dark", "Clear", "Tinted"] {
            edit()
            press("Customize")
            sleep(2)
            let button = home.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] %@", look)).firstMatch
            print("LOOK \(look):", button.exists)
            if button.exists { button.tap() }
            sleep(2)
            picture("customize-\(look)")
            sleep(6)
            picture("customize-\(look)-later")
            home.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
            sleep(1)
            if home.buttons["Done"].exists { home.buttons["Done"].tap() } else { XCUIDevice.shared.press(.home) }
            sleep(2)
            picture("home-\(look)")
            if look != "Tinted" { _ = metGoal() } else { home.swipeLeft(); sleep(2) }
            picture("home-\(look)-later")
        }
    }
}
