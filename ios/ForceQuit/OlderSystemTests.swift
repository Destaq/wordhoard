import SQLite3
import XCTest

// What depends most on the version of iOS and no other test here does with real
// fingers: autocorrect, a backup that goes out to Files and comes back in, a long
// novel under a flick, and sync without an account. Simulator only. It empties the
// journal of the debug app first. Run it on the oldest iOS the app allows.
//   ios/force-quit.sh <simulator> OlderSystemTests/testAutocorrect
// testScrollingANovel needs SEED, a journal with a manuscript called The Glass
// Orchard. testSyncWithoutAnAccount needs an app with iCloud built in.
@MainActor
final class OlderSystemTests: XCTestCase {
    private let app = XCUIApplication()
    private var library: URL!
    private var home: URL { library.appending(path: "Application Support/Wordhoard") }
    private var environment: [String: String] { ProcessInfo.processInfo.environment }
    private var page: XCUIElement { app.webViews.textViews.firstMatch }
    private var hide: XCUIElement { app.buttons["hide-keyboard"] }

    override func setUp() async throws {
        continueAfterFailure = false
        #if !targetEnvironment(simulator)
        throw XCTSkip("Only on a simulator.")
        #endif
        app.launchArguments = ["-lockEnabled", "NO", "-dailyReminder", "NO"]
        app.launch()
        app.terminate()
        let all = URL(filePath: NSHomeDirectory()).deletingLastPathComponent()
        library = try XCTUnwrap(try FileManager.default.contentsOfDirectory(at: all, includingPropertiesForKeys: nil).first {
            NSDictionary(contentsOf: $0.appending(component: ".com.apple.mobile_container_manager.metadata.plist"))?["MCMMetadataIdentifier"] as? String
                == "com.simonilincev.wordhoard.dev"
        }).appending(component: "Library")
        empty()
    }
    override func tearDown() async throws { app.terminate() }

