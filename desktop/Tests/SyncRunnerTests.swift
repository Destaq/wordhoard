import Foundation
import os

private let tenth = "2027-01-10"

/// An app without a window: the runner, and a page that answers as it is told.
@MainActor
private final class RunningApp {
    let phone: SyncPhone, service: WebService, cloud: FakeCloud
    private(set) var runner: SyncRunner!
    var events = [SyncRecord](), merges = 0
    var merge: @MainActor () async -> String? = { nil }
    let locked = OSAllocatedUnfairLock(initialState: false), held = OSAllocatedUnfairLock(initialState: false)

    /// `again` starts the app once more on the same journal.
    init(_ folder: URL, _ root: URL, _ cloud: URL, _ name: String, again: SyncPhone? = nil) throws {
        phone = try again ?? SyncPhone(folder, root)
        service = try WebService(home: phone.folder, publicRoot: root, keepsOriginals: false, syncs: true, clock: phone.journal.clock)
        let fake = FakeCloud(folder: cloud, device: name), me = phone.writer, locked = locked, held = held
        self.cloud = fake
        runner = SyncRunner(service, page: .init(merge: { [weak self] in
            self?.merges += 1
            return await self?.merge()
        }, send: { [weak self] message in
            precondition(message["kind"] == "sync")
            self?.events.append(SyncRecords.parse(message["status"]!)!)
        }), clock: phone.journal.clock, writer: { _ in
            // A pass that takes its time, before it has asked iCloud anything.
            while held.withLock({ $0 }) { usleep(1000) }
            if locked.withLock({ $0 }) { throw WriterProblem.locked }
            return me
        }) { fake }
    }
    /// Takes what only the other device has, as the page would.
    func follow(_ other: RunningApp) {
        merge = { [phone] in
            switch try? phone.bring(from: other.phone) {
            case .applied: "applied"
            case .refused(let reason): reason
            case .stale, nil: "busy"
            }
        }
    }
    var states: [String] { events.map { $0["state"] as! String } }
    func words() throws -> Int { try phone.entry(tenth)?["pageWords"] as? Int ?? 0 }
}

func testSyncRunner(in folder: URL, root: URL) async throws {
    try testSyncSchedule()
    testSyncBuild()
    try await testRunner(in: folder, root: root)
    try await testTruth(in: folder, root: root)
    try await testNewPlace(in: folder, root: root)
    try await testOtherAccount(in: folder, root: root)
    try await testOtherApp(in: folder, root: root)
}

/// What the store app sees of the download on the same Mac.
private final class Beside: OtherApp {
    private let open = OSAllocatedUnfairLock(initialState: false)
    @MainActor private var changed: (@MainActor () -> Void)?
    var syncs: Bool { open.withLock { $0 } }
    // What the next look finds, if nothing told that it has changed.
    @MainActor var unseen: Bool?
    @MainActor func look() {
        guard let unseen else { return }
        self.unseen = nil
        set(unseen)
    }
    @MainActor func watch(_ changed: (@MainActor () -> Void)?) { self.changed = changed }
    @MainActor func set(_ now: Bool) { open.withLock { $0 = now }; changed?() }
    @MainActor var isWatched: Bool { changed != nil }
}

