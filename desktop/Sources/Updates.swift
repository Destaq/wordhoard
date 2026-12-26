import AppKit
import CryptoKit
import Security

struct AppVersion: Comparable, CustomStringConvertible, Sendable {
    private let parts: [Int]
    let description: String

    init?(_ text: String) {
        let fields = text.split(separator: ".", omittingEmptySubsequences: false)
        let numbers = fields.compactMap { $0.allSatisfy { ("0"..."9").contains($0) } ? Int($0) : nil }
        guard (1...3).contains(fields.count), numbers.count == fields.count else { return nil }
        parts = numbers + Array(repeating: 0, count: 3 - numbers.count)
        description = text
    }

    static func == (a: Self, b: Self) -> Bool { a.parts == b.parts }
    static func < (a: Self, b: Self) -> Bool { a.parts.lexicographicallyPrecedes(b.parts) }
}

// The latest GitHub release and its disk image.
struct Release: Equatable, Sendable {
    static let page = URL(string: "https://github.com/Destaq/wordhoard/releases")!
    static let feed = URL(string: "https://api.github.com/repos/Destaq/wordhoard/releases/latest")!

    let version: AppVersion
    let image: URL
    let digest: String?

    init?(_ data: Data) {
        guard let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              raw["draft"] as? Bool != true, raw["prerelease"] as? Bool != true,
              let tag = raw["tag_name"] as? String, tag.hasPrefix("v"), let version = AppVersion(String(tag.dropFirst())),
              let assets = raw["assets"] as? [[String: Any]],
              let asset = Self.image(in: assets),
              let link = asset["browser_download_url"] as? String,
              link.hasPrefix(Self.page.absoluteString + "/download/"), let image = URL(string: link) else { return nil }
        self.version = version
        self.image = image
        digest = (asset["digest"] as? String).flatMap { $0.hasPrefix("sha256:") ? String($0.dropFirst(7)) : nil }
    }

    // Both files are the same image. GitHub counts each one, so updates don't look
    // like new downloads. Use the main file if the other is missing, unfinished or different.
    private static func image(in assets: [[String: Any]]) -> [String: Any]? {
        func file(_ name: String) -> [String: Any]? {
            assets.first { $0["name"] as? String == name && $0["state"] as? String ?? "uploaded" == "uploaded" }
        }
        guard let main = file("Wordhoard.dmg") else { return file("Wordhoard-update.dmg") }
        guard let update = file("Wordhoard-update.dmg"), update["digest"] as? String == main["digest"] as? String
        else { return main }
        return update
    }
}

struct UpdateError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

// Everything here works on files, so it can run away from the main thread.
enum UpdatePackage {
    // Only a notarized Wordhoard signed by the same developer can replace this one.
    static let requirement = """
        identifier "local.wordhoard.desktop" and anchor apple generic \
        and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] \
        and certificate leaf[subject.OU] = "74XZC9N7BV"
        """

    static func isGenuine(_ app: URL, notarized: Bool = true) -> Bool {
        var code: SecStaticCode?, rule: SecRequirement?
        let text = requirement + (notarized ? " and notarized" : "")
        let flags = SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures | kSecCSCheckNestedCode)
        guard SecStaticCodeCreateWithPath(app as CFURL, [], &code) == errSecSuccess, let code,
              SecRequirementCreateWithString(text as CFString, [], &rule) == errSecSuccess, let rule else { return false }
        return SecStaticCodeCheckValidity(code, flags, rule) == errSecSuccess
    }

    // Read the file each time. Bundle caches the Info.plist of a path.
    static func version(of app: URL) -> AppVersion? {
        info(app)?["CFBundleShortVersionString"].flatMap { $0 as? String }.flatMap(AppVersion.init)
    }

    private static func info(_ app: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: app.appending(path: "Contents/Info.plist")) else { return nil }
        return try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
    }

    static func runsHere(_ app: URL) -> Bool {
        guard let minimum = info(app)?["LSMinimumSystemVersion"] as? String, let needed = AppVersion(minimum) else { return false }
        let os = ProcessInfo.processInfo.operatingSystemVersion
        guard let current = AppVersion("\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)") else { return false }
        return current >= needed
    }

    // Local builds, copies on a disk image and read-only installs stay as they are.
    static func canReplace(_ app: URL) -> Bool {
        let files = FileManager.default
        return info(app)?["WordhoardSource"] == nil && !app.path.hasPrefix("/Volumes/") &&
            !app.path.contains("/AppTranslocation/") && files.isWritableFile(atPath: app.path) &&
            files.isWritableFile(atPath: app.deletingLastPathComponent().path) && isGenuine(app, notarized: false)
    }

    private static func hdiutil(_ arguments: [String]) throws {
        let process = Process()
        process.executableURL = URL(filePath: "/usr/bin/hdiutil")
        process.arguments = arguments
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw UpdateError("Couldn’t open the update.") }
    }

    static func sha256(_ file: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var hash = SHA256()
        while let chunk = try handle.read(upToCount: 1 << 20), !chunk.isEmpty { hash.update(data: chunk) }
        return hash.finalize().map { String(format: "%02x", $0) }.joined()
    }

    // Copy the app out of the image into folder, then check the copy.
    static func unpack(_ image: URL, _ release: Release, into folder: URL) throws -> URL {
        if let digest = release.digest, try sha256(image) != digest {
            throw UpdateError("The update didn’t download correctly.")
        }
        let files = FileManager.default
        let mount = folder.appending(component: "image"), app = folder.appending(component: "Wordhoard.app")
        try files.createDirectory(at: mount, withIntermediateDirectories: false)
        try hdiutil(["attach", image.path, "-nobrowse", "-noautoopen", "-readonly", "-mountpoint", mount.path])
        defer { try? hdiutil(["detach", mount.path, "-force"]) }
        try files.copyItem(at: mount.appending(component: "Wordhoard.app"), to: app)
        guard isGenuine(app), version(of: app) == release.version else {
            throw UpdateError("The update isn’t a genuine copy of Wordhoard.")
        }
        guard runsHere(app) else { throw UpdateError("Wordhoard \(release.version) needs a newer version of macOS.") }
        return app
    }

    // Exchange the two apps in one step, so there is always a complete app at
    // this path. The old one ends up in the update's temporary folder.
    static func swap(_ update: URL, with app: URL) throws {
        guard renamex_np(update.path, app.path, UInt32(RENAME_SWAP)) == 0 else {
            throw POSIXError(.init(rawValue: errno) ?? .EIO)
        }
    }
}

