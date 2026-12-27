import Foundation
import os

// A device for the tests that need the page's own merging:
//   tests --serve-stdio <journal> --clock <file> [--fake-cloud <folder>] [--device <name>]
// One JSON request per line, as in --serve-stdio of the app. {"sync": …} drives
// the loop. While a pass waits for the page, the device prints {"ask":"merge"},
// answers ordinary requests, and goes on after {"answer":"applied"}.
struct SyncDevice: Sendable {
    let service: WebService, cloud: FakeCloud?, loop: SyncLoop?
    /// What desktop/Trial adds for Apple's iCloud. nil: not one of its own.
    var more: (@Sendable (String, [String: Any]) async throws -> Any?)?

    // {"now": milliseconds, "zone": "Europe/Prague"}, read at every look at the clock.
    static func clock(_ file: URL) -> Clock {
        @Sendable func read() -> [String: Any] {
            (try? JSONSerialization.jsonObject(with: Data(contentsOf: file))) as? [String: Any] ?? [:]
        }
        return Clock(now: { Date(timeIntervalSince1970: (read()["now"] as? NSNumber)!.doubleValue / 1000) },
                     zone: { TimeZone(identifier: read()["zone"] as? String ?? "UTC")! })
    }

    /// `real` is iCloud itself, in desktop/Trial. The tests never have one.
    init(_ args: [String], real: (any Cloud)? = nil) throws {
        umask(0o077)
        func option(_ name: String) -> String? { args.firstIndex(of: name).map { args[$0 + 1] } }
        let home = URL(filePath: args[2]), clock = option("--clock").map { Self.clock(URL(filePath: $0)) } ?? .system
        let service = try WebService(home: home, publicRoot: home.deletingLastPathComponent().appending(component: "public"), syncs: true, clock: clock)
        let cloud = option("--fake-cloud").map { FakeCloud(folder: URL(filePath: $0), device: option("--device") ?? "") }
        (self.service, self.cloud) = (service, cloud)
        let journal = try service.journal
        // The tests make every failure themselves, and count each try.
        let used: (any Cloud)? = real ?? cloud
        loop = used.map { SyncLoop(store: journal, cloud: $0, clock: clock, secondTry: real == nil ? nil : .seconds(2)) { Self.askPage(service) } }
    }

    private static func write(_ data: Data) { try! FileHandle.standardOutput.write(contentsOf: data) }
    private static func write(_ status: Int, _ body: Any) {
        write(try! JSONSerialization.data(withJSONObject: ["status": status, "body": body], options: [.fragmentsAllowed, .withoutEscapingSlashes]) + Data("\n".utf8))
    }
    private static func parse(_ line: String) -> [String: Any] {
        (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] ?? [:]
    }

    // Saves and loads go on while the loop waits for iCloud or for the page. Each
    // reply has its own pool: with a long journal the program would grow to gigabytes.
    @Sendable static func ask(_ what: String, _ service: WebService) -> String {
        write(Data("{\"ask\":\"\(what)\"}\n".utf8))
        while let line = readLine() {
            if let answer = parse(line)["answer"] as? String { return answer }
            autoreleasepool { write(service.replyLine(to: line)) }
        }
        exit(EXIT_SUCCESS)
    }

    @Sendable private static func askPage(_ service: WebService) -> MergeAnswer {
        switch ask("merge", service) {
        case "applied": .applied
        case "busy": .busy
        case "noPage": .noPage
        case let reason: .refused(reason)
        }
    }

    func serve() async throws {
        while let line = readLine() {
            let request = Self.parse(line)
            guard let action = request["sync"] as? String else { autoreleasepool { Self.write(service.replyLine(to: line)) }; continue }
            do { Self.write(200, try await sync(action, request)) } catch { Self.write(500, "\(error)") }
        }
    }

    private func sync(_ action: String, _ request: [String: Any]) async throws -> Any {
        if let answer = try await more?(action, request) { return answer }
        let store = try service.journal
        switch action {
        case "run":
            guard let loop else { return NSNull() }
            let status = await loop.run(Trigger(rawValue: request["reason"] as? String ?? "manual")!)
            return ["state": status.state.rawValue, "retry": status.retry ?? NSNull()] as [String: Any]
        case "turnOn": try await loop!.turnOn(writer: request["writer"] as? String ?? UUID().uuidString.lowercased())
        case "enable": try store.enable(library: request["library"] as! String, account: request["account"] as! String, writer: request["writer"] as! String)
        case "restart": try store.restart(library: request["library"] as! String, account: request["account"] as! String)
        // "Upload it again", "Combine again" and so on.
        case "again": try await loop!.startAgain(SyncChoice(rawValue: request["choice"] as! String)!)
        case "disable": try store.disable()
        case "answer": return try syncAnswer(request)
        case "resume": try store.pause(nil)
        case "pause": try store.pause(PauseReason(rawValue: request["reason"] as! String))
        case "place": try store.setPlace(request["place"] as! String)
        case "receive":
            // Straight into the inbox, for tests without a cloud.
            let items = (request["items"] as! [[String: Any]]).map { row in
                CloudItem(name: row["name"] as! String, kind: SyncRecords.kind(row["name"] as! String), format: 1,
                          envelope: Data((row["envelope"] as! String).utf8), tag: Data((row["tag"] as! String).utf8))
            }
            let page = CloudPage(items: items, token: Data((request["token"] as! String).utf8), more: request["more"] as? Bool ?? false)
            try store.receive(page, after: store.state().token)
            _ = try store.sortInbox()
        case "sort": _ = try store.sortInbox()
        case "count": try store.countWaiting()
        // A file for another device, and one from it.
        case "handoff":
            let (data, left) = try store.writeHandoff(writer: request["writer"] as! String)
            try data.write(to: URL(filePath: request["file"] as! String))
            return left
        case "take":
            let service = service
            _ = try store.takeHandoff(Data(contentsOf: URL(filePath: request["file"] as! String)), writer: request["writer"] as! String)
            return try await store.combineHandoff { Self.askPage(service) }
        case "late": try FakeCloud.deliverLate(cloud!.folder)
        // Ends the program at the nth time it passes this point, and prints
        // {"ask": point} at those in "stops". Only the loop's own can stop.
        case "kill":
            let point = request["at"] as? String, left = OSAllocatedUnfairLock(initialState: request["n"] as? Int ?? 1)
            let stops = Set(request["stops"] as? [String] ?? []), service = service
            Checkpoint.reached = { name in
                if name == point, left.withLock({ $0 -= 1; return $0 == 0 }) { _exit(9) }
                if stops.contains(name) { _ = Self.ask(name, service) }
            }
        default: throw JournalError.invalid
        }
        return NSNull()
    }
}