/// The app from the App Store and the download, both on one journal. Only one
/// of them syncs at a time, and nothing waits for longer than that.
@MainActor
private func testOtherApp(in folder: URL, root: URL) async throws {
    let place = folder.appending(component: "runner-beside")
    try FakeCloud.create(place, zone: false)
    let download = try RunningApp(folder, root, place, "download"), beside = Beside(), me = download.phone.writer
    let service = try WebService(home: download.phone.folder, publicRoot: root, keepsOriginals: false, syncs: true, clock: download.phone.journal.clock)
    var events = [SyncRecord](), merges = 0
    let store = SyncRunner(service, page: .init(merge: { merges += 1; return nil }, send: { events.append(SyncRecords.parse($0["status"]!)!) }),
                           clock: download.phone.journal.clock, writer: { _ in me }, other: beside) { FakeCloud(folder: place, device: "store") }
    func quiet() async throws { while !store.isQuiet || !download.runner.isQuiet { try await Task.sleep(for: .milliseconds(5)) } }
    func sent() throws -> Int? {
        try (FakeCloud.records(place)["day." + tenth]?["envelope"] as? String).flatMap { SyncRecords.parse($0) }.flatMap { ($0["body"] as? SyncRecord)?["text"] as? String }?
            .split(separator: " ").count
    }

    func faults() throws -> Int {
        (try JSONSerialization.jsonObject(with: Data(contentsOf: place.appending(component: "faults.json"))) as? [SyncRecord])?.count ?? 0
    }

    // Before sync is offered, the app only looks if someone is signed in. Nothing begins.
    for (signedIn, expected) in [(true, true), (false, false)] {
        if !signedIn { try FakeCloud.add(place, faults: [["call": "account", "kind": "none"]]) }
        let answer = await store.perform("offer")
        precondition(answer["available"] as? Bool == expected && answer["enabled"] as? Bool == false, "\(answer)")
    }
    try FakeCloud.change(place) { precondition($0["zone"] is NSNull) }
    precondition(events.isEmpty && store.isQuiet)

    // The download is open. Nothing that needs iCloud starts here, and it says why.
    beside.set(true)
    try download.phone.write(tenth, 5)
    for (action, choice) in [("enable", nil), ("choose", "upload"), ("resume", nil)] {
        let answer = await store.perform(action, choice)
        precondition(answer["failed"] as? String == "otherApp" && answer["enabled"] as? Bool == false, "\(answer)")
    }
    try syncCheck(FakeCloud.records(place).isEmpty && !download.phone.journal.state().enabled)
    // It's turned on in the download, for both. This one only says who syncs.
    _ = await download.runner.perform("enable")
    try await quiet()
    try syncCheck(sent() == 5)
    let seq = try sequence(place)
    try download.phone.write(tenth, 6)
    let pass = await store.pass(.manual)
    store.pageOpened()
    try await quiet()
    precondition(pass == nil && events.last?["state"] as? String == "otherApp" && events.last?["enabled"] as? Bool == true)
    try syncCheck(sequence(place) == seq)
    // It looks again now and then, but asks iCloud nothing.
    precondition(store.schedule.next?.why == .timer && !store.schedule.hasEdits)
    // What was saved here is counted in the journal, so neither app calls it up to date.
    precondition(events.last?["waiting"] as? Int ?? 0 > 0, "\(events.last ?? [:])")
    let told = await download.runner.perform("status")
    precondition(told["state"] as? String == "idle" && told["waiting"] as? Int ?? 0 > 0, "\(told)")

    // The download turns sync off. Nobody syncs then, and this one must not say so.
    _ = await download.runner.perform("disable")
    await store.pass(.timer)
    try await quiet()
    precondition(events.last?["enabled"] as? Bool == false && events.last?["state"] as? String == "off", "\(events.last ?? [:])")
    _ = try download.phone.journal.enable(library: download.phone.journal.state().library, account: download.phone.journal.state().account, writer: me)
    await store.finish()

    // It takes over as soon as the other is gone, whatever is written then.
    beside.set(false)
    try await quiet()
    try syncCheck(sent() == 6 && events.last?["state"] as? String == "idle", "\(events.last ?? [:])")
    // And turns it off and on for both.
    var answer = await store.perform("disable")
    try syncCheck(answer["enabled"] as? Bool == false && !download.phone.journal.state().enabled)
    let off = await download.runner.pass(.timer)
    precondition(off == nil)
    answer = await store.perform("enable")
    try await quiet()
    try syncCheck(answer["failed"] == nil && download.phone.journal.state().enabled)

    // The download starts in the middle of a pass. No request follows the one
    // that is under way, and how it ended is no news for the download.
    for call in ["account", "changes"] {
        try download.phone.write(tenth, call == "account" ? 7 : 8)
        let before = try sequence(place), until = "go-" + call
        try FakeCloud.add(place, faults: [["device": "store", "call": call, "kind": "held", "data": ["until": until]]])
        let under = Task { await store.pass(.manual) }
        while try faults() > 0 { try await Task.sleep(for: .milliseconds(5)) }
        beside.set(true)
        try Data().write(to: place.appending(component: until))
        _ = await under.value
        try await quiet()
        try syncCheck(sequence(place) == before && events.last?["state"] as? String == "otherApp", call)
        let noted = try download.phone.journal.syncStatus()["state"] as? String
        precondition(!["waiting", "offline"].contains(noted))
        // The other one is killed before it did anything. No minute passes.
        beside.set(false)
        try await quiet()
        try syncCheck(sent() == (call == "account" ? 7 : 8), call)
    }

    // It starts while sync is being turned on here. iCloud can be reached, so that isn't the reason.
    _ = await store.perform("disable")
    try await quiet()
    try FakeCloud.add(place, faults: [["device": "store", "call": "account", "kind": "held", "data": ["until": "go-enable"]]])
    let turning = Task { answer = await store.perform("enable") }
    while try faults() > 0 { try await Task.sleep(for: .milliseconds(5)) }
    beside.set(true)
    try Data().write(to: place.appending(component: "go-enable"))
    await turning.value
    try syncCheck(answer["failed"] as? String == "otherApp" && !download.phone.journal.state().enabled, "\(answer)")
    beside.set(false)
    _ = await store.perform("enable")
    try await quiet()

    // It came without a word from macOS. The next pass and the switch find it.
    try download.phone.write(tenth, 9)
    let still = try sequence(place)
    beside.unseen = true
    let unannounced = await store.pass(.manual)
    try syncCheck(unannounced == nil && sequence(place) == still)
    beside.set(false)
    try await quiet()
    try syncCheck(sent() == 9)
    _ = await store.perform("disable")
    beside.unseen = true
    answer = await store.perform("enable")
    try syncCheck(answer["failed"] as? String == "otherApp" && !download.phone.journal.state().enabled)
    beside.set(false)
    _ = await store.perform("enable")
    try await quiet()
    try download.phone.write(tenth, 8)
    _ = await store.pass(.manual)
    try await quiet()
    try syncCheck(sent() == 8)

    // The app opens another journal. The last words of this one still go out, and
    // the page, which shows the next one by then, isn't asked and hears nothing.
    let key = "4a7b315f-70de-4b87-912d-000000000001"
    var page = SyncPhone.page(9, key: key, day: tenth)
    (page["revision"], page["pageWords"], page["peakWords"]) = (try download.phone.entry(tenth)?["revision"], 9, 9)
    page["live"] = [key: (0..<9).map { $0 * 5 }]
    let data = try JSONSerialization.data(withJSONObject: page)
    let reply = service.respond(to: Request(method: "PUT", target: "/api/entries/" + tenth, headers: [("Content-Type", "application/json"),
                                                                                                       ("Content-Length", String(data.count))]), body: data)
    precondition(reply.status == 200)
    while !store.schedule.hasEdits { try await Task.sleep(for: .milliseconds(5)) }
    let heard = events.count, asked = merges
    await store.retire()
    try syncCheck(sent() == 9)
    beside.set(true)
    beside.set(false)
    try await quiet()
    precondition(!beside.isWatched && events.count == heard && merges == asked && store.schedule.next == nil)
}

