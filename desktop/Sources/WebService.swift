import Foundation
import os

struct Request: Sendable {
    let method: String
    let target: String
    let headers: [(String, String)]
    // Set by the service. Without sync, its addresses don't exist.
    var syncs = false

    var path: String { String(target.prefix { $0 != "?" && $0 != "#" }) }

    func values(_ name: String) -> [String] {
        headers.compactMap { key, value in key.caseInsensitiveCompare(name) == .orderedSame ? value : nil }
    }

    fileprivate func trusted(port: UInt16) -> Bool {
        let hosts = values("Host")
        guard hosts == ["127.0.0.1:\(port)"] || hosts == ["localhost:\(port)"] else { return false }
        if method == "GET" && (path == "/" || path == "/index.html") { return true }
        let origins = values("Origin")
        guard origins.isEmpty || origins == ["http://" + hosts[0]] else { return false }
        let site = values("Sec-Fetch-Site").first ?? "none"
        return site == "same-origin" || site == "none"
    }

    enum Write: Sendable {
        case settings, badges, entry(String), close(String), project(String), batch, merge, note(String)
        var limit: Int {
            switch self {
            case .settings, .close, .note: 4096
            case .badges: 32 * 1024
            case .entry: 6 * Journal.textLimit + 256 * 1024
            case .project, .batch, .merge: Journal.importLimit
            }
        }
    }

    var write: Write? {
        if method == "POST" && path == "/api/import" { return .batch }
        guard method == "PUT" else { return nil }
        if path == "/api/settings" { return .settings }
        if path == "/api/badges" { return .badges }
        if let day = key(in: "entries", matching: Journal.dayPattern) { return .entry(day) }
        if let day = key(in: "entries", matching: Journal.dayPattern, suffix: "/close") { return .close(day) }
        if let id = key(in: "projects", matching: Journal.idPattern) { return .project(id) }
        if syncs, path == "/api/sync/apply" { return .merge }
        if syncs, let id = key(in: "sync/notes", matching: Journal.idPattern) { return .note(id) }
        return nil
    }

    func key(in collection: String, matching pattern: String, suffix: String = "") -> String? {
        let prefix = "/api/\(collection)/"
        guard path.hasPrefix(prefix), path.hasSuffix(suffix) else { return nil }
        let key = String(path.dropFirst(prefix.count).dropLast(suffix.count))
        return Journal.matches(key, pattern) ? key : nil
    }

    // The listener checks this before buffering a body. All transports enforce
    // the same limits and return the same errors in the same order.
    var expectedBodySize: Result<Int, Response> {
        guard let write else { return .success(0) }
        let type = values("Content-Type").first?.prefix { $0 != ";" }.trimmingCharacters(in: .whitespaces)
        guard type?.lowercased() == "application/json" else {
            return .failure(.error(415, "Send application/json."))
        }
        let lengths = values("Content-Length")
        guard lengths.count == 1, values("Transfer-Encoding").isEmpty else {
            return .failure(.error(400, "Expected one Content-Length."))
        }
        let raw = lengths[0].trimmingCharacters(in: .whitespaces)
        guard Journal.matches(raw, #"[0-9]+"#) else { return .failure(.invalid) }
        guard let size = Int(raw), (0...write.limit).contains(size) else {
            return .failure(.error(413, "Request too large."))
        }
        return .success(size)
    }
}

// Only a loopback listener has a session. The private scheme and stdio
// transports dispatch directly to WebService, without opening a port.
struct HTTPSession: Sendable {
    let port: UInt16
    private let key = (0..<32).map { _ in String(format: "%02x", UInt8.random(in: .min ... .max)) }.joined()
    var launchURL: URL { URL(string: "http://127.0.0.1:\(port)/#key=\(key)")! }

    // Check access before the listener reads a body. A nil reply lets the
    // request proceed to the regular API or asset handler.
    func check(_ request: Request) -> Response? {
        guard request.trusted(port: port) else { return .forbidden }
        guard request.path.hasPrefix("/api/") else { return nil }
        return request.values("X-Wordhoard-Key") == [key] ? nil :
            .error(403, "Reopen Wordhoard using the current launch link.")
    }
}

struct Response: Error, Sendable {
    let status: Int
    let headers: [String: String]
    var body: Data

    private static let httpDate: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
        return formatter
    }()

    init(_ status: Int, _ body: Data, _ mime: String, headers: [String: String] = [:]) {
        self.status = status
        self.body = body
        self.headers = headers.merging([
            "Server": "Wordhoard",
            "Date": Self.httpDate.string(from: .now),
            "Content-Type": mime,
            "Content-Length": String(body.count),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Cross-Origin-Resource-Policy": "same-origin",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'self'; connect-src 'self'; base-uri 'none'; " +
                "frame-ancestors 'none'; form-action 'none'; object-src 'none'; " +
                "style-src 'self' 'unsafe-inline'; font-src 'self' data:; " +
                "img-src 'self' data: blob:; media-src 'self' blob: data:; worker-src 'self' blob:"
        ]) { given, _ in given }
    }

