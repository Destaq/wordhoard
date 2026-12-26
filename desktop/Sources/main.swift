import AppKit
import Security
import WebKit

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let downloads = Downloads()
    let native = NativeBridge()
    let updater = Updater()
    private(set) var privacy: PrivacyLock?
    private let loopback = Loopback()
    private(set) var appURL = SchemeHandler.url
    private(set) var webView: WKWebView!
    private let window = NSWindow(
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
        if SyncBuild.trial == nil { forgetSpotify() }
        startup = Task {
            do {
                let service = try await Task.detached {
                    let root = try WebService.assets()
                    return try WebService(publicRoot: root, openImmediately: false, syncs: SyncBuild.place != nil)
                }.value
                try Task.checkCancellation()
                appURL = try await loopback.selectTransport(for: service, selfTest: false).url
                try Task.checkCancellation()
                updater.backup = { try service.journal.copy(before: $0.description) }
                native.updater = updater
                webView = makeWebView(service: service, url: appURL, offscreen: false)
                if service.syncs {
                    webView.configuration.userContentController.addUserScript(
                        WKUserScript(source: SyncBuild.macDescription, injectionTime: .atDocumentStart, forMainFrameOnly: true))
                    native.sync = SyncRunner(service, page: .init(merge: { [native] in await native.merge() }, send: { [native] in native.send($0) }))
                }
                installMenus()
                configureWindow()
                let lock = PrivacyLock(window: window, webView: webView,
                                       stopCapture: native.stopDictation, onUnlock: native.uncovered)
                privacy = lock
                native.attach(to: webView, url: appURL, privacy: lock)
                window.makeKeyAndOrderFront(nil)
                if !lock.isCovered { window.makeFirstResponder(webView) }
                NSApp.activate()
                webView.load(URLRequest(url: appURL))
                updater.start()
            } catch {
                loopback.stop()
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

    // Versions before 1.0.3 kept a Spotify sign-in in Keychain.
    private func forgetSpotify() {
        SecItemDelete([kSecClass as String: kSecClassGenericPassword,
                       kSecAttrService as String: "local.wordhoard.desktop.spotify",
                       kSecAttrAccount as String: "Spotify"] as CFDictionary)
        try? FileManager.default.removeItem(
            at: .applicationSupportDirectory.appending(component: ".local.wordhoard.desktop.spotify.lock"))
    }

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
        if quitting {
            quitting = false
            if !saved { updater.quitCancelled() }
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

    func applicationWillTerminate(_ notification: Notification) {
        loopback.stop()
        updater.finish(saved: !quitWithoutSaving)
    }
}

// Handle the test modes before creating a window or opening the default journal.
umask(0o077)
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

let app = NSApplication.shared
let delegate = AppDelegate()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
