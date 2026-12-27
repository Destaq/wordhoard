import XCTest

// iOS opens a menu that gets focus from the page. Going to a manuscript's
// statistics, or choosing in a menu there, must not leave one open. Simulator
// only. It empties the journal of the debug app first. SEED is a folder with a
// journal to start from, and WORK the title of a manuscript in it.
//   SEED=<folder> TEST_RUNNER_WORK="The Glass Orchard" ios/force-quit.sh <simulator> MenuTests/testMenusStayClosed
@MainActor
final class MenuTests: XCTestCase {
    private let app = XCUIApplication()
    private var environment: [String: String] { ProcessInfo.processInfo.environment }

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
    override func tearDown() async throws { app.terminate() }

    private func picture(_ name: String) {
        guard let folder = environment["PICTURES"] else { return }
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(component: name + ".png"))
    }
    private func tap(_ element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: 30), app.debugDescription)
        for _ in 0..<12 where !element.isHittable { app.swipeUp(velocity: .slow) }
        element.tap()
    }
    // The choices of an open menu are iOS's own buttons, outside the page.
    private func choice(_ name: String) -> XCUIElement { app.collectionViews.buttons[name].firstMatch }

    func testMenusStayClosed() throws {
        let page = app.webViews, work = environment["WORK"] ?? "The Glass Orchard"
        app.launch()
        tap(page.buttons["Library"].firstMatch)
        sleep(3)
        picture("library")
        let order = page.descendants(matching: .any).matching(NSPredicate(format: "label == 'Sort by'")).firstMatch
        tap(order)
        XCTAssertTrue(choice("Title A to Z").waitForExistence(timeout: 10), app.debugDescription)
        picture("library-menu")
        choice("Title A to Z").tap()
        sleep(2)
        picture("library-title")

        tap(page.buttons["Stats"].firstMatch)
        sleep(3)
        tap(page.buttons.matching(NSPredicate(format: "label CONTAINS %@", work)).firstMatch)
        sleep(4)
        picture("stats")
        XCTAssertFalse(choice("Entire journal").exists, "The menu of writings opened by itself.")

        tap(page.descendants(matching: .any).matching(NSPredicate(format: "label == 'Writing' AND value != ''")).firstMatch)
        XCTAssertTrue(choice("Entire journal").waitForExistence(timeout: 10), app.debugDescription)
        picture("stats-menu")
        choice("Entire journal").tap()
        sleep(4)
        picture("stats-chosen")
        XCTAssertFalse(choice("Entire journal").exists, "The menu of writings opened again.")
    }
}
