import XCTest

// Takes the App Store pictures: opens the simulator's debug app with an invented
// journal and follows a list of steps. Simulator only. Like the force quits, it
// empties the journal of the debug app first. ios/pictures.sh runs it.
//
// STEPS names the list, SEED a folder with a journal, PICTURES where the pictures
// go. A step is a word and what it needs, and "== name" starts a new part with the
// app opened again. A part that fails leaves a picture and its elements, and the
// next one goes on.
@MainActor
final class PictureTests: XCTestCase {
    private struct Failed: Error, CustomStringConvertible { let description: String }
    private let app = XCUIApplication()
    private var environment: [String: String] { ProcessInfo.processInfo.environment }
    private var library: URL!
    private var journal: URL { library.appending(path: "Application Support/Wordhoard") }

    override func setUp() async throws {
        continueAfterFailure = true
        #if !targetEnvironment(simulator)
        throw XCTSkip("Only on a simulator.")
        #endif
        guard environment["STEPS"] != nil else { throw XCTSkip("Run it with ios/pictures.sh.") }
        app.launchArguments = ["-lockEnabled", "NO", "-dailyReminder", "NO", "-AppleLanguages", "(en-US)", "-AppleLocale", "en_US"]
        app.launch()
        app.terminate()
        let all = URL(filePath: NSHomeDirectory()).deletingLastPathComponent()
        library = try XCTUnwrap(try FileManager.default.contentsOfDirectory(at: all, includingPropertiesForKeys: nil).first {
            NSDictionary(contentsOf: $0.appending(component: ".com.apple.mobile_container_manager.metadata.plist"))?["MCMMetadataIdentifier"] as? String
                == "com.simonilincev.wordhoard.dev"
        }).appending(component: "Library")
        XCTAssertTrue(journal.path.contains("/CoreSimulator/Devices/"))
        for folder in [journal, library.appending(component: "WebKit")] { try? FileManager.default.removeItem(at: folder) }
        try FileManager.default.copyItem(at: URL(filePath: try XCTUnwrap(environment["SEED"])), to: journal)
    }

    override func tearDown() async throws {
        app.terminate()
        guard library != nil else { return }
        for folder in [journal, library.appending(component: "WebKit")] { try? FileManager.default.removeItem(at: folder) }
    }

    func testPictures() throws {
        let list = URL(filePath: try XCTUnwrap(environment["STEPS"]))
        var part = "", skip = false, number = 0, quiet = 0.0
        while true {
            let lines = try String(contentsOf: list, encoding: .utf8).components(separatedBy: "\n").dropLast()
            guard number < lines.count else {
                // FOLLOW=120 waits that many seconds for more steps in the file, to try them out.
                if quiet >= Double(environment["FOLLOW"] ?? "") ?? 0 { break }
                usleep(500_000); quiet += 0.5
                continue
            }
            let line = lines[number].trimmingCharacters(in: .whitespaces)
            number += 1; quiet = 0
            if line == "end" { break }
            if line.isEmpty || line.hasPrefix("#") { continue }
            if line.hasPrefix("== ") {
                part = String(line.dropFirst(3))
                skip = environment["ONLY"].map { only in !only.split(separator: ",").contains { part.hasPrefix($0) } } ?? false
                if skip { continue }
                app.terminate()
                app.launch()
                _ = app.webViews.firstMatch.waitForExistence(timeout: 60)
                sleep(3)
                continue
            }
            if skip { continue }
            do { try take(line); print("done", line) } catch {
                XCTFail("\(part), line \(number), \(line): \(error)")
                try? picture("failed-" + part)
                try? app.debugDescription.write(to: file("failed-" + part + ".txt"), atomically: true, encoding: .utf8)
                skip = environment["FOLLOW"] == nil
            }
        }
    }

