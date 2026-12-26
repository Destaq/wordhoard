import LocalAuthentication
import UIKit

// Hides the writing from anyone else who picks up the device. It is only a
// cover in a window of its own: the page underneath stays loaded and keeps
// saving, and nothing here is ever asked before a save.
@MainActor
final class FaceLock {
    enum Problem: LocalizedError {
        case locked, noPasscode, notConfirmed
        var errorDescription: String? {
            switch self {
            case .locked: "Unlock Wordhoard first."
            case .noPasscode: "Set a passcode in Settings before you turn on the lock."
            case .notConfirmed: "The lock is still off."
            }
        }
    }

    private let defaults: UserDefaults
    private let newContext: () -> LAContext
    private var session: LockSession
    private var attempt: LAContext?
    private var askOnReturn = true
    private var inFront = false
    private var cover: UIWindow?
    private weak var main: UIWindow?
    // The writer can see the page again.
    var opened: (() -> Void)?

    init(defaults: UserDefaults = .standard, context: @escaping () -> LAContext = { LAContext() }) {
        self.defaults = defaults
        newContext = context
        session = LockSession(enabled: defaults.bool(forKey: "lockEnabled"), delay: defaults.object(forKey: "lockMinutes") as? Int)
    }

    var enabled: Bool { session.enabled }
    var delay: Int { session.delay }
    // Between leaving the app and coming back in time, or unlocking.
    var isClosed: Bool { session.deadline != nil }
    var isCovering: Bool { cover?.isHidden == false }

    // How the writer unlocks this device. Someone can own a device with Face
    // ID and not use it, or keep it from this app.
    var name: String {
        let context = newContext()
        var error: NSError?
        let usable = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) ||
            error?.code == LAError.biometryLockout.rawValue
        return switch usable ? context.biometryType : .none {
        case .faceID: "Face ID"
        case .touchID: "Touch ID"
        case .opticID: "Optic ID"
        default: "your passcode"
        }
    }

    // MARK: Leaving and returning

    // Above alerts and the share sheet, which belong to the main window. iOS
    // draws the keyboard itself, above every window.
    func attach(to window: UIWindow) {
        guard let scene = window.windowScene else { return }
        cover?.isHidden = true
        let cover = UIWindow(windowScene: scene)
        cover.windowLevel = .alert + 1
        cover.rootViewController = CoverController { [weak self] in self?.authenticate() }
        self.cover = cover
        main = window
        update()
    }

    // For a call, Control Center or the app switcher. The page is hidden from
    // the pictures iOS takes, but it only locks once the app is in the
    // background. Notifications pulled down over the whole screen put it there.
    func resigned() {
        inFront = false
        update()
        // Drawn now, before iOS takes its picture.
        CATransaction.flush()
    }

    func left() {
        // The system ends an attempt when the app leaves, and says so.
        if attempt == nil { askOnReturn = true }
        _ = session.leave()
        update()
    }

    func returning() { update() }

    func returned() {
        inFront = true
        open()
        if isClosed && askOnReturn { authenticate() }
    }

    private func open() {
        let closed = isClosed
        _ = session.resume()
        update()
        if closed && !isClosed { opened?() }
    }

    // MARK: Unlocking

    // Asks again on every tap, so an answer that never comes can't keep the
    // writer out.
    func authenticate() {
        guard session.locked() else { return open() }
        askOnReturn = false
        attempt?.invalidate()
        let context = newContext()
        attempt = context
        Task {
            do {
                try await Self.confirm(context, "Unlock your writing")
                guard attempt === context else { return }
                attempt = nil
                session.authenticated()
                askOnReturn = true
                if main?.windowScene?.activationState != .background { open() }
            } catch {
                guard attempt === context else { return }
                attempt = nil
                if case Problem.noPasscode = error { giveUp() }
                // Ended by the system because the app left. Ask on return.
                else if (error as? LAError)?.code == .systemCancel, !inFront { askOnReturn = true }
            }
        }
    }

    private static func confirm(_ context: LAContext, _ reason: String) async throws {
        var error: NSError?
        if !context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error), error?.code == LAError.passcodeNotSet.rawValue {
            throw Problem.noPasscode
        }
        do {
            guard try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) else { throw Problem.notConfirmed }
        } catch let error as LAError where error.code == .passcodeNotSet { throw Problem.noPasscode }
    }

    // The passcode is gone, so nothing could ever unlock the app again. Only
    // someone who knew the passcode can have removed it.
    private func giveUp() {
        session = LockSession(enabled: false, delay: session.delay)
        defaults.set(false, forKey: "lockEnabled")
        update()
        opened?()
        guard let view = main?.rootViewController?.view else { return }
        ShareSheet.explain("The lock is off", "This device no longer has a passcode, so Wordhoard can’t lock. Set a passcode to use the lock again.", over: view)
    }

    // Turning it on asks once first. That proves the writer can get back in.
    func configure(enabled: Bool, delay: Int) async throws {
        guard !isClosed else { throw Problem.locked }
        if enabled && !session.enabled {
            do { try await Self.confirm(newContext(), "Turn on the lock") }
            catch let problem as Problem { throw problem }
            catch { throw Problem.notConfirmed }
        }
        guard session.configure(enabled: enabled, delay: delay, active: main?.windowScene?.activationState != .background)
        else { throw Problem.locked }
        defaults.set(enabled, forKey: "lockEnabled")
        defaults.set(delay, forKey: "lockMinutes")
        update()
    }

    // MARK: The cover

    // Auto can turn dark while the app is locked. The words would be white on
    // white.
    func repaint() {
        if isCovering { update() }
    }

    private func update() {
        guard let cover, let main else { return }
        let locked = session.locked()
        if enabled && (isClosed || !inFront) {
            let writer = main.rootViewController
            (cover.rootViewController as? CoverController)?.show(locked: locked, over: writer?.view, style: writer?.overrideUserInterfaceStyle)
            cover.isHidden = false
            // VoiceOver looks past a window that is only covered.
            main.accessibilityElementsHidden = locked
            // The keyboard follows the key window. After a glance elsewhere it
            // is still up. Behind a lock nothing can type.
            if locked && !cover.isKeyWindow { cover.makeKey() }
        } else if !cover.isHidden {
            let wasKey = cover.isKeyWindow
            cover.isHidden = true
            main.accessibilityElementsHidden = false
            if wasKey { main.makeKey() }
        }
    }
}