@MainActor
final class Updater: NSObject, NSMenuItemValidation {
    enum Status: Equatable {
        case idle, checking, current, failed
        case downloading(AppVersion), ready(AppVersion)
    }

    private struct Staged { let app: URL, folder: URL, version: AppVersion }

    static let day: TimeInterval = 24 * 60 * 60
    private let app: URL
    private let defaults: UserDefaults
    let version: AppVersion?
    let supported: Bool
    // Copy the journal before installing the given version.
    var backup: ((AppVersion) throws -> Void)?
    var changed: (() -> Void)?
    private(set) var status = Status.idle { didSet { if status != oldValue { changed?() } } }
    private var staged: Staged?
    private var work: Task<Void, Error>?
    private var timer: Timer?
    private var restarting = false

    init(app: URL = Bundle.main.bundleURL, defaults: UserDefaults = .standard) {
        self.app = app
        self.defaults = defaults
        version = UpdatePackage.version(of: app)
        // The only update there is would be the real app.
        supported = SyncBuild.trial == nil && version != nil && UpdatePackage.canReplace(app)
    }

    var automatic: Bool {
        get { defaults.object(forKey: "automaticUpdates") as? Bool ?? true }
        set {
            defaults.set(newValue, forKey: "automaticUpdates")
            if newValue { checkIfDue() }
        }
    }

    var values: [String: Any]? {
        guard supported, let version else { return nil }
        var result: [String: Any] = ["version": version.description, "automatic": automatic]
        switch status {
        case .idle: result["status"] = "idle"
        case .checking: result["status"] = "checking"
        case .current: result["status"] = "current"
        case .failed: result["status"] = "failed"
        case .downloading(let next): result["status"] = "downloading"; result["next"] = next.description
        case .ready(let next): result["status"] = "ready"; result["next"] = next.description
        }
        return result
    }

    static func isDue(last: Date?, now: Date) -> Bool {
        // A clock set back must not postpone the next check.
        guard let last, last <= now else { return true }
        return now.timeIntervalSince(last) >= day
    }

