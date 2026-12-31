import CloudKit
import Foundation
import Network
#if os(macOS)
import Security
#endif

// Sync is built into the app only when a build asks for it. Then it is still
// off until the writer turns it on in Settings.
enum SyncBuild {
    /// nil in every ordinary build. Set by WORDHOARD_ICLOUD in the Xcode
    /// project and by --icloud in desktop/build.sh, together with the right to
    /// use iCloud. Without that right CloudKit would end the app.
    static let place: CloudPlace? = isAllowed ? described : nil
    private static let described: CloudPlace? = place(Bundle.main.infoDictionary ?? [:])

    // The Mac app is also built, copied and signed again by others. Without the
    // right it says it has, it works as an app without sync.
    #if os(macOS)
    static func allows(_ rights: [String: Any], _ place: CloudPlace) -> Bool {
        (rights["com.apple.developer.icloud-container-identifiers"] as? [String])?.contains(place.container) == true &&
            (rights["com.apple.developer.icloud-services"] as? [String])?.contains("CloudKit") == true &&
            rights["com.apple.developer.icloud-container-environment"] as? String == place.environment
    }
    private static var isAllowed: Bool {
        guard let described, let task = SecTaskCreateFromSelf(nil) else { return false }
        let names = ["container-identifiers", "services", "container-environment"].map { "com.apple.developer.icloud-" + $0 }
        return allows(names.reduce(into: [:]) { $0[$1] = SecTaskCopyValueForEntitlement(task, $1 as CFString, nil) }, described)
    }
    #else
    private static let isAllowed: Bool = true
    #endif

    /// What src/host.ts reads. Without it the page finds out that it runs on a Mac.
    static let macDescription = """
        window.wordhoardHost = {platform: 'mac', idiom: 'desktop', can: {sync: true, dictation: true, print: true, sounds: true, settings: true}}
        """

    static func place(_ info: [String: Any]) -> CloudPlace? {
        guard let environment = info["WordhoardICloud"] as? String, ["Development", "Production"].contains(environment),
              let zone = info["WordhoardICloudZone"] as? String, ["Writing", "Trial"].contains(zone) else { return nil }
        return CloudPlace(environment: environment, zone: zone)
    }

    /// The Mac's trial apps, made by --trial and --trial-production in
    /// desktop/build.sh. nil in every other app, also on the iPhone, where an app
    /// can't reach the journal of another one.
    #if os(macOS)
    /// Decided by what the app says it is, also when it isn't signed for iCloud.
    static let trial = described.flatMap(TrialJournal.init)
    static let name = trial?.folder ?? "Wordhoard"
    #else
    static let trial: TrialJournal? = nil
    #endif
}

/// When a pass is worth starting. Only times go in and out, so it can be
/// tested without waiting.
struct SyncSchedule {
    var inFront: Bool, lowPower: Bool
    private var firstEdit: Date?, lastEdit: Date?, combined: Date?, lastPass: Date?, retry: Date?, seen: Date?, told = false, stopped = true
    var hasEdits: Bool { lastEdit != nil }
    init(inFront: Bool = true, lowPower: Bool = false) { (self.inFront, self.lowPower) = (inFront, lowPower) }

