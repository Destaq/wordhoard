import AppKit

extension DesktopTests {
    static func testCaptureInterruptions() {
        var activity = WritingActivity()
        let lock = LockSession(enabled: false, delay: nil)
        for event in [NSWindow.willMiniaturizeNotification, .init("com.apple.screenIsLocked"),
                      NSApplication.willHideNotification, NSApplication.willResignActiveNotification,
                      NSWindow.didResignKeyNotification, NSWorkspace.willSleepNotification,
                      NSWorkspace.screensDidSleepNotification, NSWorkspace.sessionDidResignActiveNotification] {
            let observed = WritingActivity.appStops.contains(event) || WritingActivity.windowStops.contains(event)
                || WritingActivity.wakeEvents.values.contains(event)
            var recording = true
            precondition(observed)
            let cover = activity.leave(event, lock: lock) { recording = false }
            precondition(!cover)
            precondition(!recording, "Capture continued after \(event) with the privacy lock off")
        }
        func active() -> Bool {
            activity.active(foreground: true, visible: true, key: true, minimized: false)
        }
        precondition(!active())
        for wake in WritingActivity.wakeEvents.keys {
            precondition(!active())
            activity.resume(wake)
        }
        precondition(active())
        precondition(!activity.active(foreground: true, visible: false, key: true, minimized: false))
        precondition(!activity.active(foreground: true, visible: true, key: false, minimized: false))
        precondition(!activity.active(foreground: true, visible: true, key: true, minimized: true))
        precondition(!activity.active(foreground: false, visible: true, key: true, minimized: false))
    }

    static func testPrivacyLock() {
        testCaptureInterruptions()
        let start = ContinuousClock.now
        var session = LockSession(enabled: false, delay: nil, now: start)
        precondition(session.delay == 5 && !session.leave(at: start))
        precondition(!session.configure(enabled: true, delay: 2, active: true))
        precondition(!session.enabled)

        // AppKit can deactivate the window before WebKit delivers the switch.
        for minutes in [0, 5] {
            var delayed = LockSession(enabled: false, delay: nil, now: start)
            precondition(!delayed.leave(at: start))
            precondition(delayed.configure(enabled: true, delay: minutes, active: false, at: start))
            precondition(delayed.deadline == start + .seconds(minutes * 60))
            precondition(delayed.locked(at: start) == (minutes == 0))
            precondition(!delayed.resume(at: start + .seconds(600)))
        }

        // An enabled lock starts closed, even if the app just quit.
        session = LockSession(enabled: true, delay: -1, now: start)
        precondition(session.delay == 5 && session.locked(at: start))
        precondition(!session.resume(at: start))
        precondition(!session.configure(enabled: false, delay: 0, active: true))

        // Account for a successful reply before the window regains focus.
        // Returning later, or a new screen lock, invalidates that reply.
        session.authenticated(at: start)
        precondition(!session.resume(at: start + .seconds(3)))
        session.authenticated(at: start)
        precondition(!session.leave(at: start) && !session.resume(at: start))
        session.authenticated(at: start)
        precondition(session.resume(at: start + .milliseconds(100)))

        for minutes in [1, 5, 15, 60] {
            let end = start + .seconds(minutes * 60)
            precondition(session.configure(enabled: true, delay: minutes, active: true))
            precondition(session.leave(at: start))
            precondition(!session.configure(enabled: false, delay: minutes, active: false))
            precondition(session.resume(at: end - .milliseconds(1)))
            precondition(session.deadline == nil)
            precondition(session.leave(at: end))
            precondition(!session.leave(at: end + .seconds(30)))
            precondition(!session.resume(at: end + .seconds(minutes * 60)))
            session.authenticated(at: end + .seconds(7200))
            precondition(session.resume(at: end + .seconds(7200)))
        }

        precondition(session.configure(enabled: true, delay: 0, active: true))
        precondition(session.leave(at: start) && session.locked(at: start))
        session.authenticated(at: start)
        precondition(session.resume(at: start))
        precondition(session.configure(enabled: false, delay: 0, active: true))
        precondition(!session.leave(at: start) && session.deadline == nil)
    }
}
