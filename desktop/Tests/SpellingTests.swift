import AppKit

extension DesktopTests {
    @MainActor
    static func testSpelling() async {
        precondition(NativeRequest(["action": "spelling", "texts": ["One", ""]]) == .spelling(["One", ""]))
        for texts: Any in ["One", [1], [String(repeating: "a", count: 4001)], [String](repeating: "a", count: 201)] {
            precondition(NativeRequest(["action": "spelling", "texts": texts]) == nil)
        }
        precondition(NativeRequest(["action": "misspelling", "text": "One", "at": 0.0, "length": 3.0])
            == .misspelling("One", NSRange(location: 0, length: 3)))
        precondition(NativeRequest(["action": "misspelling", "text": "One", "at": -1, "length": 3]) == nil)

        var sent: [[String: String]] = []
        let spelling = Spelling { sent.append($0) }
        // Offsets count UTF-16 units, as in JavaScript.
        let text = "😀 qwzxvkj lamp"
        func marked(_ spans: [Int]) -> Bool {
            stride(from: 0, to: spans.count, by: 2).contains { spans[$0] == 3 && spans[$0 + 1] == 7 }
        }
        let found = await spelling.check([text, ""])
        precondition(found.count == 2 && marked(found[0]) && found[1].isEmpty)

        func titles() -> (NSMenu, [String]) {
            let menu = NSMenu()
            menu.addItem(withTitle: "Copy", action: nil, keyEquivalent: "")
            menu.addItem(.separator())
            let switches = NSMenu()
            let typing = switches.addItem(withTitle: "Check Spelling While Typing", action: nil, keyEquivalent: "")
            typing.identifier = NSUserInterfaceItemIdentifier("WKMenuItemIdentifierCheckSpellingWhileTyping")
            menu.addItem(withTitle: "Spelling and Grammar", action: nil, keyEquivalent: "").submenu = switches
            menu.addItem(.separator())
            menu.addItem(withTitle: "Speech", action: nil, keyEquivalent: "")
            spelling.extend(menu)
            return (menu, menu.items.map { $0.isSeparatorItem ? "-" : $0.title })
        }
        // WebKit's switches for its own checker are gone.
        let plain = ["Copy", "-", "Speech"]
        precondition(titles().1 == plain)
        spelling.mark(text, NSRange(location: 3, length: 7))
        let (menu, items) = titles()
        precondition(items.count > 6 && items.suffix(3) == plain)
        precondition(items.contains("Ignore Spelling") && items.contains("Learn Spelling"))
        // The word belongs to one menu only.
        precondition(titles().1 == plain)
        spelling.mark(text, NSRange(location: 3, length: 70))
        precondition(titles().1 == plain)
        let ignore = menu.item(withTitle: "Ignore Spelling")!
        _ = ignore.target?.perform(ignore.action, with: ignore)
        precondition(sent == [["kind": "learned", "word": "qwzxvkj"]])
        let left = await spelling.check([text])
        precondition(!marked(left[0]))
    }
}
