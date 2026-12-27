import AppKit
import os

// The Wordhoard from the website can have the same journal open, and since 1.1.0
// it syncs. One of the two has to leave that to the other. It is this one, so no
// version of the download has to know about the store: while it is open, this
// app sends and fetches nothing, and when it is gone, this app goes on.
//
// Both write as one device, see KeychainKeys.shared. So what one had under way
// when it was closed, or killed, the other finishes.
@MainActor
final class DownloadedApp: NSObject, OtherApp {
    nonisolated static let id = "local.wordhoard.desktop"
    private nonisolated let known = OSAllocatedUnfairLock(initialState: false)
    nonisolated var syncs: Bool { known.withLock { $0 } }

    private let id: String
    // The open journal is the one the download uses. A folder can be moved while
    // the app runs, so this is asked each time.
    private let isShared: () -> Bool
    // An update replaces the app on disk while the old one runs.
    private(set) var seen = [pid_t: Bool]()
    private var changed: (@MainActor () -> Void)?
    private var observation: NSKeyValueObservation?

    init(id: String = DownloadedApp.id, isShared: @escaping () -> Bool) {
        (self.id, self.isShared) = (id, isShared)
        super.init()
        // Also after a crash. The launch notifications leave out apps without a Dock icon.
        observation = NSWorkspace.shared.observe(\.runningApplications) { [weak self] _, _ in
            // On the main thread, but not always at a good moment.
            Task { @MainActor in
                self?.look()
                // One that ends just as it opens is still in the list now and then,
                // and nothing tells when it has gone from it.
                try? await Task.sleep(for: .seconds(1))
                self?.look()
            }
        }
        look()
    }

    func watch(_ changed: (@MainActor () -> Void)?) {
        self.changed = changed
        if changed == nil { observation = nil }
    }

    func look() {
        let open = NSRunningApplication.runningApplications(withBundleIdentifier: id).filter { !$0.isTerminated }
        let read = open.map { ($0.processIdentifier, seen[$0.processIdentifier] ?? Self.syncs($0.bundleURL)) }
        seen = read.reduce(into: [:]) { $0[$1.0] = $1.1 }
        // One that can't be read may sync. It's read again next time.
        let now = read.contains { $0.1 != false } && isShared()
        let before = known.withLock { value in
            defer { value = now }
            return value
        }
        if now != before { changed?() }
    }

    /// Whether this version syncs at all. nil: it can't be read. The sandbox lets
    /// this app read others only in /Applications.
    nonisolated static func syncs(_ app: URL?) -> Bool? {
        guard let app, let data = try? Data(contentsOf: app.appending(path: "Contents/Info.plist")),
              let info = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any] else { return nil }
        return SyncBuild.place(info) != nil
    }
}

extension JournalFolder {
    /// The journal that the download opens by itself.
    func isTheDownloads(_ home: URL) -> Bool { Self.same(home.path, place.old.path) }
}
