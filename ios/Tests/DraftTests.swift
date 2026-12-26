import WebKit
import XCTest
@testable import Wordhoard

// Words that never reached the journal, from the page's keystroke to the file
// and back. All the writing is invented.
final class DraftTests: PageTestCase {
    private var recovery: RecoveryFiles { RecoveryFiles(home: folder.appending(component: "Wordhoard")) }

    // Saves hang, as they would on a device that is about to die.
    private func holdSaves(_ web: WebHost) async throws {
        _ = try await call(web, """
            const real = window.fetch
            window.fetch = (url, init) => init?.method === 'PUT' ? new Promise(() => {}) : real(url, init)
            return ''
            """)
    }
    private func type(_ web: WebHost, _ text: String) async throws {
        let value = try await web.callAsyncJavaScript("const ed = document.querySelector('#editor'); ed.insertText(text); return ed.value",
                                                      arguments: ["text": text], in: nil, contentWorld: .page)
        XCTAssertEqual((value as? String)?.hasSuffix(text), true)
    }
    private func draftTexts() async -> [String] {
        await recovery.all().compactMap { draft in
            let json = try? JSONSerialization.jsonObject(with: Data(draft.json.utf8)) as? [String: Any]
            return (json?["entry"] as? [String: Any])?["text"] as? String
        }
    }
    /// The page's process ends at once, as when iOS needs its memory. WebKit's own
    /// _killWebContentProcess only asks for it, and after some tests in the same
    /// run the simulator refuses ("Client not entitled"): the old page goes on.
    private func kill(_ web: WebHost) throws {
        let kill = NSSelectorFromString("_killWebContentProcess")
        XCTAssertTrue(web.responds(to: kill))
        #if targetEnvironment(simulator)
        let page = try XCTUnwrap(process(web))
        XCTAssertEqual(Darwin.kill(page, SIGKILL), 0)
        #else
        web.perform(kill)
        #endif
    }
    private func process(_ web: WebHost) -> pid_t? { (web.value(forKey: "_webProcessIdentifier") as? Int32).flatMap { $0 > 0 ? $0 : nil } }
    private func newPage(_ web: WebHost) async throws {
        try await wait(for: "the new page") { (try? await call(web, "return String(!window.old && document.readyState === 'complete')")) == "true" }
        try await waitForEditor(web)
    }
    private func shown(_ web: WebHost, _ selector: String) async throws -> Bool {
        try await call(web, "return String(!!document.querySelector('\(selector)'))") == "true"
    }
    private func tap(_ web: WebHost, _ selector: String) async throws {
        try await wait(for: selector) { try await shown(web, selector) }
        _ = try await call(web, "document.querySelector('\(selector)').click(); return ''")
    }

    func testTypingIsInAFileWithinASecond() async throws {
        let (web, _) = try await openPage()
        try await waitForEditor(web)
        try await holdSaves(web)
        var text = ""
        for part in ["Ř", "eka 📝 ", "नदी ", "ran\n", "past “Tu", "esday”"] {
            text += part
            try await type(web, part)
            try await Task.sleep(for: .milliseconds(120))
        }
        let typed = ContinuousClock.now
        try await wait(for: "the file", seconds: 5) { await draftTexts() == [text] }
        XCTAssertLessThan(ContinuousClock.now - typed, .seconds(1))
        let file = try XCTUnwrap(RecoveryFiles.files(in: recovery.folder).first)
        for (url, mode) in [(recovery.folder, 0o700), (file, 0o600)] {
            let values = try FileManager.default.attributesOfItem(atPath: url.path)
            XCTAssertEqual(values[.posixPermissions] as? Int, mode)
            #if !targetEnvironment(simulator)
            XCTAssertEqual(values[.protectionKey] as? FileProtectionType, .completeUntilFirstUserAuthentication)
            #endif
        }
    }

    // iOS stops the page and empties its storage. The new page finds the file,
    // and one tap puts back every letter.
    func testWordsSurviveAStoppedPage() async throws {
        let (web, service) = try await openPage()
        try await waitForEditor(web)
        try await type(web, "The tide went out.")
        try await wait(for: "the save") { try entryTexts(service) == ["The tide went out."] }
        try await wait(for: "the draft to go") { await draftTexts().isEmpty }
        try await holdSaves(web)
        try await type(web, " Ivo said “not ye")
        try await Task.sleep(for: .seconds(1))
        _ = try await call(web, "localStorage.clear(); window.old = true; return ''")
        try kill(web)
        try await newPage(web)
        try await tap(web, "#unsaved [data-action=show-drafts]")
        try await tap(web, "[data-action=use-draft]")
        try await wait(for: "the words") { try entryTexts(service) == ["The tide went out. Ivo said “not ye"] }
        try await wait(for: "the line to go") { try await !shown(web, "#unsaved") }
        // The page doesn't wait for the app to delete the file.
        try await wait(for: "the draft to go") { await draftTexts().isEmpty }
        XCTAssertEqual(try entryTexts(service), ["The tide went out. Ivo said “not ye"])
    }

