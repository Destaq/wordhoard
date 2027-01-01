import Foundation
import os

// Each save must call the watcher as directly as the first did. A closure stored
// bare in a lock gained a wrapper with every read, and days of writing overflowed the stack.
func testWatcher(in folder: URL, root: URL) throws {
    let service = try WebService(home: folder.appending(component: "watched"), publicRoot: root)
    let depths = OSAllocatedUnfairLock(initialState: [Int]())
    service.watch { _ in
        let depth = Thread.callStackReturnAddresses.count
        depths.withLock { $0.append(depth) }
    }
    for revision in 0..<200 {
        let body = try JSONSerialization.data(withJSONObject: ["text": "Line \(revision)", "revision": revision])
        let headers = [("Content-Type", "application/json"), ("Content-Length", String(body.count))]
        let reply = service.respond(to: Request(method: "PUT", target: "/api/entries/2024-02-29", headers: headers), body: body)
        precondition(reply.status == 200, String(decoding: reply.body, as: UTF8.self))
    }
    let seen = depths.withLock { $0 }
    precondition(seen.count == 200 && seen[0] > 0 && seen.allSatisfy { $0 == seen[0] },
                 "\(seen.count) calls, \(seen.first ?? 0) deep at first and \(seen.last ?? 0) at last")
}
