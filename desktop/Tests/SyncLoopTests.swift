import Foundation
import os

private let bookID = "64f81d73-dff9-4442-8ab3-60913d25cb5d", one = "a35466c2-8db4-48ef-bcdb-c825017b8648", two = "4a7b315f-70de-4b87-912d-46ea36520370"
private let tenth = "2027-01-10"

/// A device with the loop. Its page takes what only the other one has, or isn't there.
private final class Synced: @unchecked Sendable {
    let phone: SyncPhone, loop: SyncLoop, cloud: FakeCloud
    private let page: OSAllocatedUnfairLock<SyncPhone?>
    private let calls = OSAllocatedUnfairLock(initialState: 0)
    let losesAnswer = OSAllocatedUnfairLock(initialState: false)

    init(_ folder: URL, _ root: URL, _ cloud: URL, _ name: String, secondTry: Duration? = nil) throws {
        let phone = try SyncPhone(folder, root), page = OSAllocatedUnfairLock<SyncPhone?>(initialState: nil), calls = self.calls, losesAnswer = self.losesAnswer
        (self.phone, self.page, self.cloud) = (phone, page, FakeCloud(folder: cloud, device: name))
        loop = SyncLoop(store: phone.journal, cloud: self.cloud, clock: phone.journal.clock, secondTry: secondTry) {
            calls.withLock { $0 += 1 }
            guard let other = page.withLock({ $0 }) else { return .noPage }
            switch try? phone.bring(from: other) {
            case .applied: return losesAnswer.withLock { $0 } ? .busy : .applied
            case .refused(let reason): return .refused(reason)
            case .stale, nil: return .busy
            }
        }
    }
    var asked: Int { calls.withLock { $0 } }
    func follow(_ other: Synced?) { page.withLock { $0 = other?.phone } }
    func turnOn() async throws { try await loop.turnOn(writer: phone.writer) }
    @discardableResult func sync(_ expected: SyncStatus.State = .idle, _ reason: Trigger = .timer, line: UInt = #line) async -> SyncStatus {
        let status = await loop.run(reason)
        precondition(status.state == expected, "\(status)", line: line)
        return status
    }
    func words() throws -> Int { try phone.entry(tenth)?["pageWords"] as? Int ?? 0 }
}

