import AppKit
import WebKit

// WebKit's own checker only looks at words as they're typed. The page asks for
// the lines on screen instead, and draws the marks itself (src/spelling.ts).
@MainActor
final class Spelling: NSObject {
    private let checker = NSSpellChecker.shared
    private let tag = NSSpellChecker.uniqueSpellDocumentTag()
    private var marked: (text: String, range: NSRange)?
    private let send: @MainActor ([String: String]) -> Void

    init(send: @escaping @MainActor ([String: String]) -> Void) { self.send = send }

    // The start and length of each misspelled word, in UTF-16 units as in JavaScript.
    func check(_ texts: [String]) async -> [[Int]] {
        var found: [[Int]] = []
        for text in texts { found.append(await check(text)) }
        return found
    }

    // Like WebKit, let macOS tell the languages apart if the writer has chosen that.
    private func check(_ text: String) async -> [Int] {
        let types: NSTextCheckingResult.CheckingType = [.spelling, .orthography]
        return await withCheckedContinuation { continuation in
            // macOS answers on a background queue.
            checker.requestChecking(of: text, range: NSRange(location: 0, length: text.utf16.count),
                                    types: types.rawValue, options: nil, inSpellDocumentWithTag: tag) { @Sendable _, results, _, _ in
                continuation.resume(returning: results.filter { $0.resultType == .spelling }
                    .flatMap { [$0.range.location, $0.range.length] })
            }
        }
    }

    // The page names the word under the pointer just before the menu opens.
    func mark(_ text: String, _ range: NSRange) {
        marked = range.length > 0 && NSMaxRange(range) <= text.utf16.count ? (text, range) : nil
    }

    func extend(_ menu: NSMenu) {
        // These switches belong to WebKit's checker, which the page leaves off.
        if let at = menu.items.firstIndex(where: { $0.submenu?.items.contains {
            $0.identifier?.rawValue == "WKMenuItemIdentifierCheckSpellingWhileTyping"
        } == true }) {
            menu.removeItem(at: at)
            if at > 0, at < menu.items.count, menu.items[at - 1].isSeparatorItem, menu.items[at].isSeparatorItem {
                menu.removeItem(at: at)
            }
        }
        guard let (text, range) = marked else { return }
        marked = nil
        let word = (text as NSString).substring(with: range)
        var orthography: NSOrthography?
        let whole = NSRange(location: 0, length: text.utf16.count)
        checker.check(text, range: whole, types: NSTextCheckingResult.CheckingType.orthography.rawValue, options: nil,
                      inSpellDocumentWithTag: tag, orthography: &orthography, wordCount: nil)
        let language = checker.language(forWordRange: range, in: text, orthography: orthography)
        let guesses = checker.guesses(forWordRange: range, in: text, language: language, inSpellDocumentWithTag: tag) ?? []
        var items = guesses.map { item($0, #selector(correct), $0) }
        if items.isEmpty { items = [NSMenuItem(title: "No Guesses Found", action: nil, keyEquivalent: "")] }
        items += [.separator(), item("Ignore Spelling", #selector(ignore), word),
                  item("Learn Spelling", #selector(learn), word), .separator()]
        for (i, item) in items.enumerated() { menu.insertItem(item, at: i) }
    }

    private func item(_ title: String, _ action: Selector, _ word: String) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
        item.target = self
        item.representedObject = word
        return item
    }

    @objc private func correct(_ item: NSMenuItem) {
        if let word = item.representedObject as? String { send(["kind": "correct", "word": word]) }
    }

    // Until Wordhoard quits, as in other Mac apps.
    @objc private func ignore(_ item: NSMenuItem) {
        guard let word = item.representedObject as? String else { return }
        checker.ignoreWord(word, inSpellDocumentWithTag: tag)
        send(["kind": "learned", "word": word])
    }

    @objc private func learn(_ item: NSMenuItem) {
        guard let word = item.representedObject as? String else { return }
        checker.learnWord(word)
        send(["kind": "learned", "word": word])
    }
}

final class WritingView: WKWebView {
    var extendMenu: (@MainActor (NSMenu) -> Void)?

    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        super.willOpenMenu(menu, with: event)
        extendMenu?(menu)
    }
}
