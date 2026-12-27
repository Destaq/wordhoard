import AppKit
import WebKit

private extension NSMenu {
    @discardableResult
    func item(_ title: String, _ action: Selector, _ key: String = "",
              _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
        let item = addItem(withTitle: title, action: action, keyEquivalent: key)
        item.keyEquivalentModifierMask = modifiers
        return item
    }
}

extension AppDelegate {
    func installMenus() {
        let bar = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let submenu = NSMenu(title: title)
            bar.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = submenu
            return submenu
        }

        let name = SyncBuild.name, app = menu(name)
        app.item("About \(name)", #selector(showAbout)).target = self
        #if !STORE
        if SyncBuild.trial == nil { app.item("Check for Updates…", #selector(Updater.checkFromMenu)).target = updater }
        #endif
        app.addItem(.separator())
        app.item("Settings…", #selector(showSettings), ",").target = self
        app.addItem(.separator())
        app.item("Hide \(name)", #selector(NSApplication.hide(_:)), "h")
        app.item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option])
        app.item("Show All", #selector(NSApplication.unhideAllApplications(_:)))
        app.addItem(.separator())
        app.item("Quit \(name)", #selector(NSApplication.terminate(_:)), "q")

        // Leave targets unset so the focused editor receives the actions.
        let edit = menu("Edit")
        edit.item("Undo", Selector(("undo:")), "z")
        edit.item("Redo", Selector(("redo:")), "z", [.command, .shift])
        edit.addItem(.separator())
        edit.item("Cut", #selector(NSText.cut(_:)), "x")
        edit.item("Copy", #selector(NSText.copy(_:)), "c")
        edit.item("Paste", #selector(NSText.paste(_:)), "v")
        edit.item("Paste and Match Style", #selector(NSTextView.pasteAsPlainText(_:)), "v", [.command, .option, .shift])
        edit.item("Select All", #selector(NSText.selectAll(_:)), "a")
        edit.addItem(.separator())
        edit.item("Find…", #selector(find), "f").target = self
        edit.item("Search Manuscript or Journal…", #selector(searchAll), "f", [.command, .shift]).target = self
        edit.item("Find and Replace…", #selector(findAndReplace), "f", [.command, .option]).target = self

        let view = menu("View")
        view.item("Reload", #selector(reloadPage), "r").target = self
        view.addItem(.separator())
        view.item("Actual Size", #selector(actualSize), "0").target = self
        view.item("Zoom In", #selector(zoomIn), "+").target = self
        let equal = view.item("Zoom In", #selector(zoomIn), "=")
        equal.target = self
        equal.isHidden = true
        equal.allowsKeyEquivalentWhenHidden = true
        view.item("Zoom Out", #selector(zoomOut), "-").target = self
        view.addItem(.separator())
        view.item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])

        let window = menu("Window")
        window.item("Close", #selector(NSWindow.performClose(_:)), "w")
        window.item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m")
        window.item("Zoom", #selector(NSWindow.performZoom(_:)))
        window.addItem(.separator())
        window.item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:)))

        let help = menu("Help")
        help.item("Wordhoard Guide", #selector(showGuide), "?").target = self
        #if !STORE
        help.item("Technical Notes", #selector(showReadme)).target = self
        #endif
        NSApp.mainMenu = bar
        NSApp.windowsMenu = window
        NSApp.helpMenu = help
    }

    @objc private func showAbout(_ sender: NSMenuItem) { About.show() }
    @objc private func showSettings(_ sender: NSMenuItem) { native.openSettings() }
    @objc private func find(_ sender: NSMenuItem) { native.find("find") }
    @objc private func searchAll(_ sender: NSMenuItem) { native.find("search-all") }
    @objc private func findAndReplace(_ sender: NSMenuItem) { native.find("replace") }
    @objc private func reloadPage(_ sender: NSMenuItem) {
        if privacy?.isCovered != true { finishWriting() }
    }
    @objc private func actualSize(_ sender: NSMenuItem) { webView.pageZoom = 1 }
    @objc private func zoomIn(_ sender: NSMenuItem) { webView.pageZoom = min(2, webView.pageZoom + 0.1) }
    @objc private func zoomOut(_ sender: NSMenuItem) { webView.pageZoom = max(0.5, webView.pageZoom - 0.1) }

    @objc private func showGuide(_ sender: NSMenuItem) {
        NSWorkspace.shared.open(URL(string: "https://wordhoard.simonilincev.com/guide")!)
    }
    #if !STORE
    @objc private func showReadme(_ sender: NSMenuItem) {
        if let url = Bundle.main.url(forResource: "README", withExtension: "md") {
            NSWorkspace.shared.open(url)
        }
    }
    #endif
}
