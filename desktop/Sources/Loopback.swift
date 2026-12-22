import Foundation
import Network

typealias SpotifyCallback = @Sendable (Request) async -> Response

@MainActor
protocol SpotifyListener: AnyObject, Sendable {
    func startSpotify(port: UInt16, _ callback: @escaping SpotifyCallback) async throws
    func stop()
}

private enum Endpoint: Sendable {
    case app(WebService, HTTPSession)
    case callback(@MainActor @Sendable (Request, NWConnection) async -> Response)
}

@MainActor
final class Loopback: SpotifyListener {
    nonisolated static let port: UInt16 = 7517
    nonisolated static let url = URL(string: "http://127.0.0.1:\(port)/")!

    private var listener: NWListener?
    private var startup: CheckedContinuation<Void, Error>?
    private var clients: [ObjectIdentifier: NWConnection] = [:]

    func start(_ service: WebService) async throws -> URL {
        let session = HTTPSession(port: Self.port)
        try await bind(.init(rawValue: Self.port)!, .app(service, session))
        return session.launchURL
    }

    // Keep this socket alive to send the result. Only the callback with
    // the current state should stop the listener and its other clients.
    func startSpotify(port: UInt16, _ callback: @escaping SpotifyCallback) async throws {
        let endpoint = Endpoint.callback { [weak self] request, client in
            guard let self, clients.removeValue(forKey: ObjectIdentifier(client)) != nil else { return .forbidden }
            return await callback(request)
        }
        try await bind(.init(rawValue: port)!, endpoint)
    }

    private func bind(_ port: NWEndpoint.Port, _ endpoint: Endpoint) async throws {
        guard listener == nil else { throw NWError.posix(.EADDRINUSE) }
        let parameters = NWParameters.tcp
        parameters.requiredInterfaceType = .loopback
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: port)
        parameters.allowLocalEndpointReuse = false
        let server = try NWListener(using: parameters)
        listener = server

        // Both handlers run on the main queue. Only load the page once our
        // own listener has successfully bound this exact local endpoint.
        return try await withCheckedThrowingContinuation { continuation in
            startup = continuation
            server.stateUpdateHandler = { [weak self, weak server] state in
                MainActor.assumeIsolated {
                    guard let self, let server, self.listener === server else { return }
                    switch state {
                    case .ready:
                        guard server.port == port
                        else { return self.close(NWError.posix(.EADDRNOTAVAIL)) }
                        self.startup?.resume()
                        self.startup = nil
                    case .failed(let error): self.close(error)
                    case .waiting(let error) where self.startup != nil: self.close(error)
                    case .cancelled: self.stop()
                    default: break
                    }
                }
            }
            server.newConnectionHandler = { [weak self, weak server] client in
                MainActor.assumeIsolated {
                    guard let self, let server, self.listener === server, self.clients.count < 16
                    else { return client.cancel() }
                    self.accept(client, endpoint: endpoint)
                }
            }
            server.start(queue: .main)
        }
    }

    private func accept(_ client: NWConnection, endpoint: Endpoint) {
        let id = ObjectIdentifier(client)
        clients[id] = client
        client.start(queue: .global(qos: .userInitiated))
        let timeout = Task {
            try await Task.sleep(for: .seconds(20))
            client.cancel()
        }
        Task {
            await HTTPExchange(connection: client).run(endpoint)
            timeout.cancel()
            client.cancel()
            clients[id] = nil
        }
    }

    func stop() { close(CancellationError()) }

    private func close(_ error: Error) {
        listener?.cancel()
        listener = nil
        startup?.resume(throwing: error)
        startup = nil
        for client in clients.values { client.cancel() }
        clients.removeAll()
    }
}

extension Request {
    fileprivate static let headLimit = 64 * 1024