private func testSyncSchedule() throws {
    let start = Date(timeIntervalSince1970: 1_800_000_000)
    func wait(_ schedule: SyncSchedule) -> Double? { schedule.next?.at.timeIntervalSince(start) }
    // Nothing runs by itself until a pass has shown that sync is on.
    var schedule = SyncSchedule()
    precondition(schedule.next == nil)
    schedule.edited(start)
    precondition(schedule.next == nil)
    schedule.began()
    schedule.ended(SyncStatus(state: .idle), start)
    precondition(wait(schedule) == 60 && schedule.next!.why == .timer)
    // In the background only edits count.
    schedule.inFront = false
    precondition(schedule.next == nil)
    schedule.inFront = true
    // 20 seconds after the last edit, and every 2 minutes while typing.
    schedule.edited(start + 1)
    precondition(wait(schedule) == 21 && schedule.next!.why == .edited)
    for second in stride(from: 10.0, through: 118, by: 6) { schedule.edited(start + second) }
    schedule.inFront = false
    precondition(wait(schedule) == 121 && schedule.next!.why == .typing)
    // Low power: the writer's words go out as soon, the rest less often.
    schedule.lowPower = true
    precondition(wait(schedule) == 138 && schedule.next!.why == .edited)
    schedule.inFront = true
    schedule.began()
    schedule.ended(SyncStatus(state: .idle), start)
    precondition(wait(schedule) == 300)
    schedule.lowPower = false
    // Typed during a pass: it isn't forgotten when the pass ends.
    schedule.began()
    schedule.edited(start + 2)
    schedule.ended(SyncStatus(state: .idle), start + 3)
    precondition(schedule.hasEdits && wait(schedule) == 22)

    // iCloud said when. Only the writer can ask before that.
    schedule.began()
    schedule.ended(SyncStatus(state: .waiting, retry: 300), start)
    schedule.edited(start + 1)
    precondition(wait(schedule) == 300)
    for reason in [Trigger.timer, .edited, .typing, .leaving, .returned, .opened, .network] { precondition(schedule.mustWait(reason, start + 299)) }
    precondition(!schedule.mustWait(.manual, start + 1) && !schedule.mustWait(.timer, start + 300))
    // Offline: a new connection or a return is worth a try.
    schedule.began()
    schedule.ended(SyncStatus(state: .offline, retry: 900), start)
    precondition(wait(schedule) == 900 && schedule.mustWait(.edited, start + 1))
    for reason in [Trigger.network, .returned, .opened, .leaving, .manual] { precondition(!schedule.mustWait(reason, start + 1)) }
    // The clock ran a year ahead for one pass. That year isn't waited for.
    for retry in [nil, 900.0] {
        schedule = SyncSchedule()
        schedule.ended(SyncStatus(state: retry == nil ? .idle : .waiting, retry: retry), start + 365 * 86_400)
        schedule.edited(start)
        precondition(wait(schedule)! <= 900 && wait(schedule)! > 0, "\(wait(schedule)!)")
        precondition(!schedule.mustWait(.edited, start + 901))
    }
    schedule = SyncSchedule()
    schedule.ended(SyncStatus(state: .waiting, retry: 60), start + 365 * 86_400)
    schedule.looked(start)
    precondition(wait(schedule) == 60)
    // A full iCloud still has news from the others.
    schedule.began()
    schedule.ended(SyncStatus(state: .full, retry: 3600), start)
    precondition(wait(schedule) == 60)
    // Turned off and on again, it still knows how the battery is.
    schedule.lowPower = true
    schedule.reset()
    precondition(schedule.next == nil && schedule.lowPower && schedule.inFront)
    schedule.lowPower = false
    for state in [SyncStatus.State.off, .otherAccount, .otherPlace, .otherLibrary, .zoneLost, .unsupported] {
        schedule.ended(SyncStatus(state: state), start)
        schedule.edited(start)
        precondition(schedule.next == nil, state.rawValue)
    }
}

