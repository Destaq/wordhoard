import UIKit
import WebKit

// What the page tells the app: its drafts, what the keyboard bar shows, the
// day's progress for the reminders and the widgets, and the choices made in Settings. The page
// calls this handler "wordhoard".
@MainActor
final class IOSBridge: NSObject, WKScriptMessageHandlerWithReply {
    let files: RecoveryFiles
    private let reminders: Reminders, lock: FaceLock, widgets: WidgetNews?
    var stateChanged: ((KeyboardBar.State) -> Void)?
    // The page asks for the settings once it listens to the app.
    var ready: (() -> Void)?
    var sync: SyncRunner?
    let spelling = Spelling()

    init(files: RecoveryFiles, reminders: Reminders, lock: FaceLock, widgets: WidgetNews? = nil) {
        (self.files, self.reminders, self.lock, self.widgets) = (files, reminders, lock, widgets)
    }

    // WebKit delivers messages in the order the page sent them. Draft changes
    // join the queue here, before the next message, and only then wait.
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        let source = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, source.protocol == SchemeHandler.url.scheme, source.host == SchemeHandler.url.host,
              let body = message.body as? [String: Any], let action = body["action"] as? String
        else { return replyHandler(nil, "Invalid Wordhoard request.") }
        switch action {
        case "draft":
            guard let key = body["key"] as? String, key.hasPrefix("draft-"), key.utf8.count <= 200,
                  body["json"] is String || body["json"] is NSNull else { return replyHandler(nil, "Invalid draft.") }
            files.put(key, body["json"] as? String) { saved in Task { @MainActor in replyHandler(["saved": saved], nil) } }
        case "drafts":
            Task { replyHandler(await files.all().map { ["key": $0.key, "json": $0.json, "when": $0.when] }, nil) }
        case "state":
            guard let state = KeyboardBar.State(body) else { return replyHandler(nil, "Invalid state.") }
            stateChanged?(state)
            replyHandler(true, nil)
        case "widget":
            guard let day = TodayFile(body) else { return replyHandler(nil, "Invalid day.") }
            guard widgets?.update(day) != false else { return replyHandler(nil, "Couldn’t write the file.") }
            replyHandler(true, nil)
        case "haptic":
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            replyHandler(true, nil)
        default:
            guard let request = NativeRequest(body) else { return replyHandler(nil, "Invalid Wordhoard request.") }
            answer(request, replyHandler)
        }
    }

    private func answer(_ request: NativeRequest, _ reply: @escaping @MainActor (Any?, String?) -> Void) {
        func settings(_ values: [String: Any]) {
            reply(values.merging(["lock": lock.enabled, "delay": lock.delay, "lockName": lock.name, "dictation": false]) { $1 }, nil)
        }
        switch request {
        case .settings:
            ready?()
            Task { settings(await reminders.settings()) }
        case .progress(let day, let words, let goal, let streak, let met, let wrote):
            reminders.update(words: words, goal: goal, streak: streak, day: day, met: met, wrote: wrote)
            reply(true, nil)
        case .reminders(let enabled, let minutes, let nudge):
            guard !lock.isClosed else { return reply(nil, FaceLock.Problem.locked.localizedDescription) }
            Task {
                do { settings(try await reminders.configure(enabled: enabled, minutes: minutes, nudge: nudge)) }
                catch { reply(nil, error.localizedDescription) }
            }
        case .lock(let enabled, let delay):
            Task {
                do {
                    try await lock.configure(enabled: enabled, delay: delay)
                    widgets?.locked()
                    settings(await reminders.settings())
                } catch { reply(nil, error.localizedDescription) }
            }
        case .spelling(let texts): Task { reply(await spelling.check(texts), nil) }
        case .misspelling(let text, let range):
            spelling.select(text, range)
            reply(true, nil)
        case .sync(let action, let choice):
            guard let sync else { return reply(nil, "Not available on this device.") }
            // The page can ask how things stand while the lock covers it.
            guard !lock.isClosed || ["status", "offer"].contains(action) else { return reply(nil, FaceLock.Problem.locked.localizedDescription) }
            Task { reply(await sync.perform(action, choice), nil) }
        // An actor of its own does the work, so the page and the keyboard don't wait.
        case .closeness(let text, let words): Task { reply(await Closeness.shared.measure(text, words), nil) }
        default: reply(nil, "Not available on this device.") // Printing, dictation and updates.
        }
    }
}
