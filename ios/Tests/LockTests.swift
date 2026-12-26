import LocalAuthentication
import WebKit
import XCTest
@testable import Wordhoard

// The lock over the real page. It must hide everything and stop nothing, and
// there must always be a way back in.
final class LockTests: PageTestCase {
    private var covers: [UIWindow] {
        (window?.windowScene?.windows ?? []).filter { !$0.isHidden && $0.windowLevel > .alert }
    }
    private func button() throws -> UIButton {
        func all(_ view: UIView) -> [UIView] { view.subviews + view.subviews.flatMap(all) }
        return try XCTUnwrap(all(try XCTUnwrap(covers.first)).lazy.compactMap { $0 as? UIButton }.first)
    }
    private func turnOn(minutes: Int = 5) {
        defaults.set(true, forKey: "lockEnabled")
        defaults.set(minutes, forKey: "lockMinutes")
        startServices()
    }
    private func leaveAndReturn() {
        lock.resigned()
        lock.left()
        lock.returning()
        lock.returned()
    }
    private func write(_ web: WebHost, _ text: String) async throws {
        _ = try await call(web, "document.querySelector('#editor').insertText('\(text)'); return ''")
    }
    private func answered(_ count: Int) async throws {
        try await wait(for: "answer \(count)", seconds: 5) { person.asked == count }
        try await Task.sleep(for: .milliseconds(50))
    }

    func testOffChangesNothing() async throws {
        _ = try await openPage()
        lock.attach(to: try XCTUnwrap(window))
        leaveAndReturn()
        lock.resigned()
        XCTAssertFalse(lock.isCovering)
        XCTAssertEqual(person.asked, 0)
    }

    // Nobody answers, and every word still reaches the journal and its draft.
    func testSavesWhileLocked() async throws {
        turnOn()
        person.answer = .nothing
        let (web, service) = try await openPage()
        lock.attach(to: try XCTUnwrap(window))
        lock.returned()
        XCTAssertTrue(lock.isCovering && lock.isClosed)
        try await waitForEditor(web)
        try await write(web, "Fog on the quay.")
        try await wait(for: "the save", seconds: 10) { try entryTexts(service) == ["Fog on the quay."] }

        // A save that never ends, with the lock on and the app leaving.
        _ = try await call(web, "const real = fetch; window.fetch = (url, init) => init?.method === 'PUT' ? new Promise(() => {}) : real(url, init); return ''")
        try await write(web, " Ivo waited.")
        try controller.leave()
        lock.resigned()
        lock.left()
        let files = web.files
        try await wait(for: "the draft", seconds: 2) { await files.all().contains { $0.json.contains("Fog on the quay. Ivo waited.") } }
        XCTAssertTrue(lock.isClosed)
        XCTAssertEqual(person.asked, 1)
    }

    // The save on leaving starts before the cover, and ends under it.
    func testLeavingSavesUnderTheCover() async throws {
        turnOn(minutes: 0)
        let (web, service) = try await openPage()
        lock.attach(to: try XCTUnwrap(window))
        lock.returned()
        try await wait(for: "the unlocked page", seconds: 5) { !lock.isCovering }
        try await waitForEditor(web)
        try await write(web, "Four boats.")
        try controller.leave()
        lock.resigned()
        lock.left()
        XCTAssertTrue(lock.isCovering && lock.isClosed)
        try await wait(for: "the save", seconds: 2) { try entryTexts(service) == ["Four boats."] }
    }

