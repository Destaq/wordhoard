import SQLite3
import XCTest

// Types invented writing with the keyboard, kills the app without leaving it
// first, and compares what is left with what was typed, letter by letter.
// Simulator only: it reads the app's files from outside and kills its process.
// It deletes the journal of the simulator's debug app before every test.
//
// ios/force-quit.sh runs it. KILLS sets the number of kills per test.
@MainActor
final class ForceQuitTests: XCTestCase {
    private let app = XCUIApplication()
    private var library: URL! // The app's Library folder.
    private var home: URL!
    nonisolated(unsafe) private var expectingDeath = false
    nonisolated(unsafe) private var crashes = false
    private var environment: [String: String] { ProcessInfo.processInfo.environment }
    // Whatever the simulator's own settings say. LockTests covers the lock.
    private let unlocked = ["-lockEnabled", "NO"]
    private var kills: Int { environment["KILLS"].flatMap(Int.init) ?? 6 }

    override func setUp() async throws {
        continueAfterFailure = false
        #if !targetEnvironment(simulator)
        throw XCTSkip("Only on a simulator.")
        #endif
        app.launchArguments = unlocked
        app.launch()
        app.terminate()
        library = try container().appending(component: "Library")
        home = library.appending(path: "Application Support/Wordhoard")
        if let volume = environment["VOLUME"] {
            try? FileManager.default.removeItem(at: home)
            try FileManager.default.createSymbolicLink(at: home, withDestinationURL: URL(filePath: volume))
            home = URL(filePath: volume)
        }
        try clear()
    }

    override func tearDown() async throws {
        app.terminate()
        guard environment["VOLUME"] != nil, library != nil else { return }
        try FileManager.default.removeItem(at: library.appending(path: "Application Support/Wordhoard"))
    }

    // XCTest reports a killed app as a failure, in the middle of typing too.
    override func record(_ issue: XCTIssue) {
        // It reports a crash later, when the next round has already begun.
        if !expectingDeath, !(crashes && issue.compactDescription.hasSuffix(" crashed")) { super.record(issue) }
    }

    // MARK: The app from outside

    private func container() throws -> URL {
        let all = URL(filePath: NSHomeDirectory()).deletingLastPathComponent()
        for folder in try FileManager.default.contentsOfDirectory(at: all, includingPropertiesForKeys: nil) {
            let info = NSDictionary(contentsOf: folder.appending(component: ".com.apple.mobile_container_manager.metadata.plist"))
            if info?["MCMMetadataIdentifier"] as? String == "com.simonilincev.wordhoard.dev" { return folder }
        }
        throw XCTSkip("The app has no container.")
    }

    // Empties the folder but keeps it, since it can be a small disk image.
    private func clear() throws {
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        for name in try FileManager.default.contentsOfDirectory(atPath: home.path) where !name.hasPrefix(".") {
            try FileManager.default.removeItem(at: home.appending(component: name))
        }
        try emptyPageStorage()
        if let seed = environment["SEED"] {
            for file in try FileManager.default.contentsOfDirectory(at: URL(filePath: seed), includingPropertiesForKeys: nil) {
                try FileManager.default.copyItem(at: file, to: home.appending(component: file.lastPathComponent))
            }
        }
    }

    // What iOS may do at any time. Only the app's own files are left.
    private func emptyPageStorage() throws {
        let page = library.appending(component: "WebKit")
        if FileManager.default.fileExists(atPath: page.path) { try FileManager.default.removeItem(at: page) }
    }

    // Never a process outside this simulator: the Mac app has the same name.
    private func process() throws -> pid_t {
        let pid = try XCTUnwrap(app.value(forKey: "processID") as? Int32)
        typealias Path = @convention(c) (Int32, UnsafeMutableRawPointer, UInt32) -> Int32
        let symbol = try XCTUnwrap(dlsym(UnsafeMutableRawPointer(bitPattern: -2), "proc_pidpath"))
        var path = [CChar](repeating: 0, count: 4096)
        _ = unsafeBitCast(symbol, to: Path.self)(pid, &path, 4096)
        let name = String(decoding: path.prefix { $0 != 0 }.map(UInt8.init), as: UTF8.self), device = try XCTUnwrap(environment["SIMULATOR_UDID"])
        XCTAssertTrue(name.contains("/CoreSimulator/Devices/\(device)/") && name.hasSuffix("/Wordhoard.app/Wordhoard"), name)
        return pid
    }