    /// A clock that was ahead for a while leaves times that are far away. When it
    /// is set back, all of them move with it.
    mutating func looked(_ now: Date) {
        if let seen, now < seen - 1 {
            func moved(_ time: Date?) -> Date? { time?.addingTimeInterval(now.timeIntervalSince(seen)) }
            (firstEdit, lastEdit, combined, lastPass, retry) = (moved(firstEdit), moved(lastEdit), moved(combined), moved(lastPass), moved(retry))
        }
        seen = now
    }
    mutating func edited(_ now: Date) { looked(now); firstEdit = firstEdit ?? now; lastEdit = now }
    /// The page has merged by itself, after the pass that asked for it.
    mutating func merged(_ now: Date) { looked(now); combined = now }
    /// Sync is off. Where the app is, and the battery, stay as they are.
    mutating func reset() { self = SyncSchedule(inFront: inFront, lowPower: lowPower) }
    mutating func began() { (firstEdit, lastEdit, combined) = (nil, nil, nil) }
    mutating func ended(_ status: SyncStatus, _ now: Date) {
        looked(now)
        lastPass = now
        switch status.state {
        // Nothing changes until the writer does something.
        case .off, .otherAccount, .otherPlace, .otherLibrary, .zoneLost, .unsupported: stopped = true
        default: stopped = false
        }
        // With iCloud full, fetching goes on. The loop knows when to send again.
        retry = status.state == .full ? nil : status.retry.map(now.addingTimeInterval)
        told = status.state == .waiting
    }
    /// iCloud has said when to come back, or it couldn't be reached and only
    /// the timers wait.
    func mustWait(_ reason: Trigger, _ now: Date) -> Bool {
        guard let retry, retry > now else { return false }
        return told ? reason != .manual : [.timer, .edited, .typing].contains(reason)
    }

    /// Until when iCloud, or the journal, wants to be left alone.
    func rests(_ now: Date) -> Date? { told ? retry.flatMap { $0 > now ? $0 : nil } : nil }

    var next: (at: Date, why: Trigger)? {
        if stopped { return nil }
        var times = [(at: Date, why: Trigger)]()
        if let lastEdit { times.append((lastEdit + 20, .edited)) }
        if let firstEdit { times.append((firstEdit + (lowPower ? 300 : 120), .typing)) }
        if let combined { times.append((combined + 2, .timer)) }
        if let retry { times.append((retry, .timer)) }
        if inFront, let lastPass { times.append((lastPass + (lowPower ? 300 : 60), .timer)) }
        guard let first = times.min(by: { $0.at < $1.at }) else { return nil }
        return (max(first.at, retry ?? first.at), first.why)
    }
}

/// Another app on this Mac that has the same journal open and syncs it. Only
/// the app from the App Store looks for one, and leaves the syncing to it.
protocol OtherApp: Sendable {
    /// From any thread, and quick: it is asked before every call to iCloud.
    var syncs: Bool { get }
    /// Looks now, before something begins that needs iCloud.
    @MainActor func look()
    /// Tells when that has changed. nil: nobody listens any more.
    @MainActor func watch(_ changed: (@MainActor () -> Void)?)
}

/// Stops asking iCloud as soon as the other app is there. An upload that was
/// under way counts as one without an answer, as after a crash.
private struct YieldingCloud: Cloud {
    let cloud: any Cloud, other: any OtherApp
    private func ask<T>(_ action: () async throws -> T) async throws -> T {
        if other.syncs { throw CloudError.retry(after: 60) }
        return try await action()
    }
    func account() async throws -> String? { try await ask { try await cloud.account() } }
    func available() async throws -> Bool { try await ask { try await cloud.available() } }
    func prepare() async throws { try await ask { try await cloud.prepare() } }
    func unreadable() async throws -> Bool { try await ask { try await cloud.unreadable() } }
    func removeUnreadable(of account: String) async throws { try await ask { try await cloud.removeUnreadable(of: account) } }
    func changes(since token: Data?) async throws -> CloudPage { try await ask { try await cloud.changes(since: token) } }
    func summary() async throws -> (days: Int, books: Int) { try await ask { try await cloud.summary() } }
    func save(_ items: [CloudItem]) async throws -> [String: Data] { try await ask { try await cloud.save(items) } }
    func fetch(_ names: [String]) async throws -> (items: [CloudItem], missing: [String]) { try await ask { try await cloud.fetch(names) } }
}

