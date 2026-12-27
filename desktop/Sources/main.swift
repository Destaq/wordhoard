import AppKit
import Security
import WebKit

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let downloads = Downloads()
    let native = NativeBridge()
    private(set) var privacy: PrivacyLock?
    #if STORE
    let journalFolder: JournalFolder
    var openedJournal: OpenedJournal?
    var nextJournal: OpenedJournal?
    var choosingJournal = false
    init(journalFolder: JournalFolder) { self.journalFolder = journalFolder }
    #else
    let updater = Updater()
    private let loopback = Loopback()
    #endif
    private(set) var appURL = SchemeHandler.url
    private(set) var webView: WKWebView!
    let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 1120, height: 800),
        styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
        backing: .buffered, defer: false)
    private var observations: [NSKeyValueObservation] = []
    private var startup: Task<Void, Never>?
    private var quitRequest: QuitRequest?
    private var quitting = false
    private var quitWithoutSaving = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Safari 17.2 brought the highlights that show misspelled words. Before
        // that WebKit has to mark them, which it only does with this switch on.
        if #unavailable(macOS 14.2) {
            UserDefaults.standard.set(true, forKey: "WebContinuousSpellCheckingEnabled")
        }
        Quotes.shared.takeOver()
        native.reminders.launch()
        #if !STORE
        if SyncBuild.trial == nil { forgetSpotify() }
        #endif
        startup = Task {
            do {
                #if STORE
                installStartMenu()
                guard let service = try await openStore() else { return NSApp.terminate(nil) }
                try Task.checkCancellation()
                #else
                let service = try await Task.detached {
                    let root = try WebService.assets()
                    return try WebService(publicRoot: root, openImmediately: false, syncs: SyncBuild.place != nil)
                }.value
                try Task.checkCancellation()
                appURL = try await loopback.selectTransport(for: service, selfTest: false).url
                try Task.checkCancellation()
                updater.backup = { try service.journal.copy(before: $0.description) }
                native.updater = updater
                #endif
                webView = makeWebView(service: service, url: appURL, offscreen: false)
                #if STORE
                webView.configuration.userContentController.addUserScript(
                    WKUserScript(source: storePage(syncs: service.syncs), injectionTime: .atDocumentStart, forMainFrameOnly: true))
                watchJournal()
                native.sync = syncRunner()
                #else
                if service.syncs {
                    webView.configuration.userContentController.addUserScript(
                        WKUserScript(source: SyncBuild.macDescription, injectionTime: .atDocumentStart, forMainFrameOnly: true))
                    native.sync = SyncRunner(service, page: native.syncPage)
                }
                #endif
                installMenus()
                configureWindow()
                let lock = PrivacyLock(window: window, webView: webView,
                                       stopCapture: native.stopDictation, onUnlock: native.uncovered)
                privacy = lock
                native.attach(to: webView, url: appURL, privacy: lock)
                #if SANDBOX_TRIAL
                trial.show(window)
                #else
                window.makeKeyAndOrderFront(nil)
                NSApp.activate()
                #endif
                if !lock.isCovered { window.makeFirstResponder(webView) }
                webView.load(URLRequest(url: appURL))
                #if !STORE
                updater.start()
                #endif
            } catch {
                #if !STORE
                loopback.stop()
                #endif
                #if SANDBOX_TRIAL
                trial.failed(error)
                #endif
                guard !Task.isCancelled else { return }
                let alert = NSAlert()
                alert.messageText = "\(SyncBuild.name) couldn’t start"
                alert.informativeText = error.localizedDescription
                alert.addButton(withTitle: "Quit")
                alert.runModal()
                NSApp.terminate(nil)
            }
        }
    }

    #if !STORE
    // Versions before 1.0.3 kept a Spotify sign-in in Keychain.
    private func forgetSpotify() {
        SecItemDelete([kSecClass as String: kSecClassGenericPassword,
                       kSecAttrService as String: "local.wordhoard.desktop.spotify",
                       kSecAttrAccount as String: "Spotify"] as CFDictionary)
        try? FileManager.default.removeItem(
            at: .applicationSupportDirectory.appending(component: ".local.wordhoard.desktop.spotify.lock"))
    }
    #endif

    private func configureWindow() {
        window.delegate = self
        window.title = SyncBuild.name
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.collectionBehavior = .fullScreenPrimary
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden  // still named in the Window menu and Mission Control
        window.titlebarSeparatorStyle = .none
        window.toolbarStyle = .unified
        window.contentMinSize = NSSize(width: 600, height: 500)
        if !window.setFrameUsingName("Wordhoard") { window.center() }
        window.setFrameAutosaveName("Wordhoard")

        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.translatesAutoresizingMaskIntoConstraints = false
        let content = NSView()
        window.contentView = content
        content.addSubview(webView)
        let guide = content.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: guide.topAnchor),
            webView.bottomAnchor.constraint(equalTo: guide.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: guide.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: guide.trailingAnchor)
        ])

        // Keep CSS prefers-color-scheme tied to macOS even when the user picks
        // a different paper in Wordhoard and the title needs contrasting text.
        observations = [
            NSApp.observe(\.effectiveAppearance, options: [.initial]) { [weak webView] app, _ in
                MainActor.assumeIsolated { webView?.appearance = app.effectiveAppearance }
            },
            webView.observe(\.title) { [weak self] view, _ in
                MainActor.assumeIsolated {
                    if self?.privacy?.isCovered != true { self?.window.title = view.title ?? "Wordhoard" }
                }
            },
            webView.observe(\.underPageBackgroundColor) { [weak window] view, _ in
                MainActor.assumeIsolated {
                    guard let paper = view.underPageBackgroundColor else { return }
                    window?.backgroundColor = paper
                    if let rgb = paper.usingColorSpace(.sRGB) {
                        window?.appearance = NSAppearance(named: rgb.brightnessComponent < 0.5 ? .darkAqua : .aqua)
                    }
                }
            }
        ]
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        // Keep the page alive for the same save as Command-Q.
        NSApp.terminate(nil)
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        startup?.cancel()
        guard webView?.url != nil else { return .terminateNow }
        quitting = true
        finishWriting()
        return .terminateLater
    }

    func finishWriting() {
        // A quit during Reload joins the same in-flight dictation and save.
        guard quitRequest == nil else { return }
        let request = QuitRequest(canLeaveOnTimeout: { [native] in native.canLeave(nil) },
                                  confirm: { [weak self] in
                                      guard let self, quitting, Self.confirmQuit() else { return false }
                                      quitWithoutSaving = true
                                      return true
                                  },
                                  reply: { [weak self] saved in self?.didSave(saved) })
        quitRequest = request
        native.finishWriting { saved in request.finish(saved: saved) }
    }

    private func didSave(_ saved: Bool) {
        quitRequest = nil
        native.leaving = quitting && saved
        #if STORE
        if switchJournal(saved: saved && !quitting) { return }
        #endif
        if quitting {
            quitting = false
            #if !STORE
            if !saved { updater.quitCancelled() }
            #endif
            Task {
                // The save is safe. This only sends it to the other devices.
                // Nothing can be typed any more once the window is gone.
                if saved, let sync = native.sync {
                    window.orderOut(nil)
                    await sync.finish()
                }
                NSApp.reply(toApplicationShouldTerminate: saved)
            }
        } else if saved, privacy?.isCovered != true {
            webView.reload()
        } else if !saved {
            let alert = NSAlert()
            alert.messageText = "Wordhoard couldn’t confirm the save"
            alert.informativeText = "Your writing is still open. Review the save status and try again."
            alert.beginSheetModal(for: window)
        }
    }

    func applicationDidBecomeActive(_ notification: Notification) { native.sync?.returned() }
    func applicationDidResignActive(_ notification: Notification) { if let sync = native.sync { Task { await sync.left() } } }

    private static func confirmQuit() -> Bool {
        let alert = NSAlert()
        alert.messageText = "Wordhoard couldn’t confirm the save."
        alert.informativeText = "You may lose your latest edits if you quit now. Choose Cancel to keep writing and check the save status."
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Quit Anyway").hasDestructiveAction = true
        return alert.runModal() == .alertSecondButtonReturn
    }

    #if !STORE
    func applicationWillTerminate(_ notification: Notification) {
        loopback.stop()
        updater.finish(saved: !quitWithoutSaving)
    }
    #endif
}