    func start() {
        guard supported else { return }
        let timer = Timer(timeInterval: 60 * 60, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.checkIfDue() }
        }
        timer.tolerance = 10 * 60
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
        checkIfDue()
    }

    private func checkIfDue() {
        guard supported, automatic, Self.isDue(last: defaults.object(forKey: "lastUpdateCheck") as? Date, now: .now)
        else { return }
        // Being offline is normal, so a daily check fails quietly.
        Task { try? await refresh(manual: false) }
    }

    func refresh(manual: Bool) async throws {
        if let work { return try await work.value }
        let task = Task { try await fetch(manual: manual) }
        work = task
        defer { work = nil }
        do { try await task.value }
        catch {
            status = staged.map { .ready($0.version) } ?? (manual ? .failed : .idle)
            throw error
        }
    }

    private func fetch(manual: Bool) async throws {
        guard supported, let version else { throw UpdateError("This copy of Wordhoard can’t update itself.") }
        if staged == nil { status = .checking }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 30
        configuration.allowsConstrainedNetworkAccess = manual
        configuration.allowsExpensiveNetworkAccess = manual
        let session = URLSession(configuration: configuration)
        defer { session.finishTasksAndInvalidate() }

        var request = URLRequest(url: Release.feed)
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        let (data, response) = try await session.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200, let release = Release(data) else {
            throw UpdateError("Couldn’t read the latest release.")
        }
        guard release.version > staged?.version ?? version else {
            defaults.set(Date.now, forKey: "lastUpdateCheck")
            status = staged.map { .ready($0.version) } ?? .current
            return
        }
        if staged == nil { status = .downloading(release.version) }
        let (image, download) = try await session.download(from: release.image)
        defer { try? FileManager.default.removeItem(at: image) }
        guard (download as? HTTPURLResponse)?.statusCode == 200 else { throw UpdateError("Couldn’t download the update.") }
        // The folder has to be on the same volume as the app for the swap.
        let folder = try FileManager.default.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                                 appropriateFor: app, create: true)
        do {
            let update = try await Task.detached { try UpdatePackage.unpack(image, release, into: folder) }.value
            discard()
            staged = Staged(app: update, folder: folder, version: release.version)
        } catch {
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
        defaults.set(Date.now, forKey: "lastUpdateCheck")
        status = .ready(release.version)
    }

    private func discard() {
        if let staged { try? FileManager.default.removeItem(at: staged.folder) }
        staged = nil
    }

    // Quit through the normal save. Cancelling the quit cancels the restart.
    func restart() {
        guard staged != nil else { return }
        restarting = true
        Self.present { NSApp.terminate(nil) }
    }

    // Quitting and alerts run their own event loop. Starting one inside a task
    // would hold up every other task on the main thread, including the save.
    private static func present(_ action: @escaping @MainActor () -> Void) {
        RunLoop.main.perform { MainActor.assumeIsolated(action) }
    }

    func quitCancelled() { restarting = false }

    // Called once writing is saved and nothing else will read the app's files.
    func finish(saved: Bool) {
        timer?.invalidate()
        work?.cancel()
        if saved { install() }
        discard()
        if restarting { reopen() }
    }

    private func install() {
        guard let staged, let version, staged.version > version else { return }
        // Another open copy still reads its pages from the installed app.
        let others = NSRunningApplication.runningApplications(withBundleIdentifier: "local.wordhoard.desktop")
            .filter { $0 != .current && $0.bundleURL?.standardizedFileURL == app.standardizedFileURL }
        // macOS can clear temporary files while the app stays open, so check the copy again.
        guard others.isEmpty, UpdatePackage.isGenuine(staged.app) else { return }
        do {
            guard let backup else { return }
            try backup(staged.version)
            try UpdatePackage.swap(staged.app, with: app)
        } catch {
            NSLog("Wordhoard couldn’t install the update: %@", error.localizedDescription)
        }
    }

    // Wait for this process to end so the new one can take its local port.
    private func reopen() {
        let process = Process()
        process.executableURL = URL(filePath: "/bin/sh")
        // Reopen the same journal if this copy was started with another folder.
        let environment = ProcessInfo.processInfo.environment
        let folders = ["HOME", "CFFIXED_USER_HOME", "WORDS_HOME"].flatMap { name in
            environment[name].map { ["--env", "\(name)=\($0)"] } ?? []
        }
        process.arguments = ["-c", """
            pid=$1; app=$2; i=0; shift 2
            while /bin/kill -0 "$pid" 2>/dev/null && [ $i -lt 300 ]; do /bin/sleep 0.1; i=$((i+1)); done
            exec /usr/bin/open "$@" "$app"
            """, "sh", String(ProcessInfo.processInfo.processIdentifier), app.path] + folders
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try? process.run()
    }

    // MARK: Menu

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch status {
        case .checking: item.title = "Checking for Updates…"
        case .downloading(let next): item.title = "Downloading Wordhoard \(next)…"
        case .ready(let next): item.title = "Restart to Install Wordhoard \(next)"
        default: item.title = "Check for Updates…"
        }
        return work == nil || staged != nil
    }

    @objc func checkFromMenu(_ sender: Any?) {
        guard supported else {
            NSWorkspace.shared.open(Release.page)
            return
        }
        if staged != nil { return restart() }
        Task {
            let title: String, detail: String
            do {
                try await refresh(manual: true)
                if let staged {
                    title = "Wordhoard \(staged.version) is ready"
                    detail = "Wordhoard saves your writing and copies your journal before it restarts. If you choose Later, the update installs when you quit."
                } else {
                    title = "Wordhoard is up to date"
                    detail = "You have version \(version?.description ?? "")."
                }
            } catch {
                title = "Couldn’t check for updates"
                detail = error.localizedDescription
            }
            Self.present { self.show(title, detail) }
        }
    }

    private func show(_ title: String, _ detail: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = detail
        guard staged != nil else {
            alert.runModal()
            return
        }
        alert.addButton(withTitle: "Restart Now")
        alert.addButton(withTitle: "Later")
        if alert.runModal() == .alertFirstButtonReturn { restart() }
    }
}
