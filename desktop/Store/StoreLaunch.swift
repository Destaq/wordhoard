import AppKit
import WebKit

extension AppDelegate {
    private func dialogs(over parent: NSWindow?) -> any JournalDialogs {
        #if SANDBOX_TRIAL
        trial
        #else
        JournalWindow(over: parent)
        #endif
    }

    private var syncs: Bool {
        #if SANDBOX_TRIAL
        Trial.syncs
        #else
        SyncBuild.place != nil
        #endif
    }

    // Returns nil when the user decides to quit.
    func openStore() async throws -> WebService? {
        let root = try WebService.assets(), dialogs = dialogs(over: nil)
        guard let opened = await JournalFinder(folder: journalFolder, dialogs: dialogs, publicRoot: root, syncs: syncs).start() else { return nil }
        openedJournal = opened
        journalFolder.remember(opened.journal)
        (dialogs as? JournalWindow)?.close()
        guard let checks = await startPage(JournalFolder.short(opened.journal.path), dialogs: dialogs, check: { try await checkPage(publicRoot: root) })
        else { return nil }
        (dialogs as? JournalWindow)?.close()
        #if SANDBOX_TRIAL
        trial.started(opened, checks)
        #endif
        native.journals = { [journalFolder] in journalFolder.summary }
        native.showJournal = { [weak self] in
            guard let home = try? self?.openedJournal?.service.journal.home else { return }
            NSWorkspace.shared.activateFileViewerSelecting([home])
        }
        native.openJournal = { [weak self] in self?.chooseJournal($0) }
        return opened.service
    }

    // Opens the other journal first. The page changes over only after its
    // writing is saved, so any problem leaves the open journal as it is.
    private func chooseJournal(_ key: String?) {
        guard !choosingJournal, nextJournal == nil, let openedJournal, window.attachedSheet == nil else { return }
        choosingJournal = true
        let dialogs = dialogs(over: window)
        Task {
            let next = await JournalFinder(folder: journalFolder, dialogs: dialogs, publicRoot: openedJournal.service.publicRoot,
                                           syncs: syncs, starting: false).another(key)
            (dialogs as? JournalWindow)?.close()
            choosingJournal = false
            guard let next else { return }
            nextJournal = next
            finishWriting()
        }
    }

    // Each journal has a runner of its own, which knows whether the download
    // has the same one open.
    func syncRunner() -> SyncRunner? {
        guard let service = openedJournal?.service, let home = try? service.journal.home else { return nil }
        let isShared = { [journalFolder] in journalFolder.isTheDownloads(home) }
        #if SANDBOX_TRIAL
        return trial.syncRunner(service, native.syncPage, isShared: isShared)
        #else
        return SyncRunner(service, page: native.syncPage, other: DownloadedApp(isShared: isShared))
        #endif
    }

    private var page: SchemeHandler? { webView.configuration.urlSchemeHandler(forURLScheme: "wordhoard") as? SchemeHandler }

    // Remember how new the open journal is, to know an older copy of it.
    func watchJournal() {
        guard let openedJournal else { return }
        page?.watch { [journalFolder] in journalFolder.changed(openedJournal.journal.key, at: $0) }
    }

    func switchJournal(saved: Bool) -> Bool {
        guard let next = nextJournal else { return false }
        nextJournal = nil
        guard saved, let page else {
            next.release()
            return false
        }
        let last = openedJournal
        openedJournal = next
        page.open(next.service) { [journalFolder] in journalFolder.changed(next.journal.key, at: $0) }
        journalFolder.remember(next.journal)
        let sync = native.sync
        // Whatever the old page still asks for isn't meant for this journal.
        native.nextSync = syncRunner()
        native.sync = nil
        Task {
            // The last words of the other journal may still have to go out.
            await sync?.retire()
            last?.release()
        }
        webView.load(URLRequest(url: appURL))
        #if SANDBOX_TRIAL
        trial.switched(next)
        #endif
        return true
    }

    // Command-Q, Command-H and Command-W work before there is a page.
    func installStartMenu() {
        let bar = NSMenu(), app = NSMenu(title: "Wordhoard"), window = NSMenu(title: "Window")
        app.addItem(withTitle: "Hide Wordhoard", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Quit Wordhoard", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        window.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        for menu in [app, window] { bar.addItem(withTitle: menu.title, action: nil, keyEquivalent: "").submenu = menu }
        NSApp.mainMenu = bar
    }
}
