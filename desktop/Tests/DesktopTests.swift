import Foundation
import WebKit

@main
struct DesktopTests {
    @MainActor
    static func main() async throws {
        // Exercise both folder selection and opening the store under a temporary HOME.
        let args = CommandLine.arguments
        // Where this program would sync, after a look at its signature. It asks iCloud nothing.
        if args.count == 2, args[1] == "--icloud-place" {
            return print(SyncBuild.place.map { "\($0.environment) \($0.zone)" } ?? "none")
        }
        if args.count >= 3, args[1] == "--data-folder" {
            var environment = ["HOME": args[2]]
            environment["WORDS_HOME"] = ProcessInfo.processInfo.environment["WORDS_HOME"]
            do {
                let root = URL(filePath: args[2]).appending(component: "public")
                let journal = try DataFolder.open(environment: environment, publicRoot: root)
                let result: [Any] = try [journal.home.path, journal.settings()]
                print(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
            } catch {
                FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
                exit(EXIT_FAILURE)
            }
            return
        }
        // Open a journal as an app whose files all live in one container.
        if args.count == 4, args[1] == "--container" {
            do {
                let container = URL(filePath: args[2], directoryHint: .isDirectory)
                let root = container.deletingLastPathComponent().deletingLastPathComponent().appending(component: "public")
                let journal = try Journal(home: URL(filePath: args[3]), publicRoot: root, container: container)
                let result: [Any] = try [journal.home.path, journal.settings()]
                print(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
            } catch {
                FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
                exit(EXIT_FAILURE)
            }
            return
        }
        // The store of the apps, which keeps what it imports.
        if args.count == 3, args[1] == "--keep-originals" {
            umask(0o077)
            let home = URL(filePath: args[2])
            let root = home.deletingLastPathComponent().appending(component: "public")
            return try WebService(home: home, publicRoot: root, keepsOriginals: true).serveStdio()
        }
        // One device of the sync tests, with a clock and an iCloud of its own.
        if args.count > 2, args[1] == "--serve-stdio" { return try await SyncDevice(args).serve() }
        // The same with the runner of both apps, for a page that asks it by itself.
        if args.count > 2, args[1] == "--serve-app" { return try await AppDevice(args).serve() }
        // Only what these names contain, while working on it.
        let only = args.dropFirst().first == "--only" ? Set(args.dropFirst(2)) : []
        let folder = URL.temporaryDirectory.appending(component: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: folder) }
        let root = folder.appending(component: "public")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        if only.isEmpty { try await testApp(in: folder, root: root) }
        func wants(_ name: String) -> Bool { only.isEmpty || only.contains(name) }
        if wants("watcher") { try testWatcher(in: folder, root: root) }
        if wants("store") { try await testSyncStore(in: folder, root: root) }
        if wants("loop") { try await testSyncLoop(in: folder, root: root) }
        if wants("cloudkit") { try await testCloudKit(in: folder, root: root) }
        if wants("runner") { try await testSyncRunner(in: folder, root: root) }
        if wants("writer") { try testSyncWriter(in: folder, root: root) }
        print("Desktop tests passed" + (only.isEmpty ? "" : ": " + only.sorted().joined(separator: ", ")))
    }

    @MainActor
    private static func testApp(in folder: URL, root: URL) async throws {
        testQuit()
        try testDownloads(in: folder)
        testExternalLinks()
        try testUpdates(in: folder)
        testNativeRequests()
        testClock()
        testQuotes(in: folder)
        await testSpelling()
        await testCloseness()
        try await testMatchMark(in: folder)
        try await testLongChapter(in: folder)
        testReminders()
        try await testDeclinedNotifications()
        try await testReminderCancellation()
        try await testDictation()
        testPrivacyLock()
        try await testRecoveryFiles(in: folder)
        let home = folder.appending(component: "data")
        let service = try WebService(home: home, publicRoot: root)
        try testPrivacy(in: folder, root: root)
        try testWritingDay(in: folder, root: root)
        try testSQLiteText(in: folder.appending(component: "damaged"), root: root)
        try testJournal(service.journal, home: home)
        try testUpdateCopy(service.journal, home: home)
        try testGzip(in: folder)
        try testBackupReadback(service.journal)
        try testBackupWithoutRoom(service.journal)
        try testAssets(service)
        try await testRequests(service)
        testWebConfiguration(service)
    }

    static func testExternalLinks() {
        func opens(_ address: String, _ type: WKNavigationType = .linkActivated) -> Bool {
            shouldOpenExternally(URL(string: address)!, navigationType: type)
        }
        precondition(opens("https://example.org") && opens("http://example.org"))
        precondition(opens("mailto:me@example.org"))
        precondition(opens("MAILTO:me+writing@example.org?subject=My%20draft"))
        precondition(opens("mailto:me@example.org?body=Hi&cc=you@example.org"))
        for type: WKNavigationType in [.other, .formSubmitted, .reload, .backForward] {
            precondition(!opens("mailto:me@example.org", type))
        }
        for address in ["file:///etc/hosts", "javascript:alert(1)", "data:text/plain,hello",
                        "custom:me@example.org", "mailto:", "mailto:?subject=test", "mailto:me",
                        "mailto:me@-example.org", "mailto:me@invalid_domain.org", "mailto:me@example-.org",
                        "mailto://me@example.org", "mailto:me%20here@example.org", "mailto:me@@example.org",
                        "mailto:me@example.org?subject=test%0D%0Abcc:other@example.org",
                        "mailto:me@example.org?attachment=file:///etc/hosts"] {
            precondition(!opens(address), address)
        }
    }

    @MainActor
    static func testQuit() {
        var replies = [Bool]()
        var prompts = 0
        var quitAnyway = false
        func attempt() -> QuitRequest {
            QuitRequest(confirm: { prompts += 1; return quitAnyway }, reply: { replies.append($0) })
        }
        let failed = attempt()
        failed.finish(saved: false)
        precondition(replies == [false] && prompts == 1)
        let slow = attempt()
        slow.timeout?.fire()
        precondition(replies == [false, false] && prompts == 2)
        let next = attempt()
        slow.finish(saved: true) // A late reply cannot settle a subsequent attempt.
        let timer = next.timeout
        next.finish(saved: true)
        timer?.fire()
        precondition(replies == [false, false, true] && prompts == 2)
        quitAnyway = true
        attempt().finish(saved: false)
        precondition(replies == [false, false, true, true] && prompts == 3)
        let unopened = QuitRequest(canLeaveOnTimeout: { true }, confirm: { prompts += 1; return false },
                                   reply: { replies.append($0) })
        unopened.timeout?.fire()
        precondition(replies == [false, false, true, true, true] && prompts == 3)
    }

    static func testDownloads(in folder: URL) throws {
        let first = downloadDestination("Book.md", in: folder, reserved: [])
        precondition(first.lastPathComponent == "Book.md")
        try Data().write(to: first)
        let second = downloadDestination("../Book.md", in: folder, reserved: [])
        precondition(second == folder.appending(component: "Book (2).md"))
        let third = downloadDestination("Book.md", in: folder, reserved: [second])
        precondition(third.lastPathComponent == "Book (3).md")
        let title = String(repeating: "Příběh", count: 80) + ".txt"
        let long = downloadDestination(title, in: folder, reserved: [])
        precondition(long.lastPathComponent.utf8.count <= 255 && long.pathExtension == "txt")
        try Data().write(to: long)
    }

    static func testPrivacy(in folder: URL, root: URL) throws {
        let files = FileManager.default
        let shared = folder.appending(component: "shared")
        try files.createDirectory(at: shared, withIntermediateDirectories: false)
        try files.setAttributes([.posixPermissions: 0o755], ofItemAtPath: shared.path)
        do {
            _ = try Journal(home: shared, publicRoot: root)
            preconditionFailure("Refuse a readable journal directory")
        } catch JournalError.privateHome {}
        let service = try WebService(home: shared, publicRoot: root, openImmediately: false)
        let entries = Request(method: "GET", target: "/api/entries", headers: [])
        precondition(service.respond(to: entries).status == 500)
        try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: shared.path)
        precondition(service.respond(to: entries).status == 200)
        let orphaned = folder.appending(component: "orphaned")
        let backups = orphaned.appending(component: "backups")
        try files.createDirectory(at: orphaned, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        try files.createDirectory(at: backups, withIntermediateDirectories: false)
        try Data().write(to: backups.appending(component: "2024-02-29.json.gz"))
        let recovery = try WebService(home: orphaned, publicRoot: root, openImmediately: false)
        let failure = recovery.respond(to: entries)
        precondition(failure.status == 500 && String(decoding: failure.body, as: UTF8.self).contains("backups/2024-02-29.json.gz."))
        let link = folder.appending(component: "alias")
        try files.createSymbolicLink(at: link, withDestinationURL: root)
        for home in [root, root.appending(component: "child"), link.appending(path: "new/home")] {
            do {
                _ = try Journal(home: home, publicRoot: root)
                preconditionFailure("Refuse a journal inside the asset tree")
            } catch JournalError.publicHome {}
        }
    }

    static func testSQLiteText(in home: URL, root: URL) throws {
        let service = try WebService(home: home, publicRoot: root)
        _ = try service.journal.save("2024-02-29", ["text": "Private winter novel. Café.", "revision": 0])
        let db = try SQLite(service.journal.home.appending(component: "journal.sqlite3").path)
        try db.run("UPDATE entries SET body=replace(body, 'é', CAST(x'C3' AS TEXT))")
        let entries = Request(method: "GET", target: "/api/entries", headers: [])
        // A damaged page stays closed. The journal opens without quoting it.
        for service in [service, try WebService(home: home, publicRoot: root)] {
            let reply = service.respond(to: entries)
            let body = try JSONSerialization.jsonObject(with: reply.body) as? Journal.Record
            precondition(reply.status == 200 && (body?["entries"] as? [Any])?.isEmpty == true)
            precondition(body?["backupWarning"] as? String == "The journal page for 2024-02-29 is damaged. Wordhoard left it unopened.")
        }

        let ordered = try db.scalar("PRAGMA fullfsync")
        precondition(ordered == "1")
        // A zero byte is part of the text, not the end of the column.
        let text = try db.scalar("SELECT 'a' || char(0) || '📝'")
        precondition(text == "a\0📝")
    }

    static func testJournal(_ journal: Journal, home: URL) throws {
        let day = "2024-02-29"
        let initial = try journal.read()
        precondition((initial["entries"] as? [Journal.Record])?.isEmpty == true)
        let (status, first) = try journal.save(day, ["text": "Řeka 📝", "revision": 0])
        precondition(status == 200 && first["revision"] as? Int == 1 && first["goal"] as? Int == 750)
        let (conflict, data) = try journal.save(day, ["text": "collision", "revision": 0])
        let current = data["entry"] as? Journal.Record
        precondition(conflict == 409 && current?["text"] as? String == "Řeka 📝")

        // Without a backup, a save goes on and says so. An import stops.
        let folder = home.appending(component: "backups")
        try Data().write(to: folder)
        let (saved, second) = try journal.save(day, ["text": "Druhá", "revision": 1])
        let warning = second["backupWarning"] as? String
        precondition(saved == 200 && second["revision"] as? Int == 2 && warning?.contains("backups folder") == true)
        let batch: Journal.Record = ["entries": [first, ["date": "2024-03-01", "text": "New"]]]
        do {
            _ = try journal.importEntries(batch)
            preconditionFailure("Import succeeded without a snapshot")
        } catch JournalError.database {}
        try FileManager.default.removeItem(at: folder)
        let history = try journal.read(day)["entries"] as? [Journal.Record]
        precondition(history?.count == 1 && history?.first?["text"] as? String == "Řeka 📝")
        let imported = try journal.importEntries(batch)
        precondition(imported["imported"] as? Int == 1 && imported["skipped"] as? Int == 1)
        let entries = try journal.read()["entries"] as? [Journal.Record]
        precondition(entries?.count == 2 && entries?.last?["text"] as? String == "Druhá")
    }

    // Pieces larger and smaller than a block, text that shrinks a lot and text that doesn't.
    static func testGzip(in folder: URL) throws {
        let file = folder.appending(component: "copy.gz")
        let noise = Data((0..<700_000).map { _ in UInt8.random(in: 0...255) }), words = Data(String(repeating: "Řeka. ", count: 500_000).utf8)
        for pieces in [[], [Data("a".utf8)], [Data(), words, noise, Data("b".utf8)], [noise.prefix(128 * 1024), words.prefix(128 * 1024)]] {
            try Data().write(to: file)
            let handle = try FileHandle(forWritingTo: file), writer = try Gzip.Writer(to: handle)
            for piece in pieces { try writer.write(piece) }
            try writer.finish()
            let packed = try Data(contentsOf: file)
            try syncCheck(unpacked(file) == pieces.reduce(Data(), +))
            // Whoever wants only the start gets no more, also from a file that is damaged further on.
            try packed.dropLast(1).write(to: file)
            var start = 0
            if !pieces.isEmpty { try Gzip.read(FileHandle(forReadingFrom: file), block: 16) { start += $0.count; return false } }
            precondition(start <= 16)
            for damaged in [packed.dropLast(1), packed.dropLast(9), packed + Data("x".utf8), Data()] {
                try damaged.write(to: file)
                do { _ = try unpacked(file); preconditionFailure("Read a damaged file") } catch is Gzip.Damaged {}
            }
        }
    }

    static func testBackupReadback(_ journal: Journal) throws {
        let folder = journal.home.appending(component: "damaged-backup")
        let db = try SQLite(journal.home.appending(component: "journal.sqlite3").path)
        do {
            _ = try Backups().publish(db, in: folder, day: "2024-02-29", protected: []) {
                // Simulate damage beyond the end of the expected file.
                let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
                guard let temporary = files.first else { preconditionFailure("Snapshot missing") }
                let handle = try FileHandle(forWritingTo: temporary)
                try handle.truncate(atOffset: 1024 * 1024)
                try handle.close()
                return #"{"version":2}"#
            }
            preconditionFailure("Published an invalid snapshot")
        } catch let error as Backups.Damage {
            precondition(error.item == "automatic backup")
        }
        let remaining = try FileManager.default.contentsOfDirectory(atPath: folder.path)
        precondition(remaining.isEmpty)
    }

    // A save still counts when only the daily copy has no room.
    static func testBackupWithoutRoom(_ journal: Journal) throws {
        let folder = journal.home.appending(component: "no-room")
        let db = try SQLite(journal.home.appending(component: "journal.sqlite3").path)
        let deeper = NSError(domain: NSCocoaErrorDomain, code: NSFileWriteUnknownError,
                             userInfo: [NSUnderlyingErrorKey: POSIXError(.ENOSPC)])
        for error in [CocoaError(.fileWriteOutOfSpace) as any Error, POSIXError(.EDQUOT), deeper] {
            let backups = Backups()
            for _ in 1...2 { // The second is refused without another try.
                do {
                    _ = try backups.publish(db, in: folder, day: "2024-02-29", protected: []) { throw error }
                    preconditionFailure("Published a copy without room")
                } catch let full as Backups.Full { precondition(full.warning.contains("Your writing is still saved")) }
            }
        }
        // Any other failure still stops the save.
        do {
            _ = try Backups().publish(db, in: folder, day: "2024-02-29", protected: []) { throw POSIXError(.EACCES) }
            preconditionFailure("Hid a failed backup")
        } catch is POSIXError {}
        let left = try FileManager.default.contentsOfDirectory(atPath: folder.path)
        precondition(left.isEmpty)
        try FileManager.default.removeItem(at: folder)
    }

    static func testAssets(_ service: WebService) throws {
        let root = service.publicRoot
        try Data("The desk".utf8).write(to: root.appending(component: "index.html"))
        try Data("export default 1".utf8).write(to: root.appending(component: "main.mjs"))
        try Data("<svg/>".utf8).write(to: root.appending(component: "icons.svg"))
        try Data("private".utf8).write(to: root.appending(component: ".private"))
        let sounds = root.appending(component: "sounds")
        try FileManager.default.createDirectory(at: sounds, withIntermediateDirectories: false)
        try Data(0...99).write(to: sounds.appending(component: "test.mp3"))
        try FileManager.default.createSymbolicLink(at: root.appending(component: "link"),
            withDestinationURL: root.deletingLastPathComponent().appending(path: "data/journal.sqlite3"))
        try FileManager.default.createSymbolicLink(at: root.appending(component: "alias"),
            withDestinationURL: root.appending(component: ".private"))
        let loop = root.appending(component: "loop")
        try FileManager.default.createSymbolicLink(at: loop, withDestinationURL: loop)

        func get(_ path: String, _ range: String? = nil, method: String = "GET") -> Response {
            let headers = range.map { [("Range", $0)] } ?? []
            return service.respond(to: Request(method: method, target: path, headers: headers))
        }
        let index = get("/")
        precondition(index.status == 200 && index.body == Data("The desk".utf8))
        precondition(index.headers["Content-Type"] == "text/html")
        precondition(index.headers["Date"]?.hasSuffix(" GMT") == true)
        precondition(index.headers["Content-Security-Policy"]?.contains("worker-src 'self' blob:") == true)
        precondition(index.headers["Cache-Control"] == "no-store" && index.headers["X-Frame-Options"] == "DENY")
        precondition(get("/icons.svg").headers["Cache-Control"] == "private, max-age=3600")
        let module = get("/main.mjs?v=1")
        precondition(module.headers["Content-Type"] == "text/javascript; charset=utf-8")
        precondition(module.headers["Accept-Ranges"] == "bytes")
        precondition(get("/%FF").status == 400)
        let audio = "/sounds/test.mp3"
        let partial = get(audio, "bytes=12-20")
        precondition(partial.status == 206 && partial.body == Data(12...20))
        precondition(partial.headers["Content-Type"] == "audio/mpeg")
        precondition(partial.headers["Content-Range"] == "bytes 12-20/100")
        precondition(partial.headers["Content-Length"] == "9")
        precondition(get(audio, "bytes=97-").body == Data(97...99))
        precondition(get(audio, "bytes=97-400").body == Data(97...99))
        precondition(get(audio, "bytes=-4").body == Data(96...99))
        precondition(get(audio, "bytes=0-9,50-55").status == 200)
        let head = get(audio, "bytes=-7", method: "HEAD")
        precondition(head.status == 206 && head.body.isEmpty && head.headers["Content-Length"] == "7")
        for range in ["bytes=100-", "bytes=31-15", "bytes=-0"] {
            let reply = get(audio, range)
            precondition(reply.status == 416 && reply.headers["Content-Range"] == "bytes */100")
        }
        for path in ["/../data/journal.sqlite3", "/%2e%2e%2fdata/journal.sqlite3", "/.%2E/data/journal.sqlite3",
                     "/%2Fetc/passwd", "/.private", "/%2Eprivate", "/link", "/alias", "/loop", "/sounds", "/index.html%00.txt",
                     "/sounds%2f..%2f.private", "/sounds/../index.html", "/api/other"] {
            precondition(get(path).status == 404, "Exposed \(path)")
        }
    }

    // The iOS app builds its own WKWebView subclass from this configuration.
    @MainActor
    static func testWebConfiguration(_ service: WebService) {
        let custom = WKWebViewConfiguration()
        custom.applicationNameForUserAgent = "Host"
        configureWebView(custom, service: service, url: SchemeHandler.url, offscreen: true)
        precondition(custom.urlSchemeHandler(forURLScheme: "wordhoard") is SchemeHandler)
        precondition(custom.applicationNameForUserAgent == "Host" && !custom.websiteDataStore.isPersistent)
        precondition(custom.mediaTypesRequiringUserActionForPlayback.isEmpty)

        let loopback = WKWebViewConfiguration()
        configureWebView(loopback, service: service, url: Loopback.url, offscreen: true)
        precondition(loopback.urlSchemeHandler(forURLScheme: "wordhoard") == nil)
        precondition(loopback.applicationNameForUserAgent == "Wordhoard")
    }

    static func testRequests(_ service: WebService) async throws {
        let host = "127.0.0.1:\(Loopback.port)"
        let session = HTTPSession(port: Loopback.port)
        let launch = session.launchURL
        let fragment = launch.fragment ?? ""
        precondition(launch.query == nil && fragment.hasPrefix("key=") && fragment.count == 68)
        precondition(NativeBridge.allows(launch, launch: launch))
        precondition(NativeBridge.allows(Loopback.url, launch: launch))
        precondition(!NativeBridge.allows(Loopback.url.appending(component: "other"), launch: launch))
        precondition(!NativeBridge.allows(HTTPSession(port: Loopback.port).launchURL, launch: launch))
        let key = String(fragment.dropFirst(4))
        for target in ["/", "/?key=" + key] {
            let initial = Request(method: "GET", target: target, headers: [("Host", host)])
            precondition(session.check(initial) == nil && service.respond(to: initial).headers["Set-Cookie"] == nil)
        }
        for method in ["GET", "HEAD", "PUT", "POST", "OPTIONS"] {
            for value in ["", "x" + key, key + "x", "other=" + key] {
                var headers = [("Host", host), ("Cookie", "wordhoard-\(Loopback.port)=" + key)]
                if !value.isEmpty { headers.append(("X-Wordhoard-Key", value)) }
                let request = Request(method: method, target: "/api/entries", headers: headers)
                precondition(session.check(request)?.status == 403)
            }
        }
        let health = Request(method: "GET", target: "/api/health", headers: [("Host", host), ("X-Wordhoard-Key", key)])
        precondition(HTTPSession(port: Loopback.port).check(health)?.status == 403)
        let result = try JSONSerialization.jsonObject(with: service.respond(to: health).body) as? [String: String]
        let identity = try service.journal.journalID
        precondition(session.check(health) == nil && result == ["app": "wordhoard", "journalId": identity])
        func trusted(_ headers: String, path: String = "/api/entries") throws -> Bool {
            let fields = headers + "\r\nX-Wordhoard-Key: " + key
            let request = try Request(httpHead: Data("GET \(path) HTTP/1.1\r\n\(fields)".utf8))
            return session.check(request) == nil
        }
        let valid = try trusted("Host: \(host)\r\nOrigin: http://\(host)\r\nSec-Fetch-Site: same-origin")
        let shell = try trusted("Host: \(host)\r\nSec-Fetch-Site: cross-site", path: "/?v=1")
        precondition(valid && shell)
        for headers in ["Host: other", "Host: \(host)\r\nHOST: \(host)", "Host: \(host)\r\nOrigin: null",
                        "Host: \(host)\r\nx-wordhoard-key: \(key)", "Host: \(host)\r\nOrigin: http://127.0.0.1:8888",
                        "Host: \(host)\r\nSec-Fetch-Site: same-site", "Host: \(host)\r\nOrigin: https://example.org",
                        "Host: \(host)\r\nOrigin: http://\(host)\r\nOrigin: http://\(host)"] {
            let allowed = try trusted(headers)
            precondition(!allowed)
        }
        let duplicate = try Request(httpHead: Data(("PUT /api/settings HTTP/1.1\r\nHost: \(host)\r\n" +
            "Content-Type: application/json\r\nContent-Length: 2\r\nContent-Length: 2").utf8))
        precondition(service.respond(to: duplicate, body: Data("{}".utf8)).status == 400)

        var put = URLRequest(url: URL(string: "wordhoard://app/api/settings")!)
        put.httpMethod = "PUT"
        put.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        put.httpBodyStream = InputStream(data: Data(#"{"goal":900}"#.utf8))
        let saved = await service.respond(to: put)
        precondition(saved.status == 200)
        let goal = try service.journal.settings()["goal"] as? Int
        precondition(goal == 900)
        put.httpBody = Data(#"{"goal":2.0}"#.utf8)
        let invalid = await service.respond(to: put)
        precondition(invalid.status == 400)
    }
}
