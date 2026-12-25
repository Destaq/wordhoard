import AppKit

extension DesktopTests {
    @MainActor
    static func testQuotes(in folder: URL) {
        // A path keeps the file out of the Preferences folder.
        let suite = folder.appending(component: "quotes").path, defaults = UserDefaults(suiteName: suite)!
        // Without a choice of the writer's own, macOS decides.
        let first = Quotes(defaults: defaults)
        precondition(first.on == NSSpellChecker.isAutomaticQuoteSubstitutionEnabled)
        defaults.set(!first.on, forKey: Quotes.key)
        let quotes = Quotes(defaults: defaults)
        quotes.takeOver()
        precondition(quotes.on != first.on)
        // WebKit finds its own switch off, whatever the writer chose.
        precondition(defaults.object(forKey: Quotes.key) as? Bool == false)
        precondition(defaults.persistentDomain(forName: suite)?[Quotes.key] as? Bool == quotes.on)
        precondition(quotes.settings["on"] as? Bool == quotes.on)
        precondition((quotes.settings["marks"] as? [String: [String]])?["en"]?.count == 4)

        // The item in the Substitutions menu shows the choice and changes it.
        let menu = NSMenu(), switches = NSMenu()
        menu.addItem(withTitle: "Substitutions", action: nil, keyEquivalent: "").submenu = switches
        let item = switches.addItem(withTitle: "Smart Quotes", action: nil, keyEquivalent: "")
        item.identifier = NSUserInterfaceItemIdentifier("WKMenuItemIdentifierSmartQuotes")
        var changes = 0
        quotes.changed = { changes += 1 }
        quotes.extend(menu)
        precondition(item.state == (quotes.on ? .on : .off))
        let before = quotes.on
        _ = item.target?.perform(item.action)
        precondition(quotes.on != before && changes == 1)
        precondition(defaults.persistentDomain(forName: suite)?[Quotes.key] as? Bool == quotes.on)
        precondition(defaults.object(forKey: Quotes.key) as? Bool == false)
    }
}