    // Excludes the terminating CRLF CRLF. Preserve duplicate headers so the
    // trust and length checks see exactly what the peer sent.
    init(httpHead: Data) throws {
        guard httpHead.count <= Self.headLimit, let text = String(data: httpHead, encoding: .ascii)
        else { throw Response.invalid }
        let lines = text.components(separatedBy: "\r\n")
        let parts = lines[0].split(separator: " ", omittingEmptySubsequences: false)
        let token = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "!#$%&'*+-.^_`|~"))
        guard lines.count <= 100, parts.count == 3,
              !parts[0].isEmpty, parts[0].unicodeScalars.allSatisfy(token.contains),
              parts[1].hasPrefix("/"), !parts[1].hasPrefix("//"),
              parts[1].utf8.allSatisfy({ (33...126).contains($0) }),
              parts[2] == "HTTP/1.1" || parts[2] == "HTTP/1.0"
        else { throw Response.invalid }
        var headers: [(String, String)] = []
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":"), colon != line.startIndex,
                  line[..<colon].unicodeScalars.allSatisfy(token.contains),
                  line.utf8.allSatisfy({ $0 == 9 || (32...126).contains($0) })
            else { throw Response.invalid }
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            headers.append((String(line[..<colon]), value))
        }
        self.init(method: String(parts[0]), target: String(parts[1]), headers: headers)
    }
}

// One request per connection. Network I/O, file access and SQLite stay off
// the UI thread, including when the browser holds the database write lock.
private struct HTTPExchange: Sendable {
    let connection: NWConnection

    private func receive(_ limit: Int) async throws -> (Data, Bool) {
        try await withCheckedThrowingContinuation { continuation in
            connection.receive(minimumIncompleteLength: 1, maximumLength: limit) { bytes, _, final, error in
                if let error { continuation.resume(throwing: error) }
                else { continuation.resume(returning: (bytes ?? Data(), final)) }
            }
        }
    }

    func run(_ endpoint: Endpoint) async {
        var headOnly = false
        do {
            var buffer = Data()
            let delimiter = Data("\r\n\r\n".utf8)
            let end: Range<Int>
            var complete = false
            while true {
                let remaining = Request.headLimit + delimiter.count - buffer.count
                guard remaining > 0, !complete else { throw Response.invalid }
                let searchStart = max(0, buffer.count - 3)
                let (chunk, final) = try await receive(remaining)
                complete = final
                buffer.append(chunk)
                if let marker = buffer.range(of: delimiter, in: searchStart..<buffer.count) {
                    end = marker
                    break
                }
            }
            let request = try Request(httpHead: buffer[..<end.lowerBound])
            headOnly = request.method == "HEAD"
            let service: WebService
            switch endpoint {
            case .callback(let handle):
                return await send(await handle(request, connection), headOnly: headOnly)
            case .app(let app, let session):
                if let reply = session.check(request) { return await send(reply, headOnly: headOnly) }
                service = app
            }
            let length = try request.expectedBodySize.get()
            var body = request.write == nil ? Data() : Data(buffer[end.upperBound...])
            guard body.count <= length else { throw Response.invalid }
            if body.count < length, request.values("Expect").first?.lowercased() == "100-continue" {
                connection.send(content: Data("HTTP/1.1 100 Continue\r\n\r\n".utf8), completion: .idempotent)
            }
            while body.count < length {
                guard !complete else { throw Response.invalid }
                let (chunk, final) = try await receive(min(length - body.count, 256 * 1024))
                complete = final
                body.append(chunk)
            }
            let response = await service.webResponse(to: request, body: body)
            await send(response, headOnly: headOnly)
        } catch let response as Response {
            await send(response, headOnly: headOnly)
        } catch {
            // The peer went away or the connection timed out.
        }
    }

    private func send(_ response: Response, headOnly: Bool) async {
        let reason = [
            200: "OK", 206: "Partial Content", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found",
            409: "Conflict", 412: "Precondition Failed", 413: "Content Too Large", 415: "Unsupported Media Type",
            416: "Range Not Satisfiable", 429: "Too Many Requests", 500: "Internal Server Error", 503: "Service Unavailable"
        ][response.status] ?? "Error"
        var header = "HTTP/1.1 \(response.status) \(reason)\r\nConnection: close\r\n"
        for (name, value) in response.headers { header += "\(name): \(value)\r\n" }
        let bytes = Data((header + "\r\n").utf8)
        await withCheckedContinuation { continuation in
            let hasBody = !headOnly && !response.body.isEmpty
            if hasBody { connection.send(content: bytes, completion: .idempotent) }
            connection.send(content: hasBody ? response.body : bytes, contentContext: .finalMessage,
                            completion: .contentProcessed { _ in continuation.resume() })
        }
    }
}
