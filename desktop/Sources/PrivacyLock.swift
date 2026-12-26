import AppKit
import LocalAuthentication
import WebKit

// The microphone must follow the writing window even with the lock off.
struct WritingActivity {
    static let screenLocked = Notification.Name("com.apple.screenIsLocked")
    static let wakeEvents = [
        NSWorkspace.didWakeNotification: NSWorkspace.willSleepNotification,
        NSWorkspace.screensDidWakeNotification: NSWorkspace.screensDidSleepNotification,
        NSWorkspace.sessionDidBecomeActiveNotification: NSWorkspace.sessionDidResignActiveNotification,
        Notification.Name("com.apple.screenIsUnlocked"): screenLocked
    ]
    static let appStops = [NSApplication.willResignActiveNotification, NSApplication.willHideNotification]
    static let windowStops = [NSWindow.willMiniaturizeNotification, NSWindow.didResignKeyNotification]
    private var interruptions = Set<Notification.Name>()

    mutating func leave(_ name: Notification.Name, lock: LockSession, stopCapture: () -> Void) -> Bool {
        if Self.wakeEvents.values.contains(name) { interruptions.insert(name) }
        stopCapture()
        // A sheet can take the key window without leaving the application.
        return lock.enabled && name != NSWindow.didResignKeyNotification
    }

    mutating func resume(_ name: Notification.Name) {
        if let reason = Self.wakeEvents[name] { interruptions.remove(reason) }
    }

    func active(foreground: Bool, visible: Bool, key: Bool, minimized: Bool) -> Bool {
        interruptions.isEmpty && foreground && visible && key && !minimized
    }
}

@MainActor
final class PrivacyLock: NSObject {
    private let window: NSWindow
    private let webView: WKWebView
    private let stopCapture: () -> Void
    private let onUnlock: () -> Void
    private let cover = NSView()
    private let unlock = NSButton(title: "Unlock", target: nil, action: nil)
    private let title = NSTextField(labelWithString: "Wordhoard is locked")
    private var timer: Task<Void, Never>?
    private var context: LAContext?
    private var promptOnReturn = true
    private var activity = WritingActivity()
    private var session = LockSession(enabled: UserDefaults.standard.bool(forKey: "lockEnabled"),
                                      delay: UserDefaults.standard.object(forKey: "lockMinutes") as? Int)

    var enabled: Bool { session.enabled }
    var delay: Int { session.delay }
    var isCovered: Bool { session.deadline != nil }
    var isLocked: Bool { session.locked() }
    var canRecord: Bool {
        active && !isCovered && webView.window === window && !webView.isHiddenOrHasHiddenAncestor && !webView.isLoading
    }

    init(window: NSWindow, webView: WKWebView, stopCapture: @escaping () -> Void, onUnlock: @escaping () -> Void) {
        self.window = window
        self.webView = webView
        self.stopCapture = stopCapture
        self.onUnlock = onUnlock
        super.init()
        installCover()
        observeActivity()
        if enabled {
            window.disableSnapshotRestoration()
            showCover()
        }
    }

    deinit { DistributedNotificationCenter.default().removeObserver(self) }