/// Runs the loop while the app is open: at the right times, with the page's
/// help, and with news for the page. One for each journal the app opens.
@MainActor
final class SyncRunner {
    struct Page {
        /// Asks the page to combine what waits. nil without a page.
        let merge: @MainActor () async -> String?
        let send: @MainActor ([String: String]) -> Void
    }
    enum Failure: String, Error { case signedOut, offline, full, backup, unsupported, otherApp, other }
    nonisolated static let actions: Set<String> = ["status", "offer", "now", "enable", "disable", "resume", "choose", "showCopy"]

    private let service: WebService, page: Page, clock: Clock
    private let connect: @Sendable () -> any Cloud
    private let writer: @Sendable (Journal) throws -> String
    private let other: (any OtherApp)?
    private(set) var schedule = SyncSchedule()
    private var made: (loop: SyncLoop, cloud: any Cloud)?
    private var timer: Task<Void, Never>?
    private var passes = 0, started = 0, asking = false, joining = false, tried = false, reads = 0, sent = NSDictionary(), leaving = false, retired = false
    /// How long a pass waits for the page, in seconds: usually, and when the app is about to be suspended.
    var patience = (usual: 30.0, leaving: 5.0)
    private var reporting: Task<Void, Never>?, newer = false
    // What the store can't say about itself. Everything saved here has a number, and
    // `sure` is the last one that a pass has looked at and either sent or counted.
    private var edits = 0, sure = 0
    private var looked = false          // a pass has got to its end since the app was opened
    private var missed: SyncStatus.State?   // how the last one ended, if the store doesn't know
    private var lastRead: [String: Any]?
    private var observers = [any NSObjectProtocol](), network: NWPathMonitor?, connected = true

    init(_ service: WebService, page: Page, clock: Clock = .system, writer: @escaping @Sendable (Journal) throws -> String = { try $0.syncWriter() },
         other: (any OtherApp)? = nil, cloud: @escaping @Sendable () -> any Cloud) {
        (self.service, self.page, self.clock, self.writer, self.other, connect) = (service, page, clock, writer, other, cloud)
        service.watch { [weak self] write in Task { @MainActor in self?.stored(write) } }
        other?.watch { [weak self] in self?.otherChanged() }
    }
    convenience init?(_ service: WebService, page: Page, other: (any OtherApp)? = nil) {
        guard service.syncs, let place = SyncBuild.place else { return nil }
        self.init(service, page: page, other: other) { CloudKitCloud(AppleDatabase(place), place) }
        watchDevice()
    }

    // Reading and writing the journal never holds up the page.
    private func store<T: Sendable>(_ action: @escaping @Sendable (Journal) throws -> T) async throws -> T {
        let service = service
        return try await Task.detached(priority: .userInitiated) { try action(service.journal) }.value
    }

    private func connection() async throws -> (loop: SyncLoop, cloud: any Cloud) {
        if let made { return made }
        let journal = try await store { $0 }
        if let made { return made }
        let other = other, apple = connect(), cloud: any Cloud = if let other { YieldingCloud(cloud: apple, other: other) } else { apple }
        let loop = SyncLoop(store: journal, cloud: cloud, clock: clock, yields: { other?.syncs == true }, progress: { [weak self] in await self?.report() }) {
            [weak self] in await self?.askPage() ?? .noPage
        }
        made = (loop, cloud)
        return (loop, cloud)
    }

    // MARK: The other app

    private var yields: Bool { other?.syncs == true }
    private func otherChanged() {
        if retired { return }
        if yields {
            Task { await report() }
            return
        }
        // It has gone, also if it was killed. What it had under way is in the
        // journal. This loop may remember more about the journal than is true now.
        if passes == 0 { made = nil }
        start(.returned)
    }

    /// The app opens another journal. What was written last still goes out, but
    /// nobody asks the page any more, which shows the next one.
    func retire() async {
        retired = true
        other?.watch(nil)
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
        network?.cancel()
        await finish()
        timer?.cancel()
    }

    // MARK: Reasons

