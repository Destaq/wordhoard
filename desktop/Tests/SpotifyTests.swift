import CryptoKit
import Foundation
import Network
import os

private final class TestKeychain: SpotifyStorage {
    private let item = OSAllocatedUnfairLock<SpotifyCredential?>(initialState: nil)
    func load() -> SpotifyCredential? { item.withLock { $0 } }
    func save(_ credential: SpotifyCredential?, checking previous: SpotifyCredential?) throws {
        try item.withLock {
            if let previous, $0 != previous { throw SpotifyAccounts.reconnect }
            $0 = credential
        }
    }
}

// Sandbox builds can't bind sockets. Drive the same callback with parsed
// HTTP request heads and keep a copy to simulate concurrent or late replies.
@MainActor
private final class TestListener: SpotifyListener {
    var receive: SpotifyCallback?
    var url: URL?
    var bindError: NWError?

    func startSpotify(port: UInt16, _ callback: @escaping SpotifyCallback) async throws {
        precondition(port == 43821)
        if let bindError { throw bindError }
        receive = callback
    }
    func stop() { receive = nil }
}

private actor TestAccounts {
    private var requests = [URLRequest]()
    private var status = 200
    func reply(_ status: Int) { self.status = status }
    func captured() -> [URLRequest] { requests }

    func send(_ request: URLRequest) throws -> (Data, URLResponse) {
        precondition(request.httpMethod == "POST" && request.url?.absoluteString == "https://accounts.spotify.com/api/token")
        precondition(request.value(forHTTPHeaderField: "Content-Type") == "application/x-www-form-urlencoded")
        requests.append(request)
        if status == 0 { throw URLError(.notConnectedToInternet) }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil,
                                       headerFields: ["Retry-After": "60"])!
        let data = [
            #"{"access_token":"first","refresh_token":"private+refresh","expires_in":3600}"#,
            #"{"access_token":"second","refresh_token":"rotated","expires_in":3600}"#,
            #"{"access_token":"third","expires_in":3600}"#
        ]
        return (Data(data[min(requests.count, 3) - 1].utf8), response)
    }
}

