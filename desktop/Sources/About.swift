import AppKit

// The text under the version number in About Wordhoard.
enum About {
    #if STORE
    // Nothing here leads to the download, which updates itself.
    static let links = [
        ("Website", "https://wordhoard.simonilincev.com"),
        ("Guide", "https://wordhoard.simonilincev.com/guide"),
        ("Privacy", "https://wordhoard.simonilincev.com/privacy"),
        ("Support", "https://wordhoard.simonilincev.com/support"),
        ("Email", "mailto:support@simonilincev.com"),
    ]
    #else
    static let links = [
        ("Website", "https://wordhoard.simonilincev.com"),
        ("Guide", "https://wordhoard.simonilincev.com/guide"),
        ("What’s New", "https://github.com/Destaq/wordhoard/releases"),
        ("Source Code", "https://github.com/Destaq/wordhoard"),
        ("Email Support", "mailto:support@simonilincev.com"),
    ]
    #endif

    static var credits: NSAttributedString {
        let center = NSMutableParagraphStyle()
        center.alignment = .center
        center.lineSpacing = 2
        center.paragraphSpacing = 10
        let text = NSMutableAttributedString()
        func add(_ words: String, _ color: NSColor = .labelColor, link: String? = nil) {
            var style: [NSAttributedString.Key: Any] = [
                .font: NSFont.systemFont(ofSize: NSFont.smallSystemFontSize), .foregroundColor: color, .paragraphStyle: center]
            if let link, let url = URL(string: link) { style[.link] = url }
            text.append(NSAttributedString(string: words, attributes: style))
        }
        add("A journal and a home for your books, stories and scripts, with one daily word count for all of them.\n")
        add("Your writing is saved on this Mac.\n", .secondaryLabelColor)
        for (index, (name, address)) in links.enumerated() {
            // Three links on the first line, two on the second.
            if index > 0 { add(index == 3 ? "\u{2028}" : "   ") }
            add(name, link: address)
        }
        return text
    }

    static let maker = "© 2026 Simon Ilincev. Free and open source."

    @MainActor static func show() {
        NSApp.orderFrontStandardAboutPanel(options: [.credits: credits, .init(rawValue: "Copyright"): maker])
    }
}
