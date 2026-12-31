import WebKit
import XCTest
@testable import Wordhoard

// As on a device where iOS still has to read these dictionaries.
private final class LateChecker: UITextChecker {
    var late = ["fr", "de"]
    override func rangeOfMisspelledWord(in text: String, range: NSRange, startingAt start: Int, wrap: Bool, language: String) -> NSRange {
        if late.contains(where: language.hasPrefix) { return NSRange(location: NSNotFound, length: 0) }
        return super.rangeOfMisspelledWord(in: text, range: range, startingAt: start, wrap: wrap, language: language)
    }
}

final class SpellingTests: PageTestCase {
    private func words(_ text: String, _ dictionaries: [String]) async -> [String] {
        await Spelling().check(text, dictionaries: dictionaries).map { (text as NSString).substring(with: $0) }
    }

    func testAnswersThePage() async {
        // Offsets count UTF-16 units, as in JavaScript.
        let found = await Spelling().check(["😀 hosuewq lamp", "", "hosuewq"])
        XCTAssertEqual(found, [[3, 7], [], [0, 7]])
    }

    private func expect(_ text: String, _ dictionaries: [String], _ wrong: [String], line: UInt = #line) async {
        let found = await words(text, dictionaries)
        XCTAssertEqual(found, wrong, line: line)
    }

    // What the Mac's checker leaves out as well.
    func testLeavesOutWhatTheMacDoes() async {
        let english = ["en_US"]
        await expect("WIERD Wierd wierd NATO", english, ["Wierd", "wierd"])
        await expect("INT. HOSUE - NIGHT", english, [])
        await expect("wierd: https://exmaple.org/wierdd www.wierdd.com me@wierdd.com", english, ["wierd"])
        await expect("word1 3rd 4x4 abc123", english, [])
        await expect("Старик и море", english, [])
        await expect("‘hosue’ hosue-- well-knonw it’s", english, ["hosue", "hosue", "well-knonw"])
    }

    // iOS fetches this dictionary from Apple some time after it is first asked for,
    // so a new simulator doesn't have it yet. Without it these tests say nothing.
    private func needCzech() async throws {
        do { try await wait(for: "the Czech dictionary", seconds: 20) { await words("qzxwvkj", ["cs_CZ"]) == ["qzxwvkj"] } }
        catch is Timeout { throw XCTSkip("This device has no Czech dictionary yet.") }
    }

    func testAcceptsEveryLanguageTheWriterHasAKeyboardFor() async throws {
        try await needCzech()
        let czech = "Starý muž seděl na břehu."
        let mixed = "He told us the old word břehu again, which nobody there had heard, and it was wierd."
        await expect(mixed, ["en_US"], ["břehu", "wierd"])
        await expect(mixed, ["en_US", "cs_CZ"], ["wierd"])
        await expect(czech, ["en_US", "cs_CZ"], [])
        await expect("The colour, the color, the wierd.", ["en_US", "en_GB"], ["wierd"])
        await expect("The colour, the color.", ["en_GB"], ["color"])
        // A dictionary for other letters doesn't excuse a word.
        await expect("The wierd старик", ["el_GR", "en_US", "zh_Hans", "ja_JP"], ["wierd"])
        // A passage in a language without a keyboard, with a dictionary and without.
        await expect("Le vieil homme était assis au bord de la mer.", ["en_US"], [])
        try await wait(for: "the French dictionary", seconds: 10) {
            await words("Le vieil homme était asssis au bord de la mer.", ["en_US"]) == ["asssis"]
        }
        await expect("Mladý muž sedel na brehu a díval sa na more.", ["en_US"], [])
    }