    func testCoversAlertsAndTheShareSheet() async throws {
        turnOn()
        let (web, _) = try await openPage()
        let window = try XCTUnwrap(window), root = try controller
        lock.attach(to: window)
        lock.returned()
        try await wait(for: "the unlocked page", seconds: 5) { !lock.isCovering }
        let file = folder.appending(component: "page.txt")
        try Data("Low water".utf8).write(to: file)
        ShareSheet.show([file], over: web) { _ in }
        try await wait(for: "the share sheet") { root.presentedViewController is UIActivityViewController }
        ShareSheet.explain("Low water", "An invented alert", over: web)
        try await wait(for: "the alert") { root.presentedViewController?.presentedViewController is UIAlertController }

        lock.resigned()
        let cover = try XCTUnwrap(covers.first)
        XCTAssertEqual(cover.frame, window.windowScene?.screen.bounds)
        XCTAssertEqual(cover.rootViewController?.view.backgroundColor?.resolvedColor(with: cover.traitCollection).cgColor.alpha, 1)
        XCTAssertEqual(cover.rootViewController?.view.accessibilityViewIsModal, true)
        let highest = window.windowScene?.windows.filter { !$0.isHidden && $0 !== cover }.map(\.windowLevel.rawValue).max() ?? 0
        XCTAssertGreaterThan(cover.windowLevel.rawValue, highest)
        // Nothing to press yet: it goes away by itself.
        XCTAssertEqual(try button().alpha, 0)
        XCTAssertFalse(cover.isKeyWindow)
        lock.returned()
        XCTAssertFalse(lock.isCovering)
        XCTAssertEqual(person.asked, 1)
        XCTAssertTrue(root.presentedViewController is UIActivityViewController)
        root.dismiss(animated: false)
    }

    func testTakesTheColorOfThePaper() async throws {
        turnOn(minutes: 0)
        person.answer = .nothing
        let (web, _) = try await openPage()
        lock.attach(to: try XCTUnwrap(window))
        lock.returned()
        XCTAssertTrue(lock.isCovering)
        let cover = try XCTUnwrap(covers.first), over = try XCTUnwrap(cover.rootViewController)
        // The page changes underneath while it is locked.
        for (theme, style) in [("night", UIUserInterfaceStyle.dark), ("day", .light)] {
            _ = try await call(web, "document.documentElement.dataset.theme = '\(theme)'; return ''")
            try await wait(for: theme) { over.preferredStatusBarStyle == (style == .dark ? .lightContent : .darkContent) }
            XCTAssertEqual(over.traitCollection.userInterfaceStyle, style)
            XCTAssertEqual(over.view.backgroundColor, try controller.view.backgroundColor)
            let picture = XCTAttachment(image: UIGraphicsImageRenderer(bounds: cover.bounds).image { _ in cover.drawHierarchy(in: cover.bounds, afterScreenUpdates: true) })
            picture.name = "cover-\(theme)"
            picture.lifetime = .keepAlways
            add(picture)
        }
    }

    func testAsksOnlyWhenTheTimeIsUp() async throws {
        turnOn()
        _ = try await openPage()
        let window = try XCTUnwrap(window)
        lock.attach(to: window)
        // It always asks after a start.
        XCTAssertTrue(lock.isCovering)
        lock.returned()
        try await answered(1)
        XCTAssertFalse(lock.isCovering)
        // Back within five minutes.
        lock.resigned()
        lock.left()
        XCTAssertTrue(lock.isCovering)
        lock.returning()
        lock.returned()
        XCTAssertFalse(lock.isCovering)
        XCTAssertEqual(person.asked, 1)

        try await lock.configure(enabled: true, delay: 0)
        XCTAssertEqual(person.asked, 1)
        XCTAssertEqual(defaults.integer(forKey: "lockMinutes"), 0)
        // Pulling down the notifications is not leaving.
        lock.resigned()
        lock.returned()
        XCTAssertEqual(person.asked, 1)
        XCTAssertFalse(lock.isCovering)
        XCTAssertFalse(window.accessibilityElementsHidden)
        leaveAndReturn()
        XCTAssertTrue(window.accessibilityElementsHidden, "VoiceOver could still read the page")
        XCTAssertTrue(covers.first?.isKeyWindow == true, "Something could still type")
        try await answered(2)
        XCTAssertFalse(lock.isCovering)
        XCTAssertTrue(window.isKeyWindow)
        XCTAssertFalse(window.accessibilityElementsHidden)
    }

