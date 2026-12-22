import AppKit
import Network

actor Spotify {
    private let publicRoot: URL
    private let storage: any SpotifyStorage
    private let accounts: SpotifyAccounts
    private let listener: @Sendable () -> any SpotifyListener
    private let open: @MainActor @Sendable (URL) -> Bool
    private let timeout: Duration

    private var pending: SpotifyLogin?
    private var timer: Task<Void, Never>?
    private var failure: String?
    private var initial: (access: String, expiry: ContinuousClock.Instant, tag: Data)?
    private var refresh: Task<Response, Error>?
    private var retryAt = ContinuousClock.now

    init(publicRoot: URL, storage: any SpotifyStorage = SpotifyKeychain(), accounts: SpotifyAccounts = .init(),
         listener: @escaping @Sendable () -> any SpotifyListener = { Loopback() },
         open: @escaping @MainActor @Sendable (URL) -> Bool = { NSWorkspace.shared.open($0) },
         timeout: Duration = .seconds(300)) {
        self.publicRoot = publicRoot
        self.storage = storage
        self.accounts = accounts
        self.listener = listener
        self.open = open
        self.timeout = timeout
    }

    func respond(to request: Request, body: Data, journal: Journal) async -> Response {
        do {
            if request.method == "GET" && request.path == "/api/spotify/status" {
                let saved = try storage.load()
                var status: [String: Any] = ["connected": saved != nil, "pending": pending != nil]
                status["clientId"] = saved?.clientId
                status["error"] = failure
                return try .json(200, status)
            }
            guard case .spotify = request.write else { return .missing }
            guard try request.expectedBodySize.get() == body.count,
                  let data = try? WebService.parse(body) as? [String: Any] else { return .invalid }
            switch request.path {
            case "/api/spotify/connect":
                guard let id = data["clientId"] as? String, id.wholeMatch(of: /[a-fA-F0-9]{32}/) != nil
                else { return .invalid }
                try await connect(id, journal: journal)
                return try .json(200, ["pending": true])
            case "/api/spotify/disconnect":
                clearAccess()
                let result = Result { try storage.save(nil, checking: nil) }
                await finish()
                try result.get()
                return try .json(200, ["connected": false])
            case "/api/spotify/token":
                return try await token()
            default: return .missing
            }
        } catch let error as Response {
            return error
        } catch {
            return .error(503, "Can’t reach Spotify. Try again later.")
        }
    }

    private func connect(_ id: String, journal: Journal) async throws {
        let previous = pending
        let attempt = SpotifyLogin(clientId: id, journal: journal, deadline: .now + timeout, listener: listener())
        let state = attempt.state
        pending = attempt
        failure = nil
        timer?.cancel()
        timer = Task { [weak self] in
            do { try await Task.sleep(until: attempt.deadline, clock: .continuous) } catch { return }
            await self?.expire(state)
        }
        await previous?.listener.stop()
        do {
            guard pending?.state == state else { throw CancellationError() }
            try await attempt.listener.startSpotify(port: SpotifyLogin.port) { [weak self] request in
                guard let self else { return .forbidden }
                return await self.callback(request, state: state)
            }
            guard pending?.state == state else {
                await attempt.listener.stop()
                throw CancellationError()
            }
            guard await open(try attempt.authorizationURL()) else { throw CancellationError() }
        } catch {
            if pending?.state == state { await finish() }
            if case NWError.posix(.EADDRINUSE) = error {
                throw Response.error(503, "Port \(SpotifyLogin.port) is in use. Close the other app and try again.")
            }
            throw Response.error(503, "Couldn’t open Spotify sign-in. Try again.")
        }
    }

    private func expire(_ state: String) async {
        if pending?.state == state && pending?.used == false {
            await finish("Spotify sign-in expired. Try again.")
        }
    }

    private func finish(_ error: String? = nil) async {
        let old = pending
        pending = nil
        failure = error
        timer?.cancel()
        timer = nil
        await old?.listener.stop()
    }

    private func callback(_ request: Request, state: String) async -> Response {
        guard request.method == "GET", request.path == SpotifyLogin.path,
              request.values("Host") == [SpotifyLogin.host] else { return .forbidden }
        guard let login = pending, login.state == state, !login.used,
              let items = login.matchingCallback(request) else { return page(false) }
        guard ContinuousClock.now < login.deadline else {
            await expire(state)
            return page(false)
        }
        // Consume before any suspension. Keep status pending through the code
        // exchange, but ignore its result if disconnected or replaced.
        pending?.used = true
        timer?.cancel()
        await login.listener.stop()
        guard pending?.state == state else { return page(false) }
        do {
            let grant = try await exchange(login.exchange(items))
            guard pending?.state == state, let token = grant.refresh_token else { throw Response.invalid }
            let saved = SpotifyCredential(clientId: login.clientId, refreshToken: token)
            // The database can change while the browser is open or the token request is in flight.
            _ = try login.journal.health()
            try storage.save(saved, checking: nil)
            clearAccess()
            initial = (grant.access_token, .now + .seconds(grant.expires_in), saved.tag)
            await finish()
            return page(true)
        } catch {
            if pending?.state == state { await finish("Spotify didn’t connect. Try again.") }
            return page(false)
        }
    }

    private func exchange(_ fields: [String: String]) async throws -> SpotifyAccounts.Grant {
        do {
            if ContinuousClock.now < retryAt { throw SpotifyBusy(until: retryAt) }
            return try await accounts.exchange(fields)
        } catch let busy as SpotifyBusy {
            retryAt = busy.until
            let wait = max(1, ContinuousClock.now.duration(to: retryAt).components.seconds + 1)
            throw try Response.json(429, ["error": "Spotify is busy. Try again later.", "retryAfter": wait])
        }
    }

    private func clearAccess() {
        initial = nil
        refresh?.cancel()
        refresh = nil
    }

    private func token() async throws -> Response {
        if let refresh { return try await refresh.value }
        let access = initial
        initial = nil
        guard let saved = try storage.load() else { throw SpotifyAccounts.reconnect }
        if let access, access.tag == saved.tag {
            let seconds = ContinuousClock.now.duration(to: access.expiry).components.seconds
            if seconds > 0 { return try .json(200, ["accessToken": access.access, "expiresIn": seconds]) }
        }
        // Requests racing an expiry must share the refresh token rotation.
        let task = Task {
            defer { if !Task.isCancelled { refresh = nil } }
            return try await refreshToken(saved)
        }
        refresh = task
        return try await task.value
    }

    private func refreshToken(_ credential: SpotifyCredential) async throws -> Response {
        var saved = credential
        for _ in 0..<2 {
            try Task.checkCancellation()
            do {
                let grant = try await exchange(["grant_type": "refresh_token", "client_id": saved.clientId,
                                                "refresh_token": saved.refreshToken])
                try Task.checkCancellation()
                var next = saved
                next.refreshToken = grant.refresh_token ?? saved.refreshToken
                try storage.save(next, checking: saved)
                return try .json(200, ["accessToken": grant.access_token, "expiresIn": grant.expires_in])
            } catch let error as Response where error.status == 401 {
                // Another instance may have rotated before the exchange or
                // the checked write. Retry only a rotation of this sign-in.
                try Task.checkCancellation()
                guard let current = try storage.load(), current.clientId == saved.clientId,
                      current.connectionID == saved.connectionID, current.refreshToken != saved.refreshToken
                else { throw error }
                saved = current
            }
        }
        throw URLError(.resourceUnavailable)
    }

    // Embed the shared recovery styles and emblem so the browser never
    // fetches another file on this port.
    private func page(_ success: Bool) -> Response {
        let style = (try? String(contentsOf: publicRoot.appending(component: "style.css"), encoding: .utf8)) ?? ""
        let icon = (try? Data(contentsOf: publicRoot.appending(component: "emblem.png")))?.base64EncodedString() ?? ""
        let title = success ? "Spotify connected" : "Spotify didn’t connect"
        let html = """
        <!doctype html><html lang="en" data-theme="auto"><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
        <title>\(title) · Wordhoard</title><link rel="icon" href="data:,">
        <style>\(style.replacingOccurrences(of: "/emblem.png", with: "data:image/png;base64," + icon))</style>
        <main class="opening"><div class="recovery"><span class="emblem" aria-hidden="true"></span>
        <h1>\(title)</h1><p>\(success ? "Return to Wordhoard to play music." : "Try again from Settings in Wordhoard.")</p>
        </div></main></html>
        """
        return Response(success ? 200 : 400, Data(html.utf8), "text/html; charset=utf-8")
    }
}