    static func json(_ status: Int, _ value: [String: Any]) throws -> Response {
        let bytes = try JSONSerialization.data(withJSONObject: value, options: .withoutEscapingSlashes)
        return Response(status, bytes, "application/json; charset=utf-8")
    }

    static func error(_ status: Int, _ message: String) -> Response {
        // A dictionary containing a single string is always representable.
        try! json(status, ["error": message])
    }

    static var invalid: Response { error(400, "Invalid JSON, date or field values.") }
    static var forbidden: Response { error(403, "Only same-origin local access is allowed.") }
    static var differentJournal: Response {
        try! .json(403, ["error": JournalError.differentJournal.localizedDescription, "differentJournal": true])
    }
    static var missing: Response { error(404, "Not found.") }
    static var fileError: Response { error(500, "Wordhoard couldn’t read or write the local files.") }
}

struct WebService: Sendable {
    private let opened = OSAllocatedUnfairLock<Journal?>(initialState: nil)
    private let home: URL?
    private let keepsOriginals: Bool
    private let clock: Clock
    private let mustExist: Bool
    let publicRoot: URL
    let syncs: Bool
    // A bare closure in the lock gets one more wrapper each time it's read. After
    // some 7,000 saves, calling it ran out of stack and ended the app.
    private struct Watcher: Sendable { let call: @Sendable (Request.Write) -> Void }
    private let watcher = OSAllocatedUnfairLock<Watcher?>(initialState: nil)
    /// Hears of everything the page has stored.
    func watch(_ action: @escaping @Sendable (Request.Write) -> Void) { watcher.withLock { $0 = Watcher(call: action) } }

    init(home: URL? = nil, publicRoot: URL, openImmediately: Bool = true, keepsOriginals: Bool = Journal.keepsOriginalsHere,
         syncs: Bool = false, clock: Clock = .system, mustExist: Bool = false) throws {
        self.home = home
        self.clock = clock
        self.syncs = syncs
        self.mustExist = mustExist
        self.keepsOriginals = keepsOriginals
        self.publicRoot = publicRoot.resolvingSymlinksInPath()
        if openImmediately { _ = try journal }
    }

    // Serve the recovery page even when the journal directory is unavailable.
    // Startup reads may arrive together. Share one successful open, retry failures.
    var journal: Journal {
        get throws {
            try opened.withLock { current in
                if let current { return current }
                let result: Journal
                do {
                    if let home {
                        result = try Journal(home: home, publicRoot: publicRoot, clock: clock, keepsOriginals: keepsOriginals, mustExist: mustExist)
                    }
                    else { result = try DataFolder.open(publicRoot: publicRoot) }
                } catch let error as DataFolder.Failure {
                    // Keep recovery advice (such as the newest backup) on the
                    // recovery page without forwarding system errors.
                    throw Response.error(500, error.localizedDescription)
                }
                current = result
                return result
            }
        }
    }

    static func assets(in bundle: Bundle = .main) throws -> URL {
        if let path = bundle.object(forInfoDictionaryKey: "WordhoardSource") as? String {
            let folder = URL(filePath: path).appending(component: "public")
            var directory: ObjCBool = false
            if FileManager.default.fileExists(atPath: folder.path, isDirectory: &directory),
               directory.boolValue { return folder }
        }
        guard let folder = bundle.url(forResource: "public", withExtension: nil)
        else { throw CocoaError(.fileNoSuchFile) }
        return folder
    }

    private func checkJournal(_ request: Request) -> Response? {
        guard request.path.hasPrefix("/api/"), request.path != "/api/health" else { return nil }
        let expected = request.values("X-Wordhoard-Journal")
        guard !expected.isEmpty else { return nil }
        do {
            let journal = try self.journal
            guard expected == [journal.journalID] else { return .differentJournal }
            return nil
        } catch JournalError.differentJournal {
            return .differentJournal
        } catch let error as JournalError where error == .readOnly || error == .newer {
            return .error(500, error.localizedDescription)
        } catch let error as Response {
            return error
        } catch {
            return .fileError
        }
    }