    private func open() {
        expectingDeath = false
        app.launch()
        XCTAssertTrue(page.waitForExistence(timeout: 60))
    }
    private var page: XCUIElement { app.webViews.textViews.firstMatch }

    // MARK: What is left

    private struct Left {
        var journal = "", drafts: [String] = [], damaged = 0
        var interrupted = false // SQLite left an unfinished transaction.
    }

    // Reads copies, so the app finds its files exactly as the kill left them.
    private func left() throws -> Left {
        var left = Left()
        let copy = FileManager.default.temporaryDirectory.appending(component: UUID().uuidString)
        try FileManager.default.createDirectory(at: copy, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: copy) }
        for name in ["journal.sqlite3", "journal.sqlite3-journal", "journal.sqlite3-wal"] {
            let file = home.appending(component: name)
            guard FileManager.default.fileExists(atPath: file.path) else { continue }
            try FileManager.default.copyItem(at: file, to: copy.appending(component: name))
            if name.hasSuffix("-journal") { left.interrupted = true }
        }
        var db: OpaquePointer?, statement: OpaquePointer?
        XCTAssertEqual(sqlite3_open(copy.appending(component: "journal.sqlite3").path, &db), SQLITE_OK)
        defer { sqlite3_close(db) }
        let source = environment["SEED"] == nil ? "SELECT json_extract(body,'$.text') FROM entries ORDER BY day DESC LIMIT 1" :
            "SELECT json_extract(body,'$.chapters[0].text') FROM projects"
        XCTAssertEqual(sqlite3_prepare_v2(db, source, -1, &statement, nil), SQLITE_OK)
        if sqlite3_step(statement) == SQLITE_ROW, let text = sqlite3_column_text(statement, 0) { left.journal = String(cString: text) }
        sqlite3_finalize(statement)

