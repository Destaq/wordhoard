import Foundation
import WebKit

extension DesktopTests {
    @MainActor
    static func testNativeRequests() {
        precondition(NativeRequest(["action": "settings"]) == .settings)
        precondition(NativeRequest(["action": "print"]) == .print)
        precondition(NativeRequest(["action": "reminders", "reminder": true, "minutes": 1140.0,
                                    "nudge": false]) == .reminders(true, 1140, false))
        let progress: [String: Any] = ["action": "progress", "words": 312, "goal": 750, "day": "2026-12-21",
                                       "streak": 3, "met": false, "wrote": true]
        precondition(NativeRequest(progress) == .progress("2026-12-21", 312, 750, 3, false, true))
        for (field, value) in ["words": -1, "goal": 0, "streak": 2.5, "day": "2025-02-29",
                               "met": 1, "wrote": "true"] as [String: Any] {
            var invalid = progress
            invalid[field] = value
            precondition(NativeRequest(invalid) == nil)
        }
        for value: Any in [false, 1.5, -1, 1440, "0"] as [Any] {
            precondition(NativeRequest(["action": "reminders", "reminder": false,
                                        "minutes": value, "nudge": true]) == nil)
        }
        precondition(NativeRequest(["action": "lock", "lock": true, "delay": 0]) == .lock(true, 0))
        precondition(NativeRequest(["action": "lock", "lock": false, "delay": 7]) == nil)
        precondition(NativeRequest(["action": "unlock"]) == nil)
        let developer = "https://developer.spotify.com"
        for path in ["/dashboard", "/documentation/web-api/concepts/apps"] {
            let address = developer + path
            precondition(NativeRequest(["action": "spotifyLink", "url": address]) == .spotifyLink(URL(string: address)!))
        }
        for address in ["http://developer.spotify.com/dashboard", developer + ".example.org/dashboard",
                        developer + "@example.org/dashboard", developer + ":443/dashboard",
                        developer + "/dashboard?next=https://example.org", "file:///tmp/example", "javascript:alert(1)"] {
            precondition(NativeRequest(["action": "spotifyLink", "url": address]) == nil)
        }
        let id = UUID().uuidString
        precondition(NativeRequest(["action": "start", "session": id]) == .start(id))
        precondition(NativeRequest(["action": "stop", "session": id]) == .stop(id))
        precondition(NativeRequest(["action": "start"]) == nil)
        precondition(NativeRequest(["action": "start", "session": ""]) == nil)
        testUnavailableEditor()
    }

    @MainActor
    static func testUnavailableEditor() {
        // With no JavaScript response, both Reload and Quit must still work
        // before startup and after process loss. A live editor must confirm.
        let bridge = NativeBridge()
        let missing: Result<Any, Error> = .success(NSNull())
        let failed: Result<Any, Error> = .failure(WKError(.javaScriptExceptionOccurred))
        precondition(bridge.canLeave(missing))
        precondition(!bridge.canLeave(.success(false)))
        bridge.editorReady = true
        precondition(bridge.canLeave(.success(true)))
        precondition(!bridge.canLeave(.success(false)))
        precondition(!bridge.canLeave(missing) && !bridge.canLeave(failed) && !bridge.canLeave(nil))
        bridge.editorReady = false
        precondition(bridge.canLeave(.failure(WKError(.webContentProcessTerminated))))
        precondition(bridge.canLeave(nil))
    }
}
