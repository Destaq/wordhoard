import NaturalLanguage
import UIKit

// On iOS 27, WebKit marks no word that is typed on the keyboard, in any app's web
// view, though it has corrections for it. The marks it does make are gone when the
// line is drawn again. As on the Mac, the page asks for the lines on screen
// instead and draws the marks itself (src/spelling.ts).
@MainActor
final class Spelling {
    // The dictionaries of one script. Each has something to say only about words
    // in its own, and leaves out names in capitals and words with digits.
    private final class Script {
        let words: NSRegularExpression, names: [String]
        // What they said about each sentence.
        var checked: [String: [NSRange]] = [:]
        init(words: NSRegularExpression, names: [String]) { (self.words, self.names) = (words, names) }
    }
    // No language has these words, so a dictionary that accepts one isn't there yet.
    private static let nonsense = ["Latn": "qzxwvkj", "Cyrl": "жщшчфыъ", "Grek": "ξψζχφβ"]

    /// Told when the words that are wrong have changed, with the one learned.
    var changed: ((String) -> Void)?
    lazy var checker = UITextChecker()
    private nonisolated static let links = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
    // Or the next 400 letters, where a writer uses none.
    private nonisolated static let sentences = try! NSRegularExpression(
        pattern: #"[\s\S]{1,400}?[.!?…]["'”’)]*(?:\s+|$)|[\s\S]{1,400}(?!\S)|[\s\S]{1,400}"#)
    private var names: [String] = [], scripts: [Script] = [], absent: Set<String> = [], coming: Set<String> = []
    private var selected = (word: "", wrong: false), started = ContinuousClock.now
    private let languages: () -> [String]

    init(languages: (() -> [String])? = nil) {
        self.languages = languages ?? Self.current
        // The writer may have added a keyboard in Settings.
        NotificationCenter.default.addObserver(self, selector: #selector(returned), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    @objc private func returned() {
        // Another app may have learned a word.
        forget()
        guard !names.isEmpty, !absent.isEmpty || names != languages() else { return }
        names = []
        changed?("")
    }

    private func forget() { for script in scripts { script.checked = [:] } }

    // MARK: Languages

    private static func current() -> [String] {
        dictionaries(keyboards: UITextInputMode.activeInputModes.compactMap(\.primaryLanguage),
                     device: Locale.preferredLanguages, available: UITextChecker.availableLanguages)
    }

    // iOS has no setting for the language of the spell check. A writer has a
    // keyboard for each language they write in, with American or British English
    // as they chose. The languages of the device add what is missing.
    static func dictionaries(keyboards: [String], device: [String], available: [String]) -> [String] {
        var found: [String] = []
        for id in keyboards.map({ $0.replacingOccurrences(of: "-", with: "_") }) where available.contains(id) && !found.contains(id) {
            found.append(id)
        }
        for id in keyboards + device where !found.contains(where: { language($0) == language(id) }) {
            let exact = id.replacingOccurrences(of: "-", with: "_")
            if let name = available.contains(exact) ? exact : available.first(where: { language($0) == language(id) }) { found.append(name) }
        }
        return found
    }
    private static func language(_ id: String) -> Locale.LanguageCode? { Locale.Language(identifier: id).languageCode }

    private static func byScript(_ names: [String]) -> [Script] {
        var found: [(id: String, names: [String])] = []
        for name in names {
            guard let id = Locale.Language(identifier: name).script?.identifier else { continue }
            if let i = found.firstIndex(where: { $0.id == id }) { found[i].names.append(name) } else { found.append((id, [name])) }
        }
        return found.compactMap { script in
            (try? NSRegularExpression(pattern: "\\p{Script=\(script.id)}")).map { Script(words: $0, names: script.names) }
        }
    }

    // iOS reads a dictionary in the background when it is first asked for, and
    // until then finds every word right. It also lists some that this device
    // doesn't have. Those must not excuse the words of the others.
    private func loaded(_ names: [String]) async -> [String] {
        var waiting = names, turns = 0
        while true {
            waiting.removeAll(where: isLoaded)
            // The page waits 5 seconds for an answer, so wait only once for each.
            if absent.isSuperset(of: waiting) || turns == 60 {
                absent.formUnion(waiting)
                return names.filter { !waiting.contains($0) }
            }
            turns += 1
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    private func isLoaded(_ name: String) -> Bool {
        let id = Locale.Language(identifier: name).script?.identifier ?? ""
        return Self.nonsense[id].map { isWrong($0, NSRange(location: 0, length: $0.utf16.count), name) } ?? true
    }

    // MARK: Checking

    /// The start and length of each misspelled word, in UTF-16 units as in JavaScript.
    func check(_ texts: [String]) async -> [[Int]] {
        if names.isEmpty {
            let chosen = languages(), ready = await loaded(chosen)
            names = chosen
            scripts = Self.byScript(ready)
        }
        var found: [[Int]] = []
        for text in texts { found.append(await check(text, scripts).flatMap { [$0.location, $0.length] }) }
        return found
    }

    func check(_ text: String, dictionaries: [String]) async -> [NSRange] {
        await check(text, Self.byScript(await loaded(dictionaries)))
    }

    // Like iOS's own keyboard, accept a word that any of the languages knows.
    private func check(_ text: String, _ scripts: [Script]) async -> [NSRange] {
        // The checker only works here, where the keyboard waits for its turn, and
        // each letter brings the whole paragraph again. So ask only about the
        // sentence that has changed.
        var wrong: [NSRange] = []
        let whole = text as NSString
        for part in Self.sentences.matches(in: text, range: NSRange(location: 0, length: whole.length)).map(\.range) {
            let sentence = whole.substring(with: part)
            for script in scripts {
                var found = script.checked[sentence] ?? []
                if script.checked[sentence] == nil {
                    found = misspelled(sentence, script)
                    if script.checked.count > 2000 { script.checked = [:] }
                    script.checked[sentence] = found
                    if .now - started > .milliseconds(8) {
                        try? await Task.sleep(for: .milliseconds(1))
                        started = .now
                    }
                }
                wrong += found.map { NSRange(location: part.location + $0.location, length: $0.length) }
            }
        }
        guard !wrong.isEmpty else { return [] }
        let (language, addresses) = await Self.look(at: text)
        // A passage in another language, such as a French letter in an English novel.
        if let language, !scripts.contains(where: { $0.names.contains { Self.language($0) == language } }) {
            guard let name = UITextChecker.availableLanguages.first(where: { Self.language($0) == language }) else { return [] }
            guard isLoaded(name) else {
                // The other lines don't wait for it. The page asks again once it's there.
                if !absent.contains(name), coming.insert(name).inserted {
                    Task {
                        let ready = await !loaded([name]).isEmpty
                        coming.remove(name)
                        if ready { changed?("") }
                    }
                }
                return []
            }
            wrong.removeAll { !isWrong(text, $0, name) }
        }
        wrong.removeAll { word in addresses.contains { NSIntersectionRange($0, word).length > 0 } }
        return wrong.sorted { $0.location < $1.location }
    }

    // The language, if it is certain, and the addresses, which the Mac's checker
    // leaves out by itself. This part doesn't need the main thread.
    @concurrent
    private nonisolated static func look(at text: String) async -> (Locale.LanguageCode?, [NSRange]) {
        let recognizer = NLLanguageRecognizer()
        recognizer.processString(text)
        let best = recognizer.languageHypotheses(withMaximum: 1).first
        return (best.flatMap { $0.value > 0.95 ? Locale.Language(identifier: $0.key.rawValue).languageCode : nil },
                links?.matches(in: text, range: NSRange(location: 0, length: text.utf16.count)).map(\.range) ?? [])
    }

    private func misspelled(_ text: String, _ script: Script) -> [NSRange] {
        guard let first = script.names.first else { return [] }
        return misspelled(text, first).filter { word in
            script.words.firstMatch(in: text, range: word) != nil && script.names.dropFirst().allSatisfy { isWrong(text, word, $0) }
        }
    }

    private func misspelled(_ text: String, _ language: String) -> [NSRange] {
        let whole = NSRange(location: 0, length: text.utf16.count)
        var found: [NSRange] = [], at = 0
        while at < whole.length {
            let word = checker.rangeOfMisspelledWord(in: text, range: whole, startingAt: at, wrap: false, language: language)
            guard word.location != NSNotFound, word.length > 0 else { break }
            found.append(word)
            at = NSMaxRange(word)
        }
        return found
    }

    private func isWrong(_ text: String, _ word: NSRange, _ language: String) -> Bool {
        checker.rangeOfMisspelledWord(in: text, range: word, startingAt: word.location, wrap: false, language: language).location != NSNotFound
    }

    // MARK: Names

    /// The word the writer has selected. A length of 0 says that it isn't marked.
    func select(_ text: String, _ range: NSRange) {
        let wrong = range.length > 0 && NSMaxRange(range) <= text.utf16.count
        selected = (wrong ? (text as NSString).substring(with: range) : text, wrong)
    }

    /// For the menu over a selected word. The corrections in it are iOS's own.
    var menu: UIMenu? {
        let word = selected.word
        let action: UIAction
        if selected.wrong {
            action = UIAction(title: "Learn Spelling") { [weak self] _ in
                // The page may have named another word since the menu was made.
                guard let self, selected == (word, true) else { return }
                UITextChecker.learnWord(word)
                learned(word)
            }
        } else if !word.isEmpty, UITextChecker.hasLearnedWord(word) {
            action = UIAction(title: "Unlearn Spelling") { [weak self] _ in
                UITextChecker.unlearnWord(word)
                self?.learned(word)
            }
        } else { return nil }
        return UIMenu(options: .displayInline, children: [action])
    }
    // The word is still selected, and the menu can open again.
    private func learned(_ word: String) {
        selected.wrong.toggle()
        forget()
        changed?(word)
    }
}
