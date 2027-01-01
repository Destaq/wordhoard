import XCTest

// Where the pages start in the app itself, with the real status bar, camera and
// WebKit. Simulator only. It empties the journal of the debug app first. SEED is
// a folder with a journal to start from, with a manuscript called The Glass
// Orchard. PICTURES=<folder> keeps a picture of every page.
//   SEED=<folder> ios/force-quit.sh <simulator> LayoutTests/testPagesStartHigh
@MainActor
final class LayoutTests: XCTestCase {
    private let app = XCUIApplication()
    private var environment: [String: String] { ProcessInfo.processInfo.environment }
    private var hide: XCUIElement { app.buttons["hide-keyboard"] }
    private let pages = ["Library", "Stats", "Badges", "Settings"]

    override func setUp() async throws {
        continueAfterFailure = false
        #if !targetEnvironment(simulator)
        throw XCTSkip("Only on a simulator.")
        #endif
        guard let seed = environment["SEED"] else { throw XCTSkip("Needs SEED.") }
        app.launchArguments = ["-lockEnabled", "NO", "-dailyReminder", "NO"]
        app.launch()
        app.terminate()
        let all = URL(filePath: NSHomeDirectory()).deletingLastPathComponent(), files = FileManager.default
        let mine = try files.contentsOfDirectory(at: all, includingPropertiesForKeys: nil).first {
            NSDictionary(contentsOf: $0.appending(component: ".com.apple.mobile_container_manager.metadata.plist"))?["MCMMetadataIdentifier"] as? String
                == "com.simonilincev.wordhoard.dev"
        }
        let library = try XCTUnwrap(mine).appending(component: "Library"), home = library.appending(path: "Application Support/Wordhoard")
        for folder in [home, library.appending(component: "WebKit")] { try? files.removeItem(at: folder) }
        try files.createDirectory(at: home, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        for file in try files.contentsOfDirectory(at: URL(filePath: seed), includingPropertiesForKeys: nil) {
            try files.copyItem(at: file, to: home.appending(component: file.lastPathComponent))
        }
    }
    override func tearDown() async throws {
        XCUIDevice.shared.orientation = .portrait
        app.terminate()
    }

    private func picture(_ name: String) {
        guard let folder = environment["PICTURES"] else { return }
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(component: name + ".png"))
    }
    private func button(_ name: String) -> XCUIElement { app.webViews.buttons[name].firstMatch }
    private func tap(_ element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: 30), app.debugDescription)
        element.tap()
    }

    private func titleFrame(_ page: String) -> CGRect? {
        app.webViews.staticTexts.matching(identifier: page).allElementsBoundByIndex.map(\.frame).filter { $0.height > 20 }.min { $0.minY < $1.minY }
    }

    // Writing opens at the caret. Go back to the header. Behind the time and the
    // battery a tap on a tab would only scroll up, so it has to be below them.
    private func scrollUp() {
        let isPhone = UIDevice.current.userInterfaceIdiom == .phone
        let top: CGFloat = !isPhone ? 20 : XCUIDevice.shared.orientation == .portrait ? 47 : 0
        if button("Write").frame.minY >= top { return }
        for _ in 0..<4 {
            app.webViews.firstMatch.swipeDown(velocity: .fast)
            sleep(2)
            if button("Write").frame.minY >= top { return }
        }
        XCTFail("The header doesn't come back.")
    }

    func testPagesStartHigh() throws {
        for size in ["L", "AccessibilityXXXL"] {
            app.terminate()
            app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategory" + size]
            app.launch()
            XCTAssertTrue(app.webViews.textViews.firstMatch.waitForExistence(timeout: 60), app.debugDescription)
            if size == "L", let paper = environment["PAPER"] {
                tap(button("Settings"))
                let choice = button("Paper")
                XCTAssertTrue(choice.waitForExistence(timeout: 30), app.debugDescription)
                for _ in 0..<30 where !choice.isHittable { app.swipeUp(velocity: .slow) }
                choice.tap()
                tap(app.buttons[paper].firstMatch)
                for _ in 0..<30 where !button("Write").isHittable { app.swipeDown() }
                tap(button("Write"))
            }
            for side in [false, true] {
                XCUIDevice.shared.orientation = side ? .landscapeLeft : .portrait
                sleep(3)
                let name = "\(size)-\(side ? "side" : "upright")-"
                // Most of a phone on its side is the header in large text.
                let limit: CGFloat = size == "L" ? 100 : 150
                picture(name + "First")
                scrollUp()
                for page in pages {
                    tap(button(page))
                    sleep(3)
                    picture(name + page)
                    var title = titleFrame(page)
                    if title == nil { // Opened later than the picture, or not at all.
                        sleep(5)
                        picture(name + page + "-late")
                        title = titleFrame(page)
                    }
                    XCTAssertNotNil(title, page + " doesn't open")
                    let header = button(page).frame
                    XCTAssertGreaterThanOrEqual(header.height, 43.9, page)
                    if let title {
                        print("LAYOUT", name + page, header, title)
                        XCTAssertLessThan(title.minY - header.maxY, limit, page)
                    }
                }
                let text = app.webViews.textViews.firstMatch
                tap(button("Write"))
                if !text.waitForExistence(timeout: 15) { // A slow simulator can lose a tap.
                    print("LAYOUT a tap went nowhere")
                    tap(button("Write"))
                }
                sleep(2)
                scrollUp()
                picture(name + "Today")
                print("LAYOUT", name + "Today", text.frame)
                text.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0)).withOffset(CGVector(dx: 0, dy: 12)).tap()
                XCTAssertTrue(hide.waitForExistence(timeout: 10), app.debugDescription)
                // The bar comes first. The page makes room once the keys are up.
                XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10), "no keys")
                sleep(3)
                picture(name + "Today-keyboard")
                XCTAssertLessThan(text.frame.minY, hide.frame.minY - 40, "The keys cover the writing.")
                hide.tap()
                XCTAssertTrue(hide.waitForNonExistence(timeout: 10))
                tap(button("Library"))
                tap(app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'The Glass Orchard'")).firstMatch)
                sleep(4)
                scrollUp()
                picture(name + "Manuscript")
            }
        }
    }
}