    private func take(_ step: String) throws {
        let word = String(step.prefix { $0 != " " }), rest = String(step.dropFirst(word.count + 1))
        let numbers = rest.split(separator: " ").compactMap { Double($0) }
        switch word {
        case "tap": try reach(rest).tap()
        // A place on the screen, in points.
        case "tapat": point(numbers[0], numbers[1]).tap()
        case "wait": if !find(rest).waitForExistence(timeout: 90) { throw Failed(description: "not there") }
        case "gone": if !find(rest).waitForNonExistence(timeout: 90) { throw Failed(description: "still there") }
        case "sleep": usleep(UInt32(numbers[0] * 1_000_000))
        case "type": app.typeText(rest)
        case "return": app.typeText("\n")
        case "keyboard": if !app.keyboards.keys.firstMatch.waitForExistence(timeout: 20) { throw Failed(description: "no keyboard") }
        case "turn":
            XCUIDevice.shared.orientation = rest == "sideways" ? .landscapeLeft : .portrait
            sleep(2)
        // Scrolls until the element is this far from the top: place 300 Hail
        case "place":
            let top = numbers[0], name = String(rest.drop { $0 != " " }.dropFirst())
            // Each look at a whole novel takes seconds, so go all the way before the next one.
            // On a busy Mac the page now and then doesn't follow the finger, or slides on.
            for _ in 0..<8 {
                let off = find(name).frame.minY - top
                if abs(off) < 2 { break }
                scroll(all: off)
                sleep(1)
            }
        case "scroll": scroll(all: numbers[0])
        // Moves the finger up or down from a place, for a list inside the page: drag 200 520 -250
        case "drag": point(numbers[0], numbers[1]).press(forDuration: 0.05, thenDragTo: point(numbers[0], numbers[1] + numbers[2]), withVelocity: 200, thenHoldForDuration: 0.5)
        // Chooses in a menu that iOS draws: choose Paper = Night
        case "choose":
            let parts = rest.components(separatedBy: " = ")
            let menu = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ AND elementType IN %@", parts[0],
                [XCUIElement.ElementType.popUpButton, .comboBox, .button, .textField, .other].map { NSNumber(value: $0.rawValue) })).firstMatch
            try reach(menu).tap()
            let choice = app.buttons[parts[1]].firstMatch
            if !choice.waitForExistence(timeout: 10) { throw Failed(description: "no \(parts[1])") }
            choice.tap()
        case "dark": XCUIDevice.shared.appearance = .dark; sleep(1)
        case "light": XCUIDevice.shared.appearance = .light; sleep(1)
        case "picture": try picture(rest)
        case "tree": try app.debugDescription.write(to: file(rest + ".txt"), atomically: true, encoding: .utf8)
        default: throw Failed(description: "unknown step")
        }
    }

    private func file(_ name: String) throws -> URL {
        let folder = URL(filePath: try XCTUnwrap(environment["PICTURES"]))
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appending(component: name)
    }
    private func picture(_ name: String) throws { try XCUIScreen.main.screenshot().pngRepresentation.write(to: file(name + ".png")) }
    private func point(_ x: Double, _ y: Double) -> XCUICoordinate {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y))
    }
    private func scroll(all: Double) {
        var left = all
        while abs(left) > 1 {
            let part = max(-300, min(300, left))
            scroll(part)
            left -= part
        }
    }
    // In the margin, but not at the right edge, where the scroll bar would follow the finger
    // the other way. Holds still at the end, so that nothing slides on.
    private func scroll(_ by: Double) {
        let size = app.frame.size, step = max(-size.height * 0.35, min(size.height * 0.35, by)), middle = size.height * 0.5, x = size.width > 700 ? size.width - 40 : 12
        // iOS doesn't move the page for the first ten points or so.
        let slack = step > 0 ? 10.0 : -10.0
        point(x, middle + (step + slack) / 2).press(forDuration: 0.05, thenDragTo: point(x, middle - (step + slack) / 2), withVelocity: 300, thenHoldForDuration: 0.4)
        usleep(400_000)
    }

    // The exact name first, then one that starts with it, such as a chapter with its length.
    private func find(_ name: String) -> XCUIElement {
        for types in [[XCUIElement.ElementType.button, .link, .switch, .checkBox, .tab, .disclosureTriangle], [.staticText, .textView, .textField]] {
            for format in ["label == %@", "label BEGINSWITH %@"] {
                let found = app.descendants(matching: .any).matching(NSPredicate(format: format + " AND elementType IN %@", name,
                    types.map { NSNumber(value: $0.rawValue) })).firstMatch
                if found.exists { return found }
            }
        }
        return app.buttons[name].firstMatch
    }
    private func reach(_ name: String) throws -> XCUIElement {
        let end = ContinuousClock.now + .seconds(20)
        while !find(name).exists, .now < end { usleep(300_000) }
        return try reach(find(name))
    }
    private func reach(_ element: XCUIElement) throws -> XCUIElement {
        let end = ContinuousClock.now + .seconds(60)
        while !element.isHittable, .now < end { scroll(element.exists && element.frame.minY < 120 ? -300 : 300) }
        if !element.isHittable { throw Failed(description: "out of reach") }
        return element
    }
}