    func webResponse(to request: Request, body: Data = Data()) async -> Response {
        return await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(returning: respond(to: request, body: body))
            }
        }
    }

    func respond(to incoming: Request, body: Data = Data(), decoded: Any? = nil) -> Response {
        var request = incoming, response: Response
        request.syncs = syncs
        do {
            if let error = checkJournal(request) { throw error }
            if request.method == "GET" || request.method == "HEAD" {
                response = try read(request)
            } else if let write = request.write {
                let size = try request.expectedBodySize.get()
                guard body.count == size else { return .invalid }
                let raw = try decoded ?? Self.parse(body)
                let result: (Int, [String: Any])
                switch write {
                case .settings: result = try journal.setGoal(raw)
                case .badges: result = (200, try journal.saveBadges(raw))
                case .entry(let day): result = try journal.save(day, raw)
                case .close(let day): result = (200, try journal.closeDay(day, raw))
                case .project(let id): result = try journal.saveProject(id, raw)
                case .batch: result = (200, try journal.importEntries(raw))
                case .merge:
                    let reply = try journal.mergeResponse(body.isEmpty ? JSONSerialization.data(withJSONObject: raw) : body)
                    if reply.status == 200 { watcher.withLock { $0 }?.call(write) }
                    throw reply
                case .note(let id): result = (200, try journal.closeNote(id, raw))
                }
                response = try .json(result.0, result.1)
                if result.0 == 200 { watcher.withLock { $0 }?.call(write) }
            } else {
                response = .missing
            }
        } catch let error as Response {
            response = error
        } catch JournalError.differentJournal {
            response = .differentJournal
        } catch let error as JournalError where error == .readOnly || error == .newer {
            response = .error(500, error.localizedDescription)
        } catch let error as JournalError where error == .invalid || error == .goalChanged {
            response = .error(400, error.localizedDescription)
        } catch let error as Backups.Damage {
            let message = request.path == "/api/backup" ? error.message : error.warning
            response = try! .json(500, ["error": message, "backupWarning": error.warning])
        } catch {
            response = .fileError
        }
        if request.method == "HEAD" { response.body = Data() }
        return response
    }

    static func parse(_ bytes: Data) throws -> Any {
        // Foundation accepts UTF-16/32, BOMs and trailing commas. The API is
        // strict UTF-8 JSON. Ignore punctuation inside quoted manuscript text.
        guard !bytes.starts(with: [0xef, 0xbb, 0xbf]) else { throw JournalError.invalid }
        try bytes.withUnsafeBytes { (buffer: UnsafeRawBufferPointer) in
            var quoted = false, escaped = false, comma = false
            for byte in buffer {
                if byte == 0 { throw JournalError.invalid }
                if quoted {
                    if escaped { escaped = false }
                    else if byte == UInt8(ascii: "\\") { escaped = true }
                    else if byte == UInt8(ascii: "\"") { quoted = false }
                } else if byte > UInt8(ascii: " ") {
                    if comma && (byte == UInt8(ascii: "]") || byte == UInt8(ascii: "}")) {
                        throw JournalError.invalid
                    }
                    comma = byte == UInt8(ascii: ",")
                    quoted = byte == UInt8(ascii: "\"")
                }
            }
        }
        // Mutable dictionaries keep the last duplicate key, like json.loads.
        let options: JSONSerialization.ReadingOptions = [.fragmentsAllowed, .mutableContainers]
        guard let object = try? JSONSerialization.jsonObject(with: bytes, options: options)
        else { throw JournalError.invalid }
        return object
    }

    private func read(_ request: Request) throws -> Response {
        switch request.path {
        case "/api/health": return try .json(200, journal.health())
        case "/api/settings": return try .json(200, journal.settings())
        case "/api/backup": return try .json(200, journal.backup())
        case "/api/entries": return try .json(200, journal.read())
        case "/api/projects": return try .json(200, journal.projects())
        case "/api/day-drafts": return try .json(200, journal.dayDrafts())
        default: break
        }
        if !request.path.hasPrefix("/api/") {
            return try asset(request.path, range: request.values("Range").first)
        }
        if request.syncs, request.path.hasPrefix("/api/sync/") { return try journal.syncResponse(request) }
        if let day = request.key(in: "entries", matching: Journal.dayPattern, suffix: "/chapters") {
            return try .json(200, journal.dayDrafts(day))
        }
        let last = String(request.path.split(separator: "/").last ?? "")
        let selection = last == "list" || Journal.matches(last, #"[0-9]{1,16}"#) ? last : nil
        let suffix = "/revisions" + (selection.map { "/" + $0 } ?? "")
        if let day = request.key(in: "entries", matching: Journal.dayPattern, suffix: suffix) {
            return try .json(200, journal.read(day, selection: selection))
        }
        if let id = request.key(in: "projects", matching: Journal.idPattern, suffix: suffix) {
            return try .json(200, journal.projects(id, selection: selection))
        }
        return .missing
    }
}