    // The page stops at many moments while it types and saves as usual.
    func testStoppingThePageAtManyMoments() async throws {
        let (web, service) = try await openPage()
        var saved = 0
        for round in 0..<12 {
            try await waitForEditor(web)
            let start = try await call(web, "const ed = document.querySelector('#editor'); ed.setSelectionRange(ed.value.length); return ed.value")
            var typed = start
            for letter in "\(round) drops of rai" {
                typed.append(letter)
                try await type(web, String(letter))
            }
            _ = try await call(web, "window.old = true; return ''")
            // From before the first save to well after it.
            try await Task.sleep(for: .milliseconds(80 * round))
            let safe = await draftTexts()
            try kill(web)
            try await newPage(web)
            let journal = try entryTexts(service).first ?? ""
            if journal == typed { saved += 1 }
            else {
                // A file within a second: the first letters at once, the rest after 0.8 s.
                XCTAssertTrue(typed.hasPrefix(journal), journal)
                let best = safe.max { $0.count < $1.count } ?? ""
                XCTAssertTrue(typed.hasPrefix(best) && best.count > start.count, "round \(round): \(best)")
                try await tap(web, "#unsaved [data-action=show-drafts]")
                try await tap(web, "[data-action=use-draft]")
                try await wait(for: "the words") { try (entryTexts(service).first ?? "").count >= best.count }
                XCTAssertTrue(typed.hasPrefix(try entryTexts(service).first ?? "?"))
                try await wait(for: "the line to go") { try await !shown(web, "#unsaved") }
            }
        }
        print("Stopped the page 12 times, \(saved) of them after the save")
        XCTAssertGreaterThan(saved, 0)
        XCTAssertLessThan(saved, 12)
    }

    // iOS stops the page again and again while it opens, and everything is slow.
    // It comes back by itself each time, with the words in the journal or on offer.
    func testStoppingThePageWhileItOpens() async throws {
        let busy = Busy()
        defer { busy.stop() }
        let (web, service) = try await openPage()
        try await waitForEditor(web)
        var stops = 0, text = ""
        for round in 0..<6 {
            // Every other round nothing reaches the journal, only the draft.
            let held = round % 2 == 1, words = "Round \(round) of the storm. "
            if held { try await holdSaves(web) }
            _ = try await call(web, "const ed = document.querySelector('#editor'); ed.setSelectionRange(ed.value.length); return ''")
            try await type(web, words)
            text += words
            try await wait(for: "the words somewhere safe") {
                if held { return await draftTexts().contains(text) }
                return try entryTexts(service).first == text
            }
            _ = try await call(web, "window.old = true; return ''")
            for turn in 0..<4 {
                try await wait(for: "a page to stop") { process(web) != nil }
                let page = try XCTUnwrap(process(web))
                try kill(web)
                stops += 1
                // Another one, some way into its opening.
                try await wait(for: "another page") { process(web).map { $0 != page } ?? false }
                try await Task.sleep(for: .milliseconds((round * 4 + turn) * 37 % 700))
            }
            try await newPage(web)
            if try entryTexts(service).first != text {
                XCTAssertTrue(held)
                try await tap(web, "#unsaved [data-action=show-drafts]")
                try await tap(web, "[data-action=use-draft]")
                try await wait(for: "the words") { try entryTexts(service).first == text }
                try await wait(for: "the line to go") { try await !shown(web, "#unsaved") }
            }
            // A file that was still on its way out can stay for now. It offers nothing.
            try await wait(for: "nothing to offer") { try await !shown(web, "#unsaved") }
            for left in await draftTexts() { XCTAssertTrue(text.hasPrefix(left), left) }
            let there = try await call(web, "return document.querySelector('#editor').value")
            XCTAssertEqual(there, text)
        }
        print("Stopped the page \(stops) times while everything was slow")
    }

    // iOS stops the page while the app is away. It opens when the writer comes
    // back, also if the app heard of it only after it had begun to return.
    func testAPageStoppedInTheBackgroundOpensOnReturn() async throws {
        let (web, service) = try await openPage()
        try await waitForEditor(web)
        try await holdSaves(web)
        try await type(web, "The harbour was empty.")
        try await wait(for: "the draft") { await draftTexts() == ["The harbour was empty."] }
        _ = try await call(web, "window.old = true; return ''")
        web.isInBackground = { true }
        try kill(web)
        try await wait(for: "the page to stop") { !web.isReady && process(web) == nil }
        try await Task.sleep(for: .seconds(1))
        XCTAssertNil(process(web))
        web.isInBackground = { false }
        try controller.returned()
        try await newPage(web)
        try await tap(web, "#unsaved [data-action=show-drafts]")
        try await tap(web, "[data-action=use-draft]")
        try await wait(for: "the words") { try entryTexts(service) == ["The harbour was empty."] }
    }