// The dragon on the color of the page. The words and the button appear once it
// takes Face ID to get past it.
private final class CoverController: UIViewController {
    private let unlock: () -> Void
    private let emblem = UIImageView(), message = UILabel(), button = UIButton(configuration: .borderedProminent())

    init(unlock: @escaping () -> Void) {
        self.unlock = unlock
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("Created in code") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.accessibilityViewIsModal = true
        // At launch the paper is only known to be dark once the window shows.
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (cover: CoverController, _) in cover.setNeedsStatusBarAppearanceUpdate() }
        let green = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.52, green: 0.84, blue: 0.67, alpha: 1) :
            UIColor(red: 0.14, green: 0.43, blue: 0.31, alpha: 1) }
        let file = (try? WebService.assets())?.appending(component: "emblem.png")
        emblem.image = file.flatMap { UIImage(contentsOfFile: $0.path) }?.withRenderingMode(.alwaysTemplate)
        emblem.contentMode = .scaleAspectFit
        emblem.tintColor = green
        message.text = "Wordhoard is locked"
        message.font = UIFontMetrics(forTextStyle: .title1).scaledFont(for: UIFont(name: "Georgia-Bold", size: 26) ?? .boldSystemFont(ofSize: 26))
        message.adjustsFontForContentSizeCategory = true
        message.numberOfLines = 0
        message.textAlignment = .center
        message.accessibilityTraits = .header
        button.configuration?.title = "Unlock"
        button.configuration?.buttonSize = .large
        button.configuration?.baseBackgroundColor = green
        button.configuration?.baseForegroundColor = UIColor { $0.userInterfaceStyle == .dark ? .black : .white }
        button.addAction(UIAction { [weak self] _ in self?.unlock() }, for: .primaryActionTriggered)

        let stack = UIStackView(arrangedSubviews: [emblem, message, button])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 24
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            emblem.widthAnchor.constraint(equalToConstant: 72),
            emblem.heightAnchor.constraint(equalToConstant: 72),
            stack.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualTo: view.layoutMarginsGuide.widthAnchor),
        ])
    }

    func show(locked: Bool, over page: UIView?, style: UIUserInterfaceStyle?) {
        loadViewIfNeeded()
        overrideUserInterfaceStyle = style ?? .unspecified
        view.backgroundColor = page?.backgroundColor ?? .systemBackground
        // Hidden, but still taking up room, so the dragon doesn't jump.
        let appeared = locked && message.alpha == 0
        for part in [message, button] {
            part.alpha = locked ? 1 : 0
            part.isAccessibilityElement = locked
        }
        button.isEnabled = locked
        setNeedsStatusBarAppearanceUpdate()
        if appeared { UIAccessibility.post(notification: .screenChanged, argument: message) }
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        guard let color = view.backgroundColor?.resolvedColor(with: traitCollection) else { return .default }
        return color.isDark ? .lightContent : .darkContent
    }
}
