import CryptoKit
import Foundation
import Security

struct SpotifyCredential: Codable, Equatable, Sendable {
    let clientId: String
    var refreshToken: String
    // Stable across rotations, distinct on each sign-in. Older items decode as nil.
    var connectionID: UUID? = UUID()

    // Bind the first access token without retaining the refresh token.
    var tag: Data {
        let identity = "\(clientId)\0\(refreshToken)\0\(connectionID?.uuidString ?? "")"
        return Data(SHA256.hash(data: Data(identity.utf8)))
    }
}

protocol SpotifyStorage: Sendable {
    func load() throws -> SpotifyCredential?
    func save(_ credential: SpotifyCredential?, checking previous: SpotifyCredential?) throws
}

struct SpotifyKeychain: SpotifyStorage {
    private var item: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "local.wordhoard.desktop.spotify",
         kSecAttrAccount as String: "Spotify"]
    }

    func load() throws -> SpotifyCredential? {
        var query = item
        query[kSecReturnData as String] = true
        var value: CFTypeRef?
        let result = SecItemCopyMatching(query as CFDictionary, &value)
        if result == errSecItemNotFound { return nil }
        guard result == errSecSuccess, let data = value as? Data,
              let credential = try? JSONDecoder().decode(SpotifyCredential.self, from: data)
        else { throw Response.error(500, "Couldn’t read your Spotify login from Keychain.") }
        return credential
    }

    func save(_ credential: SpotifyCredential?, checking previous: SpotifyCredential?) throws {
        let failure = Response.error(500, "Couldn’t update your Spotify login in Keychain.")
        // All instances share the same Keychain item, even with different
        // journals. Serialize the check and write, never the network request.
        let lock = URL.applicationSupportDirectory.appending(component: ".local.wordhoard.desktop.spotify.lock")
        let fd = Darwin.open(lock.path, O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw failure }
        defer { close(fd) }
        guard flock(fd, LOCK_EX) == 0 else { throw failure }
        if let previous {
            guard try load() == previous else { throw SpotifyAccounts.reconnect }
            if credential == previous { return }
        }
        guard let credential else {
            let result = SecItemDelete(item as CFDictionary)
            guard result == errSecSuccess || result == errSecItemNotFound else { throw failure }
            return
        }
        let bytes = try JSONEncoder().encode(credential)
        let result = SecItemUpdate(item as CFDictionary, [kSecValueData as String: bytes] as CFDictionary)
        if result == errSecItemNotFound {
            guard previous == nil else { throw SpotifyAccounts.reconnect }
            var fields = item
            fields[kSecValueData as String] = bytes
            fields[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            guard SecItemAdd(fields as CFDictionary, nil) == errSecSuccess else { throw failure }
        } else if result != errSecSuccess {
            throw failure
        }
    }
}

private func base64URL(_ bytes: Data) -> String {
    bytes.base64EncodedString().replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}

private func nonce() -> String {
    base64URL(Data((0..<32).map { _ in UInt8.random(in: .min ... .max) }))
}

struct SpotifyLogin: Sendable {
    static let port: UInt16 = 43821
    static let host = "127.0.0.1:\(port)"
    static let path = "/spotify/callback"
    private static let redirect = "http://\(host)\(path)"

    let clientId: String
    let journal: Journal
    let state = nonce()
    let verifier = nonce()
    let deadline: ContinuousClock.Instant
    let listener: any SpotifyListener
    var used = false

    func authorizationURL() throws -> URL {
        let challenge = base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
        var url = URLComponents(string: "https://accounts.spotify.com/authorize")!
        url.queryItems = [
            URLQueryItem(name: "client_id", value: clientId), URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "redirect_uri", value: Self.redirect), URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "code_challenge", value: challenge), URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "scope", value: "user-read-playback-state user-modify-playback-state " +
                         "user-read-currently-playing playlist-read-private playlist-read-collaborative")
        ]
        guard let result = url.url else { throw Response.invalid }
        return result
    }

    func matchingCallback(_ request: Request) -> [URLQueryItem]? {
        guard !request.target.contains("#"), request.target.removingPercentEncoding != nil,
              let items = URLComponents(string: request.target.replacingOccurrences(of: "+", with: "%20"),
                                        encodingInvalidCharacters: false)?.queryItems, items.count <= 16,
              items.filter({ $0.name == "state" }).map(\.value) == [state]
        else { return nil }
        return items
    }

    func exchange(_ items: [URLQueryItem]) throws -> [String: String] {
        let codes = items.filter { $0.name == "code" }
        guard !items.contains(where: { $0.name == "error" }),
              codes.count == 1, let code = codes.first?.value, !code.isEmpty
        else { throw Response.invalid }
        return ["grant_type": "authorization_code", "client_id": clientId, "redirect_uri": Self.redirect,
                "code": code, "code_verifier": verifier]
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

struct SpotifyBusy: Error {
    let until: ContinuousClock.Instant
}

struct SpotifyAccounts: Sendable {
    struct Grant: Decodable, Sendable {
        let access_token: String
        let refresh_token: String?
        let expires_in: Int
    }

    var send: @Sendable (URLRequest) async throws -> (Data, URLResponse) = { request in
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.timeoutIntervalForResource = 15
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        return try await session.data(for: request, delegate: NoRedirect())
    }

    static var reconnect: Response { .error(401, "Reconnect Spotify in Settings.") }

    func exchange(_ fields: [String: String]) async throws -> Grant {
        var form = URLComponents()
        form.queryItems = fields.map { URLQueryItem(name: $0.key, value: $0.value) }
        var request = URLRequest(url: URL(string: "https://accounts.spotify.com/api/token")!)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = form.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B").data(using: .utf8)
        let (data, response) = try await send(request)
        guard let reply = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        if reply.statusCode == 429 {
            let delay = reply.value(forHTTPHeaderField: "Retry-After") ?? ""
            let retry = delay.wholeMatch(of: /[0-9]{1,9}/) != nil ? max(1, Int(delay) ?? 30) : 30
            throw SpotifyBusy(until: .now + .seconds(retry))
        }
        if [400, 401, 403].contains(reply.statusCode) { throw Self.reconnect }
        guard reply.statusCode == 200, let grant = try? JSONDecoder().decode(Grant.self, from: data),
              !grant.access_token.isEmpty, (1...86400).contains(grant.expires_in), grant.refresh_token != "",
              grant.refresh_token != nil || fields["refresh_token"] != nil
        else { throw URLError(.badServerResponse) }
        return grant
    }
}