func testSyncLoop(in folder: URL, root: URL) async throws {
    try await testCloudCases()
    let files = folder.appending(component: "clouds")
    func start(_ name: String, account: String? = "a1", capacity: Int? = nil) async throws -> (Synced, Synced, URL) {
        let cloud = files.appending(component: name)
        try FakeCloud.create(cloud, account: account, zone: false, capacity: capacity)
        let mac = try Synced(folder, root, cloud, "mac"), phone = try Synced(folder, root, cloud, "phone")
        phone.follow(mac)
        mac.follow(phone)
        return (mac, phone, cloud)
    }
    func fault(_ cloud: URL, _ call: String, _ kind: String, _ data: SyncRecord = [:], device: String = "mac") throws {
        try FakeCloud.add(cloud, faults: [["device": device, "call": call, "kind": kind, "data": data]])
    }

    // The ordinary way: turn on, send, turn on elsewhere, receive.
    let (mac, phone, cloud) = try await start("plain")
    await mac.sync(.off)
    try mac.phone.write(tenth, 5)
    try mac.phone.saveBook(bookID, [(one, "The bus was late."), (two, "Rain.")])
    try await mac.turnOn()
    try syncCheck(FakeCloud.records(cloud).isEmpty)
    await mac.sync()
    let count = try FakeCloud.records(cloud).count
    precondition(count >= 6)
    try await phone.turnOn()
    // No page: the rows wait, and nothing is sent.
    phone.follow(nil)
    await phone.sync(.waiting)
    try syncCheck(FakeCloud.records(cloud).count == count && phone.phone.entry(tenth) == nil)
    phone.follow(mac)
    await phone.sync()
    try syncCheck(phone.words() == 5 && FakeCloud.records(cloud).count == count)
    let summary = try await mac.cloud.summary()
    precondition(summary == (1, 1))
    // The page stored everything and lost the answer. What was written here goes out all the same.
    try mac.phone.write("2027-01-07", 4, key: "4a7b315f-70de-4b87-912d-000000000007")
    await mac.sync()
    try phone.phone.write("2027-01-06", 3, key: "4a7b315f-70de-4b87-912d-000000000006")
    phone.losesAnswer.withLock { $0 = true }
    await phone.sync()
    phone.losesAnswer.withLock { $0 = false }
    try syncCheck(FakeCloud.records(cloud)["day.2027-01-06"] != nil && phone.phone.entry("2027-01-07") != nil)
    await mac.sync()
    await phone.sync()
    await mac.sync()
    // Until quiet: another pass asks for nothing and sends nothing.
    let asked = phone.asked, seq = try sequence(cloud)
    await mac.sync()
    await phone.sync()
    try syncCheck(sequence(cloud) == seq && phone.asked == asked)

    // Many reasons at once make one pass, and one more.
    try mac.phone.write(tenth, 6)
    let running = mac
    await withTaskGroup(of: Void.self) { group in for _ in 0..<20 { group.addTask { _ = await running.loop.run(.edited) } } }
    try syncCheck(mac.phone.count("sync_sent") == 0)
    await phone.sync()
    try syncCheck(phone.words() == 6)

    // The answers a save can have. Each time it arrives once, and nothing is left over.
    var words = 6
    for kind in ["lost", "ghost", "never", "noReply", "retry", "changed", "late"] {
        words += 1
        try mac.phone.write(tenth, words)
        try fault(cloud, "save", kind, kind == "changed" ? ["names": ["day." + tenth]] : [:])
        let status = await mac.loop.run(.timer)
        if ["ghost", "changed"].contains(kind) { precondition(status.state == .idle, "\(kind) \(status)") }
        else {
            precondition(status.retry == (kind == "retry" ? 30 : 60) && status.state == (kind == "retry" ? .waiting : .offline), "\(kind) \(status)")
            // The upload may still arrive, so it is remembered.
            try syncCheck(mac.phone.count("sync_sent") > 0)
            // He writes on in the meantime.
            words += 1
            try mac.phone.write(tenth, words)
            try FakeCloud.deliverLate(cloud)
            await mac.sync()
        }
        try syncCheck(mac.phone.count("sync_sent") == 0, kind)
        await phone.sync()
        try syncCheck(phone.words() == words && mac.words() == words, kind)
    }

    // Offline: 1, 2, 5, then 15 minutes. Everything local goes on.
    for wait in [60.0, 120, 300, 900, 900] {
        try fault(cloud, "changes", "offline")
        let status = await mac.sync(.offline)
        precondition(status.retry == wait, "\(status)")
        words += 1
        try mac.phone.write(tenth, words)
    }
    await mac.sync()
    // A page at a time, and one that breaks off in the middle.
    try mac.phone.saveBook(bookID, (0..<12).map { (String(format: "4a7b315f-70de-4b87-912d-%012d", $0), "Line \($0)") } + [(one, "The bus was late."), (two, "Rain.")])
    await mac.sync()
    try fault(cloud, "changes", "slow", ["size": 5], device: "phone")
    try fault(cloud, "changes", "offline", device: "phone")
    let before = phone.asked
    await phone.sync(.offline)
    try syncCheck(phone.asked == before && phone.phone.count("sync_inbox") > 0)
    try syncCheck(SyncRecords.chapters(phone.phone.project(bookID)!).count == 2)
    await phone.sync()
    try syncCheck(SyncRecords.chapters(phone.phone.project(bookID)!).count == 14)

    // Records that can't be read, for a while and for longer.
    words += 1
    try mac.phone.write(tenth, words)
    await mac.sync()
    let day = "day." + tenth
    try fault(cloud, "changes", "failed", ["names": [day]], device: "phone")
    await phone.sync()
    try syncCheck(phone.words() == words)
    words += 1
    try mac.phone.write(tenth, words)
    await mac.sync()
    for _ in 0..<3 { try fault(cloud, "changes", "failed", ["names": [day]], device: "phone") }
    for _ in 0..<4 { try fault(cloud, "fetch", "failed", ["names": [day]], device: "phone") }
    try phone.phone.write("2027-01-09", 2, key: two)
    await phone.sync(.idle)
    // The page is still the old one, and it isn't sent over the one that can't be read.
    try syncCheck(phone.words() == words - 1 && phone.phone.count("sync_inbox") >= 1)
    try syncCheck(mac.phone.count("sync_inbox") == 0)
    try FakeCloud.clearFaults(cloud)
    await phone.sync()
    try syncCheck(phone.words() == words)

    // An old token: everything again, and no question for the page about what it has.
    try fault(cloud, "changes", "tokenExpired", device: "phone")
    let known = phone.asked
    await phone.sync()
    try syncCheck(phone.asked == known && phone.phone.count("sync_inbox") == 0)

    // Reported deleted: kept here, and sent again as a new record.
    await mac.sync()
    try FakeCloud.change(cloud) { cloud in
        var records = cloud["records"] as! [String: SyncRecord]
        let seq = (cloud["seq"] as! Int) + 1
        records[day] = ["deleted": true, "seq": seq]
        cloud["records"] = records
        cloud["seq"] = seq
    }
    await mac.sync()
    try syncCheck(mac.words() == words && FakeCloud.records(cloud)[day] != nil)
    await phone.sync()
    try syncCheck(phone.words() == words)

    // A record iCloud won't take holds back only what belongs to it.
    words += 1
    try mac.phone.write(tenth, words)
    try mac.phone.saveBook(bookID, [(one, "The bus was very late."), (two, "Rain.")])
    try fault(cloud, "save", "rejected", ["names": [day]])
    await mac.sync()
    await phone.sync()
    try syncCheck(phone.words() == words - 1 && SyncRecords.chapters(phone.phone.project(bookID)!).count == 2)
    try syncCheck(mac.phone.journal.syncStatus()["rejected"] as? [String] == [day])
    words += 1
    try mac.phone.write(tenth, words)
    await mac.sync()
    await phone.sync()
    try syncCheck(phone.words() == words && mac.phone.journal.syncStatus()["rejected"] == nil)

    // Too large in one piece: half, through a group.
    try mac.phone.saveBook(bookID, (0..<30).map { (String(format: "4a7b315f-70de-4b87-912d-%012d", $0), "Line \($0)") } + [(one, "Late."), (two, "Rain.")])
    for _ in 0..<4 { try fault(cloud, "save", "tooLarge") }
    await mac.sync()
    try syncCheck(FakeCloud.records(cloud).keys.contains { $0.hasPrefix("group.") } && mac.phone.count("sync_sent") == 0)
    await phone.sync()
    try syncCheck(SyncRecords.chapters(phone.phone.project(bookID)!).count == 32)

    // Too large even by itself: it stays here, and the others go on.
    try mac.phone.write("2027-01-04", 900, key: "1c5a2f0e-8f4d-4c55-9f0c-3a5b6f1d2e01")
    try mac.phone.write("2027-01-08", 4, key: "1c5a2f0e-8f4d-4c55-9f0c-3a5b6f1d2e02")
    try FakeCloud.change(cloud) { $0["largest"] = 4000 }
    for _ in 0..<4 { _ = await mac.loop.run(.timer) }
    try syncCheck(mac.phone.journal.syncStatus()["rejected"] as? [String] == ["day.2027-01-04"])
    try syncCheck(FakeCloud.records(cloud)["day.2027-01-08"] != nil && FakeCloud.records(cloud)["day.2027-01-04"] == nil)
    try syncCheck(mac.phone.count("sync_sent") == 0)

    try await testAccounts(start, fault)
    try await testFull(start)
    try await testWaiting(start, fault)
    try await testLateAnswers(start, fault)
}

