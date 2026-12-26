import WebKit

@MainActor
final class SchemeHandler: NSObject, WKURLSchemeHandler {
    static let url = URL(string: "wordhoard://app/")!
    private let service: WebService
    private var active: [ObjectIdentifier: any WKURLSchemeTask] = [:]

    init(_ service: WebService) { self.service = service }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let request = task.request
        guard let url = request.url, url.host == Self.url.host, url.port == nil,
              url.user == nil, url.password == nil else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        let id = ObjectIdentifier(task)
        active[id] = task
        Task { [service] in
            let response = await Task.detached { await service.respond(to: request) }.value
            finish(task, url, response)
        }
    }

    private func finish(_ task: any WKURLSchemeTask, _ url: URL, _ reply: Response) {
        // WebKit throws if a stopped task receives any further callbacks.
        let id = ObjectIdentifier(task)
        guard active[id] != nil else { return }
        defer { active[id] = nil }
        guard let response = HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: "HTTP/1.1",
                                             headerFields: reply.headers) else {
            task.didFailWithError(URLError(.badServerResponse))
            return
        }
        task.didReceive(response)
        if !reply.body.isEmpty { active[id]?.didReceive(reply.body) }
        active[id]?.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        active[ObjectIdentifier(task)] = nil
    }
}

extension WebService {
    // Depending on the WebKit version a fetch body can arrive as a stream.
    // Unlike an HTTP peer, WebKit may supply it without a length header.
    func respond(to source: URLRequest) async -> Response {
        guard let url = source.url else { return .invalid }
        var headers = Array(source.allHTTPHeaderFields ?? [:])
        var request = Request(method: source.httpMethod ?? "GET", target: url.path(percentEncoded: true),
                              headers: headers)
        request.syncs = syncs
        guard let write = request.write else { return await webResponse(to: request) }
        var body = source.httpBody ?? Data()
        if body.isEmpty, let stream = source.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var bytes = [UInt8](repeating: 0, count: 65536)
            while true {
                let read = stream.read(&bytes, maxLength: bytes.count)
                if read < 0 { return .invalid }
                if read == 0 { break }
                if body.count + read > write.limit { return .error(413, "Request too large.") }
                body.append(bytes, count: read)
            }
        }
        if request.values("Content-Length").isEmpty {
            headers.append(("Content-Length", String(body.count)))
            request = Request(method: request.method, target: request.target, headers: headers)
        }
        return await webResponse(to: request, body: body)
    }
}

// WKWebView copies its configuration, so the host must call this first.
@MainActor
func configureWebView(_ configuration: WKWebViewConfiguration, service: WebService, url: URL, offscreen: Bool) {
    configuration.websiteDataStore = offscreen ? .nonPersistent() : .default()
    configuration.mediaTypesRequiringUserActionForPlayback = []
    if offscreen { configuration.preferences.inactiveSchedulingPolicy = .none }
    if url == SchemeHandler.url {
        configuration.setURLSchemeHandler(SchemeHandler(service), forURLScheme: "wordhoard")
    } else {
        // The HTTP fallback needs the desktop recovery message too.
        configuration.applicationNameForUserAgent = "Wordhoard"
    }
}

#if os(macOS)
@MainActor
func makeWebView(service: WebService, url: URL, offscreen: Bool) -> WKWebView {
    let configuration = WKWebViewConfiguration()
    configureWebView(configuration, service: service, url: url, offscreen: offscreen)
    return WritingView(frame: NSRect(x: 0, y: 0, width: 1120, height: 800), configuration: configuration)
}
#endif