    // A few lines in another language don't keep the others waiting for its dictionary.
    func testAnswersBeforeAnotherDictionaryIsThere() async throws {
        let spelling = Spelling(languages: { ["en_US"] }), checker = LateChecker()
        spelling.checker = checker
        var told = 0
        spelling.changed = { _ in told += 1 }
        let french = "Le vieil homme était asssis au bord de la mer."
        let start = ContinuousClock.now
        let early = await spelling.check([french, french + " " + french, "The wierd one"])
        XCTAssertLessThan(start.duration(to: .now), .milliseconds(500))
        XCTAssertEqual(early, [[], [], [4, 5]])
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(told, 0)
        checker.late = ["de"]
        try await wait(for: "the French dictionary", seconds: 5) { told > 0 }
        let word = (french as NSString).range(of: "asssis")
        let found = await spelling.check([french])
        XCTAssertEqual(found, [[word.location, word.length]])
        // One that never comes marks nothing, and the page isn't asked to try again.
        let german = "Der alte Mann saß am Ufer und schaute auf das weite Meerr hinaus."
        for wait in [3500, 200] {
            let none = await spelling.check([german])
            XCTAssertEqual(none, [[]])
            try await Task.sleep(for: .milliseconds(wait))
        }
        XCTAssertEqual(told, 1, "Once for all lines")
    }

    // iOS lists dictionaries that a device doesn't have, and they accept anything.
    func testWaitsOnceForADictionaryThatDoesNotCome() async throws {
        let checker = UITextChecker(), word = "qzxwvkj"
        func accepts(_ name: String) -> Bool {
            checker.rangeOfMisspelledWord(in: word, range: NSRange(location: 0, length: 7), startingAt: 0, wrap: false, language: name).location == NSNotFound
        }
        let latin = UITextChecker.availableLanguages.filter { Locale.Language(identifier: $0).script?.identifier == "Latn" }
        _ = latin.map(accepts)
        try await Task.sleep(for: .seconds(2))
        guard let absent = latin.first(where: accepts) else { throw XCTSkip("This device has every dictionary.") }
        let spelling = Spelling(), text = "The wierd house"
        let first = await spelling.check(text, dictionaries: ["en_US", absent])
        XCTAssertEqual(first, [NSRange(location: 4, length: 5)], absent)
        let start = ContinuousClock.now
        for _ in 0..<10 { _ = await spelling.check(text, dictionaries: ["en_US", absent]) }
        XCTAssertLessThan(start.duration(to: .now), .seconds(1), absent)
    }

    func testChoosesDictionaries() {
        let all = ["en_US", "cs_CZ", "en_GB", "es_MX", "es_ES", "zh_Hans"]
        func chosen(_ keyboards: [String], _ device: [String]) -> [String] { Spelling.dictionaries(keyboards: keyboards, device: device, available: all) }
        XCTAssertEqual(chosen(["en-GB", "emoji"], ["en-US"]), ["en_GB"])
        XCTAssertEqual(chosen(["en-US", "en-GB", "cs-CZ"], []), ["en_US", "en_GB", "cs_CZ"])
        XCTAssertEqual(chosen(["es-419", "en-JP", "en-GB"], ["cs-US", "en-CZ"]), ["en_GB", "es_MX", "cs_CZ"])
        XCTAssertEqual(chosen(["sk-SK", "emoji"], ["sk-SK"]), [])
        XCTAssertFalse(chosen(UITextInputMode.activeInputModes.compactMap(\.primaryLanguage), Locale.preferredLanguages).isEmpty)
    }

    func testLearnsAndForgetsAName() async {
        let name = "Quorblatz", spelling = Spelling()
        defer { UITextChecker.unlearnWord(name) }
        var told: [String] = []
        spelling.changed = { told.append($0) }
        XCTAssertNil(spelling.menu)
        spelling.select(name, NSRange(location: 0, length: 40))
        XCTAssertNil(spelling.menu)
        spelling.select(name, NSRange(location: 0, length: name.count))
        func press(_ title: String) throws {
            let action = try XCTUnwrap(spelling.menu?.children.first as? UIAction)
            XCTAssertEqual(action.title, title)
            action.performWithSender(nil, target: nil)
        }
        XCTAssertNoThrow(try press("Learn Spelling"))
        var found = await spelling.check([name])
        XCTAssertEqual(found, [[]])
        XCTAssertNoThrow(try press("Unlearn Spelling"))
        found = await spelling.check([name])
        XCTAssertEqual(found, [[0, name.count]])
        XCTAssertEqual(told, [name, name])
        // A menu made for another word than the one selected now.
        let old = spelling.menu?.children.first as? UIAction
        XCTAssertEqual(old?.title, "Learn Spelling")
        spelling.select("hosue", NSRange(location: 0, length: 5))
        old?.performWithSender(nil, target: nil)
        XCTAssertFalse(UITextChecker.hasLearnedWord(name))
        XCTAssertFalse(UITextChecker.hasLearnedWord("hosue"))
        spelling.select("", NSRange())
        XCTAssertNil(spelling.menu)
    }