umask(0o077)
#if STORE
// Settle which journal this build may open before anything else runs.
let journalFolder: JournalFolder
do { journalFolder = try .forThisApp() } catch {
    FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
    #if !SANDBOX_TRIAL
    // An app that is gone again without a word looks broken.
    NSApplication.shared.setActivationPolicy(.regular)
    NSApp.activate()
    let alert = NSAlert()
    alert.messageText = "Wordhoard couldn’t start"
    alert.informativeText = error.localizedDescription + " Your journal wasn’t opened or changed. If this happens again, install Wordhoard again from the App Store."
    alert.addButton(withTitle: "Quit")
    alert.runModal()
    #endif
    exit(EX_CONFIG)
}
#else
// Handle the test modes before creating a window or opening the default journal.
let arguments = CommandLine.arguments
if let mode = arguments.dropFirst().first, mode == "--serve-stdio" || mode == "--self-test" {
    guard arguments.count == 3, !arguments[2].isEmpty else {
        FileHandle.standardError.write(Data("Usage: Wordhoard \(mode) <folder>\n".utf8))
        exit(2)
    }
    do {
        let service = try WebService(home: URL(filePath: arguments[2]), publicRoot: WebService.assets())
        if mode == "--serve-stdio" {
            try service.serveStdio()
            exit(EXIT_SUCCESS)
        }
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        Task {
            let loopback = Loopback()
            do {
                let results = try await loopback.selectTransport(for: service, selfTest: true).checks
                results.forEach { $0.report() }
                loopback.stop()
                exit(results.allSatisfy(\.ok) ? EXIT_SUCCESS : EXIT_FAILURE)
            } catch {
                Check.failure(error.localizedDescription).report()
                exit(EXIT_FAILURE)
            }
        }
        app.run()
        exit(EXIT_FAILURE)
    } catch {
        if mode == "--self-test" { Check.failure(error.localizedDescription).report() }
        else { FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8)) }
        exit(EXIT_FAILURE)
    }
}

#endif

let app = NSApplication.shared
#if STORE
let delegate = AppDelegate(journalFolder: journalFolder)
#if SANDBOX_TRIAL
trial.listen(delegate)
#endif
#else
let delegate = AppDelegate()
#endif
#if SANDBOX_TRIAL
app.setActivationPolicy(.accessory)
#else
app.setActivationPolicy(.regular)
#endif
app.delegate = delegate
app.run()