    // A cancelled, failed, interrupted or lost question leaves a button that
    // asks again.
    func testThereIsAlwaysAWayBackIn() async throws {
        turnOn(minutes: 0)
        _ = try await openPage()
        lock.attach(to: try XCTUnwrap(window))
        var asked = 0
        for answer in [Person.Answer.no(.userCancel), .no(.authenticationFailed), .no(.systemCancel), .no(.biometryLockout), .nothing] {
            person.answer = answer
            asked += 1
            leaveAndReturn()
            try await answered(asked)
            XCTAssertTrue(lock.isClosed && lock.isCovering)
            XCTAssertEqual(try button().alpha, 1)
            XCTAssertTrue(try button().isEnabled)
            // Face ID's own panel makes the app inactive for a moment. It must
            // not ask in circles.
            lock.resigned()
            lock.returned()
            try await Task.sleep(for: .milliseconds(50))
            XCTAssertEqual(person.asked, asked)
            person.answer = .yes
            asked += 1
            try button().sendActions(for: .primaryActionTriggered)
            try await answered(asked)
            XCTAssertFalse(lock.isClosed || lock.isCovering)
        }
        // Interrupted while the app was away: asks by itself on return.
        person.answer = .nothing
        leaveAndReturn()
        try await answered(asked + 1)
        lock.resigned()
        lock.left()
        person.answer = .yes
        lock.authenticate()
        try await wait(for: "the page", seconds: 5) { !lock.isClosed }
    }

    // Without a passcode nothing could ever unlock it.
    func testARemovedPasscodeOpensIt() async throws {
        turnOn()
        person.hasPasscode = false
        _ = try await openPage()
        lock.attach(to: try XCTUnwrap(window))
        lock.returned()
        try await wait(for: "the page", seconds: 5) { !lock.isCovering }
        XCTAssertFalse(lock.enabled || lock.isClosed)
        XCTAssertFalse(defaults.bool(forKey: "lockEnabled"))
        let root = try controller
        try await wait(for: "the reason") { (root.presentedViewController as? UIAlertController)?.title == "The lock is off" }
        root.dismiss(animated: false)
        leaveAndReturn()
        XCTAssertFalse(lock.isCovering)
    }

    // Damaged settings fall back to a delay that exists.
    func testDamagedDelay() {
        defaults.set("soon", forKey: "lockMinutes")
        defaults.set(true, forKey: "lockEnabled")
        startServices()
        XCTAssertTrue(lock.enabled && lock.isClosed)
        XCTAssertEqual(lock.delay, 5)
    }

    // Turning it on proves once that the writer can get back in.
    func testTurningItOn() async throws {
        _ = try await openPage()
        lock.attach(to: try XCTUnwrap(window))
        lock.returned()
        func attempt() async -> String? {
            do { try await lock.configure(enabled: true, delay: 5) } catch { return error.localizedDescription }
            return nil
        }
        person.hasPasscode = false
        var problem = await attempt()
        XCTAssertEqual(problem, "Set a passcode in Settings before you turn on the lock.")
        person.hasPasscode = true
        person.answer = .no(.userCancel)
        problem = await attempt()
        XCTAssertEqual(problem, "The lock is still off.")
        XCTAssertFalse(lock.enabled || defaults.bool(forKey: "lockEnabled"))
        person.answer = .yes
        problem = await attempt()
        XCTAssertNil(problem)
        XCTAssertTrue(lock.enabled && defaults.bool(forKey: "lockEnabled"))
        XCTAssertFalse(lock.isClosed || lock.isCovering)
        XCTAssertEqual(person.asked, 2)
        // Locked, it can't be turned off from the page underneath.
        person.answer = .nothing
        lock.resigned()
        lock.left()
        do {
            try await lock.configure(enabled: false, delay: 5)
            XCTFail("Turned off while locked")
        } catch { XCTAssertEqual(error.localizedDescription, "Unlock Wordhoard first.") }
        XCTAssertTrue(lock.enabled)
    }

    func testNamesWhatUnlocksTheDevice() {
        for (type, name) in [(LABiometryType.faceID, "Face ID"), (.touchID, "Touch ID"), (.none, "your passcode")] {
            person.biometrics = .success(type)
            XCTAssertEqual(lock.name, name)
        }
        for code in [LAError.biometryNotEnrolled, .biometryNotAvailable] {
            person.biometrics = .failure(LAError(code))
            XCTAssertEqual(lock.name, "your passcode")
        }
        person.biometrics = .failure(LAError(.biometryLockout))
        XCTAssertEqual(lock.name, "Face ID")
    }
}