    // A page that starts again hasn't named a word yet.
    func testForgetsTheWordOfAClosedPage() async throws {
        let (web, _) = try await openPage()
        web.spelling?.select("hosue", NSRange(location: 0, length: 5))
        XCTAssertNotNil(web.spelling?.menu)
        web.webViewWebContentProcessDidTerminate(web)
        XCTAssertNil(web.spelling?.menu)
        try await waitForEditor(web)
    }

    // The writer adds a keyboard in Settings and comes back.
    func testUsesTheLanguageOfANewKeyboard() async throws {
        try await needCzech()
        var languages = ["en_US"], told: [String] = []
        let spelling = Spelling(languages: { languages })
        spelling.changed = { told.append($0) }
        let text = "The old word břehu and the wierd one"
        var found = await spelling.check([text])
        XCTAssertEqual(found, [[13, 5, 27, 5]])
        NotificationCenter.default.post(name: UIApplication.didBecomeActiveNotification, object: nil)
        XCTAssertEqual(told, [])
        languages.append("cs_CZ")
        NotificationCenter.default.post(name: UIApplication.didBecomeActiveNotification, object: nil)
        XCTAssertEqual(told, [""])
        found = await spelling.check([text])
        XCTAssertEqual(found, [[27, 5]])
    }

    // MARK: The page

