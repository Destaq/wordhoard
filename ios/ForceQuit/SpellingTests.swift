import XCTest

// The spell check with iOS's real keyboard and menus. Simulator only. It empties
// the journal of the debug app first. ios/force-quit.sh runs it:
//   ios/force-quit.sh <simulator> SpellingTests/testMarksAndMenus
@MainActor
final class SpellingTests: XCTestCase {
    private let app = XCUIApplication()
    private var page: XCUIElement { app.webViews.textViews.firstMatch }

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
        for folder in ["Application Support/Wordhoard", "WebKit"] { try? FileManager.default.removeItem(at: library.appending(path: folder)) }
    }
    override func tearDown() async throws { app.terminate() }

    private func picture(_ name: String) -> UIImage {
        let picture = XCUIScreen.main.screenshot()
        if let folder = ProcessInfo.processInfo.environment["PICTURES"] {
            try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
            try? picture.pngRepresentation.write(to: URL(filePath: folder).appending(component: name + ".png"))
        }
        return picture.image
    }
    // Red pixels in a part of the screen, in points.
    private func red(_ name: String, _ part: CGRect) throws -> Int {
        let picture = picture(name), scale = picture.scale
        let area = CGRect(x: part.minX * scale, y: part.minY * scale, width: part.width * scale, height: part.height * scale)
        let image = try XCTUnwrap(picture.cgImage?.cropping(to: area)), width = image.width, height = image.height
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        let context = CGContext(data: &bytes, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        try XCTUnwrap(context).draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        var count = 0
        for i in stride(from: 0, to: bytes.count, by: 4) {
            let r = Int(bytes[i]), g = Int(bytes[i + 1]), b = Int(bytes[i + 2])
            if r > 150, r - g > 70, r - b > 70 { count += 1 }
        }
        return count
    }

    private func turnOn() {
        XCTAssertTrue(app.buttons["Settings"].firstMatch.waitForExistence(timeout: 60))
        app.buttons["Settings"].firstMatch.tap()
        let box = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == 'Spell check' AND elementType IN %@",
            [XCUIElement.ElementType.checkBox, .switch].map { NSNumber(value: $0.rawValue) })).firstMatch
        XCTAssertTrue(box.waitForExistence(timeout: 10))
        for _ in 0..<20 where !box.isHittable { app.swipeUp(velocity: .slow) }
        box.tap()
        for _ in 0..<20 where !app.buttons["Write"].firstMatch.isHittable { app.swipeDown(velocity: .fast) }
        app.buttons["Write"].firstMatch.tap()
        XCTAssertTrue(page.waitForExistence(timeout: 10))
    }
    // Anything iOS shows over a word, in whatever kind of view.
    private func item(_ title: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", title)).firstMatch
    }
    // iPhones show the menu in parts.
    private func find(_ title: String) -> Bool {
        for _ in 0..<4 {
            if item(title).waitForExistence(timeout: 2) { return true }
            let more = app.buttons.matching(NSPredicate(format: "label IN {'Next Page', 'Forward'}")).firstMatch
            guard more.waitForExistence(timeout: 5) else { continue }
            more.tap()
        }
        return false
    }

    func testMarksAndMenus() throws {
        // A new one each time: a simulator keeps the names it has learned.
        let zorb = "Zorb" + String((0..<6).compactMap { _ in "kqvxz".randomElement() })
        app.launch()
        turnOn()
        page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.keyboards.keys.firstMatch.waitForExistence(timeout: 20))
        sleep(1)
        app.typeText("The wierd")
        sleep(1)
        let line = app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS 'wierd'")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 5))
        let text = CGRect(x: 0, y: line.frame.minY - 4, width: app.frame.width, height: line.frame.height + 8)
        XCTAssertEqual(try red("spelling-1-typing", text), 0, "The word isn't finished")
        app.typeText(" house by \(zorb) ")
        sleep(1)
        let two = try red("spelling-2-marked", text)
        XCTAssertGreaterThan(two, 100)

        // iOS offers its corrections, whatever way the writer asks.
        let word = page.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 60, dy: text.midY - page.frame.minY))
        word.tap()
        XCTAssertTrue(item("weird").waitForExistence(timeout: 5), app.debugDescription)
        _ = picture("spelling-3-tap")
        item("weird").tap()
        XCTAssertTrue(app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS 'The weird house'")).firstMatch.waitForExistence(timeout: 5))
        sleep(1)
        let one = try red("spelling-4-corrected", text)
        XCTAssertLessThan(one, two)
        XCTAssertGreaterThan(one, 0)

        // A name the writer teaches it.
        let name = page.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 250, dy: text.midY - page.frame.minY))
        name.doubleTap()
        sleep(1)
        _ = picture("spelling-5-double")
        XCTAssertTrue(find("Learn Spelling"), app.debugDescription)
        _ = picture("spelling-6-learn")
        item("Learn Spelling").tap()
        sleep(1)
        // The color of selected text hides the red.
        let the = page.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 12, dy: text.midY - page.frame.minY))
        the.tap()
        sleep(1)
        XCTAssertEqual(try red("spelling-7-learned", text), 0)
        // It is still known after a new start, and can be forgotten.
        app.terminate()
        app.launch()
        XCTAssertTrue(page.waitForExistence(timeout: 60))
        // Without the keyboard the page is lower, under its header. A badge comes
        // with confetti, and some of it is red.
        sleep(8)
        func top() -> CGRect { CGRect(x: 0, y: page.frame.minY, width: app.frame.width, height: text.height) }
        XCTAssertEqual(try red("spelling-8-again", top()), 0)
        name.tap()
        XCTAssertTrue(app.keyboards.keys.firstMatch.waitForExistence(timeout: 20))
        sleep(1)
        name.doubleTap()
        XCTAssertTrue(find("Unlearn Spelling"), app.debugDescription)
        item("Unlearn Spelling").tap()
        sleep(1)
        the.tap()
        sleep(1)
        XCTAssertGreaterThan(try red("spelling-9-forgotten", top()), 0)
    }

    // Whatever is on the keys now, letters or numbers.
    private func press(_ keys: String...) {
        for key in keys {
            // An iPad calls the space bar " " beside the numbers.
            let it = app.keyboards.keys.matching(NSPredicate(format: "label == %@ OR identifier == %@ OR (%@ == 'space' AND label == ' ')", key, key, key)).firstMatch
            for _ in 0..<2 where !it.waitForExistence(timeout: 2) {
                let more = app.keyboards.keys["more"].firstMatch
                if more.exists { more.tap() }
            }
            XCTAssertTrue(it.exists, "No key \(key): \(app.keyboards.firstMatch.debugDescription)")
            it.tap()
        }
    }
    // As someone who has just installed the app and changed nothing. Spell check is
    // off then, and iOS gives the quotes straight.
    func testQuotesOnTheFirstDay() throws {
        app.launch()
        XCTAssertTrue(page.waitForExistence(timeout: 60))
        sleep(2)
        _ = picture("quotes-1-first-launch")
        XCTAssertFalse(app.webViews.staticTexts["Write on all your devices"].exists, "Nothing to sync yet")
        page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.keyboards.keys.firstMatch.waitForExistence(timeout: 20))
        sleep(1)
        press("\"", "N", "o", "\"", "space", "i", "t", "'", "s", "space", "\"", "m", "e", "\"", "space")
        sleep(1)
        _ = picture("quotes-2-typed")
        let line = app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS 'me'")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 5), app.debugDescription)
        XCTAssertEqual(line.label.trimmingCharacters(in: .whitespacesAndNewlines), "“No” it’s “me”")
    }

    // A day too long for the screen, opened the next time at its end.
    func testHeaderOnALongDay() throws {
        app.launch()
        XCTAssertTrue(page.waitForExistence(timeout: 60))
        page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.keyboards.keys.firstMatch.waitForExistence(timeout: 20))
        sleep(1)
        app.typeText((1...40).map { "Line \($0)" }.joined(separator: "\n"))
        sleep(4)
        app.terminate()
        app.launch()
        let settings = app.buttons["Settings"].firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 60))
        sleep(3)
        _ = picture("header-1-opened")
        XCTAssertTrue(app.webViews.staticTexts["Line 40"].firstMatch.isHittable, "It opens at the end")
        XCTAssertTrue(settings.isHittable, "The header is in view at the end of a long day")
        func drag(from: CGFloat, to: CGFloat) {
            let place = { (y: CGFloat) in self.app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: y)) }
            place(from).press(forDuration: 0.05, thenDragTo: place(to))
            sleep(2)
        }
        drag(from: 0.4, to: 0.8)
        XCTAssertTrue(settings.isHittable)
        drag(from: 0.7, to: 0.55)
        _ = picture("header-2-reading-on")
        XCTAssertFalse(settings.isHittable, "Reading on puts the header away")
        drag(from: 0.4, to: 0.5)
        _ = picture("header-3-pulled")
        XCTAssertTrue(settings.isHittable, "A short pull brings it back")
        app.webViews.buttons["Writing options"].firstMatch.tap()
        sleep(1)
        _ = picture("header-4-options")
        XCTAssertTrue(app.webViews.buttons["Find in entry"].firstMatch.exists)
        app.webViews.buttons["Close"].firstMatch.tap()
        settings.tap()
        XCTAssertTrue(app.webViews.staticTexts["Daily word goal"].firstMatch.waitForExistence(timeout: 10))
        _ = picture("header-5-settings")
    }
}
