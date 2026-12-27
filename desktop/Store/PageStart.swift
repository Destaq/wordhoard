import Foundation

// What src/host.ts reads before the page loads. The rest is as in the downloaded
// app, which says nothing.
func storePage(syncs: Bool) -> String {
    """
    window.wordhoardHost = {platform: 'mac', idiom: 'desktop', store: true,
        can: {sync: \(syncs), dictation: true, print: true, sounds: true, settings: true}}
    """
}

// The store app has only WebKit to show the page. A slow start of WebKit, right
// after an update of macOS for example, must not keep a writer out for good.
// Returns nil when the person would rather quit.
@MainActor
func startPage(_ path: String, dialogs: any JournalDialogs, check: () async throws -> [Check]) async -> [Check]? {
    while true {
        var failure: Check?
        for _ in 0..<2 {
            do {
                let checks = try await check()
                failure = checks.first { !$0.ok }
                if failure == nil { return checks }
            } catch { failure = .failure(error.localizedDescription) }
        }
        let reason = failure.map { "\($0.check): \($0.detail ?? "failed")" } ?? ""
        guard await dialogs.ask(.noPage(path, reason)) == .again else { return nil }
        dialogs.checking()
    }
}
