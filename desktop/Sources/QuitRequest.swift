import Foundation

// Each quit attempt owns its reply. WebKit can finish during the confirmation
// dialog's nested run loop or after the writer cancels and tries again.
@MainActor
final class QuitRequest {
    private let canLeaveOnTimeout: () -> Bool
    private let confirm: () -> Bool
    private let reply: (Bool) -> Void
    private(set) var timeout: Timer?

    init(canLeaveOnTimeout: @escaping () -> Bool = { false },
         confirm: @escaping () -> Bool, reply: @escaping (Bool) -> Void) {
        self.canLeaveOnTimeout = canLeaveOnTimeout
        self.confirm = confirm
        self.reply = reply
        // Speech can take three seconds to settle before the last save starts.
        let timer = Timer(timeInterval: 8, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                if let self { self.finish(saved: self.canLeaveOnTimeout()) }
            }
        }
        timeout = timer
        // AppKit enters a modal run loop while waiting for the reply.
        RunLoop.main.add(timer, forMode: .common)
    }

    func finish(saved: Bool) {
        guard let timeout else { return }
        timeout.invalidate()
        self.timeout = nil
        reply(saved || confirm())
    }
}