        let folder = home.appending(component: "recovery")
        for name in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] where name.hasSuffix(".json") {
            let file = try JSONSerialization.jsonObject(with: Data(contentsOf: folder.appending(component: name))) as? [String: Any]
            let json = (file?["json"] as? String).flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) } as? [String: Any]
            let chapter = ((json?["project"] as? [String: Any])?["chapters"] as? [[String: Any]])?.first
            if let text = (chapter?["text"] ?? (json?["entry"] as? [String: Any])?["text"]) as? String { left.drafts.append(text) }
            else { left.damaged += 1 }
        }
        return left
    }

    // MARK: Typing until the kill

    private static let sentences = [
        "The tide went out before anyone woke and the harbour smelled of rope. ",
        "Ilse counted four boats where there had been five, then counted again. ",
        "Nobody at the cafe would say whose it was or when it had left the quay. ",
        "By noon the wind had turned and the gulls sat with their backs to it. ",
    ]

    // Types a few letters at a time and notes when each was in the page.
    private struct Typed { var text: String, times: [(length: Int, at: ContinuousClock.Instant)] = [] }
    private func type(_ part: String, _ typed: inout Typed) {
        app.typeText(part)
        guard !expectingDeath || app.state == .runningForeground else { return }
        typed.text += part
        typed.times.append((typed.text.count, .now))
    }

    // Kills the app from another thread after a delay, also in the middle of
    // typeText. Returns the moment it died.
    // With midSave, the delay starts when SQLite opens its rollback journal,
    // which it deletes as the last step of a save.
    private func kill(_ signal: Int32 = SIGKILL, after delay: Duration, midSave: Bool = false) throws -> Task<ContinuousClock.Instant, any Error> {
        let pid = try process()
        expectingDeath = true
        continueAfterFailure = true
        let transaction = home.appending(component: "journal.sqlite3-journal").path
        return Task.detached(priority: .high) {
            let start = ContinuousClock.now
            while midSave, access(transaction, F_OK) != 0, .now - start < .seconds(10) { usleep(50) }
            let from = ContinuousClock.now
            while from.duration(to: .now) < delay { if delay > .milliseconds(20) { usleep(1000) } }
            let now = ContinuousClock.now
            Darwin.kill(pid, signal)
            return now
        }
    }

    private struct Result { let saved: Bool, interrupted: Bool, lostAge: Duration, behind: Int, asked: Bool }

    // Everything typed more than a second before the kill must be there, whole
    // and in order. Then the app must give it back.
    private func check(_ start: String, _ typed: Typed, _ died: ContinuousClock.Instant, wipe: Bool) throws -> Result {
        let left = try left(), all = start + Self.sentences.joined() + Self.sentences.joined()
        XCTAssertEqual(left.damaged, 0)
        var best = left.journal
        for draft in left.drafts where draft.count > best.count { best = draft }
        XCTAssertTrue(all.hasPrefix(best), "Not what was typed: \(best)")
        XCTAssertTrue(all.hasPrefix(left.journal))
        let safe = typed.times.last { died - $0.at >= .seconds(1) }?.length ?? start.count
        XCTAssertGreaterThanOrEqual(best.count, safe, "Lost words typed over a second before the kill: \(typed.text.suffix(60)) | \(best.suffix(40))")
        let firstLost = typed.times.first { $0.length > best.count }

        if wipe { try emptyPageStorage() }
        open()
        // The browser's own copy, if it is still there, can be a few letters
        // newer than the file. It must never be older or different.
        let line = app.buttons["Show"]
        var given = left.journal, asked = false
        if line.waitForExistence(timeout: best != left.journal ? 20 : 2) {
            XCTAssertTrue(best != left.journal || !wipe, "Offered words that are already saved")
            line.tap()
            // A save can reach the journal just before the kill, while the page
            // already has newer letters and never hears of it. The app then
            // sees two versions and asks which one to keep.
            let use = app.buttons["Use the unsaved words"], replace = app.buttons["Replace the saved version"].firstMatch
            if !use.waitForExistence(timeout: 5) {
                XCTAssertTrue(replace.exists, app.debugDescription)
                asked = true
            }
            (asked ? replace : use).tap()
            let end = ContinuousClock.now + .seconds(20)
            repeat { usleep(200_000); given = try self.left().journal } while given == left.journal && .now < end
            XCTAssertGreaterThan(given.count, left.journal.count)
        }
        if wipe { XCTAssertEqual(given, best) }
        XCTAssertTrue(given.hasPrefix(best) && all.hasPrefix(given), "Got back: \(given.suffix(60)) | \(best.suffix(60))")
        return Result(saved: best == left.journal, interrupted: left.interrupted,
                      lostAge: firstLost.map { died - $0.at } ?? .zero, behind: given.count - best.count, asked: asked)
    }

    private func report(_ name: String, _ results: [Result]) {
        let lost = results.map(\.lostAge).max() ?? .zero
        print("FORCE QUIT \(name): \(results.count) kills, \(results.filter { !$0.saved }.count) needed the draft, "
              + "\(results.filter(\.interrupted).count) broke off a save, \(results.filter(\.asked).count) asked which version to keep, oldest letter lost was typed \(lost) before the kill. "
              + "Where the browser kept its own copy too, the file was at most \(results.map(\.behind).max() ?? 0) letters behind it")
    }

    private func write(_ name: String, signals: [Int32] = [SIGKILL], delay: (Int) -> Duration, midSave: Bool = false) throws {
        var results: [Result] = []
        for round in 0..<kills {
            try clear()
            open()
            if environment["SEED"] != nil { openBook() }
            let start = try left().journal
            page.tap()
            var typed = Typed(text: start)
            var rest = Self.sentences.joined()[...]
            func next(_ count: Int) -> String { defer { rest = rest.dropFirst(count) }; return String(rest.prefix(count)) }
            // A first save, so the journal has an older version to go back to.
            type(next(24), &typed)
            usleep(900_000)
            type(next(7), &typed)
            if midSave { usleep(1_500_000) }
            let death = try kill(signals[round % signals.count], after: delay(round), midSave: midSave)
            if midSave { type(next(5), &typed) }
            // A few letters at a time, or without a rest between them.
            // Twelve at most: XCTest goes on typing into an app that is gone,
            // slowly enough to use up all the time a test has.
            if !midSave { while app.state == .runningForeground, !rest.isEmpty { type(next(round % 4 < 2 ? 3 : 12), &typed) } }
            let died = try waitForDeath(death)
            results.append(try check(start, typed, died, wipe: round % 2 == 0))
            app.terminate()
        }
        report(name, results)
    }

    private func waitForDeath(_ death: Task<ContinuousClock.Instant, any Error>) throws -> ContinuousClock.Instant {
        let done = expectation(description: "killed")
        nonisolated(unsafe) var moment: ContinuousClock.Instant?
        Task { moment = try? await death.value; done.fulfill() }
        wait(for: [done], timeout: 60)
        XCTAssertTrue(app.wait(for: .notRunning, timeout: 20))
        expectingDeath = false
        continueAfterFailure = false
        return try XCTUnwrap(moment)
    }

    // MARK: Tests

    // The kill comes while the keys go down, usually in the middle of a word.
    func testWhileTyping() throws {
        try write("while typing", delay: { _ in .milliseconds(Int.random(in: 100...4000)) })
    }

    // Before, during and just after the moment the journal takes the words.
    func testDuringASave() throws {
        try write("during a save", delay: { .microseconds($0 * 400) }, midSave: true)
    }

    // A crash instead of a kill.
    func testCrash() throws {
        crashes = true
        try write("crash", signals: [SIGSEGV, SIGABRT], delay: { _ in .milliseconds(Int.random(in: 100...3000)) })
    }

    // A long invented novel in the journal (SEED), so each save takes longer.
    private func openBook() {
        app.buttons["Library"].tap()
        let book = app.buttons.containing(NSPredicate(format: "label CONTAINS 'The long shore'")).firstMatch
        XCTAssertTrue(book.waitForExistence(timeout: 30))
        book.tap()
        XCTAssertTrue(page.waitForExistence(timeout: 60))
    }

    // A small disk image stands in for the journal's folder (VOLUME), so the
    // test can fill it. Nothing else on the Mac runs out of room.
    private var ballast: URL { home.appending(component: "ballast") }
    private func room() -> Int {
        var info = statfs()
        XCTAssertEqual(statfs(home.path, &info), 0)
        return Int(info.f_bavail) * Int(info.f_bsize)
    }
    private func fill(leaving bytes: Int) throws {
        let fd = Darwin.open(ballast.path, O_WRONLY | O_CREAT | O_APPEND, 0o600)
        XCTAssertGreaterThanOrEqual(fd, 0)
        defer { close(fd) }
        let block = [UInt8](repeating: 7, count: 4096)
        while room() > bytes {
            if Darwin.write(fd, block, 4096) < 4096 { break }
            if room() < bytes + 200_000 { fsync(fd) }
        }
    }

    func testNearlyFullDevice() throws {
        guard environment["VOLUME"] != nil else { throw XCTSkip("Needs a small volume. See ios/force-quit.sh.") }
        var results: [Result] = []
        for round in 0..<kills {
            try clear()
            open()
            page.tap()
            var typed = Typed(text: "")
            type("The tide went out before ", &typed)
            sleep(2)
            XCTAssertEqual(try left().journal, typed.text)
            let bytes = [0, 4_096, 8_192, 16_384, 32_768, 400_000][round / 2 % 6]
            try fill(leaving: bytes)
            type("anyone woke and ", &typed)
            type("the harb", &typed)
            sleep(2)
            XCTAssertEqual(app.state, .runningForeground)
            // What the writer sees still has every letter, and so does a file.
            XCTAssertTrue((page.value as? String ?? "").contains("anyone woke and the harb"))
            let before = try left()
            XCTAssertTrue(before.journal == typed.text || before.drafts.contains(typed.text), "\(before)")
            if round < 12 { picture("full-\(bytes)") }
            if round % 2 == 0 {
                // With room again, the app saves the rest by itself.
                try FileManager.default.removeItem(at: ballast)
                let end = ContinuousClock.now + .seconds(20)
                while try left().journal != typed.text, .now < end { usleep(300_000) }
                XCTAssertEqual(try left().journal, typed.text)
                print("FORCE QUIT full device, \(bytes) bytes left: saved \(before.journal.count) of \(typed.text.count) letters, draft \(before.drafts.map(\.count)), all saved once there was room")
                app.terminate()
                continue
            }
            let died = try waitForDeath(try kill(after: .zero))
            print("FORCE QUIT full device, \(bytes) bytes left: saved \(before.journal.count) of \(typed.text.count) letters, draft \(before.drafts.map(\.count))")
            // It opens with the disk still full. Then there is room again.
            open()
            app.terminate()
            try FileManager.default.removeItem(at: ballast)
            results.append(try check("", typed, died, wipe: true))
            app.terminate()
        }
        report("on a nearly full device", results)
    }

    // The draft that the kill left is damaged as well.
    func testDamagedDraft() throws {
        var fromPage = 0, tried = 0
        for round in 0..<kills {
            var typed = Typed(text: ""), found = Left()
            for _ in 0..<10 where found.drafts.isEmpty {
                try clear()
                open()
                page.tap()
                typed = Typed(text: "")
                type("The tide went out before ", &typed)
                sleep(1)
                type("anyone woke", &typed)
                _ = try waitForDeath(try kill(after: .milliseconds(50)))
                found = try left()
            }
            guard !found.drafts.isEmpty else { throw XCTSkip("No kill left a draft.") }
            let folder = home.appending(component: "recovery")
            let name = try XCTUnwrap(FileManager.default.contentsOfDirectory(atPath: folder.path).first { $0.hasSuffix(".json") })
            let file = folder.appending(component: name)
            var bytes = try Data(contentsOf: file)
            switch round % 3 {
            case 0: bytes = bytes.prefix(bytes.count / 2)
            case 1: bytes = Data()
            default: for i in stride(from: 0, to: bytes.count, by: 5) { bytes[i] = 0xff }
            }
            try bytes.write(to: file)
            let wipe = round % 2 == 0
            if wipe { try emptyPageStorage() }
            open()
            // Nothing saved is touched, and the damaged file stays for later.
            let after = try left0()
            XCTAssertEqual(after, found.journal)
            XCTAssertEqual(try Data(contentsOf: file), bytes)
            let offered = app.buttons["Show"].waitForExistence(timeout: 5)
            XCTAssertFalse(wipe && offered)
            if !wipe { tried += 1; if offered { fromPage += 1 } }
            page.tap()
            app.typeText("X")
            sleep(2)
            XCTAssertEqual(try left0().count, found.journal.count + 1)
            app.terminate()
        }
        print("FORCE QUIT damaged draft: \(kills) files damaged, journal whole every time. The browser's own copy was still there \(fromPage) of \(tried) times")
    }
    private func left0() throws -> String {
        // The damaged file isn't JSON, so read only the journal.
        let folder = home.appending(component: "recovery"), aside = home.appending(component: "aside")
        try FileManager.default.moveItem(at: folder, to: aside)
        defer { try? FileManager.default.moveItem(at: aside, to: folder) }
        return try left().journal
    }

    // MARK: Looking at the bar

    private func picture(_ name: String) {
        guard let folder = environment["PICTURES"] else { return }
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(component: name + ".png"))
    }

    func testKeyboardBar() throws {
        for (theme, size) in [("White", "L"), ("Parchment", "L"), ("Night", "L"), ("Night", "AccessibilityXXXL"), ("White", "XS")] {
            app.launchArguments = unlocked + ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategory" + size]
            try clear()
            open()
            // A menu is a button on iOS 27 and has no type on older ones.
            let paper = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == 'Paper' AND elementType != %d",
                XCUIElement.ElementType.staticText.rawValue)).firstMatch
            for _ in 0..<5 where !paper.exists {
                app.buttons["Settings"].tap()
                _ = paper.waitForExistence(timeout: 5)
            }
            // Asked about something far off the screen, iOS 18 fails the test instead of saying no.
            for _ in 0..<30 where !(app.frame.contains(paper.frame) && paper.isHittable) {
                if paper.frame.minY < 100 { app.swipeDown(velocity: .slow) } else { app.swipeUp(velocity: .slow) }
            }
            paper.tap()
            let choice = app.buttons[theme].firstMatch
            XCTAssertTrue(choice.waitForExistence(timeout: 10))
            choice.tap()
            // A menu that is still closing takes the next tap.
            for _ in 0..<10 where choice.exists { sleep(1) }
            picture("settings-\(theme)-\(size)")
            for _ in 0..<30 where !app.buttons["Write"].firstMatch.isHittable { app.swipeDown() }
            app.buttons["Write"].firstMatch.tap()
            XCTAssertTrue(page.waitForExistence(timeout: 10))
            page.tap()
            app.typeText("The tide went out. ")
            sleep(1)
            for name in ["Undo", "Redo", "Italic", "Scene break", "hide-keyboard"] {
                let button = app.buttons[name]
                XCTAssertTrue(button.exists && button.isHittable == true, name)
                XCTAssertGreaterThanOrEqual(button.frame.height, 44)
                XCTAssertGreaterThanOrEqual(button.frame.width, 44)
            }
            XCTAssertFalse(app.buttons["Redo"].isEnabled)
            XCTAssertTrue(app.staticTexts["4 of 750 words today"].exists)
            app.buttons["Italic"].tap()
            app.typeText("Slowly")
            // VoiceOver reads the same thing.
            XCTAssertTrue(app.buttons["Italic"].isSelected)
            app.buttons["Italic"].tap()
            app.typeText(",")
            XCTAssertFalse(app.buttons["Italic"].isSelected)
            app.typeText(" she thought")
            app.buttons["Scene break"].tap()
            app.typeText("Morning")
            sleep(2)
            picture("bar-\(theme)-\(size)")
            var saved = try left().journal
            XCTAssertTrue(saved.contains("*Slowly*, she thought"), saved)
            app.buttons["Undo"].tap()
            app.buttons["Redo"].tap()
            app.typeText("!")
            sleep(2)
            saved = try left().journal
            XCTAssertTrue(saved.hasSuffix("Morning!"), saved)
            if size == "L", theme == "White" {
                try app.performAccessibilityAudit(for: [.hitRegion, .sufficientElementDescription, .elementDetection, .contrast]) { issue in
                    print("AUDIT", issue.compactDescription, issue.element?.label ?? "")
                    return !(["Undo", "Redo", "Italic", "Scene break", "Hide keyboard"].contains(issue.element?.label ?? ""))
                }
                XCUIDevice.shared.orientation = .landscapeLeft
                sleep(2)
                picture("bar-landscape")
                XCTAssertTrue(app.buttons["hide-keyboard"].isHittable)
                XCTAssertFalse(app.staticTexts["Saved locally"].exists)
                app.typeText("?")
                XCUIDevice.shared.orientation = .portrait
                sleep(2)
                XCTAssertTrue(try left().journal.hasSuffix("Morning!?"))
            }
            app.buttons["hide-keyboard"].tap()
            sleep(1)
            XCTAssertFalse(app.keyboards.firstMatch.exists)
            XCTAssertFalse(app.buttons["hide-keyboard"].exists)
            picture("hidden-\(theme)-\(size)")
            app.terminate()
        }
        // The next launch starts on the same paper, before the page is there.
        app.launchArguments = unlocked
    }

    // The find bar sits at the end of the page, so it shows whether the page
    // ends where the keyboard begins, however often that comes and goes.
    func testFindAboveTheKeyboard() throws {
        open()
        page.tap()
        app.typeText("The tide went out and the harbour smelled of rope. ")
        let field = app.webViews.textFields["Find"].firstMatch
        let hide = app.buttons["hide-keyboard"], close = app.webViews.buttons["Close find"].firstMatch
        func isClear(_ element: XCUIElement, _ what: String) {
            sleep(1)
            picture("find " + what)
            XCTAssertTrue(hide.isHittable, what)
            XCTAssertTrue(element.isHittable, what)
            XCTAssertLessThanOrEqual(element.frame.maxY, hide.frame.minY + 1, what)
            // The page knows about the keyboard, so its header has made room.
            XCTAssertFalse(app.buttons["Library"].firstMatch.exists, what)
        }
        func find() {
            if hide.exists { hide.tap(); sleep(1) }
            app.webViews.buttons["Writing options"].firstMatch.tap()
            let item = app.webViews.buttons["Find in entry"].firstMatch
            XCTAssertTrue(item.waitForExistence(timeout: 10))
            item.tap()
            XCTAssertTrue(field.waitForExistence(timeout: 10))
            if !hide.waitForExistence(timeout: 3) { field.tap() }
        }
        for round in 1...3 {
            find()
            app.typeText("tide")
            isClear(field, "opened \(round)")
            if round < 3 { close.tap(); page.tap() }
        }
        app.webViews.buttons["Replace and options"].firstMatch.tap()
        isClear(app.webViews.buttons["Replace all"].firstMatch, "replacing")
        hide.tap()
        XCUIDevice.shared.orientation = .landscapeLeft
        sleep(2)
        field.tap()
        isClear(field, "on its side")
        hide.tap()
        sleep(1)
        XCUIDevice.shared.orientation = .portrait
        sleep(2)
        // A keyboard that went away on its side must not count as open.
        XCTAssertTrue(app.buttons["Library"].firstMatch.isHittable)
        picture("find upright")
        field.tap()
        isClear(field, "upright again")
        XCUIDevice.shared.press(.home)
        sleep(2)
        app.activate()
        if !hide.waitForExistence(timeout: 5) { field.tap() }
        isClear(field, "after leaving")
    }

    // MARK: Selecting with a finger

    // One word per paragraph, so its middle is easy to find. Without the
    // keyboard, iOS brings it up for these but would select nothing.
    func testSelectingWithAFinger() throws {
        open()
        page.tap()
        app.typeText("Marigold\nHeather\n\nJuniper\nTansy")
        let hide = app.buttons["hide-keyboard"]
        func middle(_ word: String) -> XCUICoordinate {
            app.webViews.staticTexts[word].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        }
        func putAway() {
            hide.tap()
            // The header comes back and moves the page down, and then a badge shows.
            sleep(6)
        }
        func isWritten(_ text: String) throws {
            sleep(4)
            picture(text)
            XCTAssertEqual(try left().journal, text)
        }
        putAway()
        middle("Heather").doubleTap()
        sleep(2)
        app.typeText("Rowan")
        try isWritten("Marigold\nRowan\n\nJuniper\nTansy")
        putAway()
        middle("Juniper").press(forDuration: 1)
        sleep(2)
        app.typeText("Bracken")
        try isWritten("Marigold\nRowan\n\nBracken\nTansy")

        // Drag a handle over the empty line and cut.
        middle("Bracken").doubleTap()
        sleep(2)
        let word = app.webViews.staticTexts["Bracken"].firstMatch.frame, up = app.webViews.staticTexts["Rowan"].firstMatch.frame
        let screen = app.coordinate(withNormalizedOffset: .zero)
        screen.withOffset(CGVector(dx: word.minX - 1, dy: word.minY - 3))
            .press(forDuration: 0.1, thenDragTo: screen.withOffset(CGVector(dx: up.minX - 1, dy: up.minY - 3)), withVelocity: 150, thenHoldForDuration: 0.5)
        sleep(2)
        picture("dragged")
        app.typeText("Yarrow")
        try isWritten("Marigold\nYarrow\nTansy")
    }

    // The editor lets go of the selection for a moment when a line goes. iOS's
    // keyboard has to stay, and the next letters go where the caret stands.
    func testReturnDeleteAndUndoKeepTheKeyboard() throws {
        open()
        page.tap()
        let hide = app.buttons["hide-keyboard"], delete = XCUIKeyboardKey.delete.rawValue
        func stays(_ what: String) { XCTAssertTrue(hide.exists && hide.isHittable && app.keyboards.firstMatch.exists, what) }
        app.typeText("Marigold\nHeather")
        app.typeText(String(repeating: delete, count: "\nHeather".count))
        stays("Delete joined two paragraphs")
        app.typeText("s\n\nRowan\n")
        stays("Return")
        for name in ["Undo", "Redo"] {
            app.buttons[name].tap()
            stays(name)
        }
        app.typeText("Tansy")
        sleep(4)
        XCTAssertEqual(try left().journal, "Marigolds\n\nRowan\nTansy")
    }

    // The caret stands at the end, many screens away from the held word. The page
    // went to the caret, and what was typed next replaced a word nobody saw.
    func testHoldingAWordFarFromTheCaret() throws {
        open()
        page.tap()
        var lines = ["Marigold", "Heather", "Juniper"] + (1...70).map { "Line \($0)" }
        app.typeText(lines.joined(separator: "\n"))
        let hide = app.buttons["hide-keyboard"], screen = app.coordinate(withNormalizedOffset: .zero)
        func word(_ word: String) -> XCUIElement { app.webViews.staticTexts[word].firstMatch }
        // The second time words are still selected from before, and iOS would
        // stretch them down to the finger. It doesn't always tell when the finger
        // goes, and then its caret stays in sight and nothing is selected. A small
        // iPhone with iOS 18 or 26 does that the first time as well.
        for (old, new) in [("Heather", "Bracken"), ("Juniper", "Tansy")] {
            if old == "Heather" { word("Line 70").tap() } else { word("Bracken").doubleTap() }
            sleep(2)
            hide.tap()
            sleep(6)
            for _ in 0..<12 where !word(old).isHittable || word(old).frame.minY < 150 {
                screen.withOffset(CGVector(dx: 60, dy: 250)).press(forDuration: 0.02, thenDragTo: screen.withOffset(CGVector(dx: 60, dy: 700)))
                sleep(1)
            }
            sleep(1)
            let before = word(old).frame
            XCTAssertTrue(word(old).isHittable)
            word(old).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 1)
            sleep(2)
            picture("held \(old)")
            XCTAssertTrue(app.keyboards.firstMatch.exists)
            XCTAssertTrue(word(old).isHittable, "The held word has left the screen.")
            // The header closes above the text as the keyboard comes, no more.
            XCTAssertLessThan(abs(word(old).frame.midY - before.midY), 200)
            app.typeText(new)
            sleep(4)
            picture("typed over \(old)")
            let typed = app.webViews.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", new)).firstMatch
            XCTAssertTrue(typed.isHittable, "It went where nobody can see it.")
            let journal = try left().journal, without = journal.replacingOccurrences(of: new, with: "")
            if without == lines.joined(separator: "\n") { return }
            lines[lines.firstIndex(of: old)!] = new
            XCTAssertEqual(journal, lines.joined(separator: "\n"))
        }
    }

    // Leaves with words typed a moment ago, and is killed at the home screen.
    func testLeavingThenKill() throws {
        var results: [Result] = []
        for round in 0..<kills {
            try clear()
            open()
            page.tap()
            var typed = Typed(text: "")
            for part in ["The tide went out ", "before anyone ", "wok"] { type(part, &typed) }
            let pid = try process()
            XCUIDevice.shared.press(.home)
            usleep(useconds_t(Int.random(in: 100_000...900_000)))
            Darwin.kill(pid, SIGKILL)
            let died = ContinuousClock.now
            XCTAssertTrue(app.wait(for: .notRunning, timeout: 20))
            // Leaving writes at once, so not even the last second is lost.
            results.append(try check("", typed, died + .seconds(1), wipe: round % 2 == 0))
            app.terminate()
        }
        report("after leaving", results)
    }

    // Around a turn iOS can report our bar alone as the keyboard. The page
    // believed it: the bar closed and the last lines went behind the keys.
    func testTurningWhileTyping() throws {
        open()
        page.tap()
        app.typeText("Low tide")
        for n in 0..<18 {
            let side = n % 2 == 0
            XCUIDevice.shared.orientation = side ? .landscapeLeft : .portrait
            sleep(2)
            XCTAssertTrue(app.keyboards.firstMatch.exists)
            XCTAssertTrue(app.buttons["hide-keyboard"].isHittable, "turn \(n)")
            XCTAssertFalse(app.buttons["Saved locally"].exists, "turn \(n)")
            if n < 2 { picture("turned \(n)") }
            app.typeText("?") // And turns at once.
        }
        sleep(2)
        let saved = try left().journal
        XCTAssertTrue(saved.hasSuffix("Low tide" + String(repeating: "?", count: 18)), saved)
    }

    // Lines break elsewhere when the device turns, so a long chapter gets much
    // shorter or longer. The line with the caret has to stay in sight.
    func testTurningInALongChapter() throws {
        open()
        page.tap()
        let paragraph = "The ferryman weighed the broken oar by the slipway when the bell had stopped, and went home the long way without a word."
        app.typeText(Array(repeating: paragraph, count: 24).joined(separator: "\n") + "\nLast")
        let last = app.webViews.staticTexts["Last"].firstMatch, bar = app.buttons["hide-keyboard"]
        // A slow Mac is still typing when XCTest says it is done.
        XCTAssertTrue(last.waitForExistence(timeout: 60))
        sleep(2)
        for (n, side) in [UIDeviceOrientation.landscapeLeft, .portrait, .landscapeRight, .portrait].enumerated() {
            XCUIDevice.shared.orientation = side
            sleep(3)
            picture("long turned \(n)")
            XCTAssertTrue(app.keyboards.firstMatch.exists)
            XCTAssertTrue(last.exists && last.frame.minY >= 0 && last.frame.maxY <= bar.frame.minY, "turn \(n): \(last.frame), \(bar.frame)")
        }
    }
}