extension DesktopTests {
    @MainActor
    static func testSpotify(in folder: URL) async throws {
        let home = folder.deletingLastPathComponent().appending(component: "spotify-data")
        let keychain = TestKeychain()
        let listener = TestListener()
        let accounts = TestAccounts()
        func service(_ timeout: Duration = .seconds(300), using mock: TestAccounts? = nil,
                     beforeReply: @escaping @MainActor @Sendable () async throws -> Void = {}) throws -> WebService {
            let endpoint = SpotifyAccounts { request in
                let closed = await listener.receive == nil
                precondition(closed, "Close the listener before exchanging the code")
                let response = try await (mock ?? accounts).send(request)
                try await beforeReply()
                return response
            }
            let spotify = Spotify(publicRoot: folder, storage: keychain, accounts: endpoint,
                                  listener: { listener }, open: { listener.url = $0; return true }, timeout: timeout)
            return try WebService(home: home, publicRoot: folder, spotify: spotify)
        }
        let web = try service()
        let journalID = try web.journal.journalID
        let client = String(repeating: "a1", count: 16)
        let body = #"{"clientId":"\#(client)"}"#
        let connect = "/api/spotify/connect"
        let http = HTTPSession(port: Loopback.port)
        let unauthenticated = Request(method: "POST", target: connect, headers: [("Host", "127.0.0.1:\(Loopback.port)")])
        precondition(http.check(unauthenticated)?.status == 403)
        let csp = Response.invalid.headers["Content-Security-Policy"] ?? ""
        precondition(csp.contains("connect-src 'self' https://accounts.spotify.com https://api.spotify.com;"))
        precondition(csp.contains("img-src 'self' data: blob: https://i.scdn.co;"))

        @discardableResult
        func call(_ endpoint: String, _ payload: String = "{}", status: Int = 200,
                  on service: WebService? = nil, journal: String? = nil) async throws -> [String: Any] {
            var request = URLRequest(url: URL(string: "wordhoard://app/api/spotify/" + endpoint)!)
            request.setValue(journal ?? journalID, forHTTPHeaderField: "X-Wordhoard-Journal")
            if endpoint != "status" {
                request.httpMethod = "POST"
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = Data(payload.utf8)
            }
            let result = await (service ?? web).respond(to: request)
            precondition(result.status == status, "\(endpoint) expected \(status), got \(result.status)")
            let text = String(decoding: result.body, as: UTF8.self)
            precondition(!text.contains("private+refresh") && !text.contains("rotated"))
            return try WebService.parse(result.body) as! [String: Any]
        }

        func params(_ query: String) -> [String: String] {
            var url = URLComponents()
            url.percentEncodedQuery = query
            return Dictionary(uniqueKeysWithValues: url.queryItems!.map { ($0.name, $0.value!) })
        }
        func begin(_ service: WebService? = nil) async throws -> [String: String] {
            let result = try await call("connect", body, on: service)
            precondition(result["pending"] as? Bool == true && listener.receive != nil)
            let url = listener.url!
            precondition(url.scheme == "https" && url.host == "accounts.spotify.com" && url.path == "/authorize")
            return params(url.query!)
        }
        func request(_ target: String, method: String = "GET", host: String = "127.0.0.1:43821") throws -> Request {
            try Request(httpHead: Data("\(method) \(target) HTTP/1.1\r\nHost: \(host)".utf8))
        }
        let path = "/spotify/callback"
        let otherJournal = UUID().uuidString.lowercased()
        for endpoint in ["status", "connect", "token", "disconnect"] {
            let denied = try await call(endpoint, body, status: 403, journal: otherJournal)
            precondition(denied["differentJournal"] as? Bool == true)
        }
        try await call("connect", #"{"clientId":"not valid"}"#, status: 400)
        try await call("token", status: 401)
        let disconnected = try await call("status")
        precondition(disconnected["connected"] as? Bool == false && listener.receive == nil)
        listener.bindError = .posix(.EADDRINUSE)
        let occupied = try await call("connect", body, status: 503)
        precondition(occupied["error"] as? String == "Port 43821 is in use. Close the other app and try again.")
        let afterFailure = try await call("status")
        precondition(afterFailure["pending"] as? Bool == false && listener.receive == nil && listener.url == nil)
        listener.bindError = .posix(.EPERM)
        let restricted = try await call("connect", body, status: 503)
        precondition(restricted["error"] as? String == "Couldn’t open Spotify sign-in. Try again.")
        listener.bindError = nil
        // A matching state is single-use even when consent was denied or the code is invalid.
        for suffix in ["&code=auth&code=more", "&error=access_denied", "&code=", ""] {
            let attempt = try await begin()
            let receive = listener.receive!
            let result = await receive(try request(path + "?state=" + attempt["state"]! + suffix))
            precondition(result.status == 400 && listener.receive == nil)
            precondition(String(decoding: result.body, as: UTF8.self).contains("class=\"recovery\""))
            let failed = try await call("status")
            precondition(failed["error"] as? String == "Spotify didn’t connect. Try again.")
            let replay = await receive(try request(path + "?code=auth&state=" + attempt["state"]!))
            precondition(replay.status == 400)
        }
        let expired = try service(.milliseconds(100))
        let late = try await begin(expired)
        let receiveLate = listener.receive!
        for _ in 0..<100 where listener.receive != nil { try await Task.sleep(for: .milliseconds(10)) }
        precondition(listener.receive == nil)
        let lateResult = await receiveLate(try request(path + "?code=auth&state=" + late["state"]!))
        precondition(lateResult.status == 400)
        let timedOut = try await call("status", on: expired)
        precondition(timedOut["error"] as? String == "Spotify sign-in expired. Try again.")

        // Both the previous listener and the current listener can receive the previous tab's callback.
        let first = try await begin()
        let state = first["state"]!
        let oldCallback = try request(path + "?code=auth%2Bcode&state=" + state)
        let stale = listener.receive!
        let auth = try await begin()
        let receive = listener.receive!
        let outdated = await stale(oldCallback)
        let current = "?state=" + auth["state"]!
        for forbidden in [
            try request("/other" + current + "&code=auth"),
            try request(path + "/" + current + "&code=auth"),
            try request(path + current + "&code=auth", method: "POST"),
            try request(path + current + "&code=auth", method: "HEAD"),
            try request(path + current + "&code=auth", host: "example.org")
        ] {
            let result = await receive(forbidden)
            precondition(result.status == 403 && listener.receive != nil)
        }
        for invalid in [
            oldCallback, try request(path + "?state=wrong&code=auth"), try request(path + "?code=auth"),
            try request(path + current + "&state=" + auth["state"]! + "&code=auth"),
            try request(path + current + "&code=%ff"), try request(path + current + "&code=%GG"),
            try request(path + current + "&code=auth#fragment"),
            try request(path + current + "&code=auth" + String(repeating: "&x=1", count: 15))
        ] {
            let result = await receive(invalid)
            precondition(result.status == 400 && listener.receive != nil, "Unrelated request ended the current sign-in")
            let waiting = try await call("status")
            precondition(waiting["pending"] as? Bool == true && waiting["error"] == nil)
        }
        let requests = await accounts.captured()
        precondition(outdated.status == 400 && requests.isEmpty && keychain.load() == nil)
        precondition(auth["state"] != state && auth["response_type"] == "code" && auth["client_id"] == client)
        precondition(auth["redirect_uri"] == "http://127.0.0.1:43821/spotify/callback")
        precondition(auth["code_challenge_method"] == "S256" && auth["code_verifier"] == nil)
        precondition(auth["scope"] == "user-read-playback-state user-modify-playback-state " +
                     "user-read-currently-playing playlist-read-private playlist-read-collaborative")
        let success = try request(path + "?code=auth%2Bcode&state=" + auth["state"]!)
        let page = await receive(success)
        let replay = await receive(success)
        precondition(page.status == 200 && replay.status == 400 && listener.receive == nil)
        precondition(keychain.load()?.refreshToken == "private+refresh")
        let exchange = await accounts.captured()
        precondition(exchange.count == 1)
        let form = params(String(decoding: exchange[0].httpBody!, as: UTF8.self))
        precondition(form["code"] == "auth+code" && form["grant_type"] == "authorization_code")
        precondition(form["redirect_uri"] == auth["redirect_uri"] && form["client_id"] == client && form["client_secret"] == nil)
        let verifier = form["code_verifier"]!
        let digest = Data(SHA256.hash(data: Data(verifier.utf8))).base64EncodedString()
        let challenge = digest.replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        precondition((43...128).contains(verifier.count) && auth["code_challenge"] == challenge)
        let connected = try await call("status")
        precondition(connected["connected"] as? Bool == true && connected["clientId"] as? String == client)
        let initial = try await call("token")
        precondition(initial["accessToken"] as? String == "first")
        let second = try await call("token")
        precondition(second["accessToken"] as? String == "second" && keychain.load()?.refreshToken == "rotated")
        let third = try await call("token")
        precondition(third["accessToken"] as? String == "third" && keychain.load()?.refreshToken == "rotated")
        let tokens = await accounts.captured()
        precondition(tokens.count == 3)
        let refresh = params(String(decoding: tokens[1].httpBody!, as: UTF8.self))
        precondition(refresh["grant_type"] == "refresh_token" && refresh["refresh_token"] == "private+refresh")
        precondition(params(String(decoding: tokens[2].httpBody!, as: UTF8.self))["refresh_token"] == "rotated")
        await accounts.reply(0)
        try await call("token", status: 503)
        await accounts.reply(400)
        try await call("token", status: 401)
        await accounts.reply(429)
        let busy = try await call("token", status: 429)
        precondition(busy["retryAfter"] as? Int == 60)
        try await call("token", status: 429)
        _ = try await begin()
        try await call("disconnect")
        precondition(keychain.load() == nil && listener.receive == nil)
        try await call("token", status: 401)
        let all = await accounts.captured()
        precondition(all.count == 6)

        // Two instances share a Keychain item, but have separate Spotify actors.
        let shared = TestAccounts()
        let signedIn = try service(using: shared)
        let other = try service(using: shared)
        let login = try await begin(signedIn)
        let result = await listener.receive!(try request(path + "?code=auth&state=" + login["state"]!))
        precondition(result.status == 200)
        let rotated = try await call("token", on: other)
        precondition(rotated["accessToken"] as? String == "second")
        let currentToken = try await call("token", on: signedIn)
        precondition(currentToken["accessToken"] as? String == "third", "Discard access for replaced credentials")

        // A second instance rotates while our request is in flight. Spotify
        // can either grant the old request or reject the already-used token.
        for status in [200, 400] {
            if status == 400 {
                let legacy = #"{"clientId":"\#(client)","refreshToken":"rotated"}"#
                try keychain.save(JSONDecoder().decode(SpotifyCredential.self, from: Data(legacy.utf8)), checking: nil)
            }
            let winner = try service(using: TestAccounts())
            let replies = TestAccounts()
            await replies.reply(status)
            let contender = try service(using: replies) {
                if await replies.captured().count == 1 {
                    try await call("token", on: winner)
                    await replies.reply(200)
                }
            }
            let fresh = try await call("token", on: contender)
            let attempts = await replies.captured()
            precondition(fresh["accessToken"] as? String == "second")
            precondition(attempts.map { params(String(decoding: $0.httpBody!, as: UTF8.self))["refresh_token"] }
                         == ["rotated", "private+refresh"])
            precondition(keychain.load()?.refreshToken == "rotated")
        }

        // Two successive rotations remain retryable later. A fresh sign-in
        // with the same client ID must never be used by the pending request.
        let rotating = try service(using: TestAccounts())
        let racing = try service(using: TestAccounts()) {
            try await call("token", on: rotating)
        }
        try await call("token", status: 503, on: racing)
        precondition(keychain.load()?.refreshToken == "rotated")
        let replacement = SpotifyCredential(clientId: client, refreshToken: "replacement")
        let staleRequest = try service(using: TestAccounts()) {
            try keychain.save(replacement, checking: nil)
        }
        try await call("token", status: 401, on: staleRequest)
        precondition(keychain.load() == replacement)

        // Even if a new sign-in receives the same refresh token, it owns a
        // different initial access token.
        let prior = try service(using: TestAccounts())
        let attemptBeforeReplacement = try await begin(prior)
        let pageBeforeReplacement = await listener.receive!(
            try request(path + "?code=auth&state=" + attemptBeforeReplacement["state"]!))
        precondition(pageBeforeReplacement.status == 200)
        try keychain.save(SpotifyCredential(clientId: client, refreshToken: "private+refresh"), checking: nil)
        let afterReplacement = try await call("token", on: prior)
        precondition(afterReplacement["accessToken"] as? String == "second")

        // Disconnect after the refresh request, before the rotated token arrives.
        let refreshing = try service(using: TestAccounts()) {
            try await call("disconnect", on: other)
        }
        try await call("token", status: 401, on: refreshing)
        precondition(keychain.load() == nil)

        // Swap the journal while the callback awaits Spotify's token response.
        let switching = try service(using: TestAccounts()) {
            let db = try SQLite(web.journal.home.appending(component: "journal.sqlite3").path)
            try db.run("UPDATE settings SET value=? WHERE name='journalId'", [otherJournal])
        }
        let attempt = try await begin(switching)
        let rejected = await listener.receive!(try request(path + "?code=auth&state=" + attempt["state"]!))
        precondition(rejected.status == 400 && keychain.load() == nil, "Journal changed during sign-in")
        let denied = try await call("status", status: 403)
        precondition(denied["differentJournal"] as? Bool == true)
    }
}