private func testSyncBuild() {
    // This build has no iCloud, so no runner can come to life by itself.
    precondition(SyncBuild.place == nil)
    for info in [["WordhoardICloud": "off", "WordhoardICloudZone": "Writing"], ["WordhoardICloud": "", "WordhoardICloudZone": "Writing"],
                 ["WordhoardICloud": "Production"], ["WordhoardICloud": "Production", "WordhoardICloudZone": "Other"], [:]] {
        precondition(SyncBuild.place(info) == nil)
    }
    let place = SyncBuild.place(["WordhoardICloud": "Development", "WordhoardICloudZone": "Trial"])
    precondition(place?.environment == "Development" && place?.zone == "Trial" && place?.container == "iCloud.com.simonilincev.wordhoard")
    // The rights an app was signed with, beside what it says it is.
    let rights: [String: Any] = ["com.apple.developer.icloud-container-identifiers": ["iCloud.com.simonilincev.wordhoard"],
                                 "com.apple.developer.icloud-services": ["CloudKit"], "com.apple.developer.icloud-container-environment": "Production"]
    precondition(SyncBuild.allows(rights, CloudPlace()) && !SyncBuild.allows(rights, CloudPlace(environment: "Development")) && !SyncBuild.allows([:], CloudPlace()))
    for name in rights.keys { precondition(!SyncBuild.allows(rights.filter { $0.key != name }, CloudPlace()), name) }
    // Each environment has a trial app with a journal of its own. The real app is none.
    precondition(SyncBuild.trial == nil && SyncBuild.name == "Wordhoard" && TrialJournal(CloudPlace()) == nil)
    let trials = ["Development", "Production"].compactMap { TrialJournal(CloudPlace(environment: $0, zone: "Trial")) }
    precondition(trials.map(\.folder) == ["Wordhoard Trial Dev", "Wordhoard Trial"] && Set(trials.map(\.mark)).count == 2 && !trials.map(\.mark).contains(0))
}

/// A version with another place in iCloud, on a device that was already waiting for something else.
@MainActor
private func testNewPlace(in folder: URL, root: URL) async throws {
    for (pause, first) in [(PauseReason.zoneLost, "choose"), (.otherLibrary, "choose"), (.unsupported, "resume"), (.otherAccount, "now")] {
        let place = folder.appending(component: "runner-place-" + pause.rawValue)
        try FakeCloud.create(place, account: "trial.a1", zone: false)
        let phone = try RunningApp(folder, root, place, "phone")
        func quiet() async throws { while !phone.runner.isQuiet { try await Task.sleep(for: .milliseconds(5)) } }
        try phone.phone.write(tenth, 5)
        _ = await phone.runner.perform("enable")
        try await quiet()
        try syncCheck(FakeCloud.records(place)["day." + tenth] != nil)
        try phone.phone.journal.pause(pause)
        try FakeCloud.change(place) { ($0["account"], $0["records"], $0["zone"]) = ("writing.a1", SyncRecord(), NSNull()) }
        // The button belongs to the earlier question. It only leads to the new one.
        var answer = await phone.runner.perform(first)
        try await quiet()
        if first != "choose" { answer = await phone.runner.perform("status") }
        precondition(answer["state"] as? String == "otherPlace" && answer["failed"] == nil, "\(pause) \(answer)")
        try syncCheck(FakeCloud.records(place).isEmpty && phone.words() == 5)
        // Another copy, and Settings names the last one.
        let earlier = await phone.runner.copy()
        // That one was asked.
        answer = await phone.runner.perform("choose", "place")
        try await quiet()
        let copy = await phone.runner.copy()
        precondition(copy != nil && copy != earlier && (answer["copy"] as? String)?.hasSuffix("/backups/" + copy!.lastPathComponent) == true)
        try FileManager.default.removeItem(at: copy!)
        let status = await phone.runner.perform("status")
        precondition(status["copy"] == nil && status["alone"] as? Bool == true)
        try syncCheck(FakeCloud.records(place)["day." + tenth] != nil && phone.words() == 5 && phone.phone.journal.state().pause == nil, pause.rawValue)
    }
}

