import AppKit
import WebKit

@MainActor
final class NativeBridge: NSObject, WKScriptMessageHandlerWithReply {
    private weak var view: WKWebView?
    private weak var privacy: PrivacyLock?
    private var url: URL?
    private var dictation: Dictation?
    private lazy var spelling = Spelling { [weak self] in self?.send($0) }
    var leaving = false
    var editorReady = false
    #if STORE
    var journals: () -> [String: Any] = { [:] }
    var showJournal: () -> Void = {}
    var openJournal: (String?) -> Void = { _ in }
    #else
    var updater: Updater? {
        didSet { updater?.changed = { [weak self] in self?.send(["kind": "updates"]) } }
    }
    #endif
    // Only in a build with iCloud.
    var sync: SyncRunner?
    var syncPage: SyncRunner.Page {
        .init(merge: { [weak self] in await self?.merge() }, send: { [weak self] in self?.send($0) })
    }
    #if STORE
    // For the journal whose page is about to load.
    var nextSync: SyncRunner?
    func pageLoaded() {
        guard let nextSync else { return }
        sync = nextSync
        self.nextSync = nil
    }
    #endif
    private var pendingToday = false
    lazy var reminders = Reminders(scheduleChanged: { [weak self] in
        self?.send(["kind": "reminders"])
    }) { [weak self] in self?.openToday() }

