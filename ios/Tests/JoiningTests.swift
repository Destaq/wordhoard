import WebKit
import XCTest
@testable import Wordhoard

// Build 2 kept its writing in the zone "Trial", and later builds keep it in
// "Writing". Someone who has sync on installs the new one over the old one. The
// app, the page and the code for CloudKit are the real ones here. Only Apple's
// answers come from this device.
final class JoiningTests: PageTestCase {
    private let trying = "Only trying this out.", ferry = "The ferry was late again."
    private var trial: StandInDatabase!, writing: StandInDatabase!
    private var today: String { day(0) }
    private func day(_ ago: Int) -> String {
        let parts = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: Calendar.current.date(byAdding: .day, value: -ago, to: .now)!)
        return String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
    }

    override func setUp() async throws {
        try await super.setUp()
        (trial, writing) = (try StandInDatabase(folder), try StandInDatabase(folder))
    }

    /// Opens the app with its journal of before, as a build with this zone.
    private func open(_ zone: String) async throws -> WebHost {
        // The version before was stopped.
        window?.isHidden = true
        window?.rootViewController = nil
        let database: StandInDatabase = zone == "Trial" ? trial : writing, files = folder.appending(component: "sending-" + zone)
        let service = try WebService(home: folder.appending(component: "Wordhoard"), publicRoot: WebService.assets(), syncs: true)
        let controller = WriterController(offscreen: true, reminders: reminders, lock: lock, open: { service },
                                          cloud: { CloudKitCloud(database, CloudPlace(zone: zone), folder: files) })
        try await show(controller)
        try await wait(for: "the page") { controller.web?.isReady == true }
        let web = try XCTUnwrap(controller.web)
        try await waitForEditor(web)
        return web
    }
    private func settings(_ web: WebHost) async throws {
        try await tap(web, "[data-go=settings]")
        try await wait(for: "the switch") { try await call(web, "const on = document.querySelector('#sync-on'); return String(!!on && !on.disabled)") == "true" }
    }
    private func text(_ web: WebHost, _ selector: String) async throws -> String {
        try await call(web, "return [...document.querySelectorAll('\(selector)')].map(el => el.innerText).join('\\n')")
    }
    private func tap(_ web: WebHost, _ selector: String) async throws {
        let label = try await call(web, "const el = document.querySelector('\(selector)'); el?.click(); return el ? 'yes' : 'no'")
        XCTAssertEqual(label, "yes", selector)
    }
    private func see(_ web: WebHost, _ selector: String, _ words: String, line: UInt = #line) async throws {
        do { try await wait(for: words, seconds: 40) { try await text(web, selector).contains(words) } } catch {
            let body = try await text(web, "body")
            return XCTFail("\(words) isn't in \(selector): \(body.prefix(1500))", line: line)
        }
    }
    /// For looking at them: TEST_RUNNER_PICTURES=<folder>.
    private func picture(_ web: WebHost, _ name: String) async throws {
        guard let folder = ProcessInfo.processInfo.environment["PICTURES"] else { return }
        _ = try await call(web, "if (!document.querySelector('dialog[open]')) document.querySelector('#sync')?.scrollIntoView(); return ''")
        try await Task.sleep(for: .milliseconds(600))
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "pad" : "phone"
        try await web.takeSnapshot(configuration: nil).pngData()?.write(to: URL(filePath: folder).appending(component: "joining-\(kind)-\(name).png"))
    }

    /// Another device whose journal is older. It has no page, so it only sends.
    private func mac() async throws {
        let service = try WebService(home: folder.appending(component: "Mac"), publicRoot: WebService.assets(), syncs: true)
        for ago in 1...3 {
            let key = "4a7b315f-70de-4b87-912d-00000000000\(ago)", count = ferry.utf16.count
            let page: [String: Any] = ["text": ferry, "origins": [[0, count, "typed", day(ago)] as [Any]], "ids": ["0": [key, 0] as [Any]],
                                       "tokens": "0,3,1,5,1,3,1,4,1,5", "revision": 0, "pageWords": 5, "peakWords": 5, "live": [key: [0, 4, 10, 14, 19]]]
            XCTAssertEqual(try service.journal.save(day(ago), page).0, 200)
        }
        let database: StandInDatabase = writing, files = folder.appending(component: "sending-mac")
        let runner = SyncRunner(service, page: .init(merge: { nil }, send: { _ in })) { CloudKitCloud(database, CloudPlace(), folder: files) }
        let answer = await runner.perform("enable")
        XCTAssertNil(answer["failed"])
        try await wait(for: "the Mac's pages in iCloud") { writing.names().contains("day." + day(1)) && runner.isQuiet }
        await runner.pass(.manual)
    }

    /// Build 2, with sync on and what he wrote to try it.
    private func tried(_ words: String?) async throws {
        let web = try await open("Trial")
        if let words {
            _ = try await call(web, "document.querySelector('#editor').insertText('\(words)'); await window.wordhoard.flush(); return ''")
        }
        try await settings(web)
        try await tap(web, "#sync-on")
        try await tap(web, "[data-action=sync-enable]")
        try await see(web, ".sync-status", words == nil ? "There’s no Wordhoard writing in it yet" : "Up to date with iCloud")
        XCTAssertEqual(trial.names().contains("day." + today), words != nil)
        await web.sync?.left()
    }

    func testItAsksBeforeItJoinsTheRealJournal() async throws {
        try await tried(trying)
        try await mac()
        let before = writing.names(), asked = writing.asked.count
        XCTAssertTrue(before.contains("day." + day(3)) && !before.contains("day." + today))

        // The new version is opened. It only looks who is signed in.
        let web = try await open("Writing")
        try await see(web, "#sync-line", "this version of Wordhoard uses a different place in iCloud")
        try await picture(web, "1-page")
        try controller.returned()
        await web.sync?.pass(.manual)
        // What he writes meanwhile stays here too.
        _ = try await call(web, "document.querySelector('#editor').insertText(' And again.'); await window.wordhoard.flush(); return ''")
        await web.sync?.pass(.manual)
        XCTAssertEqual(Set(writing.asked.dropFirst(asked).map { "\($0)" }), ["status", "user"])

        // "Look" goes to the words about sync in Settings. They say why, and
        // "Connect" first shows what would go there.
        try await tap(web, "#sync-line button")
        try await wait(for: "the part about sync on the screen") {
            try await call(web, "const box = document.querySelector('#sync')?.getBoundingClientRect(); return String(!!box && box.top >= 0 && box.top < innerHeight / 2)") == "true"
        }
        try await see(web, "#sync", "Nothing has been sent to the new place")
        try await picture(web, "2-settings")
        try await tap(web, "[data-action=sync-place]")
        try await see(web, "dialog[open]", "That includes everything you wrote to try sync")
        try await see(web, "dialog[open]", trying)
        try await picture(web, "3-connect")
        XCTAssertEqual(writing.names(), before)

        // Now it reads, and asks again. Still nothing of his tries is there.
        try await tap(web, "dialog[open] [data-choice=place]")
        try await see(web, "dialog[open]", "Combine your writing?")
        try await picture(web, "4-combine")
        XCTAssertEqual(writing.names(), before)
        XCTAssertFalse(try entries().contains(ferry))

        // "Not now" turns sync off, and leaves both as they are.
        try await tap(web, "dialog[open] [data-action=sync-disable]")
        try await see(web, ".sync-status", "Nothing leaves")
        await web.sync?.pass(.manual)
        XCTAssertEqual(writing.names(), before)
        XCTAssertEqual(try entries(), [trying + " And again."])

        // Turned on again later, it asks the same, and one more yes combines them.
        try await tap(web, "#sync-on")
        try await tap(web, "[data-action=sync-enable]")
        try await see(web, "dialog[open]", "Combine your writing?")
        XCTAssertEqual(writing.names(), before)
        try await tap(web, "dialog[open] [data-value=combine]")
        try await wait(for: "the Mac's pages here") { try entries().filter { $0 == ferry }.count == 3 }
        try await wait(for: "his page in iCloud") { writing.names().contains("day." + today) }
        try await see(web, ".sync-status", "Up to date with iCloud")
        try await picture(web, "5-combined")
        // Nothing was taken from the earlier place.
        XCTAssertTrue(trial.names().contains("day." + today))
    }

    // As it was with build 2: sync was on, and nothing was there.
    func testWithNothingWrittenItSaysWhatToDoOnTheMac() async throws {
        try await tried(nil)
        let web = try await open("Writing")
        try await see(web, "#sync-line", "this version of Wordhoard uses a different place in iCloud")
        XCTAssertEqual(writing.names(), [])
        try await settings(web)
        try await see(web, "#sync", "Connect, and the writing in the new place comes here")
        try await tap(web, "[data-action=sync-place]")
        try await see(web, "dialog[open]", "so nothing is sent")
        try await tap(web, "dialog[open] [data-choice=place]")
        try await see(web, ".sync-status", "There’s no Wordhoard writing in it yet")
        try await see(web, "#sync", "turn on Sync with iCloud in its Settings. Use the same Apple Account on both")
        try await picture(web, "6-empty-settings")
        try await tap(web, "[data-go=write]")
        try await see(web, "#sync-line", "If you write on a Mac too, turn on sync there as well.")
        try await picture(web, "7-empty-page")
        XCTAssertFalse(writing.names().contains { $0.hasPrefix("day.") || $0.hasPrefix("book.") })

        // The Mac joins, and its journal comes without another question.
        try await mac()
        await web.sync?.pass(.manual)
        try await wait(for: "the Mac's pages here") { try entries().filter { $0 == ferry }.count == 3 }
        try await wait(for: "the line to go") { try await text(web, "#sync-line").isEmpty }
        try await settings(web)
        try await see(web, ".sync-status", "Up to date with iCloud")
        let cards = try await text(web, ".sync-card")
        XCTAssertFalse(cards.contains("Nothing from another device"), cards)
        try await picture(web, "8-arrived")
    }

    /// A page from yesterday, written before the app is opened.
    private func wroteYesterday() throws {
        let service = try WebService(home: folder.appending(component: "Wordhoard"), publicRoot: WebService.assets(), syncs: true)
        XCTAssertEqual(try service.journal.save(day(1), ["text": trying, "revision": 0, "pageWords": 4, "peakWords": 4]).0, 200)
    }
    private func isOpen(_ web: WebHost) async throws -> String { try await call(web, "return String(!!document.querySelector('dialog[open]'))") }

    // On the first day there is hardly anything to sync, so the app doesn't even ask
    // who is signed in.
    func testTheFirstDayHasNoOfferOfSync() async throws {
        let web = try await open("Writing")
        try controller.returned()
        try await Task.sleep(for: .seconds(2))
        let shown = try await isOpen(web)
        XCTAssertEqual(shown, "false")
        XCTAssertEqual(Set(writing.asked.map { "\($0)" }), [])
    }

    // Later, until the tap, it only asks if someone is signed in.
    func testAWriterIsOfferedSyncOnce() async throws {
        try wroteYesterday()
        let web = try await open("Writing")
        try await see(web, "dialog[open]", "Write on all your devices")
        try await picture(web, "0-offer")
        try controller.returned()
        try await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(Set(writing.asked.map { "\($0)" }), ["status"])
        XCTAssertEqual(writing.names(), [])
        try await tap(web, "dialog[open] [data-action=sync-enable]")
        try await wait(for: "yesterday's page in iCloud") { writing.names().contains("day." + day(1)) }
        try await wait(for: "the end of the question") { try await isOpen(web) == "false" }
        try await settings(web)
        try await see(web, ".sync-status", "Up to date with iCloud")
    }

    func testNobodyIsOfferedSyncWhileSignedOut() async throws {
        writing.status = .noAccount
        try wroteYesterday()
        let web = try await open("Writing")
        try await wait(for: "the question") { !writing.asked.isEmpty }
        try await Task.sleep(for: .milliseconds(500))
        let shown = try await isOpen(web)
        XCTAssertEqual(shown, "false")
        XCTAssertEqual(Set(writing.asked.map { "\($0)" }), ["status"])
    }

    private func entries() throws -> [String] {
        let service = try WebService(home: folder.appending(component: "Wordhoard"), publicRoot: WebService.assets(), syncs: true)
        return try entryTexts(service).filter { !$0.isEmpty }
    }
}
