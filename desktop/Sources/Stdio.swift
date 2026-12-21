import Foundation

extension WebService {
    // One request per line, with optional literal body and headers for testing
    // malformed requests. Keep JSON numbers as parsed (re-encoding 1.0 gives 1).
    private func requestLine(_ line: String) -> Response {
        guard let envelope = try? Self.parse(Data(line.utf8)) as? [String: Any],
              let method = envelope["method"] as? String, let path = envelope["path"] as? String
        else { return .invalid }
        let body = envelope["body"] ?? NSNull()
        let bytes: Data
        let raw = envelope["rawBody"] as? String
        if let raw {
            bytes = Data(raw.utf8)
        } else {
            guard let data = try? JSONSerialization.data(withJSONObject: body,
                                                        options: [.fragmentsAllowed, .withoutEscapingSlashes])
            else { return .invalid }
            bytes = data
        }
        var headers = envelope["headers"] as? [String: String] ?? [:]
        if !headers.keys.contains(where: { $0.lowercased() == "content-type" }) {
            headers["Content-Type"] = "application/json"
        }
        if !headers.keys.contains(where: { $0.lowercased() == "content-length" }) {
            headers["Content-Length"] = String(bytes.count)
        }
        let request = Request(method: method, target: path, headers: Array(headers))
        return respond(to: request, body: bytes, decoded: raw == nil ? body : nil)
    }

    func serveStdio() throws {
        while let line = readLine() {
            try autoreleasepool {
                let reply = requestLine(line)
                var output = Data("{\"status\":\(reply.status),\"body\":".utf8)
                if reply.headers["Content-Type"]?.hasPrefix("application/json") == true, !reply.body.isEmpty {
                    output.append(reply.body)
                } else {
                    output.append(contentsOf: "null".utf8)
                }
                output.append(contentsOf: "}\n".utf8)
                try FileHandle.standardOutput.write(contentsOf: output)
            }
        }
    }
}
