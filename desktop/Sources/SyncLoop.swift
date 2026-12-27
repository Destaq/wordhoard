import Foundation

// Brings iCloud and this device together, one pass at a time. It keeps no
// timers. Whoever starts a pass learns when the next one is worth trying.
actor SyncLoop {
    private let store: any SyncStoring, cloud: any Cloud, clock: Clock
    private let merge: @Sendable () async -> MergeAnswer
    private let progress: @Sendable () async -> Void
    /// How long after a request that got no answer everything is tried once more,
    /// before he hears that iCloud can't be reached. All requests share one
    /// connection. When it breaks, all of them fail, and the next one works. nil in
    /// tests that look at each try.
    private let secondTry: Duration?
    /// Another app syncs this journal now. How this pass ended is no news then.
    private let yields: @Sendable () -> Bool
    private var running: Task<SyncStatus, Never>?
    private var again = false
    private var failures = 0
    private var heard = ContinuousClock.now     // when iCloud last answered in this pass
    private var limit = 200
    private var retryFull: Date?
    private var noted: SyncStatus.State?
    private var starting: Task<Void, any Error>?
    static let inlineBytes = 1_200_000
    /// Apple took one record with 1,047,808 bytes of text and refused one with
    /// 1,048,192. Its name and the other fields count as well.
    static let recordBytes = 900_000

    /// `progress` hears after each page and each upload.
    init(store: any SyncStoring, cloud: any Cloud, clock: Clock, secondTry: Duration? = .seconds(2),
         yields: @escaping @Sendable () -> Bool = { false }, progress: @escaping @Sendable () async -> Void = {}, merge: @escaping @Sendable () async -> MergeAnswer) {
        (self.store, self.cloud, self.clock, self.secondTry, self.yields, self.progress, self.merge) = (store, cloud, clock, secondTry, yields, progress, merge)
    }

    /// A second request during a pass starts one more afterwards, however often it comes.
    func run(_ reason: Trigger) async -> SyncStatus {
        if reason == .opened || reason == .manual || reason == .returned { retryFull = nil }
        if let running {
            again = true
            return await running.value
        }
        let task = Task { () -> SyncStatus in
            var status = SyncStatus(state: .idle)
            repeat {
                again = false
                status = await pass()
                if yields() { break }
                // Without iCloud, or with something in the way, nothing else counts what waits.
                if status.state != .off, status.state != .idle { status.noted = (try? store.countWaiting()) != nil }
                if status.state != .off, status.state != noted {
                    if (try? store.note(status.state)) != nil { noted = status.state } else { status.noted = false }
                }
            } while again && status.state == .idle
            running = nil
            return status
        }
        running = task
        return await task.value
    }

    /// Turns sync on. The caller has asked first. Nothing is sent before the
    /// first complete fetch.
    func turnOn(writer: String) async throws {
        guard let account = try await account() else { throw CloudError.signedOut }
        // For another account or place the store only pauses, so nothing is made in iCloud either.
        if CloudAccount.question(from: try store.state().account, to: account) == nil { try await prepare() }
        try store.enable(library: UUID().uuidString.lowercased(), account: account, writer: writer)
    }

    // If iCloud holds a copy that nobody can read, the next pass stops there, and
    // he is asked what to do about it.
    private func prepare() async throws {
        do { try await twice { try await cloud.prepare() } } catch CloudError.zoneMissing(.keychainReset) {}
    }

    /// Who is signed in. nil when signed out.
    func account() async throws -> String? { try await twice { try await cloud.account() } }

    // Once more if there was no answer, as in a pass. Only for requests that ask
    // something, or that make what is there already.
    private func twice<T>(_ ask: () async throws -> T) async throws -> T {
        let start = ContinuousClock.now
        do { return try await ask() } catch CloudError.noReply {
            guard let secondTry, ContinuousClock.now - start < .seconds(20) else { throw CloudError.noReply }
            try? await Task.sleep(for: secondTry)
            return try await ask()
        }
    }

    /// The writer pressed one of these buttons. Pressed twice, it happens once.
    func startAgain(_ choice: SyncChoice) async throws {
        if let starting { return try await starting.value }
        let task = Task { try await begin(choice) }
        starting = task
        defer { starting = nil }
        try await task.value
    }

    private func begin(_ choice: SyncChoice) async throws {
        guard let account = try await account() else { throw CloudError.signedOut }
        let state = try store.state()
        // The journal goes to somebody else, or to another place. If the writer
        // answered something else, nothing happens but that he is asked.
        if let question = CloudAccount.question(from: state.account, to: account), choice != (question == .otherPlace ? .place : .account) {
            return try store.pause(question)
        }
        let upload = choice == .upload
        var copied = false
        // Apple takes nothing new until the old copy is gone. Only sync itself
        // can have found out that it is lost, and only in this account.
        if upload, state.enabled, state.pause == .zoneLost, state.account == account, try await cloud.unreadable() {
            try store.copyBeforeRestart()
            copied = true
            try await cloud.removeUnreadable(of: account)
            Checkpoint.hit("again.removed")
        }
        // Stopped anywhere here, the pause stays, and he can press it again.
        if upload { try await twice { try await cloud.prepare() } } else { try await prepare() }
        Checkpoint.hit("again.prepared")
        try store.restart(library: UUID().uuidString.lowercased(), account: account, copied: copied)
        Checkpoint.hit("again.restarted")
    }

    private func told() async {
        heard = .now
        await progress()
    }

    private func pass() async -> SyncStatus {
        heard = .now
        do {
            let state: SyncStatus.State
            do { state = try await rounds() } catch CloudError.noReply {
                // Not after a long wait, and not if it was the same the last time.
                guard let secondTry, failures == 0, ContinuousClock.now - heard < .seconds(20) else { throw CloudError.noReply }
                try? await Task.sleep(for: secondTry)
                state = try await rounds()
            }
            if state != .offline { failures = 0 }
            return SyncStatus(state: state, retry: state == .full ? 3600 : nil)
        } catch let error as CloudError {
            return status(after: error)
        } catch {
            // The journal itself couldn't be read or written. Saving still
            // works or reports it by itself.
            return SyncStatus(state: .waiting, retry: backoff())
        }
    }

    private func backoff() -> Double {
        failures += 1
        return [60, 120, 300, 900][min(failures, 4) - 1]
    }

    private func status(after error: CloudError) -> SyncStatus {
        func paused(_ reason: PauseReason, _ state: SyncStatus.State) -> SyncStatus {
            try? store.pause(reason)
            return SyncStatus(state: state)
        }
        return switch error {
        case .signedOut: SyncStatus(state: .signedOut)
        case .full: SyncStatus(state: .full, retry: 3600)
        case .retry(let after): SyncStatus(state: .waiting, retry: max(after, 1))
        case .zoneMissing: paused(.zoneLost, .zoneLost)
        case .unsupported: paused(.unsupported, .unsupported)
        case .offline, .noReply, .tokenExpired, .changed, .tooLarge, .rejected: SyncStatus(state: .offline, retry: backoff())
        }
    }

    // Nothing may be asked of iCloud, and nothing sent, while another person is
    // signed in. A new record would simply be created in their library. The same
    // goes for another place in iCloud. nil if everything is as it was.
    private func otherAccount(_ stored: String) async throws -> SyncStatus.State? {
        guard let account = try await cloud.account() else { throw CloudError.signedOut }
        if account == stored { return nil }
        let reason = CloudAccount.question(from: stored, to: account) ?? .otherAccount
        try store.pause(reason)
        return Self.state(reason)
    }

    private static func state(_ pause: PauseReason) -> SyncStatus.State {
        switch pause {
        case .otherAccount: .otherAccount
        case .otherPlace: .otherPlace
        case .otherLibrary: .otherLibrary
        case .zoneLost: .zoneLost
        case .update: .update
        case .unsupported: .unsupported
        }
    }

    private func rounds() async throws -> SyncStatus.State {
        var suspects = [String: Data](), conflicts = 0, sent = false
        while true {
            let state = try store.state()
            guard state.enabled else { return .off }
            // Another version of the app can be back in the place it knows. Or it is in
            // a new one, and no answer to an older question may count for that.
            if let pause = state.pause, pause != .otherPlace {
                guard let now = try? await cloud.account(), CloudAccount.moved(from: state.account, to: now) else { return Self.state(pause) }
            }
            if let other = try await otherAccount(state.account) { return other }
            if state.pause != nil { try store.pause(nil) }

            // 1. Everything that is new, whole.
            try await fetch()
            Checkpoint.hit("loop.fetched")
            if !suspects.isEmpty {
                // A save was refused because of these, and yet nothing new came.
                let now = try store.tags(Array(suspects.keys)), silent = suspects.filter { now[$0.key] == $0.value }.keys.sorted()
                if !silent.isEmpty {
                    // A record that only couldn't be read isn't gone. Without
                    // its base, the next merge could undo what was put back.
                    let found = try await cloud.fetch(silent)
                    try store.receive(named: found.items.map(\.name) + found.missing, found.items)
                }
                suspects = [:]
            }

            // 2. and 3. Sort it, and let the page combine the rest.
            guard try await combine() else { return try waitingState() }
            Checkpoint.hit("loop.combined")

            // 4. Send what is different here.
            if let retryFull, clock.now() < retryFull { return .full }
            let batch = try store.outgoing(limit: limit, inlineBytes: Self.inlineBytes)
            if batch.items.isEmpty {
                if batch.more { continue }
                return try waitingState()
            }
            Checkpoint.hit("loop.written")
            if let other = try await otherAccount(state.account) { return other }
            do {
                let tags = try await cloud.save(batch.items)
                Checkpoint.hit("loop.saved")
                // If somebody else signed in meanwhile, it may be with them.
                // Then it counts as an upload without an answer.
                if let other = try await otherAccount(state.account) { return other }
                try store.accepted(batch.batch, tags: tags)
                Checkpoint.hit("loop.accepted")
                await told()
                sent = true
                retryFull = nil
                limit = min(200, limit * 2)
                // The next piece, or what was typed in the meantime. Fetch first, as always.
                conflicts = 0
                continue
            } catch let error as CloudError {
                switch error {
                case .full:
                    // The earlier one, without an answer, can still arrive.
                    if !batch.again { try store.refused(batch.batch) }
                    retryFull = clock.now().addingTimeInterval(3600)
                    return .full
                case .tooLarge:
                    // Put aside first: the store looks for the batch among what it sent.
                    if limit <= 2 { try reject(batch) }
                    if !batch.again { try store.refused(batch.batch) }
                    limit = max(2, limit / 2)
                case .rejected(let names): try store.reject(names, in: batch.batch)
                case .changed(let names): suspects = try store.tags(names.isEmpty ? batch.items.map(\.name) : names)
                default: throw error
                }
            }
            conflicts += 1
            if conflicts >= 5 || Task.isCancelled { return sent ? .idle : .waiting }
        }
    }

    // One document alone is too large for iCloud. Keep it here and send the others.
    private func reject(_ batch: Outgoing) throws {
        if let largest = batch.items.filter({ $0.kind != "group" && $0.kind != "library" }).max(by: { $0.envelope.count < $1.envelope.count }) {
            try store.reject([largest.name], in: batch.batch)
        }
    }

    private func waitingState() throws -> SyncStatus.State {
        if let pause = try store.state().pause { return Self.state(pause) }
        let summary = try store.sortInbox()
        if summary.newer { return .update }
        if summary.question { return .ask }
        if summary.held["refused"] != nil { return .refused }
        return summary.ready > 0 || summary.closed ? .waiting : .idle
    }

    private func fetch() async throws {
        var restarted = false, stuck = 0
        while true {
            let token = try store.state().token
            do {
                let page = try await cloud.changes(since: token)
                Checkpoint.hit("loop.page")
                if try store.receive(page, after: token) {
                    if !page.items.isEmpty { await told() }
                    stuck = 0
                    if !page.more { break }
                } else {
                    stuck += 1
                    if stuck >= 3 { throw CloudError.retry(after: 60) }
                }
            } catch CloudError.tokenExpired where !restarted {
                restarted = true
                try store.forgetToken(token)
            }
        }
        // Records that couldn't be read before may be readable now.
        let names = try store.sortInbox().unreadable
        if !names.isEmpty {
            let found = try await cloud.fetch(names).items
            if !found.isEmpty { try store.receive(named: found.map(\.name), found) }
        }
    }

    /// False if something is left that must be combined before anything is sent.
    private func combine() async throws -> Bool {
        var refusals = 0
        while true {
            let summary = try store.sortInbox()
            if try store.state().pause != nil || summary.first { return false }
            if summary.ready == 0 { return true }
            switch await merge() {
            case .applied: refusals = 0
            case .busy, .noPage:
                // The page can have stored everything and lost the answer.
                let now = try store.sortInbox()
                return now.ready == 0 && !now.first
            case .refused:
                // The store has put a document aside, or will hand out fewer at
                // once to find the one. Either way the others go on.
                refusals += 1
                if refusals >= 50 { return false }
            }
        }
    }
}