    func attach(to view: WKWebView, url: URL, privacy: PrivacyLock) {
        self.view = view
        self.url = url
        self.privacy = privacy
        (view as? WritingView)?.extendMenu = { [weak self] in
            Quotes.shared.extend($0)
            // Without CSS highlights the page leaves the marks to WebKit.
            if #available(macOS 14.2, *) { self?.spelling.extend($0) }
        }
        Quotes.shared.changed = { [weak self] in self?.send(["kind": "quotes"]) }
        view.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "wordhoard")
    }

    // One try. "busy" if the page has to finish something first.
    func merge() async -> String? {
        guard editorReady, let view else { return nil }
        return try? await view.callAsyncJavaScript("return await window.wordhoard?.merge?.() ?? null", arguments: [:], in: nil, contentWorld: .page) as? String
    }

    func send(_ detail: [String: String]) {
        view?.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('wordhoard-native', {detail}))",
                                  arguments: ["detail": detail], in: nil, in: .page, completionHandler: nil)
    }

    private func openToday() {
        // A cold launch already opens today. If we're running, wait for
        // authentication before asking the page to save and navigate.
        guard let window = view?.window else { return }
        pendingToday = true
        if NSApp.isHidden { NSApp.unhide(nil) }
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        if privacy?.isCovered == false { uncovered() }
    }

    func openSettings() {
        guard privacy?.isCovered == false, let window = view?.window else { return }
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        send(["kind": "settings"])
    }

    // The page handles these shortcuts itself. The menu shows them and covers
    // the moments when the page doesn't have the keyboard.
    func find(_ kind: String) {
        guard privacy?.isCovered == false else { return }
        send(["kind": kind])
    }

    func uncovered() {
        if pendingToday {
            pendingToday = false
            send(["kind": "today"])
        }
    }

    // WKWebView ignores window.print(), so the page asks the app instead.
    private func printPage() {
        guard let window = view?.window, window.attachedSheet == nil, let job = printJob() else { return }
        job.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
    }

    func printJob() -> NSPrintOperation? {
        guard let view, let info = NSPrintInfo.shared.copy() as? NSPrintInfo else { return nil }
        info.topMargin = 72
        info.bottomMargin = 72
        info.leftMargin = 72
        info.rightMargin = 72
        info.isVerticallyCentered = false
        let job = view.printOperation(with: info)
        // WebKit lays out nothing until its print view has a size.
        job.view?.frame = NSRect(origin: .zero, size: info.paperSize)
        return job
    }

    func cancelDictation() {
        dictation?.cancel()
    }

    func stopDictation() {
        dictation?.stop()
    }

    // An explicit save veto always wins. Missing replies (including a
    // timeout) are safe only before startup or after losing the renderer.
    func canLeave(_ result: Result<Any, Error>?) -> Bool {
        if case .success(let value) = result, let saved = value as? Bool { return saved }
        return !editorReady
    }

    func finishWriting(_ completion: @escaping @MainActor (Bool) -> Void) {
        leaving = true
        func finish(_ saved: Bool) {
            Task {
                if saved { await reminders.finish() }
                completion(saved)
            }
        }
        // Queue the page flush after the last transcription events. The
        // page also waits for its own insertion and pending store writes.
        func flush() {
            guard let view else { return finish(canLeave(nil)) }
            view.callAsyncJavaScript("return await window.wordhoard?.flush?.()",
                                     arguments: [:], in: nil, in: .page) { result in
                finish(self.canLeave(result))
            }
        }
        if let dictation { dictation.stop(then: flush) }
        else { flush() }
    }

    // The loopback page removes its launch key from the address before the
    // first bridge call. WebKit can report either URL, including on reload.
    nonisolated static func allows(_ source: URL, launch: URL) -> Bool {
        if source == launch { return true }
        guard launch.scheme == "http", var page = URLComponents(url: launch, resolvingAgainstBaseURL: false)
        else { return false }
        page.fragment = nil
        return source == page.url
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        guard message.webView === view, message.frameInfo.isMainFrame,
              let source = message.frameInfo.request.url, let url, Self.allows(source, launch: url),
              let privacy, let request = NativeRequest(message.body) else {
            return replyHandler(nil, "Invalid Wordhoard request.")
        }
        func settings(_ values: [String: Any]) {
            var result = values
            result["lock"] = privacy.enabled
            result["delay"] = privacy.delay
            result["dictation"] = Dictation.supported
            #if STORE
            result["journal"] = journals()
            #else
            result["update"] = updater?.values
            #endif
            result["quotes"] = Quotes.shared.settings
            replyHandler(result, nil)
        }

        switch request {
        case .lock, .reminders, .start, .print, .updates, .checkUpdates, .installUpdate, .sync:
            guard !privacy.isCovered else { return replyHandler(nil, "Unlock Wordhoard first.") }
        #if STORE
        case .showJournal, .openJournal:
            guard !privacy.isCovered else { return replyHandler(nil, "Unlock Wordhoard first.") }
        #endif
        default: break
        }
        switch request {
        case .progress(let day, let words, let goal, let streak, let met, let wrote):
            reminders.update(words: words, goal: goal, streak: streak, day: day, met: met, wrote: wrote)
            replyHandler(true, nil)
        case .settings:
            // setupNative asks for settings after installing flush and
            // before the first document becomes editable.
            editorReady = true
            sync?.pageOpened()
            Task { settings(await reminders.settings()) }
        case .sync(let action, let choice):
            guard let sync else { return replyHandler(nil, "Not available on this Mac.") }
            Task {
                if action == "showCopy", let copy = await sync.copy() { NSWorkspace.shared.activateFileViewerSelecting([copy]) }
                replyHandler(await sync.perform(action, choice), nil)
            }
        #if STORE
        // The App Store updates this app.
        case .updates, .checkUpdates, .installUpdate:
            replyHandler(nil, "Invalid Wordhoard request.")
        case .showJournal:
            showJournal()
            replyHandler(true, nil)
        case .openJournal(let key):
            openJournal(key)
            replyHandler(true, nil)
        #else
        case .updates(let on):
            updater?.automatic = on
            Task { settings(await reminders.settings()) }
        case .checkUpdates:
            Task { try? await updater?.refresh(manual: true) }
            replyHandler(true, nil)
        case .installUpdate:
            replyHandler(true, nil)
            updater?.restart()
        #endif
        case .print:
            printPage()
            replyHandler(true, nil)
        case .spelling(let texts):
            Task { replyHandler(await spelling.check(texts), nil) }
        case .misspelling(let text, let range):
            spelling.mark(text, range)
            replyHandler(true, nil)
        case .closeness(let text, let words):
            Task { replyHandler(await Closeness.shared.measure(text, words), nil) }
        case .stop(let id):
            if id == dictation?.id { dictation?.stop() }
            replyHandler(true, nil)
        case .lock(let enabled, let delay):
            guard privacy.configure(enabled: enabled, delay: delay) else {
                return replyHandler(nil, "Set up a Mac login password before turning on the lock.")
            }
            Task { settings(await reminders.settings()) }
        case .reminders(let enabled, let minutes, let nudge):
            Task {
                do { settings(try await reminders.configure(enabled: enabled, minutes: minutes, nudge: nudge)) }
                catch { replyHandler(nil, error.localizedDescription) }
            }
        case .start(let id):
            guard #available(macOS 26, *), Dictation.supported, dictation == nil, !leaving else {
                return replyHandler(nil, "Dictation isn’t available right now.")
            }
            let capture = Dictation(id: id, canRecord: { [weak privacy] in privacy?.canRecord == true }) {
                [weak self] event in
                guard let self, dictation?.id == id else { return }
                send(event)
                if event["kind"] == "stopped" { dictation = nil }
            }
            guard capture.start({ try await $0.listen() }) else {
                return replyHandler(nil, "Return to your writing to start dictation.")
            }
            dictation = capture
            replyHandler(true, nil)
        }
    }
}
