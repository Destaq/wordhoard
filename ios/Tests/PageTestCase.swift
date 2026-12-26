import LocalAuthentication
import UserNotifications
import WebKit
import XCTest
@testable import Wordhoard

// Whoever holds the device, and what they answer when it asks who they are.
@MainActor
final class Person {
    enum Answer { case yes, no(LAError.Code), nothing }
    nonisolated(unsafe) var answer = Answer.yes
    nonisolated(unsafe) var hasPasscode = true
    nonisolated(unsafe) var biometrics: Result<LABiometryType, LAError> = .success(.faceID)
    nonisolated(unsafe) var asked = 0
    var context: LAContext { Context(self) }

    private final class Context: LAContext, @unchecked Sendable {
        let person: Person
        var pending: ((Bool, (any Error)?) -> Void)?
        init(_ person: Person) {
            self.person = person
            super.init()
        }
        override var biometryType: LABiometryType { (try? person.biometrics.get()) ?? .faceID }
        override func canEvaluatePolicy(_ policy: LAPolicy, error: NSErrorPointer) -> Bool {
            if policy == .deviceOwnerAuthentication {
                if !person.hasPasscode { error?.pointee = LAError(.passcodeNotSet) as NSError }
                return person.hasPasscode
            }
            if case .failure(let problem) = person.biometrics {
                error?.pointee = problem as NSError
                return false
            }
            return true
        }
        override func evaluatePolicy(_ policy: LAPolicy, localizedReason: String, reply: @escaping (Bool, (any Error)?) -> Void) {
            person.asked += 1
            switch person.answer {
            case .yes: reply(true, nil)
            case .no(let code): reply(false, LAError(code))
            case .nothing: pending = reply
            }
        }
        override func invalidate() {
            pending?(false, LAError(.appCancel))
            pending = nil
        }
    }
}

// Never the simulator's own notifications.
@MainActor
final class TestCenter: ReminderCenter {
    weak var delegate: (any UNUserNotificationCenterDelegate)?
    var pending: [String: UNNotificationRequest] = [:]
    var asked = 0, allows = true, answered = false
    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool {
        asked += 1
        answered = true
        if !allows { throw UNError(.notificationsNotAllowed) }
        return true
    }
    func permitted() async -> Bool { answered && allows }
    func pendingNotificationRequests() async -> [UNNotificationRequest] { Array(pending.values) }
    func add(_ request: UNNotificationRequest) async throws { pending[request.identifier] = request }
    func removeAllPendingNotificationRequests() { pending = [:] }
    func removePendingNotificationRequests(withIdentifiers identifiers: [String]) { for id in identifiers { pending[id] = nil } }
    func removeDeliveredNotifications(withIdentifiers identifiers: [String]) {}
}

// Opens the real page in the app's own web view, with a temporary journal.
@MainActor
class PageTestCase: XCTestCase {
    var window: UIWindow?
    var folder: URL!
    // Its own settings, notifications and lock, never those of the app.
    var defaults: UserDefaults!
    let center = TestCenter(), person = Person()
    var reminders: Reminders!
    private(set) var lock: FaceLock!
    private let suite = "wordhoard-tests-" + UUID().uuidString

    // Again after changing defaults, as if the app had just started.
    func startServices() {
        reminders = Reminders(center: center, defaults: defaults) {}
        lock = FaceLock(defaults: defaults) { [person] in person.context }
    }

    override func setUp() async throws {
        defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        startServices()
        folder = FileManager.default.temporaryDirectory.appending(component: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    }

    override func tearDown() async throws {
        for cover in window?.windowScene?.windows ?? [] where cover.windowLevel > .alert { cover.isHidden = true }
        window?.isHidden = true
        window?.rootViewController = nil
        window = nil
        defaults.removePersistentDomain(forName: suite)
        // A save can still be adding files.
        try await wait(for: "the last save", seconds: 10) { (try? FileManager.default.removeItem(at: folder)) != nil }
    }

    struct Timeout: Error { let what: String }
    func wait(for what: String, seconds: Double = 60, _ ready: () async throws -> Bool) async throws {
        let end = ContinuousClock.now + .seconds(seconds)
        while try await !ready() {
            guard .now < end else { throw Timeout(what: what) }
            try await Task.sleep(for: .milliseconds(50))
        }
    }

    func show(_ controller: WriterController) async throws {
        var scene: UIWindowScene?
        try await wait(for: "a scene") {
            scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .first { $0.activationState == .foregroundActive }
            return scene != nil
        }
        let window = UIWindow(windowScene: try XCTUnwrap(scene))
        window.rootViewController = controller
        window.makeKeyAndVisible()
        self.window = window
    }

    func openPage() async throws -> (WebHost, WebService) {
        let service = try WebService(home: folder.appending(component: "Wordhoard"), publicRoot: WebService.assets())
        let controller = WriterController(offscreen: true, reminders: reminders, lock: lock) { service }
        try await show(controller)
        try await wait(for: "the page") { controller.web.map { $0.url != nil && !$0.isLoading } ?? false }
        let web = try XCTUnwrap(controller.web)
        // The view can report that it isn't loading while the page still is.
        try await wait(for: "the page to finish") { try await call(web, "return document.readyState") == "complete" }
        return (web, service)
    }

    // The page listens to the app once it has read the journal.
    func waitForEditor(_ web: WebHost) async throws {
        try await wait(for: "the editor") { try await call(web, "return String(!!document.documentElement.dataset.idiom && !!document.querySelector('#editor'))") == "true" }
    }

    func call(_ web: WebHost, _ script: String) async throws -> String {
        let value = try await web.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page)
        return try XCTUnwrap(value as? String, "\(String(describing: value))")
    }

    var controller: WriterController { get throws { try XCTUnwrap(window?.rootViewController as? WriterController) } }
    func entryTexts(_ service: WebService) throws -> [String] {
        try XCTUnwrap(service.journal.read()["entries"] as? [Journal.Record]).compactMap { $0["text"] as? String }
    }
}