func sequence(_ cloud: URL) throws -> Int {
    (SyncRecords.parse(try Data(contentsOf: cloud.appending(component: "cloud.json")))!["seq"] as! Int)
}

private typealias Start = (String, String?, Int?) async throws -> (Synced, Synced, URL)
private typealias Fault = (URL, String, String, SyncRecord, String) throws -> Void

private func testAccounts(_ start: Start, _ fault: Fault) async throws {
    // Another person signs in. Nothing is asked of their iCloud, and nothing sent.
    var (mac, phone, cloud) = try await start("accounts", "a1", nil)
    try mac.phone.write(tenth, 5)
    try await mac.turnOn()
    await mac.sync()
    try mac.phone.write(tenth, 6)
    let seq = try sequence(cloud)
    // At the start of a pass, and between the last look and the save.
    try FakeCloud.add(cloud, faults: [["device": "mac", "call": "account", "kind": "other", "data": ["account": "a2"]]])
    await mac.sync(.otherAccount)
    try syncCheck(sequence(cloud) == seq && mac.phone.count("sync_sent") == 0)
    await mac.sync(.otherAccount)
    try mac.phone.journal.pause(nil)
    let first = OSAllocatedUnfairLock(initialState: true)
    let swapped = cloud
    Checkpoint.reached = { name in
        if name == "loop.written", first.withLock({ let old = $0; $0 = false; return old }) {
            try! FakeCloud.change(swapped) { $0["account"] = "a2" }
        }
    }
    await mac.sync(.otherAccount)
    Checkpoint.reached = nil
    try syncCheck(sequence(cloud) == seq && mac.phone.count("sync_sent") > 0)
    // His own account again: the same journal goes on.
    try FakeCloud.change(cloud) { $0["account"] = "a1" }
    try mac.phone.journal.pause(nil)
    // Somebody signs in while the save is on its way, and it ends up with them.
    // It must not count as sent.
    let late = OSAllocatedUnfairLock(initialState: true)
    nonisolated(unsafe) let own = try FakeCloud.records(cloud)
    Checkpoint.reached = { name in
        if name == "loop.saved", late.withLock({ let old = $0; $0 = false; return old }) {
            try! FakeCloud.change(swapped) { $0["account"] = "a2"; $0["records"] = own }
        }
    }
    await mac.sync(.otherAccount)
    Checkpoint.reached = nil
    try syncCheck(mac.phone.count("sync_sent") > 0)
    try FakeCloud.change(cloud) { $0["account"] = "a1" }
    try mac.phone.journal.pause(nil)
    await mac.sync()
    try syncCheck(FakeCloud.records(cloud)["day." + tenth]?["tag"] as? String != own["day." + tenth]?["tag"] as? String)
    try syncCheck(sequence(cloud) > seq && mac.phone.count("sync_sent") == 0)

    // Signed out is a state like offline. A sign-in lost during a save is no answer.
    try mac.phone.write(tenth, 7)
    try FakeCloud.change(cloud) { $0["account"] = NSNull() }
    await mac.sync(.signedOut)
    try syncCheck(mac.phone.journal.state().pause == nil)
    try FakeCloud.change(cloud) { $0["account"] = "a1" }
    await mac.sync()
    try await phone.turnOn()
    await phone.sync()
    try syncCheck(phone.words() == 7)

    // The zone is gone, for each reason. Both keep their writing and wait for an answer.
    for loss in ["notFound", "keychainReset", "deletedByUser"] {
        try FakeCloud.change(cloud) { $0["zone"] = NSNull(); $0["loss"] = loss; $0["records"] = SyncRecord() }
        try mac.phone.write(tenth, 8)
        await mac.sync(.zoneLost)
        await mac.sync(.zoneLost)
        try syncCheck(mac.words() == 8 && FakeCloud.records(cloud).isEmpty)
        try mac.phone.journal.pause(nil)
    }
    // Sync was off meanwhile, and turning it on makes the zone again. It is
    // empty, so nothing here may count as sent. Nor on a device that never knew.
    try mac.phone.journal.disable()
    try await mac.turnOn()
    for _ in 0..<2 {
        await mac.sync(.zoneLost)
        await phone.sync(.zoneLost)
        for device in [mac, phone] {
            try syncCheck(device.phone.journal.syncStatus()["state"] as? String == "zoneLost" && device.phone.journal.state().token == nil)
            try device.phone.journal.pause(nil)
        }
    }
    try syncCheck(mac.words() == 8 && FakeCloud.records(cloud).isEmpty)
    // Upload again makes a new library. The other device asks before it joins.
    try mac.phone.journal.pause(.zoneLost)
    try await mac.loop.startAgain(.upload)
    await mac.sync()
    try syncCheck(FakeCloud.records(cloud)["day." + tenth] != nil)
    // Everybody's parts go up again, or the words of the others would be lost.
    try syncCheck(FakeCloud.records(cloud).keys.filter { $0.hasPrefix("part.") }.count == mac.phone.count("sync_part"))
    try phone.phone.write(tenth, 3)
    await phone.sync(.otherLibrary)
    try syncCheck(phone.words() == 3)

    // An empty account on one side and writing on both: he is asked first.
    let fresh = try await start("both", "a1", nil)
    (mac, phone, cloud) = fresh
    try mac.phone.write(tenth, 5)
    try phone.phone.write("2027-01-09", 4, key: two)
    try await mac.turnOn()
    await mac.sync()
    try await phone.turnOn()
    await phone.sync(.ask)
    let question = try phone.phone.journal.syncStatus()["question"] as? SyncRecord
    precondition(question?["kind"] as? String == "first" && (question?["together"] as? SyncRecord)?["days"] as? Int == 2, "\(question ?? [:])")
    try syncCheck(phone.phone.entry(tenth) == nil && FakeCloud.records(cloud)["day.2027-01-09"] == nil)
    _ = try phone.phone.journal.apply(Data(#"{"answers":{"first":"combine"}}"#.utf8))
    await phone.sync()
    await mac.sync()
    try syncCheck(phone.words() == 5 && mac.phone.entry("2027-01-09") != nil)
}

private func testFull(_ start: Start) async throws {
    // Storage fills in the middle of a large upload.
    let (mac, phone, cloud) = try await start("full", "a1", 150_000)
    try mac.phone.saveBook(bookID, (0..<250).map { (String(format: "4a7b315f-70de-4b87-912d-%012d", $0), "Line \($0)") })
    try await mac.turnOn()
    let status = await mac.sync(.full)
    precondition(status.retry == 3600)
    let half = try FakeCloud.records(cloud)
    precondition(half.count > 100 && half.count < 250 && !half.keys.contains { $0.hasPrefix("book.") }, "\(half.count)")
    // Receivers wait for the rest, and lose nothing by it.
    try await phone.turnOn()
    await phone.sync()
    try syncCheck(phone.phone.project(bookID) == nil && phone.phone.count("sync_inbox") > 100)
    // Not tried again before the hour is over. He can go on writing.
    let seq = try sequence(cloud)
    try mac.phone.write(tenth, 3)
    try FakeCloud.change(cloud) { $0["capacity"] = 10_000_000 }
    await mac.sync(.full)
    try syncCheck(sequence(cloud) == seq)
    mac.phone.later(3601)
    await mac.sync()
    try syncCheck(FakeCloud.records(cloud).keys.filter { $0.hasPrefix("group.") }.count == 1)
    await phone.sync()
    try syncCheck(SyncRecords.chapters(phone.phone.project(bookID)!).count == 250 && phone.words() == 3)
}

private func testWaiting(_ start: Start, _ fault: Fault) async throws {
    // A newer app writes here too. Nothing goes out, everything comes in and waits.
    let (mac, phone, cloud) = try await start("newer", "a1", nil)
    try mac.phone.write(tenth, 5)
    try await mac.turnOn()
    await mac.sync()
    try await phone.turnOn()
    await phone.sync()
    func store(_ name: String, _ change: (inout SyncRecord) -> Void) throws {
        try FakeCloud.change(cloud) { cloud in
            var records = cloud["records"] as! [String: SyncRecord]
            var envelope = SyncRecords.parse((records[name] ?? records["day." + tenth]!)["envelope"] as! String)!
            change(&envelope)
            let seq = (cloud["seq"] as! Int) + 1
            records[name] = ["kind": SyncRecords.kind(name), "format": 1, "envelope": try SyncRecords.json(envelope), "tag": "m-\(seq)", "seq": seq]
            cloud["records"] = records
            cloud["seq"] = seq
        }
    }
    // An unknown kind waits by itself. Sending goes on.
    try store("mood.2027") { _ in }
    // So does damage in one record.
    try store("day.2027-01-08") { $0["trail"] = "torn" }
    try phone.phone.write(tenth, 6)
    await phone.sync()
    try syncCheck(phone.phone.query("SELECT name||held FROM sync_inbox ORDER BY name") == ["day.2027-01-08damaged", "mood.2027format"])
    await mac.sync()
    try syncCheck(mac.words() == 6)
    let seq = try sequence(cloud)
    try store("day." + tenth) { $0["format"] = 2; $0["n"] = 9 }
    try phone.phone.write(tenth, 7)
    await phone.sync(.update)
    try syncCheck(sequence(cloud) == seq + 1 && phone.words() == 7)
    try syncCheck(phone.phone.journal.syncStatus()["state"] as? String == "update")
}

private func testLateAnswers(_ start: Start, _ fault: Fault) async throws {
    // A save waits for its answer as long as it likes. Saving here doesn't.
    let (mac, phone, cloud) = try await start("held", "a1", nil)
    try mac.phone.write(tenth, 5)
    try await mac.turnOn()
    await mac.sync()
    for (call, kind) in [("save", "held"), ("changes", "held"), ("account", "held")] {
        try fault(cloud, call, kind, ["until": "go-" + call], "mac")
        try mac.phone.write(tenth, 6)
        let loop = mac.loop
        async let status = loop.run(.timer)
        for _ in 0..<2000 {
            let left = SyncRecords.parse(Data("{\"f\":".utf8) + (try Data(contentsOf: cloud.appending(component: "faults.json"))) + Data("}".utf8))!["f"] as! [Any]
            if left.isEmpty { break }
            try await Task.sleep(for: .milliseconds(2))
        }
        let clock = ContinuousClock(), begin = clock.now
        for n in 7...20 { try mac.phone.write(tenth, n) }
        precondition(clock.now - begin < .seconds(5))
        try Data().write(to: cloud.appending(component: "go-" + call))
        let done = await status
        precondition(done.state == .idle, "\(done)")
        await mac.sync()
        try syncCheck(mac.words() == 20 && mac.phone.count("sync_sent") == 0)
        try mac.phone.write(tenth, 5)
        await mac.sync()
    }
    try await phone.turnOn()
    await phone.sync()
    try syncCheck(phone.words() == 5)
}

/// Scripted cases that every fake iCloud has to pass, whatever it is written in.
private func testCloudCases() async throws {
    let folder = URL(filePath: FileManager.default.currentDirectoryPath).deletingLastPathComponent().appending(path: "tests/fixtures/cloud-cases")
    let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil).filter { $0.pathExtension == "json" }
    precondition(files.count > 5)
    for file in files.sorted(by: { $0.path < $1.path }) {
        let test = SyncRecords.parse(try Data(contentsOf: file))!, place = URL.temporaryDirectory.appending(component: "cloud-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: place, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: place) }
        for name in ["cloud", "faults", "late"] {
            if let value = test[name] { try JSONSerialization.data(withJSONObject: value).write(to: place.appending(component: name + ".json")) }
        }
        let cloud = FakeCloud(folder: place, device: "mac")
        for (i, step) in (test["steps"] as! [SyncRecord]).enumerated() {
            let answer = await cloudStep(cloud, place, step), wanted = step["answer"] as! SyncRecord
            precondition((answer as NSDictionary).isEqual(to: wanted), "\(file.lastPathComponent) step \(i + 1): \(answer), not \(wanted)")
        }
    }
}

private func cloudStep(_ cloud: FakeCloud, _ folder: URL, _ step: SyncRecord) async -> SyncRecord {
    func item(_ item: CloudItem) -> SyncRecord {
        ["name": item.name, "kind": item.kind, "format": item.format, "envelope": String(decoding: item.envelope, as: UTF8.self),
         "tag": String(decoding: item.tag ?? Data(), as: UTF8.self)]
    }
    do {
        switch step["call"] as! String {
        case "account": return ["account": try await cloud.account() ?? NSNull()]
        case "prepare": try await cloud.prepare(); return [:]
        case "unreadable": return ["unreadable": try await cloud.unreadable()]
        case "remove": try await cloud.removeUnreadable(of: step["account"] as? String ?? "a1"); return [:]
        case "summary": let (days, books) = try await cloud.summary(); return ["days": days, "books": books]
        case "changes":
            let token = try (step["token"] as? SyncRecord).map { try JSONSerialization.data(withJSONObject: $0) }
            let page = try await cloud.changes(since: token)
            return ["items": page.items.map(item), "failed": page.failed, "deleted": page.deleted, "more": page.more, "token": SyncRecords.parse(page.token)!]
        case "fetch":
            let found = try await cloud.fetch(step["names"] as! [String])
            return ["items": found.items.map(item), "missing": found.missing]
        case "save":
            let items = (step["items"] as! [SyncRecord]).map { record in
                CloudItem(name: record["name"] as! String, kind: record["kind"] as! String, format: 1, envelope: Data((record["envelope"] as! String).utf8),
                          tag: (record["tag"] as? String).map { Data($0.utf8) })
            }
            return ["tags": try await cloud.save(items).mapValues { String(decoding: $0, as: UTF8.self) }]
        case "deliver": try FakeCloud.deliverLate(folder); return [:]
        default: preconditionFailure()
        }
    } catch let error as CloudError {
        return switch error {
        case .signedOut: ["error": "signedOut"]
        case .offline: ["error": "offline"]
        case .full: ["error": "full"]
        case .tokenExpired: ["error": "tokenExpired"]
        case .retry(let after): ["error": "retry", "after": after]
        case .changed(let names): ["error": "changed", "names": names]
        case .tooLarge: ["error": "tooLarge"]
        case .rejected(let names): ["error": "rejected", "names": names]
        case .zoneMissing(let loss): ["error": "zoneMissing", "loss": loss.rawValue]
        case .noReply: ["error": "noReply"]
        case .unsupported: ["error": "unsupported"]
        }
    } catch { return ["error": "\(error)"] }
}