/// Somebody else is signed in to iCloud. Whatever he presses, nothing goes into
/// their account before he has said yes to exactly that.
@MainActor
private func testOtherAccount(in folder: URL, root: URL) async throws {
    let buttons: [(PauseReason?, String, String?)] = [(.zoneLost, "choose", "upload"), (.zoneLost, "choose", "combine"), (.otherLibrary, "choose", "combine"),
                                                      (.otherAccount, "choose", "upload"), (nil, "enable", nil), (.zoneLost, "enable", nil)]
    for (number, (pause, action, choice)) in buttons.enumerated() {
        let place = folder.appending(component: "runner-account-\(number)"), what = "\(number) \(action) \(choice ?? "")"
        try FakeCloud.create(place, zone: false)
        let phone = try RunningApp(folder, root, place, "phone")
        func quiet() async throws { while !phone.runner.isQuiet { try await Task.sleep(for: .milliseconds(5)) } }
        try phone.phone.write(tenth, 5)
        _ = await phone.runner.perform("enable")
        try await quiet()
        try syncCheck(FakeCloud.records(place)["day." + tenth] != nil)
        if let pause { try phone.phone.journal.pause(pause) }
        if action == "enable" { _ = await phone.runner.perform("disable") }
        var own = SyncRecord()
        try FakeCloud.change(place) { own = $0; ($0["account"], $0["records"], $0["zone"]) = ("a2", SyncRecord(), NSNull()) }
        func untouched() throws -> Bool {
            var zone = true
            try FakeCloud.change(place) { zone = !($0["zone"] is NSNull) }
            return try !zone && FakeCloud.records(place).isEmpty
        }
        let known = try phone.phone.journal.state()
        // Twice, as after an answer that got lost.
        for _ in 0..<2 {
            let answer = await phone.runner.perform(action, choice)
            try await quiet()
            precondition(answer["state"] as? String == "otherAccount" && answer["failed"] == nil && answer["enabled"] as? Bool == true, "\(what) \(answer)")
            // Not even an empty place for it.
            try syncCheck(untouched() && phone.words() == 5, what)
            let state = try phone.phone.journal.state()
            precondition(state.account == known.account && state.library == known.library && state.token == known.token && state.pause == .otherAccount, what)
        }
        if number % 2 == 0 {
            // "Use this account".
            let answer = await phone.runner.perform("choose", "account")
            try await quiet()
            precondition(answer["failed"] == nil)
            try syncCheck(FakeCloud.records(place)["day." + tenth] != nil && phone.words() == 5 && phone.phone.journal.state().pause == nil, what)
        } else {
            // Or he signs in to his own again, and it goes on there.
            try FakeCloud.change(place) { $0 = own }
            _ = await phone.runner.perform("resume")
            try await quiet()
            try syncCheck(FakeCloud.records(place)["day." + tenth] != nil && phone.words() == 5 && phone.phone.journal.state().account == known.account, what)
        }
    }
}

/// "Up to date with iCloud" is said only when it is so. See statusText in src/sync-ui.ts.
@MainActor
private func testTruth(in folder: URL, root: URL) async throws {
    let place = folder.appending(component: "runner-truth")
    try FakeCloud.create(place, zone: false)
    let mac = try RunningApp(folder, root, place, "mac")
    func claims(_ status: SyncRecord?) -> Bool {
        guard let status else { return false }
        return status["state"] as? String == "idle" && status["waiting"] as? Int == 0 && status["unsent"] == nil && status["unsure"] == nil
    }
    func quiet(_ app: RunningApp) async throws { while !app.runner.isQuiet { try await Task.sleep(for: .milliseconds(5)) } }
    // Changes the goal of the day, as the page does.
    var goal = 300
    func edit(_ app: RunningApp) async throws {
        goal += 1
        let data = try JSONSerialization.data(withJSONObject: ["goal": goal, "date": tenth, "revision": app.phone.entry(tenth)!["revision"]!])
        let reply = app.service.respond(to: Request(method: "PUT", target: "/api/settings", headers: [("Content-Type", "application/json"), ("Content-Length", String(data.count))]), body: data)
        precondition(reply.status == 200)
        while !app.runner.schedule.hasEdits { try await Task.sleep(for: .milliseconds(1)) }
    }
    func inCloud() throws -> Bool { (try FakeCloud.records(place)["day." + tenth]?["envelope"] as? String ?? "").contains("\"goal\":\(goal)") }
    try mac.phone.write(tenth, 5)
    var status = await mac.runner.perform("enable")
    try await quiet(mac)
    status = await mac.runner.perform("status")
    precondition(claims(status) && claims(mac.events.last), "\(status)")

    // The Keychain is locked, so nothing is sent for as long as that lasts. What
    // was written meanwhile is counted.
    try await edit(mac)
    mac.locked.withLock { $0 = true }
    for _ in 0..<2 {
        await mac.runner.pass(.manual)
        status = await mac.runner.perform("status")
        precondition(!claims(status) && status["waiting"] as? Int ?? 0 > 0 && status["state"] as? String == "waiting", "\(status)")
    }
    mac.locked.withLock { $0 = false }
    await mac.runner.pass(.manual)
    status = await mac.runner.perform("status")
    precondition(claims(status), "\(status)")

    // Offline, and the store can neither count nor write down how it went.
    try await edit(mac)
    let database = try SQLite(mac.phone.journal.path)
    for event in ["INSERT", "UPDATE"] {
        try database.run("CREATE TRIGGER no_\(event) BEFORE \(event) ON sync_state WHEN NEW.name IN ('changes','loop') BEGIN SELECT RAISE(ABORT,'test'); END")
    }
    try FakeCloud.add(place, faults: [["device": "mac", "call": "changes", "kind": "offline"]])
    await mac.runner.pass(.manual)
    status = await mac.runner.perform("status")
    precondition(!claims(status) && status["unsent"] as? Bool == true && !claims(mac.events.last), "\(status)")
    for event in ["INSERT", "UPDATE"] { try database.run("DROP TRIGGER no_\(event)") }
    await mac.runner.pass(.manual)
    status = await mac.runner.perform("status")
    precondition(claims(status), "\(status)")
    try syncCheck(inCloud())

    // The journal can't be read at all. Sync isn't off because of that.
    try await edit(mac)
    try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: mac.phone.journal.path)
    await mac.runner.pass(.manual)
    status = await mac.runner.perform("status")
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: mac.phone.journal.path)
    precondition(!claims(status) && status["enabled"] as? Bool == true && !claims(mac.events.last) && mac.events.last?["enabled"] as? Bool == true, "\(status)")
    await mac.runner.pass(.manual)

    // A pass begins while somebody asks, and then it takes its time.
    for round in 0..<30 {
        try await edit(mac)
        mac.held.withLock { $0 = true }
        var answers = [SyncRecord]()
        let asked = (0..<4).map { number in Task {
            for _ in 0..<(round + number) % 5 { await Task.yield() }
            answers.append(await mac.runner.perform("status"))
        } }
        let pass = Task { await mac.runner.pass(.timer) }
        for ask in asked { await ask.value }
        precondition(!answers.contains(where: claims) && answers.allSatisfy { $0["unsent"] as? Bool == true }, "\(round) \(answers)")
        // Also once the pass is on its way.
        status = await mac.runner.perform("status")
        precondition(status["unsent"] as? Bool == true, "\(status)")
        mac.held.withLock { $0 = false }
        _ = await pass.value
        try await quiet(mac)
        precondition(claims(mac.events.last))
        try syncCheck(inCloud())
    }

    // Ended a moment after he typed. The app that is opened next has not looked
    // yet, and it doesn't know what the last one had sent.
    try await edit(mac)
    let next = try RunningApp(folder, root, place, "mac", again: mac.phone)
    status = await next.runner.perform("status")
    precondition(!claims(status) && status["unsure"] as? Bool == true, "\(status)")
    next.held.withLock { $0 = true }
    next.runner.pageOpened()
    while next.events.last?["state"] as? String != "syncing" { try await Task.sleep(for: .milliseconds(5)) }
    precondition(next.events.allSatisfy { !claims($0) })
    next.held.withLock { $0 = false }
    try await quiet(next)
    precondition(claims(next.events.last), "\(next.events.last ?? [:])")
    try syncCheck(inCloud())
}

