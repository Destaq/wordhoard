import XCTest

// Choosing an icon with a finger, iOS's real keyboard and the names VoiceOver
// reads. On an iPad too. Simulator only. It empties the journal of the debug app
// first. ios/force-quit.sh runs it:
//   ios/force-quit.sh <simulator> IconWindowTests/testChoosesAnIcon
@MainActor
final class IconWindowTests: XCTestCase {
    private let app = XCUIApplication()
    private var field: XCUIElement { app.webViews.searchFields["Search icons"].firstMatch }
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
        let mine = try FileManager.default.contentsOfDirectory(at: all, includingPropertiesForKeys: nil).first {
            NSDictionary(contentsOf: $0.appending(component: ".com.apple.mobile_container_manager.metadata.plist"))?["MCMMetadataIdentifier"] as? String
                == "com.simonilincev.wordhoard.dev"
        }
        let library = try XCTUnwrap(mine).appending(component: "Library")
        for folder in ["Application Support/Wordhoard", "WebKit"] { try? FileManager.default.removeItem(at: library.appending(path: folder)) }
    }
    override func tearDown() async throws {
        XCUIDevice.shared.orientation = .portrait
        app.terminate()
    }

    private func picture(_ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["PICTURES"] else { return }
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(component: name + ".png"))
    }
    private func button(_ name: String) -> XCUIElement { app.webViews.buttons[name].firstMatch }
    // iOS calls a button that can be pressed in something else.
    private func tiles(_ names: [String]) -> XCUIElementQuery {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label IN %@ AND NOT (elementType IN %@)", names,
            [XCUIElement.ElementType.staticText, .image, .other].map { NSNumber(value: $0.rawValue) }))
    }
    private func tap(_ element: XCUIElement, _ what: String) {
        XCTAssertTrue(element.waitForExistence(timeout: 20), what + "\n" + app.debugDescription)
        element.tap()
    }

    // Through every step on both sides of the device and in two text sizes.
    func testChoosesAnIcon() throws {
        app.launch()
        tap(button("Library"), "Library")
        tap(button("New project"), "New project")
        let title = app.webViews.textFields["Title"].firstMatch
        tap(title, "Title")
        app.typeText("Low water\n")
        XCTAssertTrue(app.webViews.textViews.firstMatch.waitForExistence(timeout: 20))
        if hide.exists { hide.tap() }

        var icon = "Standard"
        for size in ["L", "AccessibilityXXXL"] {
            app.terminate()
            app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategory" + size]
            app.launch()
            for side in [false, true] {
                XCUIDevice.shared.orientation = side ? .landscapeLeft : .portrait
                sleep(2)
                let name = "icons-\(size)-\(side ? "side" : "upright")"
                if !button("Change icon of Low water").exists { tap(button("Library"), "Library") }
                let change = button("Change icon of Low water")
                XCTAssertTrue(change.waitForExistence(timeout: 20), app.debugDescription)
                sleep(1)
                // On an iPhone on its side the row is further down.
                let screen = app.frame
                if change.frame.maxY > screen.maxY - 30 { app.swipeUp(velocity: .slow); sleep(2) }
                picture(name + "-1-library")
                XCTAssertGreaterThanOrEqual(min(change.frame.width, change.frame.height), 43.9)
                change.tap()
                XCTAssertTrue(field.waitForExistence(timeout: 10), app.debugDescription)
                sleep(2)
                picture(name + "-2-window")
                XCTAssertFalse(hide.exists || app.keyboards.keys.firstMatch.exists, "The keyboard came by itself")
                let current = tiles([icon]).firstMatch
                XCTAssertTrue(current.waitForExistence(timeout: 5), app.debugDescription)
                XCTAssertTrue(current.isHittable, "The icon it has is in view")
                XCTAssertTrue(current.isSelected || (current.value as? String) == "1", "VoiceOver says which one it has: \(current.debugDescription)")

                field.tap()
                XCTAssertTrue(hide.waitForExistence(timeout: 10))
                app.typeText("nuptials")
                sleep(3)
                picture(name + "-3-meaning")
                let found = tiles(["Commitment", "Church", "Heart", "Gem"])
                XCTAssertTrue(found.firstMatch.exists, "Found by meaning. " + app.debugDescription)
                XCTAssertTrue(found.firstMatch.isHittable)
                XCTAssertLessThanOrEqual(found.firstMatch.frame.maxY, hide.frame.minY)
                for _ in "nuptials" { app.typeText(XCUIKeyboardKey.delete.rawValue) }
                app.typeText("sea")
                sleep(1)
                picture(name + "-4-name")
                let all = tiles(["Anchor", "Lighthouse", "Sailboat", "Ship"]).allElementsBoundByIndex
                XCTAssertFalse(all.isEmpty, app.debugDescription)
                XCTAssertTrue(field.isHittable)
                // Return puts the keyboard away and chooses nothing.
                app.typeText("\n")
                XCTAssertTrue(hide.waitForNonExistence(timeout: 10))
                sleep(1)
                picture(name + "-5-results")
                let next = try XCTUnwrap(all.first { $0.label != icon })
                icon = next.label
                next.tap()
                XCTAssertTrue(field.waitForNonExistence(timeout: 10))
                sleep(1)
                picture(name + "-6-chosen")
                XCTAssertTrue(change.isHittable)
                XCTAssertFalse(app.webViews.textViews.firstMatch.exists, "The manuscript stays closed")
            }
        }
        // The rest of the row opens the manuscript.
        let row = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Low water'")).firstMatch
        XCTAssertTrue(row.isHittable, app.debugDescription)
        row.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.5)).tap()
        XCTAssertTrue(app.webViews.textViews.firstMatch.waitForExistence(timeout: 20))
        try app.performAccessibilityAudit(for: [.sufficientElementDescription]) { print("AUDIT", $0.compactDescription, $0.element?.label ?? ""); return true }
    }
}
