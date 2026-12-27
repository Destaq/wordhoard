import AVFoundation
import AppKit
import LocalAuthentication
import PDFKit
import Speech
import UserNotifications
import WebKit

// Only in the trial build (-D SANDBOX_TRIAL). It lets a script on the same Mac
// work the sandboxed app: one JSON command per line on standard input, one
// JSON reply per line on standard output. tests/sandbox_trial.py sends them.
@MainActor let trial = Trial()

@MainActor
final class Trial: JournalDialogs {
    var chosen: [URL]?       // answers the page's next open panel
    var exported: [URL] = [] // instead of showing them in Finder
    private var facts: [String: Any] = [:]
    private var home: URL?
    private var answer: CheckedContinuation<JournalScreen.Choice, Never>?
    private var panel: CheckedContinuation<URL?, Never>?
    private var handed: [URL] = []
    private var reminders: Reminders?

    private struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }
    private struct Undo: Error {}

    // Sync with a folder instead of iCloud, beside an app that only says that
    // it is the download. tests/sandbox_trial.py --sync opens and kills that one.
    static let syncs = true
    private weak var beside: DownloadedApp?
    private let cloud = URL.applicationSupportDirectory.appending(component: "Pretend iCloud", directoryHint: .isDirectory)
    func syncRunner(_ service: WebService, _ page: SyncRunner.Page, isShared: @escaping () -> Bool) -> SyncRunner {
        let folder = cloud
        if !FileManager.default.fileExists(atPath: folder.path) { try? FakeCloud.create(folder, zone: false) }
        let other = DownloadedApp(id: DownloadedApp.id + ".pretend", isShared: isShared)
        beside = other
        return SyncRunner(service, page: page, writer: { try $0.syncWriter(MacKeys(journal: $0)) }, other: other) { FakeCloud(folder: folder, device: "store") }
    }

    func send(_ value: [String: Any]) {
        guard var data = try? JSONSerialization.data(withJSONObject: value, options: [.withoutEscapingSlashes, .sortedKeys])
        else { return }
        data.append(10)
        try? FileHandle.standardOutput.write(contentsOf: data)
    }

    func listen(_ app: AppDelegate) {
        Thread.detachNewThread {
            while let line = readLine() {
                Task { @MainActor in
                    var reply: [String: Any]
                    do {
                        guard let command = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
                        else { throw Failure("Not a command") }
                        reply = try await self.run(command, app)
                    } catch { reply = ["error": error.localizedDescription] }
                    self.send(["reply": reply])
                }
            }
        }
    }

    // WebKit needs a window on screen. Nobody can see or click this one.
    func show(_ window: NSWindow) {
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.collectionBehavior = [.stationary, .ignoresCycle]
        window.orderBack(nil)
    }

    func failed(_ error: Error) {
        send(["event": "failed", "message": error.localizedDescription])
        exit(EXIT_FAILURE)
    }

    func started(_ opened: OpenedJournal, _ checks: [Check]) {
        facts["checks"] = checks.map { ["check": $0.check, "ok": $0.ok, "detail": $0.detail ?? ""] as [String: Any] }
        switched(opened, event: "started")
    }

    func switched(_ opened: OpenedJournal, event: String = "switched") {
        home = try? opened.service.journal.home
        facts["home"] = home?.path
        facts["journalID"] = try? opened.service.journal.journalID
        send(["event": event, "facts": facts])
    }

    // The script reads each screen and presses its buttons by name.
    func ask(_ screen: JournalScreen) async -> JournalScreen.Choice {
        send(["event": "ask", "title": screen.title, "text": screen.text.joined(separator: " "), "path": screen.path ?? "",
              "buttons": screen.buttons.map(\.choice.rawValue)])
        return await withCheckedContinuation { answer = $0 }
    }

    // Stands in for Apple's folder window. The folder itself comes from macOS.
    func folder(near: URL) async -> URL? {
        send(["event": "panel", "near": near.path])
        if !handed.isEmpty { return handed.removeFirst() }
        return await withCheckedContinuation { panel = $0 }
    }

    func checking() {}

    // macOS hands over a folder or file with the same permission as a panel.
    func hand(_ urls: [URL]) {
        send(["event": "handed", "paths": urls.map(\.path)])
        if let panel, let url = urls.first {
            self.panel = nil
            panel.resume(returning: url)
        } else { handed += urls }
    }

    private func reason(_ result: Int32) -> String { result >= 0 ? "ok" : String(cString: strerror(errno)) }

    private func run(_ command: [String: Any], _ app: AppDelegate) async throws -> [String: Any] {
        let text = command["text"] as? String ?? ""
        switch command["do"] as? String {
        case "facts":
            facts["container"] = NSHomeDirectory()
            facts["active"] = NSApp.isActive
            facts["beside"] = NSRunningApplication.runningApplications(withBundleIdentifier: DownloadedApp.id + ".pretend").map {
                "\($0.processIdentifier) \($0.bundleURL?.path ?? "nowhere") syncs: \(beside?.seen[$0.processIdentifier].map(String.init) ?? "unknown")"
            }
            facts["visible"] = app.window.occlusionState.contains(.visible)
            facts["stale"] = app.journalFolder.permissionWasStale
            let task = SecTaskCreateFromSelf(nil)!
            facts["entitlements"] = ["app-sandbox", "network.client", "network.server", "print", "device.audio-input",
                                     "files.bookmarks.app-scope"].filter {
                SecTaskCopyValueForEntitlement(task, "com.apple.security.\($0)" as CFString, nil) as? Bool == true
            }
            return facts
        case "press":
            guard let choice = JournalScreen.Choice(rawValue: text), let answer else { throw Failure("No such button now") }
            self.answer = nil
            answer.resume(returning: choice)
            return [:]
        case "cancel":
            guard let panel else { throw Failure("No folder window") }
            self.panel = nil
            panel.resume(returning: nil)
            return [:]
        case "cloud":
            // What has arrived there: each record, and which device it says it's from.
            let records = try FakeCloud.records(cloud)
            return ["records": records.mapValues { $0["envelope"] ?? "" }]
        case "front":
            // As if the writer came back to the app. It never really does.
            if text == "leave" { app.applicationDidResignActive(Notification(name: NSApplication.didResignActiveNotification)) }
            else { app.applicationDidBecomeActive(Notification(name: NSApplication.didBecomeActiveNotification)) }
            return [:]
        case "quit":
            // Like a click in the menu. Inside this task, AppKit would wait for
            // a save that itself waits for the task to end.
            NSApp.perform(#selector(NSApplication.terminate), with: nil, afterDelay: 0)
            return [:]
        case "hand":
            // A bookmark made outside the sandbox carries its maker's access.
            guard let data = Data(base64Encoded: text) else { throw Failure("Not a bookmark") }
            var stale = false
            let url = try URL(resolvingBookmarkData: data, options: [], bookmarkDataIsStale: &stale)
            hand([url])
            return ["path": url.path]
        case "choose":
            chosen = handed
            handed = []
            return ["paths": chosen!.map(\.path)]
        case "access":
            let home = try OldJournal.accountHome(), folder = URL(filePath: text, directoryHint: .isDirectory)
            try OldJournal.refuseRealJournal(folder, home: home)
            let file = folder.appending(component: "journal.sqlite3").path, new = folder.path + "/trial-new-file"
            var info = stat()
            let see = reason(stat(file, &info)), missing = reason(stat(folder.path + "/not-there", &info))
            let list = opendir(folder.path), listed = list == nil ? String(cString: strerror(errno)) : "ok"
            if let list { closedir(list) }
            func attempt(_ path: String, _ flags: Int32) -> String {
                let fd = open(path, flags, 0o600), result = reason(fd)
                if fd >= 0 { close(fd) }
                return result
            }
            let read = attempt(file, O_RDONLY), write = attempt(file, O_RDWR), create = attempt(new, O_CREAT | O_EXCL | O_RDWR)
            unlink(new)
            return ["see": see, "missing": missing, "list": listed, "read": read, "write": write, "create": create]
        case "side-file":
            guard let home else { throw Failure("No journal is open") }
            let path = (WebService.realPath(home) ?? home).appending(component: "journal.sqlite3").path
            var during = false
            let db = try SQLite(path)
            do {
                try db.transaction {
                    try db.run("INSERT OR REPLACE INTO settings (name,value) VALUES ('trial',1)")
                    during = FileManager.default.fileExists(atPath: path + "-journal")
                    throw Undo()
                }
            } catch is Undo {}
            return ["during": during, "after": FileManager.default.fileExists(atPath: path + "-journal"),
                    "left": try db.scalar("SELECT value FROM settings WHERE name='trial'") ?? "nothing"]
        case "reset":
            // Forget the saved permission and choices and remove the app's own
            // journal. JournalFolder checked at launch that it is in the container.
            UserDefaults.standard.removePersistentDomain(forName: OldJournal.testID)
            UserDefaults.standard.synchronize()
            let own = app.journalFolder.place.own
            for folder in [own, cloud] where FileManager.default.fileExists(atPath: folder.path) { try FileManager.default.removeItem(at: folder) }
            exit(EXIT_SUCCESS)
        case "js":
            let result = try await app.webView.callAsyncJavaScript(text, arguments: [:], in: nil, contentWorld: .page)
            return ["value": result ?? NSNull()]
        case "type":
            app.window.makeFirstResponder(app.webView)
            for character in text {
                for kind in [NSEvent.EventType.keyDown, .keyUp] {
                    guard let key = NSEvent.keyEvent(with: kind, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                                     windowNumber: app.window.windowNumber, context: nil, characters: String(character),
                                                     charactersIgnoringModifiers: String(character), isARepeat: false, keyCode: 0)
                    else { throw Failure("No key event") }
                    if kind == .keyDown { app.webView.keyDown(with: key) } else { app.webView.keyUp(with: key) }
                }
                try await Task.sleep(for: .milliseconds(15))
            }
            return [:]
        case "size":
            // The size of the page. The title bar above it isn't part of the page.
            guard let width = command["width"] as? Double, let height = command["height"] as? Double else { throw Failure("No size") }
            let window = app.window, bar = window.frame.height - window.contentLayoutRect.height
            window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: width, height: height + bar)), display: true)
            window.contentView?.layoutSubtreeIfNeeded()
            return ["width": app.webView.frame.width, "height": app.webView.frame.height]
        case "look-active":
            // WebKit draws checkboxes without their color in a window behind
            // others. This one says it is in front. Nothing comes to the front.
            let yes: @convention(block) (AnyObject) -> Bool = { _ in true }
            for question in [#selector(getter: NSWindow.isKeyWindow), #selector(getter: NSWindow.isMainWindow)] {
                method_setImplementation(class_getInstanceMethod(NSWindow.self, question)!, imp_implementationWithBlock(yes))
            }
            NotificationCenter.default.post(name: NSWindow.didBecomeKeyNotification, object: app.window)
            return ["active": NSApp.isActive]
        case "photo":
            return ["png": try await photographed(app.webView).base64EncodedString()]
        case "exports":
            let list = try exported.map { url -> [String: Any] in
                let data = try Data(contentsOf: url)
                return ["path": url.path, "real": url.resolvingSymlinksInPath().path, "bytes": data.count,
                        "head": String(decoding: data.prefix(200), as: UTF8.self)]
            }
            if command["remove"] as? Bool == true { for url in exported { try FileManager.default.removeItem(at: url) } }
            exported = []
            return ["files": list]
        case "print":
            return try await printed(app)
        case "reminders":
            return try await reminded()
        case "lock":
            let context = LAContext()
            var problem: NSError?
            let password = context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &problem)
            let touch = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
            return ["password": password, "touchID": touch, "problem": problem?.localizedDescription ?? "",
                    "on": app.privacy?.enabled ?? false, "covered": app.privacy?.isCovered ?? false]
        case "speech":
            guard #available(macOS 26, *) else { return ["supported": false] }
            return try await heard(handed.isEmpty ? nil : handed.removeFirst())
        default: throw Failure("Unknown command")
        }
    }

    // The page as WebKit draws it, for the store's pictures. It asks the page, not
    // the screen, so it needs no permission and the window stays out of sight.
    private func photographed(_ page: WKWebView) async throws -> Data {
        let image = try await page.takeSnapshot(configuration: WKSnapshotConfiguration())
        guard let drawn = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { throw Failure("No picture") }
        guard drawn.width == Int(page.bounds.width) * 2, drawn.height == Int(page.bounds.height) * 2
        else { throw Failure("\(drawn.width) × \(drawn.height) pixels for \(page.bounds.size)") }
        guard let png = NSBitmapImageRep(cgImage: drawn).representation(using: .png, properties: [:]) else { throw Failure("No PNG") }
        return png
    }

    private func printed(_ app: AppDelegate) async throws -> [String: Any] {
        guard let job = app.native.printJob() else { throw Failure("No print job") }
        let file = URL.temporaryDirectory.appending(component: UUID().uuidString + ".pdf")
        defer { try? FileManager.default.removeItem(at: file) }
        job.showsPrintPanel = false
        job.showsProgressPanel = false
        job.printInfo.jobDisposition = .save
        job.printInfo.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = file
        let done = Finished()
        let result = await withCheckedContinuation { continuation in
            done.continuation = continuation
            // Start from the run loop, as the page's own request does.
            RunLoop.main.perform {
                MainActor.assumeIsolated {
                    job.runModal(for: app.window, delegate: done, didRun: #selector(Finished.didRun(_:ok:context:)), contextInfo: nil)
                }
            }
        }
        let pdf = PDFDocument(url: file)
        return ["ok": result, "pages": pdf?.pageCount ?? 0, "text": String((pdf?.string ?? "").prefix(300)),
                "printers": NSPrinter.printerNames.count]
    }

    // Quiet permission shows no question. Everything after it is the app's own code.
    @MainActor private final class QuietCenter: ReminderCenter {
        private var center: UNUserNotificationCenter { .current() }
        var delegate: (any UNUserNotificationCenterDelegate)?
        func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool {
            try await center.requestAuthorization(options: options.union(.provisional))
        }
        func permitted() async -> Bool { await center.permitted() }
        func pendingNotificationRequests() async -> [UNNotificationRequest] { await center.pendingNotificationRequests() }
        func add(_ request: UNNotificationRequest) async throws { try await center.add(request) }
        func removeAllPendingNotificationRequests() { center.removeAllPendingNotificationRequests() }
        func removePendingNotificationRequests(withIdentifiers ids: [String]) { center.removePendingNotificationRequests(withIdentifiers: ids) }
        func removeDeliveredNotifications(withIdentifiers ids: [String]) { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }

    private func reminded() async throws -> [String: Any] {
        let center = QuietCenter()
        let reminders = Reminders(center: center, openToday: {})
        self.reminders = reminders
        let day = Calendar.current.date(byAdding: .day, value: 1, to: .now)!.formatted(.iso8601.year().month().day())
        reminders.update(words: 0, goal: 750, streak: 0, day: day, met: false, wrote: false)
        let settings = try await reminders.configure(enabled: true, minutes: 19 * 60, nudge: false)
        let waiting = await center.pendingNotificationRequests().map(\.identifier).sorted()
        _ = try await reminders.configure(enabled: false, minutes: 19 * 60, nudge: false)
        let left = await center.pendingNotificationRequests().count
        return ["settings": settings, "waiting": waiting, "left": left]
    }

    // Everything dictation needs but the microphone, which asks a person.
    @available(macOS 26, *)
    private func heard(_ recording: URL?) async throws -> [String: Any] {
        var result: [String: Any] = ["supported": Dictation.supported,
                                     "microphone": AVCaptureDevice.authorizationStatus(for: .audio).rawValue]
        guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en_US"))
        else { return result }
        let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
        // An app has to ask for speech files even when the Mac has them. Never
        // start a download here.
        let here = await SpeechTranscriber.installedLocales.contains { $0.identifier == locale.identifier }
        result["onThisMac"] = here
        result["before"] = "\(await AssetInventory.status(forModules: [transcriber]))"
        guard let recording, here else { return result }
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            try await request.downloadAndInstall()
        }
        result["after"] = "\(await AssetInventory.status(forModules: [transcriber]))"
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        async let words = transcriber.results.reduce(into: "") { $0 += String($1.text.characters) }
        if let end = try await analyzer.analyzeSequence(from: AVAudioFile(forReading: recording)) {
            try await analyzer.finalizeAndFinish(through: end)
        } else { await analyzer.cancelAndFinishNow() }
        result["words"] = try await words
        return result
    }
}

@MainActor
private final class Finished: NSObject {
    var continuation: CheckedContinuation<Bool, Never>?
    // AppKit prints, and calls this, on a thread of its own.
    @objc nonisolated func didRun(_ job: NSPrintOperation, ok: Bool, context: UnsafeMutableRawPointer?) {
        Task { @MainActor in
            continuation?.resume(returning: ok)
            continuation = nil
        }
    }
}

extension AppDelegate {
    func application(_ application: NSApplication, open urls: [URL]) { trial.hand(urls) }
}