    // The app is leaving and the save can't finish. The last letter is in the
    // file at once, not after the usual wait.
    func testLeavingWritesTheDraftFirst() async throws {
        let (web, service) = try await openPage()
        try await waitForEditor(web)
        try await holdSaves(web)
        try await type(web, "Fog on the qua")
        try await type(web, "y")
        try controller.leave()
        let left = ContinuousClock.now
        try await wait(for: "the file", seconds: 5) { await draftTexts() == ["Fog on the quay"] }
        XCTAssertLessThan(ContinuousClock.now - left, .milliseconds(500))
        XCTAssertEqual(try entryTexts(service), [])
    }

    func testADamagedDraftHidesNothing() async throws {
        let files = recovery, home = folder.appending(component: "Wordhoard")
        _ = try Journal(home: home, publicRoot: WebService.assets())
        let words = #"{"entry":{"date":"2026-12-01","title":"","text":"Whole and unsaved."},"project":null,"editedChapter":null,"when":3}"#
        files.put("draft-whole", words)
        files.put("draft-torn", String(words.prefix(60)))
        await files.settled()
        let torn = files.folder.appending(component: "torn.json"), half = Data(#"{"key":"draft-x","when":4,"json":"{\"entry\":{\"te"#.utf8)
        try half.write(to: torn)
        let (web, _) = try await openPage()
        try await waitForEditor(web)
        try await tap(web, "#unsaved [data-action=show-drafts]")
        try await wait(for: "the draft") { try await shown(web, ".unsaved-draft") }
        let text = try await call(web, "return [...document.querySelectorAll('.unsaved-draft .prose')].map(e => e.textContent.trim())[0]")
        XCTAssertEqual(text, "Whole and unsaved.")
        try await tap(web, "[data-action=discard-draft]")
        try await tap(web, "[data-action=confirm-discard]")
        try await wait(for: "the draft to go") { await files.all().count == 2 }
        XCTAssertEqual(try Data(contentsOf: torn), half)
        // Without a page, the drafts are among the files the app offers to copy.
        XCTAssertTrue(WriterController.journalFiles(in: home).contains { $0.lastPathComponent == "torn.json" })
    }

    // The page never waits for an answer, so a removal can follow a write at once.
    func testMessagesKeepTheirOrder() async throws {
        let (web, _) = try await openPage()
        let left = try await call(web, """
            const app = window.webkit.messageHandlers.wordhoard, big = 'x'.repeat(300000)
            for (let i = 0; i < 60; i++) {
                app.postMessage({action:'draft', key:'draft-a', json:big + i})
                app.postMessage({action:'draft', key:'draft-a', json:null})
                app.postMessage({action:'draft', key:'draft-b', json:String(i)})
            }
            const rows = await app.postMessage({action:'drafts'})
            return rows.map(row => row.key + '=' + row.json).join()
            """)
        XCTAssertEqual(left, "draft-b=59")
    }

    func testUnknownMessagesAreRefused() async throws {
        let (web, _) = try await openPage()
        let answers = try await call(web, """
            const app = window.webkit.messageHandlers.wordhoard, answers = []
            for (const message of ['draft', {}, {action:'draft', key:'../journal', json:'x'}, {action:'draft', key:'draft-a'},
                {action:'draft', key:'draft-a', json:4}, {action:'state', words:1}, {action:'print'}, {action:'start', session:crypto.randomUUID()},
                {action:'lock', lock:'yes', delay:0}, {action:'lock', lock:true, delay:7}, {action:'reminders', reminder:true, minutes:1440, nudge:false}])
                answers.push(await app.postMessage(message).then(() => 'taken', () => 'refused'))
            return [...new Set(answers)].join()
            """)
        XCTAssertEqual(answers, "refused")
        XCTAssertFalse(FileManager.default.fileExists(atPath: recovery.folder.path))
    }

    // The keyboard has its own dictation, and iOS updates the app.
    func testSettingsOfferNothingThatDoesNotWork() async throws {
        let (web, _) = try await openPage()
        try await waitForEditor(web)
        try await tap(web, "[data-go=settings]")
        try await wait(for: "Settings") { try await shown(web, "[data-action=backup]") }
        try await wait(for: "the lock") { try await call(web, "return String(document.querySelector('#lock')?.disabled)") == "false" }
        let page = try await call(web, "return document.querySelector('#main').innerText + document.querySelector('#toast').textContent")
        for word in ["Start or stop dictation", "Update automatically", "Mac", "Couldn’t"] { XCTAssertFalse(page.contains(word), word) }
    }
}

/// Something that keeps half the cores busy, like a phone that does too much at once.
private final class Busy: @unchecked Sendable {
    private let lock = NSLock()
    private var goes = true
    private var goesOn: Bool { lock.withLock { goes } }
    init() {
        for _ in 0..<max(1, ProcessInfo.processInfo.activeProcessorCount / 2) {
            Thread.detachNewThread { [self] in
                var number = 1.0
                while goesOn { for _ in 0..<200_000 { number = (number * 1.000001).truncatingRemainder(dividingBy: 7) } }
                withExtendedLifetime(number) {}
            }
        }
    }
    func stop() { lock.withLock { goes = false } }
}