    // Red pixels, wherever they come from.
    private func red(_ web: WebHost) throws -> Int {
        let picture = UIGraphicsImageRenderer(bounds: web.bounds).image { _ in web.drawHierarchy(in: web.bounds, afterScreenUpdates: true) }
        let image = try XCTUnwrap(picture.cgImage), width = image.width, height = image.height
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
    private func turnOn(_ web: WebHost, _ on: Bool = true) async throws {
        _ = try await call(web, """
            document.querySelector('[data-go=settings]').click()
            while (!document.querySelector('[data-opt=spell]')) await new Promise(done => setTimeout(done, 50))
            const box = document.querySelector('[data-opt=spell]')
            box.checked = \(on)
            box.dispatchEvent(new Event('change', {bubbles: true}))
            document.querySelector('[data-go=write]').click()
            return ''
            """)
        try await waitForEditor(web)
    }
    private static let marks = """
        [...CSS.highlights.get('spelling') ?? []].map(mark => {
            const range = document.createRange()
            range.setStart(mark.startContainer, mark.startOffset)
            range.setEnd(mark.endContainer, mark.endOffset)
            return String(range)
        }).join('|')
        """

    // The words were there before, and no caret goes near them. This is what
    // iOS leaves unmarked by itself.
    func testMarksTheWholeText() async throws {
        let (web, _) = try await openPage()
        try await waitForEditor(web)
        _ = try await call(web, "const ed = document.querySelector('#editor'); ed.focus(); ed.insertText('The wierd house.\\n\\nMore hosue words.\\n\\nNothing here.'); return ''")
        XCTAssertEqual(try red(web), 0)
        try await turnOn(web)
        try await wait(for: "the marks", seconds: 10) { try await call(web, "return \(Self.marks)") == "wierd|hosue" }
        try await wait(for: "red lines", seconds: 10) { try red(web) > 100 }
        // Drawn again, the lines keep them.
        let before = try red(web)
        _ = try await call(web, "const ed = document.querySelector('#editor'); ed.setSelectionRange(ed.value.length); ed.blur(); ed.value += ' And more.'; return ''")
        try await Task.sleep(for: .seconds(1))
        XCTAssertEqual(Double(try red(web)), Double(before), accuracy: Double(before) / 4)
    }

    // Letters that don't come from the keys on screen get iOS's own marks as well.
    func testShowsOneMark() async throws {
        let (web, _) = try await openPage()
        try await waitForEditor(web)
        try await turnOn(web)
        let content = try XCTUnwrap(web.scrollView.subviews.first { String(describing: Swift.type(of: $0)) == "WKContentView" })
        let keys = try XCTUnwrap(content as? any UIKeyInput)
        _ = try await call(web, "document.querySelector('#editor').focus(); return ''")
        web.becomeFirstResponder()
        for letter in "The wierd one " { keys.insertText(String(letter)) }
        try await wait(for: "the mark", seconds: 10) { try await call(web, "return \(Self.marks)") == "wierd" }
        try await Task.sleep(for: .seconds(1))
        XCTAssertGreaterThan(try red(web), 100)
        // Without ours, nothing is left.
        _ = try await call(web, "CSS.highlights.get('spelling').clear(); return ''")
        try await wait(for: "a page without red", seconds: 5) { try red(web) == 0 }
    }

    // Marks on the wrong letters, and words on screen without one.
    private static let faults = """
        const marks = [...CSS.highlights.get('spelling') ?? []], has = new Set(), faults = []
        for (const mark of marks) {
            const word = mark.startContainer.data?.slice(mark.startOffset, mark.endOffset)
            if (mark.startContainer !== mark.endContainer || !/^(wierd|hosue)$/.test(word)) faults.push('on ' + word)
            has.add(mark.startContainer)
        }
        if (whole) for (const line of document.querySelector('#editor').children) {
            const box = line.getBoundingClientRect()
            if (box.bottom < 0 || box.top > innerHeight) continue
            const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
            for (let node; node = walker.nextNode();) if (/wierd|hosue/.test(node.data) && !has.has(node)) faults.push('none on ' + node.data)
        }
        return faults.join('|')
        """
    func testMarksStayOnTheirWords() async throws {
        let (web, service) = try await openPage()
        try await waitForEditor(web)
        try await turnOn(web)
        let content = try XCTUnwrap(web.scrollView.subviews.first { String(describing: Swift.type(of: $0)) == "WKContentView" })
        let keys = try XCTUnwrap(content as? any UITextInput)
        _ = try await call(web, "const ed = document.querySelector('#editor'); ed.focus(); ed.insertText(Array(60).fill('The wierd house.\\n\\nMore hosue words.').join('\\n\\n')); scrollTo(0, 0); return ''")
        web.becomeFirstResponder()
        func check(_ what: String) async throws {
            // In the very next frame, and once the app has answered.
            let now = try await call(web, "await new Promise(done => requestAnimationFrame(() => setTimeout(done))); const whole = false; " + Self.faults)
            XCTAssertEqual(now, "", what)
            var last = ""
            do {
                try await wait(for: what, seconds: 10) {
                    last = try await call(web, "const whole = true; " + Self.faults)
                    return last.isEmpty
                }
            } catch { XCTFail(what + ": " + last) }
        }
        func caret(before word: String) async throws {
            _ = try await call(web, "const ed = document.querySelector('#editor'); ed.setSelectionRange(ed.value.indexOf('\(word)')); return ''")
        }
        func undo() async throws { _ = try await call(web, "document.querySelector('#editor').undo(); return ''") }
        try await check("opened")
        try await caret(before: "wierd")
        for letter in "old " {
            keys.insertText(String(letter))
            let now = try await call(web, "await new Promise(done => requestAnimationFrame(() => setTimeout(done))); const whole = false; " + Self.faults)
            XCTAssertEqual(now, "", "typing")
        }
        try await check("typed")
        try await undo()
        try await check("undone")
        try await caret(before: "wierd")
        keys.insertText("\n")
        try await check("a new line")
        keys.deleteBackward()
        try await check("joined")
        try await caret(before: "More hosue")
        for text in ["t", "th", "the"] {
            keys.setMarkedText(text, selectedRange: NSRange(location: text.count, length: 0))
            try await check("composing")
        }
        keys.insertText("the ")
        try await check("composed")
        // An iPhone is turned. On an iPad the window becomes narrow and wide again.
        let window = try XCTUnwrap(window), frame = window.frame
        for turned in [true, false] {
            let before = web.bounds.width
            if UIDevice.current.userInterfaceIdiom == .phone {
                window.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: turned ? .landscapeRight : .portrait))
            } else { window.frame = turned ? CGRect(x: 0, y: 0, width: 400, height: frame.height) : frame }
            try await wait(for: "another width", seconds: 10) { web.bounds.width != before }
            try await check("another width")
        }
        _ = try await call(web, "scrollTo(0, document.documentElement.scrollHeight); return ''")
        try await check("scrolled")
        // The marks are never part of the text.
        let value = try await call(web, "return document.querySelector('#editor').value")
        XCTAssertTrue(value.hasPrefix("The wierd house.\n\nthe More hosue words.\n\nThe wierd"), String(value.prefix(80)))
        try await wait(for: "the save", seconds: 20) { try entryTexts(service).contains(value) }
        let html = try await call(web, "return String(document.querySelector('#editor').innerHTML.includes('spelling'))")
        XCTAssertEqual(html, "false")
    }

    // MARK: Speed

    // The checker works on the main thread, where the next key waits. Each letter
    // brings the whole paragraph again.
    func testALetterInALongParagraphHoldsNoKey() async {
        let line = "The tide wnet out before anyone woke, and the wierd harbor smelled of rope and old iorn. "
        let words = ["a", "the", "tide", "went", "out", "before", "iron", "rope"]
        let text = String(repeating: line, count: 43), spelling = Spelling(languages: { ["en_US", "cs_CZ", "es_MX"] })
        _ = await spelling.check([text])
        final class Keys { var done = false, longest = Duration.zero }
        // The best of many, as other work on the Mac slows some of them.
        var best = Duration.seconds(1)
        for i in 0..<30 {
            let keys = Keys()
            let waiting = Task { @MainActor in
                var last = ContinuousClock.now
                repeat {
                    try? await Task.sleep(for: .microseconds(100))
                    keys.longest = max(keys.longest, last.duration(to: .now))
                    last = .now
                } while !keys.done
            }
            try? await Task.sleep(for: .milliseconds(5))
            keys.longest = .zero
            let found = await spelling.check([text + words[i % 8] + " " + words[i / 8]])
            keys.done = true
            await waiting.value
            XCTAssertEqual(found[0].count, 43 * 3 * 2)
            XCTAssertEqual(found[0].suffix(2), [text.count - 6, 4]) // iorn
            best = min(best, keys.longest)
        }
        print("SPELLING longest wait of a key", best)
        XCTAssertLessThan(best, .milliseconds(5))
    }

    // From a letter to the next frame, in a long chapter with a mark in every
    // line. Off and on take turns, as other work on the Mac slows both.
    func testTypingStaysFast() async throws {
        let (web, _) = try await openPage()
        try await waitForEditor(web)
        var times: [Bool: [Double]] = [:]
        for _ in 0..<4 {
            for on in [false, true] {
                try await turnOn(web, on)
                _ = try await call(web, """
                    const ed = document.querySelector('#editor')
                    ed.value = Array.from({length: 300}, (_, i) => 'Line ' + i + ' has a wierd word, and the tide went out before anyone woke and the harbour smelled of rope.').join('\\n\\n')
                    ed.focus()
                    ed.setSelectionRange(ed.value.indexOf('\\n', 6000))
                    return ''
                    """)
                try await wait(for: "the marks", seconds: 20) {
                    try await call(web, "return String((CSS.highlights.get('spelling')?.size ?? 0) > 5)") == String(on)
                }
                try await Task.sleep(for: .seconds(1))
                times[on, default: []] += try await call(web, """
                    const times = []
                    for (let i = 0; i < 40; i++) {
                        const start = performance.now()
                        document.execCommand('insertText', false, 'wierd '[i % 6])
                        await new Promise(done => requestAnimationFrame(() => { const port = new MessageChannel(); port.port1.onmessage = done; port.port2.postMessage(0) }))
                        times.push(performance.now() - start)
                        await new Promise(done => setTimeout(done, 40))
                    }
                    return times.join(' ')
                    """).split(separator: " ").compactMap { Double($0) }
            }
        }
        let off = times[false, default: []].sorted(), on = times[true, default: []].sorted()
        XCTAssertEqual(on.count, 160)
        XCTAssertEqual(off.count, on.count)
        print("SPELLING ms from a letter to the page, median and 95%: off \(off[80]) \(off[152]), on \(on[80]) \(on[152])")
        XCTAssertLessThan(on[80], off[80] + 8)
    }
}
