import Foundation

// A whole app without its window, for tests/days.test.ts:
//   tests --serve-app <journal> --clock <file> --fake-cloud <folder> --device <name> [--mac <number>] [--patience <seconds>]
// The page talks to it as it does to the real one: requests to the store, and
// messages that go through the same parser to the same runner. Here the page is
// another program, one JSON object per line:
//   in   {id, http: {method, path, body}} · {id, message: {action: "sync", …}} · {id, app: "opened" | "returned" | "left" | …} · {ask, answer}
//   out  {id, reply} · {event: {kind: "sync", …}} · {ask}
@MainActor
final class AppDevice {
    private let service: WebService, clock: Clock, cloud: FakeCloud
    private var runner: SyncRunner!
    private var asked = [Int: CheckedContinuation<String?, Never>](), asks = 0

    init(_ args: [String]) throws {
        umask(0o077)
        func option(_ name: String) -> String? { args.firstIndex(of: name).map { args[$0 + 1] } }
        let home = URL(filePath: args[2]), clock = SyncDevice.clock(URL(filePath: option("--clock")!)), number = option("--mac") ?? "mac"
        self.clock = clock
        service = try WebService(home: home, publicRoot: home.deletingLastPathComponent().appending(component: "public"), syncs: true, clock: clock)
        let cloud = FakeCloud(folder: URL(filePath: option("--fake-cloud")!), device: option("--device")!)
        self.cloud = cloud
        // The Mac's own way to a name, for a computer the test makes up.
        runner = SyncRunner(service, page: .init(merge: { [weak self] in await self?.askPage() }, send: { Self.write(["event": $0]) }),
                            clock: clock, writer: { try $0.syncWriter(MacKeys(journal: $0, mac: { number })) }) { cloud }
        // A slow device: the page's answer comes after the app stopped waiting for it.
        if let seconds = option("--patience").flatMap(Double.init) { runner.patience = (seconds, seconds) }
    }

    nonisolated private static let output = NSLock()
    nonisolated private static func write(_ data: Data) { output.withLock { try! FileHandle.standardOutput.write(contentsOf: data) } }
    nonisolated private static func write(_ value: [String: Any]) {
        write(try! JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed, .withoutEscapingSlashes]) + Data("\n".utf8))
    }

    private func askPage() async -> String? {
        asks += 1
        let number = asks
        Self.write(["ask": number])
        return await withCheckedContinuation { asked[number] = $0 }
    }

    func serve() async {
        let (lines, input) = AsyncStream.makeStream(of: String.self)
        Thread.detachNewThread {
            while let line = readLine() { input.yield(line) }
            exit(EXIT_SUCCESS)
        }
        // The page's requests, in the order they came. They wait for no pass.
        let service = service, requests = DispatchQueue(label: "requests")
        for await line in lines {
            let message = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] ?? [:]
            if let ask = message["ask"] as? Int {
                asked.removeValue(forKey: ask)?.resume(returning: message["answer"] as? String)
                continue
            }
            let id = message["id"] as? Int ?? 0
            if message["http"] != nil {
                requests.async {
                    let parsed = (try! JSONSerialization.jsonObject(with: Data(line.utf8))) as! [String: Any]
                    let request = try! JSONSerialization.data(withJSONObject: parsed["http"]!, options: [.withoutEscapingSlashes])
                    Self.write(Data("{\"id\":\(id),\"reply\":".utf8) + service.replyLine(to: String(decoding: request, as: UTF8.self)).dropLast() + Data("}\n".utf8))
                }
            } else if let body = message["message"] {
                guard case .sync(let action, let choice)? = NativeRequest(body) else { Self.write(["id": id, "refused": true]); continue }
                Task { Self.write(["id": id, "reply": await runner.perform(action, choice)]) }
            } else {
                let what = message["app"] as? String ?? "", file = message["file"] as? String ?? ""
                Task { Self.write(["id": id, "reply": await app(what, file)]) }
            }
        }
    }

    /// What the system tells the app. The test's clock doesn't move by itself,
    /// so it says when a planned pass is due.
    private func app(_ what: String, _ file: String) async -> Any {
        switch what {
        case "opened": runner.pageOpened()
        case "returned": runner.returned()
        case "left": await runner.left()
        case "quit": await runner.finish()
        case "offline": runner.reach(false)
        case "online": runner.reach(true)
        case "account": await runner.accountChanged()
        case "quiet": return runner.isQuiet
        case "due":
            guard let next = runner.schedule.next, next.at <= clock.now() else { return false }
            return await runner.pass(next.why) != nil
        case "next": return runner.schedule.next.map { $0.at.timeIntervalSince1970 * 1000 } ?? NSNull()
        case "late": try! FakeCloud.deliverLate(cloud.folder)
        default: preconditionFailure(what)
        }
        return true
    }
}