    private func empty() {
        for folder in [home, library.appending(component: "WebKit")] { try? FileManager.default.removeItem(at: folder) }
    }
    private func picture(_ name: String) {
        guard let folder = environment["PICTURES"] else { return }
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(component: name + ".png"))
    }
    private func text() -> String {
        var db: OpaquePointer?, statement: OpaquePointer?
        defer { sqlite3_finalize(statement); sqlite3_close(db) }
        guard sqlite3_open_v2(home.appending(component: "journal.sqlite3").path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK,
              sqlite3_prepare_v2(db, "SELECT json_extract(body,'$.text') FROM entries ORDER BY day DESC LIMIT 1", -1, &statement, nil) == SQLITE_OK,
              sqlite3_step(statement) == SQLITE_ROW else { return "" }
        return sqlite3_column_text(statement, 0).map { String(cString: $0) } ?? ""
    }
    private func waitForText(_ what: String, _ fits: (String) -> Bool) {
        let end = ContinuousClock.now + .seconds(20)
        while !fits(text()), .now < end { usleep(200_000) }
        XCTAssertTrue(fits(text()), "\(what): \(text())")
    }
    private func control(_ label: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ AND elementType IN %@", label,
            [XCUIElement.ElementType.checkBox, .switch].map { NSNumber(value: $0.rawValue) })).firstMatch
    }
    private func reach(_ element: XCUIElement) {
        for _ in 0..<30 where !element.isHittable {
            if element.exists && element.frame.minY < 100 { app.swipeDown(velocity: .slow) } else { app.swipeUp(velocity: .slow) }
        }
        XCTAssertTrue(element.isHittable, element.debugDescription)
    }
    private func openSettings() {
        XCTAssertTrue(app.buttons["Settings"].firstMatch.waitForExistence(timeout: 60))
        app.buttons["Settings"].firstMatch.tap()
        XCTAssertTrue(app.webViews.staticTexts["Daily writing"].waitForExistence(timeout: 20))
    }
    private func openToday() {
        for _ in 0..<30 where !app.buttons["Write"].firstMatch.isHittable { app.swipeDown(velocity: .fast) }
        app.buttons["Write"].firstMatch.tap()
        XCTAssertTrue(page.waitForExistence(timeout: 20))
    }
    private func tapPage() {
        page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.keyboards.keys.firstMatch.waitForExistence(timeout: 20))
        sleep(1)
    }

    // One key at a time on iOS's own keyboard, which corrects a word at the space
    // after it. Undo takes the correction or the word back and keeps the rest.
    func testAutocorrect() throws {
        app.launch()
        openSettings()
        let corrects = control("Autocorrect and suggestions")
        reach(corrects)
        corrects.tap()
        openToday()
        tapPage()
        func keys(_ word: String) {
            for letter in word {
                let key = app.keyboards.keys[letter == " " ? "space" : String(letter)].firstMatch
                (key.exists ? key : app.keyboards.keys[letter.uppercased()].firstMatch).tap()
            }
        }
        keys("teh ")
        waitForText("A correction") { $0 == "The " }
        keys("tide wemt out ")
        waitForText("Three more words") { $0 == "The tide went out " }
        picture("corrected")
        app.buttons["Undo"].tap()
        waitForText("Undo") { $0.hasPrefix("The tide") && $0 != "The tide went out " }
        app.buttons["Redo"].tap()
        waitForText("Redo") { $0 == "The tide went out " }
        keys("slowly")
        hide.tap()
        waitForText("After the keyboard has gone") { $0 == "The tide went out slowly" }
    }

    // Out through the share sheet to Files, and into an empty app from there.
    func testBackupGoesOutAndComesBack() throws {
        app.launch()
        XCTAssertTrue(page.waitForExistence(timeout: 60))
        tapPage()
        let words = "Ilse counted four boats 📝 Řeka"
        app.typeText(words)
        waitForText("Typed") { $0 == words }
        hide.tap()
        openSettings()
        let backup = app.webViews.buttons["Full backup"].firstMatch
        for file in try saved() { try FileManager.default.removeItem(atPath: file) }
        reach(backup)
        backup.tap()
        let sheet = app.otherElements["ActivityListView"].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 30))
        sleep(1)
        picture("backup-share")
        let choice = app.cells.matching(NSPredicate(format: "label CONTAINS 'Save to Files'")).firstMatch
        for _ in 0..<4 where !choice.isHittable { sheet.swipeUp() }
        choice.tap()
        let save = app.navigationBars.buttons["Save"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 20))
        sleep(2)
        save.tap()
        XCTAssertTrue(save.waitForNonExistence(timeout: 30))
        sleep(1)
        let name = try XCTUnwrap(saved().first.map { URL(filePath: $0).deletingPathExtension().lastPathComponent })
        app.terminate()

        empty()
        app.launch()
        openSettings()
        let bring = app.webViews.buttons["Import"].firstMatch
        reach(bring)
        bring.tap()
        let field = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Journal, document or backup' AND elementType == %d",
                                                                                 XCUIElement.ElementType.button.rawValue)).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), app.debugDescription)
        reach(field)
        field.tap()
        // Older versions open a menu first.
        let menu = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Choose File'")).firstMatch
        if menu.waitForExistence(timeout: 4) { menu.tap() }
        let file = app.cells.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
        if !file.waitForExistence(timeout: 10) {
            picture("backup-picker")
            for place in ["Browse", "On My iPhone", "On My iPad"] {
                let button = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND elementType IN %@", place,
                    [XCUIElement.ElementType.button, .cell, .tab].map { NSNumber(value: $0.rawValue) })).firstMatch
                if !file.exists, button.waitForExistence(timeout: 3), button.isHittable { button.tap(); sleep(2) }
            }
        }
        XCTAssertTrue(file.waitForExistence(timeout: 10), app.debugDescription)
        file.tap()
        let restore = app.webViews.buttons["Restore backup"].firstMatch
        if !restore.waitForExistence(timeout: 5), app.navigationBars.buttons["Open"].firstMatch.exists { app.navigationBars.buttons["Open"].firstMatch.tap() }
        XCTAssertTrue(restore.waitForExistence(timeout: 20), app.debugDescription)
        reach(restore)
        picture("backup-restore")
        restore.tap()
        waitForText("Restored") { $0 == words }
        sleep(2)
        picture("backup-restored")
    }
    private func saved() throws -> [String] {
        let shared = home.path.components(separatedBy: "/Containers/Data/")[0] + "/Containers/Shared/AppGroup"
        return try FileManager.default.contentsOfDirectory(atPath: shared).flatMap { group in
            let folder = "\(shared)/\(group)/File Provider Storage/"
            return ((try? FileManager.default.contentsOfDirectory(atPath: folder)) ?? []).filter { $0.hasPrefix("wordhoard-backup-") }.map { folder + $0 }
        }
    }

    // The chapters far away are only drawn as the page comes to them.
    func testScrollingANovel() throws {
        guard let seed = environment["SEED"] else { throw XCTSkip("Needs SEED.") }
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        for file in try FileManager.default.contentsOfDirectory(at: URL(filePath: seed), includingPropertiesForKeys: nil) {
            try FileManager.default.copyItem(at: file, to: home.appending(component: file.lastPathComponent))
        }
        app.launch()
        XCTAssertTrue(app.buttons["Library"].firstMatch.waitForExistence(timeout: 60))
        for _ in 0..<30 where !app.buttons["Library"].firstMatch.isHittable { app.swipeDown(velocity: .fast) }
        app.buttons["Library"].firstMatch.tap()
        let book = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'The Glass Orchard'")).firstMatch
        XCTAssertTrue(book.waitForExistence(timeout: 30))
        reach(book)
        book.tap()
        sleep(5)
        picture("novel-0")
        for round in 1...6 {
            for _ in 0..<5 { round < 4 ? app.swipeUp(velocity: .fast) : app.swipeDown(velocity: .fast) }
            sleep(2)
            picture("novel-\(round)")
            XCTAssertGreaterThan(try ink(), 0.01, "An empty page after flick \(round)")
        }
    }
    // The part of the screen that is dark, a few hundred points around the middle.
    private func ink() throws -> Double {
        let image = try XCTUnwrap(XCUIScreen.main.screenshot().image.cgImage)
        let area = CGRect(x: 0, y: image.height / 4, width: image.width, height: image.height / 2)
        let part = try XCTUnwrap(image.cropping(to: area)), width = 200, height = 200
        var bytes = [UInt8](repeating: 0, count: width * height)
        let context = CGContext(data: &bytes, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
        try XCTUnwrap(context).draw(part, in: CGRect(x: 0, y: 0, width: width, height: height))
        return Double(bytes.filter { $0 < 170 }.count) / Double(bytes.count)
    }

    // Nobody is signed in to iCloud on a new simulator. The app says so, and
    // writing goes on as before.
    func testSyncWithoutAnAccount() throws {
        app.launch()
        XCTAssertTrue(page.waitForExistence(timeout: 60))
        tapPage()
        app.typeText("The tide went out")
        hide.tap()
        openSettings()
        let sync = control("Sync with iCloud")
        guard sync.waitForExistence(timeout: 5) else { throw XCTSkip("Needs an app with iCloud built in.") }
        reach(sync)
        picture("sync-off")
        sync.tap()
        let on = app.webViews.buttons["Turn on sync"].firstMatch
        XCTAssertTrue(on.waitForExistence(timeout: 10), app.debugDescription)
        picture("sync-question")
        on.tap()
        let says = app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'sign'")).firstMatch
        XCTAssertTrue(says.waitForExistence(timeout: 60), app.debugDescription)
        print("SYNC says:", says.label)
        sleep(2)
        picture("sync-signed-out")
        app.terminate()
        app.launch()
        openToday()
        tapPage()
        app.typeText(" slowly")
        waitForText("Still writing") { $0.contains("slowly") && $0.contains("The tide went out") }
        picture("sync-writing")
    }
}
