import WebKit

@MainActor
final class SchemeHandler: NSObject, WKURLSchemeHandler {
    static let url = URL(string: "wordhoard://app/")!
    private(set) var service: WebService
    // Tells the store app when the open journal last changed.
    private var saved: ((Int) -> Void)?
    // The store app can open another journal while it runs. A copy has the same
    // ID, so the page's own check doesn't tell the two apart. Refuse everything
    // from the old page until the new one has taken its place.
    private var waitingForPage = false
    private var active: [ObjectIdentifier: any WKURLSchemeTask] = [:]

    init(_ service: WebService) { self.service = service }

    func watch(_ saved: @escaping (Int) -> Void) { self.saved = saved }

    func open(_ service: WebService, _ saved: @escaping (Int) -> Void) {
        self.service = service
        self.saved = saved
        waitingForPage = true
    }

    // WebKit reports a new page before that page can ask for anything.
    func pageLoaded() { waitingForPage = false }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let request = task.request
        guard let url = request.url, url.host == Self.url.host, url.port == nil,
              url.user == nil, url.password == nil else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        let id = ObjectIdentifier(task)
        active[id] = task
        if waitingForPage, url.path.hasPrefix("/api/") { return finish(task, url, .differentJournal) }
        let watched = saved != nil
        Task { [service, saved] in
            let (response, changed) = await Task.detached {
                let response = await service.respond(to: request)
                return (response, watched ? response.changed(by: request) : nil)
            }.value
            if let changed { saved?(changed) }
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

extension Response {
    // When the page or manuscript that this request saved was changed.
    fileprivate func changed(by request: URLRequest) -> Int? {
        guard status == 200, request.httpMethod == "PUT",
              let record = try? JSONSerialization.jsonObject(with: body) as? [String: Any] else { return nil }
        return record["updatedAt"] as? Int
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
    #if STORE
    // It only ever shows its own pages. Without this WebKit tries to fetch
    // Safari's list of dangerous websites.
    configuration.preferences.isFraudulentWebsiteWarningEnabled = false
    #endif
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
