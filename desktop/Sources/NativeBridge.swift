import AppKit
import WebKit

// WKScriptMessage numbers are NSNumbers, including booleans and integral doubles.
enum NativeRequest: Equatable {
    case settings, print, checkUpdates, installUpdate
    case updates(Bool)
    case reminders(Bool, Int, Bool)
    case lock(Bool, Int)
    case progress(String, Int, Int, Int, Bool, Bool)
    case start(String), stop(String)
    case spelling([String])
    case misspelling(String, NSRange)
    case closeness(String, [String])

    init?(_ body: Any) {
        guard let data = body as? [String: Any], let action = data["action"] as? String else { return nil }
        func flag(_ name: String) -> Bool? {
            guard let n = data[name] as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
            return n.boolValue
        }
        func integer(_ name: String, _ range: ClosedRange<Int>) -> Int? {
            guard let n = data[name] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
                  let i = n as? Int, range.contains(i) else { return nil }
            return i
        }
        switch action {
        case "settings": self = .settings
        case "print": self = .print
        case "check-updates": self = .checkUpdates
        case "install-update": self = .installUpdate
        case "updates":
            guard let on = flag("automatic") else { return nil }
            self = .updates(on)
        case "reminders":
            guard let on = flag("reminder"), let minutes = integer("minutes", 0...1439),
                  let nudge = flag("nudge") else { return nil }
            self = .reminders(on, minutes, nudge)
        case "lock":
            guard let on = flag("lock"), let delay = integer("delay", 0...60),
                  LockSession.delays.contains(delay) else { return nil }
            self = .lock(on, delay)
        case "progress":
            guard let day = try? Journal.day(data["day"]), let words = integer("words", 0...20_000_000),
                  let goal = integer("goal", 1...100_000), let streak = integer("streak", 0...3),
                  let met = flag("met"), let wrote = flag("wrote") else { return nil }
            self = .progress(day, words, goal, streak, met, wrote)
        case "start", "stop":
            guard let id = data["session"] as? String, UUID(uuidString: id) != nil else { return nil }
            self = action == "start" ? .start(id) : .stop(id)
        case "spelling":
            guard let texts = data["texts"] as? [String], texts.count <= 200,
                  texts.allSatisfy({ $0.utf16.count <= 4000 }) else { return nil }
            self = .spelling(texts)
        case "misspelling":
            guard let text = data["text"] as? String, let at = integer("at", 0...4000),
                  let length = integer("length", 0...4000) else { return nil }
            self = .misspelling(text, NSRange(location: at, length: length))
        case "closeness":
            guard let text = data["text"] as? String, text.utf16.count <= 100,
                  let words = data["words"] as? [String], words.count <= 20_000,
                  words.allSatisfy({ $0.utf16.count <= 100 }) else { return nil }
            self = .closeness(text, words)
        default: return nil
        }
    }
}

@MainActor
final class NativeBridge: NSObject, WKScriptMessageHandlerWithReply {
    private weak var view: WKWebView?
    private weak var privacy: PrivacyLock?
    private var url: URL?
    private var dictation: Dictation?
    private lazy var spelling = Spelling { [weak self] in self?.send($0) }
    var leaving = false
    var editorReady = false
    var updater: Updater? {
        didSet { updater?.changed = { [weak self] in self?.send(["kind": "updates"]) } }
    }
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

    private func send(_ detail: [String: String]) {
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
        guard let view, let window = view.window, window.attachedSheet == nil,
              let info = NSPrintInfo.shared.copy() as? NSPrintInfo else { return }
        info.topMargin = 72
        info.bottomMargin = 72
        info.leftMargin = 72
        info.rightMargin = 72
        info.isVerticallyCentered = false
        let job = view.printOperation(with: info)
        // WebKit lays out nothing until its print view has a size.
        job.view?.frame = NSRect(origin: .zero, size: info.paperSize)
        job.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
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
            result["update"] = updater?.values
            result["quotes"] = Quotes.shared.settings
            replyHandler(result, nil)
        }

        switch request {
        case .lock, .reminders, .start, .print, .updates, .checkUpdates, .installUpdate:
            guard !privacy.isCovered else { return replyHandler(nil, "Unlock Wordhoard first.") }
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
            Task { settings(await reminders.settings()) }
        case .updates(let on):
            updater?.automatic = on
            Task { settings(await reminders.settings()) }
        case .checkUpdates:
            Task { try? await updater?.refresh(manual: true) }
            replyHandler(true, nil)
        case .installUpdate:
            replyHandler(true, nil)
            updater?.restart()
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