@MainActor
private func testRunner(in folder: URL, root: URL) async throws {
    let place = folder.appending(component: "runner-cloud")
    try FakeCloud.create(place, zone: false)
    let mac = try RunningApp(folder, root, place, "mac"), phone = try RunningApp(folder, root, place, "phone")
    func fault(_ call: String, _ kind: String, _ data: SyncRecord = [:], device: String = "mac") throws {
        try FakeCloud.add(place, faults: [["device": device, "call": call, "kind": kind, "data": data]])
    }
    func put(_ app: RunningApp, _ path: String, _ body: SyncRecord) throws -> Int {
        let data = try JSONSerialization.data(withJSONObject: body)
        return app.service.respond(to: Request(method: "PUT", target: path, headers: [("Content-Type", "application/json"), ("Content-Length", String(data.count))]), body: data).status
    }
    func eventually(_ what: String, _ condition: @MainActor () throws -> Bool) async throws {
        for _ in 0..<1000 {
            if try condition() { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        preconditionFailure(what)
    }

    // The app has asked for nothing: no pass, no cloud, no news.
    precondition(SyncRunner(mac.service, page: .init(merge: { nil }, send: { _ in })) == nil)
    try mac.phone.write(tenth, 5)
    let off = await mac.runner.pass(.opened), silent = await mac.runner.perform("status")
    precondition(off == nil && mac.events.isEmpty && silent["state"] as? String == "off")
    try syncCheck(FakeCloud.records(place).isEmpty)

    // Every reason why it can't be turned on, by name. Nothing has changed then.
    for (call, kind, reason) in [("account", "offline", "offline"), ("account", "unsupported", "unsupported"), ("prepare", "noReply", "offline")] {
        // Without an answer it asks once more.
        for _ in 0..<(kind == "noReply" ? 2 : 1) { try fault(call, kind) }
        let answer = await mac.runner.perform("enable")
        precondition(answer["failed"] as? String == reason && answer["enabled"] as? Bool == false, "\(answer)")
        try FakeCloud.clearFaults(place)
    }
    try FakeCloud.change(place) { $0["account"] = NSNull() }
    var answer = await mac.runner.perform("enable")
    precondition(answer["failed"] as? String == "signedOut" && answer["enabled"] as? Bool == false)
    try FakeCloud.change(place) { $0["account"] = "a1" }
    // No copy, no sync.
    let backups = mac.phone.folder.appending(component: "backups")
    if FileManager.default.fileExists(atPath: backups.path) { try FileManager.default.moveItem(at: backups, to: mac.phone.folder.appending(component: "moved")) }
    try Data().write(to: backups)
    answer = await mac.runner.perform("enable")
    precondition(answer["failed"] as? String == "backup" && answer["enabled"] as? Bool == false, "\(answer)")
    try FileManager.default.removeItem(at: backups)

    // Turned on. The page hears it, and the writing goes out.
    answer = await mac.runner.perform("enable")
    precondition(answer["failed"] == nil && answer["enabled"] as? Bool == true, "\(answer)")
    try await eventually("sent") { try FakeCloud.records(place)["day." + tenth] != nil && mac.states.last == "idle" }
    precondition(mac.states.contains("syncing"))
    precondition(mac.runner.schedule.next?.why == .timer)
    try await eventually("quiet") { mac.runner.isQuiet }
    let count = mac.events.count
    await mac.runner.pass(.timer)
    // A pass that finds nothing says so once, and doesn't repeat itself.
    precondition(mac.events.count <= count + 2)

    // The other device. Without a page the writing waits, and says how much.
    answer = await phone.runner.perform("enable")
    precondition(answer["enabled"] as? Bool == true)
    try await eventually("arrived") { phone.events.last?["ready"] as? Int ?? 0 > 0 && phone.states.last == "waiting" }
    try syncCheck(phone.phone.entry(tenth) == nil)
    phone.follow(mac)
    let status = await phone.runner.pass(.returned)
    precondition(status?.state == .idle)
    try syncCheck(phone.words() == 5)

    // What the page stores starts the clock. Closing a note doesn't.
    precondition(!mac.runner.schedule.hasEdits)
    try syncCheck(put(mac, "/api/sync/notes/4a7b315f-70de-4b87-912d-000000000009", ["closed": true]) == 200)
    try await Task.sleep(for: .milliseconds(30))
    precondition(!mac.runner.schedule.hasEdits)
    try syncCheck(put(mac, "/api/settings", ["goal": 300, "date": tenth, "revision": mac.phone.entry(tenth)!["revision"]!]) == 200, "goal")
    try await eventually("edited") { mac.runner.schedule.hasEdits }
    precondition(mac.runner.schedule.next?.why == .edited)
    // The page can say that these words haven't gone yet.
    answer = await mac.runner.perform("status")
    precondition(answer["unsent"] as? Bool == true)
    // Leaving sends it.
    await mac.runner.left()
    answer = await mac.runner.perform("status")
    precondition(answer["unsent"] == nil)
    precondition(!mac.runner.schedule.hasEdits && mac.runner.schedule.next == nil)
    // Until that pass is over, or it could take the fault meant for the next one.
    let heard = mac.states.count
    mac.runner.returned()
    try await eventually("returned") { mac.runner.isQuiet && mac.states.count > heard && mac.states.last == "idle" && mac.runner.schedule.next != nil }

    // Offline, writing on, and back.
    try mac.phone.write(tenth, 6)
    try fault("changes", "offline")
    let offline = await mac.runner.pass(.timer)
    precondition(offline?.state == .offline && mac.states.last == "offline")
    let again = await mac.runner.pass(.timer)
    precondition(again == nil)
    mac.runner.reach(false)
    mac.runner.reach(true)
    try await eventually("back") { mac.runner.isQuiet && mac.states.last == "idle" }
    await phone.runner.pass(.manual)
    try syncCheck(phone.words() == 6)

    // iCloud names a time. Nobody has to do anything for the next try.
    try fault("changes", "retry", ["after": 1.0])
    let told = await mac.runner.pass(.timer)
    precondition(told?.state == .waiting && told?.retry == 1 && mac.states.last == "waiting")
    // The page can say when, instead of calling itself up to date.
    let rests = mac.phone.journal.clock.now() + 1
    precondition(mac.events.last?["again"] as? Int == Int(rests.timeIntervalSince1970 * 1000))
    // The timer is early by the clock of this device. It asks nothing yet, and comes again.
    try await Task.sleep(for: .milliseconds(1300))
    precondition(mac.runner.isQuiet && mac.states.last == "waiting")
    mac.phone.later(1)
    try await eventually("by itself") { mac.runner.isQuiet && mac.states.last == "idle" }
    precondition(mac.events.last?["again"] == nil)

    // The journal can't be opened at the moment of the next try. There is another one a minute later.
    let shut = mac.phone.folder.appending(component: "journal.sqlite3").path
    try fault("changes", "retry", ["after": 1.0])
    _ = await mac.runner.pass(.timer)
    mac.phone.later(1)
    try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: shut)
    try await Task.sleep(for: .milliseconds(1300))
    try await eventually("tried") { mac.runner.isQuiet }
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: shut)
    let retry = mac.runner.schedule.next, moment = mac.phone.journal.clock.now()
    precondition(retry?.why == .timer && retry!.at > moment + 50 && mac.states.last == "waiting")
    await mac.runner.pass(.manual)

    // The Keychain is locked: nothing may go out under a name that isn't sure.
    let seq = try sequence(place)
    try mac.phone.write(tenth, 7)
    mac.locked.withLock { $0 = true }
    let locked = await mac.runner.pass(.manual)
    precondition(locked?.state == .waiting)
    try syncCheck(sequence(place) == seq)
    mac.locked.withLock { $0 = false }
    await mac.runner.pass(.manual)
    try syncCheck(sequence(place) > seq)

    // The page stores its answer after the pass has gone on without it. What it
    // combined goes out soon, and not only with the next look a minute later.
    try await eventually("still") { phone.runner.isQuiet }
    precondition(phone.runner.schedule.next!.at.timeIntervalSince(phone.phone.journal.clock.now()) > 50)
    try syncCheck(put(phone, "/api/sync/apply", ["answers": ["first": "combine"]]) == 200)
    try await eventually("late") { phone.runner.schedule.next!.at.timeIntervalSince(phone.phone.journal.clock.now()) < 5 }

    // A page that never answers doesn't hold up leaving for long.
    phone.merge = { try? await Task.sleep(for: .seconds(60)); return "applied" }
    let clock = ContinuousClock(), begin = clock.now
    await phone.runner.left()
    precondition(clock.now - begin < .seconds(12))
    try syncCheck(phone.words() == 6)
    phone.follow(mac)
    await phone.runner.pass(.manual)
    try syncCheck(phone.words() == 7)

    // Somebody else signs in, and he signs in again. Nothing goes to the other account.
    try FakeCloud.change(place) { $0["account"] = "a2" }
    try mac.phone.write(tenth, 8)
    let before = try sequence(place)
    await mac.runner.accountChanged()
    precondition(mac.states.last == "otherAccount" && mac.runner.schedule.next == nil)
    // Asked again, iCloud still says somebody else. The page hears nothing new.
    let heardNow = mac.events.count
    await mac.runner.accountChanged()
    precondition(mac.events.count == heardNow)
    // No answer the second time: the writing here still waits for its own account.
    try fault("account", "other", ["account": "a2"])
    try fault("account", "offline")
    answer = await mac.runner.perform("resume")
    precondition(answer["state"] as? String == "otherAccount", "\(answer)")
    try syncCheck(mac.phone.journal.state().pause == .otherAccount)
    try FakeCloud.clearFaults(place)
    answer = await mac.runner.perform("resume")
    precondition(answer["state"] as? String == "otherAccount")
    try syncCheck(sequence(place) == before)
    try FakeCloud.change(place) { $0["account"] = "a1" }
    await mac.runner.accountChanged()
    precondition(mac.states.last == "idle", "\(mac.states)")
    try syncCheck(sequence(place) > before)

    // iCloud's security was reset. Everything waits until he presses "Upload it
    // again", and then the writing is in iCloud as before.
    try FakeCloud.change(place) { $0["zone"] = NSNull(); $0["loss"] = "keychainReset"; $0["records"] = SyncRecord() }
    for device in [mac, phone] {
        await device.runner.pass(.manual)
        precondition(device.states.last == "zoneLost")
    }
    // Without a clear answer from iCloud he hears so, and it can be pressed again.
    for (call, kind, reason) in [("check", "offline", "offline"), ("delete", "never", "offline"), ("delete", "lost", "offline"), ("prepare", "offline", "offline")] {
        try fault(call, kind)
        answer = await mac.runner.perform("choose", "upload")
        precondition(answer["failed"] as? String == reason && answer["state"] as? String == "zoneLost", "\(call) \(answer)")
    }
    answer = await mac.runner.perform("choose", "upload")
    precondition(answer["failed"] == nil && answer["enabled"] as? Bool == true, "\(answer)")
    try await eventually("uploaded again") { try mac.runner.isQuiet && FakeCloud.records(place)["day." + tenth] != nil }
    let uploaded = try sequence(place)
    answer = await phone.runner.perform("choose", "upload")
    precondition(answer["failed"] == nil, "\(answer)")
    try await eventually("joined again") { phone.runner.isQuiet }
    if (phone.events.last?["question"] as? SyncRecord)?["kind"] as? String == "first" {
        _ = try phone.phone.journal.apply(Data(#"{"answers":{"first":"combine"}}"#.utf8))
        await phone.runner.pass(.manual)
    }
    try syncCheck(sequence(place) >= uploaded && FakeCloud.records(place)["day." + tenth] != nil)
    precondition(phone.states.last == "idle", "\(phone.states.suffix(5))")
    // The two have the same words now.
    await mac.runner.pass(.manual)
    await phone.runner.pass(.manual)
    try syncCheck(phone.words() == mac.words() && mac.words() == 8)

    // A manuscript that can't be read here stays out of iCloud. Settings names it.
    let book = "64f81d73-dff9-4442-8ab3-60913d25cb5d", chapter = "a35466c2-8db4-48ef-bcdb-c825017b8648"
    try phone.phone.saveBook(book, [(chapter, "Rain.")])
    func rename(_ id: String) throws { try SQLite(phone.phone.journal.path).run("UPDATE projects SET body=json_set(body,'$.id',?) WHERE id=?", [id, book]) }
    try rename("damaged")
    await phone.runner.pass(.manual)
    func unread() -> [String] { (phone.events.last?["stopped"] as? [SyncRecord] ?? []).filter { $0["why"] as? String == "unread" }.map { $0["name"] as! String } }
    precondition(unread().contains("book." + book), "\(phone.events.last ?? [:])")
    try syncCheck(FakeCloud.records(place)["book." + book] == nil)
    try rename(book)
    await phone.runner.pass(.manual)
    precondition(unread() == [], "\(phone.events.last ?? [:])")
    try syncCheck(FakeCloud.records(place)["book." + book] != nil)

    // Off: every word stays, and nothing starts by itself any more.
    answer = await mac.runner.perform("disable")
    precondition(answer["enabled"] as? Bool == false && mac.runner.schedule.next == nil)
    try syncCheck(mac.words() == 8)

    // Files alone, without iCloud.
    let first = try RunningApp(folder, root, place, "first"), second = try RunningApp(folder, root, place, "second")
    try first.phone.write(tenth, 9)
    second.follow(first)
    let (file, left) = try await first.runner.handoff()
    precondition(left.isEmpty)
    let waits = try await second.runner.take(file)
    precondition(waits == 0)
    try syncCheck(second.words() == 9)
}