    private func watchDevice() {
        let center = NotificationCenter.default
        func on(_ name: Notification.Name, _ action: @escaping @MainActor @Sendable (SyncRunner) -> Void) {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in if let self { action(self) } }
            })
        }
        schedule.lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
        on(.NSProcessInfoPowerStateDidChange) { $0.setLowPower(ProcessInfo.processInfo.isLowPowerModeEnabled) }
        on(.CKAccountChanged) { runner in Task { await runner.accountChanged() } }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let now = path.status == .satisfied
            Task { @MainActor in self?.reach(now) }
        }
        monitor.start(queue: .global(qos: .utility))
        network = monitor
    }
    func setLowPower(_ on: Bool) { schedule.lowPower = on; plan() }
    func reach(_ now: Bool) {
        let back = now && !connected
        connected = now
        if back { start(.network) }
    }
    /// The writer signed out, or in again. Nothing else tells the loop.
    func accountChanged() async {
        guard !yields, let state = try? await store({ try $0.state() }), state.enabled else { return }
        if state.pause == .otherAccount {
            guard let account = try? await connection().loop.account(), account == state.account else { return }
            try? await store { try $0.pause(nil) }
        }
        await pass(.network)
    }

    func returned() { schedule.inFront = true; leaving = false; start(.returned) }
    /// Before the app is suspended or quits, and after the page has saved. iOS
    /// gives a few seconds.
    func left() async {
        schedule.inFront = false
        leaving = true
        await pass(.leaving)
    }
    /// The Mac app quits. What was written last goes out, if that is quick.
    func finish(within seconds: Double = 5) async {
        guard schedule.hasEdits || sure < edits || passes > 0 else { return }
        let pass = Task { await left() }
        await Self.wait(seconds) { await pass.value }
    }

    private func stored(_ write: Request.Write) {
        switch write {
        // The loop goes on by itself with what it asked the page for.
        case .merge: if asking { return } else { schedule.merged(clock.now()) }
        case .note: return
        default: schedule.edited(clock.now())
        }
        edits += 1
        plan()
    }

    private func plan() {
        timer?.cancel()
        schedule.looked(clock.now())
        guard passes == 0, !retired, let next = schedule.next else { timer = nil; return }
        let wait = max(0, next.at.timeIntervalSince(clock.now()))
        timer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            if !Task.isCancelled { self?.start(next.why) }
        }
    }

    // MARK: A pass

    /// Nothing is under way, and nothing about to begin.
    var isQuiet: Bool { started == 0 && passes == 0 && reporting == nil }
    private func start(_ reason: Trigger) {
        if retired { return }
        started += 1
        Task {
            await pass(reason)
            started -= 1
        }
    }

    @discardableResult func pass(_ reason: Trigger) async -> SyncStatus? {
        schedule.looked(clock.now())
        // By this clock, which can be set or run slower, the timer may come a
        // moment too early. Without another one, nothing would try again.
        if schedule.mustWait(reason, clock.now()) { plan(); return nil }
        guard let on = try? await store({ try $0.state().enabled }) else {
            // The journal can't be read right now. That passes, and then somebody has to ask again.
            schedule.ended(SyncStatus(state: .offline, retry: 60), clock.now())
            (looked, missed) = (false, .waiting)
            await report()
            plan()
            return nil
        }
        guard on else {
            // The other app on this journal has turned it off.
            if sent["enabled"] as? Bool == true { await report() }
            return nil
        }
        other?.look()
        if yields {
            // The other app finds in the journal what was written here, but only when it
            // looks again. Counted there, neither of the two calls it up to date before.
            try? await store { try $0.countWaiting() }
            schedule.began()
            schedule.ended(SyncStatus(state: .idle), clock.now())
            (looked, missed) = (false, nil)
            await report()
            plan()
            return nil
        }
        passes += 1
        timer?.cancel()
        schedule.began()
        // Saved before the loop is asked, so it has seen them when it answers.
        let seen = edits
        var status: SyncStatus
        await report()
        do {
            let loop = try await connection().loop, name = writer
            // Without its own name for sure, this device must not send anything.
            // A new start of the app can be a new version.
            let first = !tried
            _ = try await store {
                try $0.retryRejected(after: first)
                return try name($0)
            }
            tried = true
            status = await loop.run(reason)
        } catch {
            status = SyncStatus(state: .waiting, retry: 60, noted: false)
            // Without the Keychain the journal can still say how much waits.
            if error is WriterProblem { try? await store { try $0.countWaiting() } }
        }
        // It came in the middle. That is no reason to wait once it has gone. Nobody
        // knows how far this pass got, so nothing counts as looked at.
        if yields { status = SyncStatus(state: .idle, noted: false) }
        if status.noted { (sure, looked, missed) = (max(sure, seen), true, nil) } else { (looked, missed) = (false, status.state) }
        schedule.ended(status, clock.now())
        passes -= 1
        await report()
        plan()
        return status
    }

    private func askPage() async -> MergeAnswer {
        if retired || yields { return .noPage }
        asking = true
        defer { asking = false }
        let merge = page.merge
        // iOS can stop a page in the middle. Whatever it stores later is checked then.
        guard let answer = await Self.wait(leaving ? patience.leaving : patience.usual, for: { await merge() }) else { return .busy }
        switch answer {
        case nil: return .noPage
        case "applied": return .applied
        case "busy": return .busy
        case "noPage": return .noPage
        case let reason?: return .refused(reason)
        }
    }

    /// The answer, or nil when the time is over. The work itself goes on.
    @discardableResult private static func wait<T: Sendable>(_ seconds: Double, for work: @escaping @MainActor () async -> T) async -> T? {
        let (answers, answer) = AsyncStream.makeStream(of: T?.self)
        let time = Task { try? await Task.sleep(for: .seconds(seconds)); answer.yield(nil) }
        Task { answer.yield(await work()) }
        defer { time.cancel(); answer.finish() }
        for await first in answers { return first }
        return nil
    }

    // MARK: The page

    /// What Settings shows, as JSON. While a pass runs it says so. An answer and
    /// a message can overtake each other, so each has a number: the higher, the newer.
    private func status() async -> [String: Any] {
        reads += 1
        // A pass can begin or end while the store is read. Whatever was so before or is
        // so after it counts.
        let number = reads, ran = passes > 0, owed = sure < edits
        let text = try? await store { String(decoding: try JSONSerialization.data(withJSONObject: $0.syncStatus(), options: [.sortedKeys, .withoutEscapingSlashes]), as: UTF8.self) }
        let read = text.flatMap { SyncRecords.parse($0) }
        if let read { lastRead = read }
        // A journal that can't be read right now doesn't mean that sync is off.
        var status = read ?? lastRead ?? [:]
        if status["enabled"] as? Bool == true {
            if ran || passes > 0 { status["state"] = "syncing" }
            else if status["state"] as? String == "idle" { status["state"] = read == nil ? "waiting" : (missed ?? .idle).rawValue }
            // Saved here, and no pass has got to its end since. The store can't tell before it has counted.
            if owed || sure < edits { status["unsent"] = true }
            // What was written just before the app was closed, or before a pass that failed, may not be counted.
            if !looked || read == nil { status["unsure"] = true }
        }
        // Nobody knows meanwhile whether iCloud has something new.
        if status["state"] as? String == "waiting", let again = schedule.rests(clock.now()) { status["again"] = Int(again.timeIntervalSince1970 * 1000) }
        // The other app asks, combines and sends. Two pages must not do the same.
        if yields, status["enabled"] as? Bool == true {
            status["state"] = "otherApp"
            status["ready"] = 0
            for name in ["question", "again", "unsent", "unsure"] { status[name] = nil }
        }
        status["number"] = number
        return status
    }
    private func report() async {
        if retired { return }
        if let reporting {
            newer = true
            return await reporting.value
        }
        let task = Task {
            repeat {
                newer = false
                let now = await status()
                // It couldn't be read, and never was.
                if now["enabled"] == nil { continue }
                let plain = now.filter { $0.key != "number" } as NSDictionary
                if plain == sent { continue }
                guard let data = try? JSONSerialization.data(withJSONObject: now, options: [.sortedKeys, .withoutEscapingSlashes]) else { continue }
                sent = plain
                page.send(["kind": "sync", "status": String(decoding: data, as: UTF8.self)])
            } while newer
            reporting = nil
        }
        reporting = task
        await task.value
    }
    /// A new page has heard nothing yet.
    func pageOpened() {
        sent = [:]
        start(.opened)
    }

    /// What the page asks for in Settings. The answer is the whole status, and
    /// `failed` if nothing was done.
    func perform(_ action: String, _ choice: String? = nil) async -> [String: Any] {
        // Before the page offers sync. Nothing is started or sent, and nothing changes.
        if action == "offer" {
            var answer = await status()
            if answer["enabled"] as? Bool == false { answer["available"] = (try? await connection().cloud.available()) == true }
            return answer
        }
        var failure: Failure?
        other?.look()
        do {
            if yields, ["enable", "choose", "resume"].contains(action) { throw Failure.otherApp }
            switch action {
            case "now": await pass(.manual)
            case "enable": try await enable()
            case "choose": try await enable(again: choice.flatMap(SyncChoice.init) ?? .combine)
            case "resume": try await resume()
            case "disable": try await store { try $0.disable() }
                schedule.reset()
                timer?.cancel()
            default: break
            }
        } catch {
            failure = Self.failure(error)
            // It came in the middle, and iCloud wasn't asked any more.
            if yields, failure == .offline { failure = .otherApp }
        }
        var answer = await status()
        answer["failed"] = failure?.rawValue
        // The page shows this answer now, so the next message can't be left out as a repetition.
        sent = [:]
        started += 1
        Task {
            await report()
            started -= 1
        }
        return answer
    }

    private static func failure(_ error: any Error) -> Failure {
        if let failure = error as? Failure { return failure }
        if error is BackupFailure { return .backup }
        return switch error as? CloudError {
        case .signedOut: .signedOut
        case .offline, .noReply, .retry: .offline
        case .full: .full
        case .unsupported: .unsupported
        default: .other
        }
    }

    private func enable(again: SyncChoice? = nil) async throws {
        let loop = try await connection().loop, name = writer
        let me = try await store { try name($0) }
        if let again { try await loop.startAgain(again) } else { try await loop.turnOn(writer: me) }
        // Nothing was started. He is asked about the other account or place first.
        if try await store({ try $0.state().pause }) != nil { return }
        // The first question can be answered once iCloud was read to the end.
        // The page has a dialog open, so there is nothing to wait for after that.
        joining = true
        started += 1
        Task {
            await pass(.manual)
            joining = false
            started -= 1
        }
        while joining {
            if let state = try? await store({ try $0.state() }), state.complete { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        _ = try? await store { try $0.sortInbox() }
    }

    /// The copy made before sync started, for the Finder.
    func copy() async -> URL? { try? await store { try $0.copyFile($0.syncValue("copy")) } }

    private func resume() async throws {
        let loop = try await connection().loop, state = try await store { try $0.state() }
        guard let account = try await loop.account() else { throw CloudError.signedOut }
        if state.account == account { try await store { try $0.pause(nil) } }
        await pass(.manual)
    }

    /// A file from another device. Without iCloud the page combines it at once,
    /// with it the next pass does. Returns how many documents still wait.
    func take(_ file: Data) async throws -> Int {
        let name = writer
        _ = try await store { try $0.takeHandoff(file, writer: name($0)) }
        let journal = try await store { $0 }
        return try await journal.combineHandoff { [weak self] in await self?.askPage() ?? .noPage }
    }
    func handoff() async throws -> (data: Data, left: [String]) {
        let name = writer
        return try await store { try $0.writeHandoff(writer: name($0)) }
    }
}