    func configure(enabled: Bool, delay: Int) -> Bool {
        let changed = enabled != self.enabled
        if changed && enabled && !LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) {
            return false
        }
        guard session.configure(enabled: enabled, delay: delay, active: active) else { return false }
        if changed {
            if enabled { window.disableSnapshotRestoration() }
            else { window.enableSnapshotRestoration() }
        }
        if isCovered { showCover() }
        UserDefaults.standard.set(enabled, forKey: "lockEnabled")
        UserDefaults.standard.set(delay, forKey: "lockMinutes")
        return true
    }

    private func installCover() {
        guard let content = window.contentView else { return }
        cover.isHidden = true
        cover.frame = content.bounds
        cover.autoresizingMask = [.width, .height]
        content.addSubview(cover)
        let dragon = NSImageView()
        if let url = Bundle.main.url(forResource: "emblem", withExtension: "png", subdirectory: "public") {
            dragon.image = NSImage(contentsOf: url)
            dragon.image?.isTemplate = true
        }
        dragon.contentTintColor = NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
                ? NSColor(srgbRed: 0.52, green: 0.84, blue: 0.67, alpha: 1)
                : NSColor(srgbRed: 0.14, green: 0.43, blue: 0.31, alpha: 1)
        }
        title.font = NSFont(name: "Georgia-Bold", size: 26) ?? .boldSystemFont(ofSize: 26)
        unlock.target = self
        unlock.action = #selector(authenticate)
        unlock.controlSize = .large
        let stack = NSStackView(views: [dragon, title, unlock])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 20
        stack.translatesAutoresizingMaskIntoConstraints = false
        cover.addSubview(stack)
        NSLayoutConstraint.activate([
            dragon.widthAnchor.constraint(equalToConstant: 64),
            dragon.heightAnchor.constraint(equalToConstant: 64),
            stack.centerXAnchor.constraint(equalTo: cover.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: cover.centerYAnchor)
        ])
    }

    private func observeActivity() {
        let app = NotificationCenter.default
        for name in WritingActivity.appStops {
            app.addObserver(self, selector: #selector(leave), name: name, object: NSApp)
        }
        for name in [NSApplication.didBecomeActiveNotification, NSApplication.didUnhideNotification] {
            app.addObserver(self, selector: #selector(resume), name: name, object: NSApp)
        }
        for name in WritingActivity.windowStops {
            app.addObserver(self, selector: #selector(leave), name: name, object: window)
        }
        app.addObserver(self, selector: #selector(resume), name: NSWindow.didBecomeKeyNotification, object: window)
        app.addObserver(self, selector: #selector(resume), name: NSWindow.didDeminiaturizeNotification, object: window)
        for (wake, sleep) in WritingActivity.wakeEvents {
            for name in [wake, sleep] {
                let action = name == wake ? #selector(resume) : #selector(leave)
                if sleep == WritingActivity.screenLocked {
                    DistributedNotificationCenter.default().addObserver(self, selector: action,
                        name: name, object: nil, suspensionBehavior: .deliverImmediately)
                } else {
                    NSWorkspace.shared.notificationCenter.addObserver(self, selector: action,
                                                                       name: name, object: nil)
                }
            }
        }
    }

    @objc private func leave(_ event: Notification) {
        guard activity.leave(event.name, lock: session, stopCapture: stopCapture) else { return }
        // The authentication panel itself can briefly deactivate Wordhoard.
        if event.name != NSApplication.willResignActiveNotification {
            context?.invalidate()
            context = nil
            unlock.isEnabled = true
        }
        if context == nil { promptOnReturn = true }
        if session.leave() { showCover() }
    }

    // Cover immediately, even during the grace period, before AppKit takes
    // its window snapshot. The original page stays alive even if saving fails.
    private func showCover() {
        if webView.url != nil {
            webView.callAsyncJavaScript("return await window.wordhoard?.flush?.()",
                                        arguments: [:], in: nil, in: .page, completionHandler: nil)
        }
        window.sharingType = .none
        window.title = "Wordhoard"
        window.makeFirstResponder(nil)
        webView.isHidden = true
        cover.isHidden = false
        unlock.keyEquivalent = "\r"
        let grace = !isLocked
        title.isHidden = grace
        unlock.isHidden = grace
        window.displayIfNeeded()
        CATransaction.flush()
        if let deadline = session.deadline, grace {
            timer = Task { [weak self] in
                do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
                self?.title.isHidden = false
                self?.unlock.isHidden = false
            }
        }
    }

    private var active: Bool {
        activity.active(foreground: NSApp.isActive && !NSApp.isHidden, visible: window.isVisible,
                        key: window.isKeyWindow, minimized: window.isMiniaturized)
    }

    @objc private func resume(_ event: Notification? = nil) {
        if let event { activity.resume(event.name) }
        guard isCovered, active else { return }
        if session.resume() { reveal() }
        else if promptOnReturn { authenticate() }
    }

    @objc private func authenticate() {
        guard active, isLocked, context == nil else { return }
        promptOnReturn = false
        unlock.isEnabled = false
        let attempt = LAContext()
        context = attempt
        Task {
            let result: Result<Bool, Error>
            do {
                result = .success(try await attempt.evaluatePolicy(.deviceOwnerAuthentication,
                                                                   localizedReason: "unlock your writing"))
            } catch { result = .failure(error) }
            guard context === attempt else { return }
            context = nil
            unlock.isEnabled = true
            if case .success(true) = result {
                session.authenticated()
                promptOnReturn = true
                resume()
            } else if case .failure(let error as LAError) = result, error.code == .systemCancel, !active {
                promptOnReturn = true
            }
        }
    }

    private func reveal() {
        timer?.cancel()
        timer = nil
        unlock.keyEquivalent = ""
        cover.isHidden = true
        webView.isHidden = false
        window.sharingType = .readOnly
        window.title = webView.title ?? "Wordhoard"
        window.makeFirstResponder(webView)
        onUnlock()
    }
}
