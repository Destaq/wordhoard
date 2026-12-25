import AppKit

// WebKit changes some straight quotes as they're typed and misses others. The
// page does it instead (src/quotes.ts), so WebKit's own switch stays off here.
@MainActor
final class Quotes: NSObject {
    static let shared = Quotes(defaults: .standard)
    static let key = "WebAutomaticQuoteSubstitutionEnabled"
    // What the writer chose in the Substitutions menu. It wins over macOS.
    private var chosen: Bool?
    private let defaults: UserDefaults
    var changed: (@MainActor () -> Void)?
    init(defaults: UserDefaults) { self.defaults = defaults }

    var on: Bool { chosen ?? NSSpellChecker.isAutomaticQuoteSubstitutionEnabled }

    // WebKit reads its switch once, with the first web view. The arguments
    // domain only lasts until the app quits, so the writer's choice stays.
    func takeOver() {
        chosen = defaults.object(forKey: Self.key) as? Bool
        var arguments = defaults.volatileDomain(forName: UserDefaults.argumentDomain)
        arguments[Self.key] = false
        defaults.removeVolatileDomain(forName: UserDefaults.argumentDomain)
        defaults.setVolatileDomain(arguments, forName: UserDefaults.argumentDomain)
        NotificationCenter.default.addObserver(self, selector: #selector(systemChanged),
            name: NSSpellChecker.didChangeAutomaticQuoteSubstitutionNotification, object: nil)
    }

    // The marks for speech and for a quotation inside it, which the writer can
    // change in System Settings.
    var settings: [String: Any] {
        let languages = ["en", "cs", "sk", "de", "fr", "es", "it", "pt", "nl", "pl", "sv", "da", "nb", "fi", "ro", "hu",
                         "hr", "sl", "tr", "ru", "uk", "bg", "el"]
        let marks = languages.map { ($0, NSSpellChecker.shared.userQuotesArray(forLanguage: $0)) }.filter { $0.1.count == 4 }
        return ["on": on, "marks": Dictionary(uniqueKeysWithValues: marks)]
    }

    // Smart Quotes in WebKit's Substitutions menu now works this switch.
    func extend(_ menu: NSMenu) {
        for item in menu.items {
            if item.identifier?.rawValue == "WKMenuItemIdentifierSmartQuotes" {
                item.target = self
                item.action = #selector(toggle)
                item.state = on ? .on : .off
            }
            if let submenu = item.submenu { extend(submenu) }
        }
    }

    @objc private func systemChanged() { changed?() }
    @objc private func toggle() {
        chosen = !on
        defaults.set(on, forKey: Self.key)
        changed?()
    }
}
