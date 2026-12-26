import CloudKit
import Foundation
import os

private typealias Database = StandInDatabase
private let bookID = "64f81d73-dff9-4442-8ab3-60913d25cb5d", one = "a35466c2-8db4-48ef-bcdb-c825017b8648", two = "b1c9a7de-0f3a-4c55-8f0c-3a5b6f1d2e01"
private let tenth = "2027-01-10"

private func item(_ name: String, _ text: String = "{\"rain\":1}", tag: Data? = nil, inline: Bool = true) -> CloudItem {
    CloudItem(name: name, kind: SyncRecords.kind(name), format: 1, envelope: Data(text.utf8), tag: tag, inline: inline)
}
private func failure<T>(_ action: () async throws -> T) async -> CloudError? {
    do { _ = try await action(); return nil } catch { return error as? CloudError ?? .unsupported("not a CloudError: \(error)") }
}

func testCloudKit(in folder: URL, root: URL) async throws {
    let folder = folder.appending(component: "cloudkit")
    try await testCloudKitRecords(folder)
    try await testCloudKitAccount(folder)
    try await testCloudKitReceiving(folder)
    try await testCloudKitSaving(folder)
    try await testCloudKitDevices(folder, root)
    try await testCloudKitPlaces(folder, root)
    try await testCloudKitReset(folder)
    try await testCloudKitResetDevices(folder, root)
    try await testCloudKitEnvironments(folder, root)
}

private func testCloudKitRecords(_ folder: URL) async throws {
    let database = try Database(folder), files = folder.appending(component: "sending"), cloud = CloudKitCloud(database, CloudPlace(), folder: files)
    try await cloud.prepare()
    // What goes in comes out, small and large. Large ones travel in a file.
    let large = "{\"rain\":\"" + String(repeating: "příběh ", count: 100_000) + "\"}"
    let tags = try await cloud.save([item("day.2027-01-10"), item("chapter." + one, large, inline: false)])
    precondition(tags.count == 2 && !FileManager.default.fileExists(atPath: files.appending(component: "x").path))
    try syncCheck(((try? FileManager.default.contentsOfDirectory(atPath: files.path)) ?? []).isEmpty)
    let record = database.record("chapter." + one)!
    precondition(record.recordType == "Item" && record["kind"] as? String == "chapter" && record["format"] as? Int == 1)
    precondition(record.encryptedValues["data"] as? Data == Data("@".utf8) && Set(record.allKeys()) == ["kind", "format", "data", "file"])
    // The writing is in the encrypted field alone.
    let small = database.record("day.2027-01-10")!
    precondition(small.allKeys().sorted() == ["data", "format", "kind"] && small.encryptedValues.allKeys() == ["data"] && small["data"] == nil)
    var page = try await cloud.changes(since: nil)
    precondition(page.items == [item("chapter." + one, large, tag: tags["chapter." + one]), item("day.2027-01-10", tag: tags["day.2027-01-10"])] && !page.more)
    var found = try await cloud.fetch(["day.2027-01-10", "day.2027-01-11", "chapter." + one])
    precondition(found.items.map(\.name) == ["day.2027-01-10", "chapter." + one] && found.missing == ["day.2027-01-11"])

    // A tag is good for one save. The next one gives a new tag.
    let next = try await cloud.save([item("day.2027-01-10", "{\"rain\":2}", tag: tags["day.2027-01-10"])])
    let old = await failure { try await cloud.save([item("day.2027-01-10", "{\"rain\":3}", tag: tags["day.2027-01-10"])]) }
    precondition(old == .changed(["day.2027-01-10"]) && next["day.2027-01-10"] != tags["day.2027-01-10"])
    // A new record never replaces one that is there.
    let twice = await failure { try await cloud.save([item("day.2027-01-10"), item("day.2027-01-12")]) }
    precondition(twice == .changed(["day.2027-01-10"]) && !database.names().contains("day.2027-01-12"))
    // Deleted by somebody: also not what we last saw.
    page = try await cloud.changes(since: page.token)
    precondition(page.items.map(\.envelope) == [Data("{\"rain\":2}".utf8)] && page.deleted.isEmpty)
    database.delete("day.2027-01-10")
    let gone = await failure { try await cloud.save([item("day.2027-01-10", tag: next["day.2027-01-10"])]) }
    precondition(gone == .changed(["day.2027-01-10"]))
    page = try await cloud.changes(since: page.token)
    precondition(page.items.isEmpty && page.deleted == ["day.2027-01-10"])
    // Small again: the old file no longer counts. It is taken away as well,
    // which has to be said: a field that isn't mentioned stays.
    _ = try await cloud.save([item("chapter." + one, "{\"rain\":4}", tag: tags["chapter." + one])])
    found = try await cloud.fetch(["chapter." + one])
    precondition(found.items.map(\.envelope) == [Data("{\"rain\":4}".utf8)] && database.record("chapter." + one)!["file"] == nil)

    // A tag nobody can read, or one of another record or zone, is never used.
    let other = CloudKitCloud(try Database(folder), CloudPlace(zone: "Trial"), folder: files)
    try await other.prepare()
    let trial = try await other.save([item("day.2027-01-13")])
    for tag in [Data(), Data("no".utf8), tags["chapter." + one]!, trial["day.2027-01-13"]!] {
        let saves = database.asked.count { $0 == .save }
        let refused = await failure { try await cloud.save([item("day.2027-01-13", tag: tag), item("day.2027-01-14")]) }
        precondition(refused == .changed(["day.2027-01-13"]) && database.asked.count { $0 == .save } == saves)
    }

    // Pages, and a count that brings no writing.
    _ = try await cloud.save((0..<150).map { item("chapter.4a7b315f-70de-4b87-912d-\(String(format: "%012d", $0))") } + [item("book." + bookID), item("day.2027-01-15"), item("day.2027-01-16")])
    page = try await cloud.changes(since: nil)
    precondition(page.more && page.items.count + page.deleted.count == 100)
    page = try await cloud.changes(since: page.token)
    precondition(!page.more)
    let summary = try await cloud.summary()
    precondition(summary == (2, 1))
    let many = try await cloud.fetch(database.names() + (0..<150).map { "day.2028-\($0)" })
    precondition(many.items.count == database.names().count && many.missing.count == 150)

    // Left over from a save that the app didn't survive.
    try FileManager.default.createDirectory(at: files.appending(component: "old"), withIntermediateDirectories: true)
    _ = CloudKitCloud(database, CloudPlace(), folder: files)
    precondition(!FileManager.default.fileExists(atPath: files.path))
}

private func testCloudKitAccount(_ folder: URL) async throws {
    let database = try Database(folder), cloud = CloudKitCloud(database, CloudPlace(), folder: folder.appending(component: "sending"))
    let me = try await cloud.account(), again = try await cloud.account()
    precondition(me != nil && me == again && me?.contains("_someone") == false)
    // Each environment, zone and container starts from nothing.
    var seen: Set<String?> = [me]
    for place in [CloudPlace(environment: "Development"), CloudPlace(zone: "Trial"), CloudPlace(container: "iCloud.other")] {
        let there = try await CloudKitCloud(database, place).account()
        precondition(CloudAccount.moved(from: me!, to: there!) && CloudAccount.moved(from: there!, to: me!))
        seen.insert(there)
    }
    database.user = "_other"
    let other = try await cloud.account()
    precondition(!CloudAccount.moved(from: me!, to: other!) && !CloudAccount.moved(from: "", to: me!) && CloudAccount.moved(from: "a1", to: me!))
    seen.insert(other)
    precondition(seen.count == 5 && !seen.contains(nil))
    for status in [CKAccountStatus.noAccount, .restricted] {
        database.status = status
        let account = try await cloud.account()
        precondition(account == nil)
    }
    database.status = .temporarilyUnavailable
    var error = await failure { try await cloud.account() }
    precondition(error == .retry(after: 60))
    database.status = .couldNotDetermine
    error = await failure { try await cloud.account() }
    precondition(error == .noReply)
    database.status = .available
    database.fail(.user, .error(Database.error(.notAuthenticated)))
    let out = try await cloud.account()
    precondition(out == nil)
    for call in [Database.Call.status, .user] {
        for (code, expected) in [(CKError.Code.networkFailure, CloudError.noReply), (.networkUnavailable, .offline)] {
            database.fail(call, .error(Database.error(code)))
            error = await failure { try await cloud.account() }
            precondition(error == expected)
        }
    }

    // The account changes between the look and the save: nothing goes out.
    try await cloud.prepare()
    _ = try await cloud.account()
    NotificationCenter.default.post(name: .CKAccountChanged, object: nil)
    error = await failure { try await cloud.save([item("day.2027-01-10")]) }
    precondition(error == .retry(after: 1) && database.names().isEmpty)
    _ = try await cloud.account()
    _ = try await cloud.save([item("day.2027-01-10")])
    precondition(database.names() == ["day.2027-01-10"])

    // While it is saved, it may have gone into the library of somebody else. So
    // it counts as an upload without an answer.
    _ = try await cloud.account()
    database.during = { if $0 == .save { NotificationCenter.default.post(name: .CKAccountChanged, object: nil) } }
    error = await failure { try await cloud.save([item("day.2027-01-12")]) }
    database.during = nil
    precondition(error == .noReply && database.names().contains("day.2027-01-12"))
    database.delete("day.2027-01-12")

    // Or while iCloud answers. What came belongs to somebody else, and a
    // record that they don't have isn't gone.
    let post = { (_: Database.Call) in NotificationCenter.default.post(name: .CKAccountChanged, object: nil) }
    for name in ["day.2027-01-10", "day.2027-01-11"] {
        _ = try await cloud.account()
        database.during = post
        error = await failure { try await cloud.fetch([name]) }
        precondition(error == .retry(after: 1))
        database.during = nil
    }
    _ = try await cloud.account()
    database.during = post
    error = await failure { try await cloud.changes(since: nil) }
    precondition(error == .retry(after: 1))
    database.during = nil
    _ = try await cloud.account()
    let mine = try await cloud.changes(since: nil)
    precondition(mine.items.count == 1)

    // A zone that can't save together is no use.
    database.atomic = false
    error = await failure { try await cloud.prepare() }
    guard case .unsupported = error else { preconditionFailure("\(String(describing: error))") }
    database.fail(.zone, .error(Database.error(.quotaExceeded)))
    error = await failure { try await cloud.prepare() }
    precondition(error == .full)
}

private let everyCode: [CKError.Code] = [
    .internalError, .partialFailure, .networkUnavailable, .networkFailure, .badContainer, .serviceUnavailable, .requestRateLimited, .missingEntitlement,
    .notAuthenticated, .permissionFailure, .unknownItem, .invalidArguments, .serverRecordChanged, .serverRejectedRequest, .assetFileNotFound,
    .assetFileModified, .incompatibleVersion, .constraintViolation, .operationCancelled, .changeTokenExpired, .batchRequestFailed, .zoneBusy, .badDatabase,
    .quotaExceeded, .zoneNotFound, .limitExceeded, .userDeletedZone, .tooManyParticipants, .alreadyShared, .referenceViolation,
    .managedAccountRestricted, .participantMayNeedVerification, .serverResponseLost, .assetNotAvailable, .accountTemporarilyUnavailable,
]
private func isUnsupported(_ error: CloudError?) -> Bool { if case .unsupported(let why) = error { why.hasPrefix("CloudKit error") } else { false } }
private let unsupported: Set<CKError.Code> = [.badContainer, .missingEntitlement, .incompatibleVersion, .badDatabase, .managedAccountRestricted, .permissionFailure]

private func testCloudKitReceiving(_ folder: URL) async throws {
    let database = try Database(folder), cloud = CloudKitCloud(database, CloudPlace(), folder: folder.appending(component: "sending"))
    var error = await failure { try await cloud.changes(since: nil) }
    precondition(error == .zoneMissing(.notFound))
    let nothing = try await cloud.summary()
    precondition(nothing == (0, 0))
    try await cloud.prepare()
    _ = try await cloud.save([item("day.2027-01-10"), item("day.2027-01-11"), item("day.2027-01-12", inline: false)])

    // Every error Apple has, for the whole request.
    let known: [CKError.Code: CloudError] = [
        .networkUnavailable: .offline, .notAuthenticated: .signedOut, .quotaExceeded: .full, .limitExceeded: .tooLarge,
        .changeTokenExpired: .tokenExpired, .userDeletedZone: .zoneMissing(.deletedByUser), .zoneNotFound: .zoneMissing(.notFound),
        .serviceUnavailable: .retry(after: 30), .requestRateLimited: .retry(after: 30), .zoneBusy: .retry(after: 30), .accountTemporarilyUnavailable: .retry(after: 60),
    ]
    for code in everyCode {
        for call in [Database.Call.changes, .records] {
            database.fail(call, .error(Database.error(code)))
            error = await failure { if call == .changes { _ = try await cloud.changes(since: nil) } else { _ = try await cloud.fetch(["day.2027-01-10"]) } }
            if unsupported.contains(code) { precondition(isUnsupported(error), "\(code)") }
            else { precondition(error == known[code] ?? .noReply, "\(code) \(String(describing: error))") }
        }
        // For one record. Only one answer means that there is none.
        database.fail(.records, .each(["day.2027-01-10": Database.error(code)]))
        let lost = [CKError.Code.zoneNotFound, .userDeletedZone].contains(code)
        do {
            let found = try await cloud.fetch(["day.2027-01-10", "day.2027-01-11"])
            precondition(!lost && found.items.map(\.name) == ["day.2027-01-11"] && found.missing == (code == .unknownItem ? ["day.2027-01-10"] : []), "\(code)")
        } catch { precondition(lost, "\(code)") }
        // The same, when iCloud answers with one error for the request.
        if !lost {
            database.fail(.records, .error(Database.several(["day.2027-01-10": Database.error(code), "day.2027-01-11": Database.error(.networkFailure)])))
            let found = try await cloud.fetch(["day.2027-01-10", "day.2027-01-11"])
            precondition(found.items.isEmpty && found.missing == (code == .unknownItem ? ["day.2027-01-10"] : []), "\(code)")
        }
        database.fail(.changes, .each(["day.2027-01-10": Database.error(code)]))
        let page = try await cloud.changes(since: nil)
        precondition(page.failed == ["day.2027-01-10"] && page.items.count == 2, "\(code)")
    }
    database.fail(.changes, .error(Database.error(.requestRateLimited, [CKErrorRetryAfterKey: 12.5])))
    error = await failure { try await cloud.changes(since: nil) }
    precondition(error == .retry(after: 12.5))
    // With several errors, it can be with the whole answer.
    for (outside, inside, wait) in [(40.0, nil, 40.0), (5, 60.0, 60)] {
        let busy = Database.error(.zoneBusy, inside.map { [CKErrorRetryAfterKey: $0] } ?? [:])
        database.fail(.changes, .error(Database.error(.partialFailure, [CKErrorRetryAfterKey: outside, CKPartialErrorsByItemIDKey: [CKRecordZone.ID(zoneName: "Writing"): busy]])))
        error = await failure { try await cloud.changes(since: nil) }
        precondition(error == .retry(after: wait), "\(String(describing: error))")
    }
    // Any error can carry a time to wait.
    database.fail(.changes, .error(Database.error(.serverRejectedRequest, [CKErrorRetryAfterKey: 7])))
    error = await failure { try await cloud.changes(since: nil) }
    precondition(error == .retry(after: 7))
    // A reset of the encryption keys looks like a missing zone, with a note.
    for (note, loss) in [(NSNumber(value: true), ZoneLoss.keychainReset), (NSNumber(value: false), .notFound)] {
        database.fail(.changes, .error(Database.error(.zoneNotFound, [CKErrorUserDidResetEncryptedDataKey: note])))
        error = await failure { try await cloud.changes(since: nil) }
        precondition(error == .zoneMissing(loss))
    }
    database.fail(.changes, .error(Database.error(.partialFailure, [CKPartialErrorsByItemIDKey: [CKRecordZone.ID(zoneName: "Writing"): Database.error(.userDeletedZone)]])))
    error = await failure { try await cloud.changes(since: nil) }
    precondition(error == .zoneMissing(.deletedByUser))
    // Not a token, one that Apple can't read, and one from before the zone was
    // deleted and made again. Each time everything is fetched anew.
    let old = try await cloud.changes(since: nil).token
    func archive(_ token: CKServerChangeToken) throws -> Data { try NSKeyedArchiver.archivedData(withRootObject: token, requiringSecureCoding: true) }
    for token in [Data("not a token".utf8), try archive(Database.token("??"))] {
        error = await failure { try await cloud.changes(since: token) }
        precondition(error == .tokenExpired)
    }
    let other = try Database(folder), again = CloudKitCloud(other, CloudPlace(), folder: folder.appending(component: "again"))
    try await again.prepare()
    _ = try await again.changes(since: old)
    other.deleteZone()
    error = await failure { try await again.changes(since: old) }
    precondition(error == .zoneMissing(.notFound))
    error = await failure { try await again.save([item("day.2027-01-10")]) }
    precondition(error == .zoneMissing(.notFound))
    error = await failure { try await again.fetch(["day.2027-01-10"]) }
    precondition(error == .zoneMissing(.notFound))
    try await again.prepare()
    error = await failure { try await again.changes(since: old) }
    precondition(error == .tokenExpired)
    // Without a token, the same answer means something else.
    database.fail(.changes, .error(Database.error(.invalidArguments)))
    error = await failure { try await cloud.changes(since: nil) }
    precondition(error == .noReply)

    // A file that didn't come is no empty page, and no missing one.
    database.fail(.changes, .unreadable(["day.2027-01-12"]))
    let page = try await cloud.changes(since: nil)
    precondition(page.failed == ["day.2027-01-12"] && page.items.count == 2)
    database.fail(.records, .unreadable(["day.2027-01-12"]))
    let found = try await cloud.fetch(["day.2027-01-12"])
    precondition(found.items.isEmpty && found.missing.isEmpty)
    // Something else in the zone, and a record from a later version of the app.
    database.change("day.2027-01-13") { $0["kind"] = "day"; $0["format"] = 2; $0["text"] = "elsewhere" }
    database.change("day.2027-01-14") { $0["kind"] = "day"; $0["format"] = 1 }
    let later = try await cloud.changes(since: nil)
    precondition(later.failed == ["day.2027-01-14"] && later.items.first { $0.name == "day.2027-01-13" }?.envelope == Data("{\"format\":2}".utf8))
}

private func testCloudKitSaving(_ folder: URL) async throws {
    let database = try Database(folder), files = folder.appending(component: "sending"), cloud = CloudKitCloud(database, CloudPlace(), folder: files)
    try await cloud.prepare()
    let items = [item("day.2027-01-10"), item("day.2027-01-11"), item("day.2027-01-12", inline: false)]
    let known: [CKError.Code: CloudError] = [
        .quotaExceeded: .full, .limitExceeded: .tooLarge, .userDeletedZone: .zoneMissing(.deletedByUser), .zoneNotFound: .zoneMissing(.notFound),
        .serviceUnavailable: .retry(after: 30), .requestRateLimited: .retry(after: 30), .zoneBusy: .retry(after: 30), .accountTemporarilyUnavailable: .retry(after: 60),
    ]
    func check(_ code: CKError.Code, _ error: CloudError?, _ expected: CloudError?) {
        if unsupported.contains(code) { precondition(isUnsupported(error), "\(code)") }
        else { precondition(error == expected ?? .noReply, "\(code) \(String(describing: error))") }
    }
    for code in everyCode {
        // For the request. If it isn't clear, it may have arrived.
        database.fail(.save, .error(Database.error(code)))
        check(code, await failure { try await cloud.save(items) }, known[code])
        // For one record of the batch.
        database.fail(.save, .each(["day.2027-01-11": Database.error(code)]))
        let own: [CKError.Code: CloudError] = [
            .serverRecordChanged: .changed(["day.2027-01-11"]), .unknownItem: .changed(["day.2027-01-11"]),
            .invalidArguments: .rejected(["day.2027-01-11"]), .constraintViolation: .rejected(["day.2027-01-11"]),
        ]
        check(code, await failure { try await cloud.save(items) }, own[code] ?? known[code])
        // Full and too large let the loop forget what it sent. With a lost
        // connection beside them, nothing is certain.
        database.fail(.save, .each(["day.2027-01-10": Database.error(.networkFailure), "day.2027-01-11": Database.error(code)]))
        let unsure = await failure { try await cloud.save(items) }
        precondition(unsure == .noReply, "\(code) \(String(describing: unsure))")
        precondition(database.names().isEmpty)
    }
    struct Odd: Error {}
    for odd in [Odd(), URLError(.timedOut), CancellationError()] as [any Error] {
        database.fail(.save, .error(odd))
        let error = await failure { try await cloud.save(items) }
        precondition(error == .noReply)
    }
    database.fail(.save, .each(["day.2027-01-10": Database.error(.serverRecordChanged), "day.2027-01-11": Database.error(.invalidArguments)]))
    var error = await failure { try await cloud.save(items) }
    precondition(error == .changed(["day.2027-01-10"]))
    // Some saved and some not, which such a zone never does.
    database.fail(.save, .partial(["day.2027-01-11": Database.error(.quotaExceeded)]))
    error = await failure { try await cloud.save(items) }
    precondition(error == .noReply && database.names().count == 2)
    // The answer got lost, but everything arrived.
    let more = [item("day.2027-01-13")]
    database.fail(.save, .after(Database.error(.serverResponseLost)))
    error = await failure { try await cloud.save(more) }
    precondition(error == .noReply && database.names().contains("day.2027-01-13"))
    try syncCheck(((try? FileManager.default.contentsOfDirectory(atPath: files.path)) ?? []).isEmpty)
}

/// TestFlight builds for trying sync use the zone "Trial", and later ones "Writing".
/// The app keeps its journal between them, so what it knows of one zone meets the other.
private func testCloudKitPlaces(_ folder: URL, _ root: URL) async throws {
    // Each zone, with what is in it. The stand-in holds one.
    let trial = try Database(folder), writing = try Database(folder)
    func cloud(_ database: Database, _ zone: String) -> CloudKitCloud {
        CloudKitCloud(database, CloudPlace(zone: zone), folder: folder.appending(component: UUID().uuidString))
    }
    func loop(_ phone: SyncPhone, _ cloud: CloudKitCloud, from other: SyncPhone) -> SyncLoop {
        SyncLoop(store: phone.journal, cloud: cloud, clock: phone.journal.clock, secondTry: nil) { if case .applied = try? phone.bring(from: other) { .applied } else { .busy } }
    }
    func sync(_ loop: SyncLoop, _ state: SyncStatus.State = .idle, line: UInt = #line) async {
        let status = await loop.run(.timer)
        precondition(status == SyncStatus(state: state), "\(status)", line: line)
    }
    // Invented writing in one zone, on two devices.
    let mac = try SyncPhone(folder, root), phone = try SyncPhone(folder, root), desk = try SyncPhone(folder, root)
    try mac.write("2027-01-08", 3, key: "4a7b315f-70de-4b87-912d-000000000008")
    try phone.write("2027-01-09", 4, key: "4a7b315f-70de-4b87-912d-000000000009")
    let macLoop = loop(mac, cloud(trial, "Trial"), from: phone), trying = loop(phone, cloud(trial, "Trial"), from: mac)
    try await macLoop.turnOn(writer: mac.writer)
    await sync(macLoop)
    try await trying.turnOn(writer: phone.writer)
    await sync(trying, .ask)
    _ = try phone.journal.apply(Data(#"{"answers":{"first":"combine"}}"#.utf8))
    await sync(trying)
    // Real writing in the other, from a device that never saw the first.
    try desk.write(tenth, 7)
    let deskLoop = loop(desk, cloud(writing, "Writing"), from: phone)
    try await deskLoop.turnOn(writer: desk.writer)
    await sync(deskLoop)
    let invented = trial.names(), real = writing.names()

    // The new version, with words that never went out.
    try phone.write("2027-01-09", 5, key: "4a7b315f-70de-4b87-912d-000000000009")
    var before = try phone.documents(), known = try phone.query("SELECT name||value FROM sync_state WHERE name NOT IN ('pause','loop','changes','copy') ORDER BY name")
    let updated = loop(phone, cloud(writing, "Writing"), from: desk)
    func untouched(line: UInt = #line) throws {
        try syncCheck(writing.names() == real && trial.names() == invented && phone.documents() == before, line: line)
    }
    var asked = writing.asked.count
    for _ in 0..<2 {
        await sync(updated, .otherPlace)
        // It only asked who is there.
        precondition(writing.asked.dropFirst(asked).allSatisfy { [.status, .user].contains($0) })
        asked = writing.asked.count
        try untouched()
        let status = try phone.journal.syncStatus()
        precondition(status["enabled"] as? Bool == true && status["state"] as? String == "otherPlace")
    }
    // Turned off and on again: still not without the writer's word. Off before
    // the update is the same.
    for _ in 0..<2 {
        try phone.journal.disable()
        try await updated.turnOn(writer: phone.writer)
        await sync(updated, .otherPlace)
        precondition(writing.asked.dropFirst(asked).allSatisfy { [.status, .user].contains($0) })
        asked = writing.asked.count
        try untouched()
    }
    // Nothing that belongs to the first zone was forgotten. The old version goes on there.
    try syncCheck(phone.query("SELECT name||value FROM sync_state WHERE name NOT IN ('pause','loop','changes','copy') ORDER BY name") == known)
    await sync(trying)
    try syncCheck(phone.journal.state().pause == nil && trial.names() == invented && writing.names() == real)
    await sync(macLoop)
    func words(_ phone: SyncPhone, _ day: String) throws -> Int { (try phone.entry(day)?["text"] as? String ?? "").split(separator: " ").count }
    try syncCheck(words(mac, "2027-01-09") == 5, "\(mac.entry("2027-01-09") ?? [:])")

    // "Connect": a first connection like any other, with a copy and the question.
    await sync(updated, .otherPlace)
    before = try phone.documents()
    known = try phone.query("SELECT value FROM sync_state WHERE name='library'")
    let place = cloud(writing, "Writing"), account = try await place.account()!
    try await place.prepare()
    let copies = { try FileManager.default.contentsOfDirectory(atPath: phone.folder.appending(component: "backups").path).filter { $0.hasPrefix("before-icloud") }.count }
    let had = try copies()
    try phone.journal.restart(library: bookID, account: account)
    try syncCheck(copies() == had + 1 && phone.count("sync_base") == 0 && phone.count("sync_sent") == 0 && phone.journal.state().token == nil)
    await sync(updated, .ask)
    try untouched()
    let question = try phone.journal.syncStatus()["question"] as? SyncRecord
    precondition(question?["kind"] as? String == "first" && (question?["cloud"] as? SyncRecord)?["days"] as? Int == 1 &&
                 (question?["here"] as? SyncRecord)?["days"] as? Int == 2 && (question?["together"] as? SyncRecord)?["days"] as? Int == 3, "\(question ?? [:])")
    // Left at that, nothing is mixed. Combined, everything is there.
    _ = try phone.journal.apply(Data(#"{"answers":{"first":"combine"}}"#.utf8))
    await sync(updated)
    for (day, count) in [("2027-01-08", 3), ("2027-01-09", 5), (tenth, 7)] { try syncCheck(words(phone, day) == count, day) }
    try syncCheck(phone.query("SELECT value FROM sync_state WHERE name='library'") != known)
    await sync(deskLoop)
    for (day, count) in [("2027-01-08", 3), ("2027-01-09", 5), (tenth, 7)] { try syncCheck(words(desk, day) == count, day) }
    precondition(trial.names() == invented)
}

/// The one time Wordhoard deletes its zone: Apple says, just before, that nobody can read it.
private func testCloudKitReset(_ folder: URL) async throws {
    let database = try Database(folder), cloud = CloudKitCloud(database, CloudPlace(), folder: folder.appending(component: "sending"), freshFor: .milliseconds(300))
    func deletions() -> Int { database.asked.count { $0 == .delete } }
    try await cloud.prepare()
    let me = try await cloud.account()!
    _ = try await cloud.save([item("day.2027-01-10")])

    // Every other answer deletes nothing: all is well, and every error Apple has,
    // also with the reset's own key beside it, and for one zone among several.
    try await cloud.removeUnreadable(of: me)
    let yes = [CKErrorUserDidResetEncryptedDataKey: NSNumber(value: true)], no = [CKErrorUserDidResetEncryptedDataKey: NSNumber(value: false)]
    let zone = CKRecordZone.ID(zoneName: "Writing"), other = CKRecordZone.ID(zoneName: "Other"), reset = Database.reset
    func partial(_ errors: [CKRecordZone.ID: any Error]) -> CKError { Database.error(.partialFailure, [CKPartialErrorsByItemIDKey: errors]) }
    struct Odd: Error {}
    var wrong: [any Error] = [
        Odd(), URLError(.timedOut), CancellationError(), Database.error(.zoneNotFound, no), Database.error(.zoneNotFound, [CKErrorUserDidResetEncryptedDataKey: "1"]),
        partial([:]), partial([other: reset]), partial([zone: Database.error(.zoneNotFound)]), partial([zone: reset, other: Database.error(.networkFailure)]),
        NSError(domain: "Other", code: CKError.Code.zoneNotFound.rawValue, userInfo: yes),
    ]
    for code in everyCode {
        wrong.append(Database.error(code))
        if code != .zoneNotFound { wrong.append(Database.error(code, yes)) }
    }
    for error in wrong {
        database.fail(.changes, .error(error))
        let found = try? await cloud.unreadable()
        precondition(found != true, "\(error)")
        database.fail(.changes, .error(error))
        _ = await failure { try await cloud.removeUnreadable(of: me) }
        precondition(deletions() == 0, "\(error)")
    }
    // Only a clear answer counts as one. After any other, he is told to try again.
    for (code, expected) in [(CKError.Code.networkFailure, CloudError.noReply), (.networkUnavailable, .offline), (.serverResponseLost, .noReply), (.zoneBusy, .retry(after: 30)), (.notAuthenticated, .signedOut)] {
        database.fail(.changes, .error(Database.error(code)))
        let error = await failure { try await cloud.unreadable() }
        precondition(error == expected, "\(String(describing: error))")
    }
    for code in [CKError.Code.zoneNotFound, .userDeletedZone] {
        database.fail(.changes, .error(Database.error(code)))
        let found = try await cloud.unreadable()
        precondition(!found)
    }
    precondition(database.names() == ["day.2027-01-10"])

    // Reset. Nothing goes in or comes out, and a new zone can't be made.
    database.isReset = true
    var found = try await cloud.unreadable()
    precondition(found)
    for error in [await failure { try await cloud.changes(since: nil) }, await failure { try await cloud.fetch(["day.2027-01-10"]) },
                  await failure { try await cloud.save([item("day.2027-01-11")]) }, await failure { try await cloud.prepare() }] {
        precondition(error == .zoneMissing(.keychainReset), "\(String(describing: error))")
    }
    // Another account, no account, or one that changes while Apple answers.
    var error = await failure { try await cloud.removeUnreadable(of: "somebody else") }
    precondition(error == .retry(after: 1))
    database.user = "_other"
    error = await failure { try await cloud.removeUnreadable(of: me) }
    precondition(error == .retry(after: 1))
    database.user = "_someone"
    database.status = .noAccount
    error = await failure { try await cloud.removeUnreadable(of: me) }
    precondition(error == .signedOut)
    database.status = .available
    database.during = { if $0 == .changes { NotificationCenter.default.post(name: .CKAccountChanged, object: nil) } }
    error = await failure { try await cloud.removeUnreadable(of: me) }
    precondition(error == .retry(after: 1))
    // The other device was faster: the answer from before no longer holds.
    database.during = { if $0 == .changes { database.isReset = false } }
    try await cloud.removeUnreadable(of: me)
    database.isReset = true
    // The app was suspended between the question and the answer.
    database.during = { if $0 == .changes { Thread.sleep(forTimeInterval: 0.5) } }
    error = await failure { try await cloud.removeUnreadable(of: me) }
    precondition(error == .retry(after: 1))
    database.during = nil
    precondition(deletions() == 0 && database.names() == ["day.2027-01-10"])

    // It fails, and the zone is still there.
    for (code, expected) in [(CKError.Code.networkFailure, CloudError.noReply), (.networkUnavailable, .offline), (.serverResponseLost, .noReply), (.requestRateLimited, .retry(after: 30))] {
        database.fail(.delete, .error(Database.error(code)))
        error = await failure { try await cloud.removeUnreadable(of: me) }
        precondition(error == expected && database.isReset, "\(String(describing: error))")
    }
    // It works, and the answer gets lost. The next look finds nothing to delete.
    database.fail(.delete, .after(Database.error(.serverResponseLost)))
    error = await failure { try await cloud.removeUnreadable(of: me) }
    precondition(error == .noReply && !database.hasZone)
    let before = deletions()
    found = try await cloud.unreadable()
    try await cloud.removeUnreadable(of: me)
    precondition(!found && deletions() == before && before == 5)
    try await cloud.prepare()
    // The ordinary way: asked right before, deleted once, and then as new.
    database.isReset = true
    let asked = database.asked.count
    try await cloud.removeUnreadable(of: me)
    precondition(Array(database.asked.dropFirst(asked)) == [.status, .user, .changes, .delete], "\(database.asked.dropFirst(asked))")
    error = await failure { try await cloud.changes(since: nil) }
    precondition(error == .zoneMissing(.notFound))
    try await cloud.prepare()
    _ = try await cloud.save([item("day.2027-01-12")])
    precondition(database.names() == ["day.2027-01-12"])
    // Somebody deleted it in between. That is as good.
    for gone in [Database.error(.zoneNotFound), reset, Database.error(.userDeletedZone)] {
        database.isReset = true
        database.fail(.delete, .error(gone))
        try await cloud.removeUnreadable(of: me)
    }
}

/// Two devices after a reset, with the real loop and the real store.
private func testCloudKitResetDevices(_ folder: URL, _ root: URL) async throws {
    let database = try Database(folder)
    func deletions() -> Int { database.asked.count { $0 == .delete } }
    func device() throws -> (SyncPhone, CloudKitCloud) {
        (try SyncPhone(folder, root), CloudKitCloud(database, CloudPlace(), folder: folder.appending(component: UUID().uuidString)))
    }
    func loop(_ mine: (SyncPhone, CloudKitCloud), _ other: (SyncPhone, CloudKitCloud)) -> SyncLoop {
        let (phone, from) = (mine.0, other.0)
        return SyncLoop(store: phone.journal, cloud: mine.1, clock: phone.journal.clock, secondTry: nil) { if case .applied = try? phone.bring(from: from) { .applied } else { .busy } }
    }
    let a = try device(), b = try device(), mac = loop(a, b), phone = loop(b, a)
    func sync(_ loop: SyncLoop, _ state: SyncStatus.State = .idle, line: UInt = #line) async {
        let status = await loop.run(.timer)
        precondition(status.state == state, "\(status)", line: line)
    }
    try a.0.write(tenth, 5)
    try await mac.turnOn(writer: a.0.writer)
    await sync(mac)
    try await phone.turnOn(writer: b.0.writer)
    await sync(phone)
    database.isReset = true
    try a.0.write(tenth, 6)
    await sync(mac, .zoneLost)
    await sync(phone, .zoneLost)
    // Nothing but his own press for this deletes it. Combining is another button.
    try await mac.startAgain(.combine)
    await sync(mac, .zoneLost)
    precondition(deletions() == 0 && database.isReset)
    try a.0.journal.disable()
    try await mac.turnOn(writer: a.0.writer)
    await sync(mac, .zoneLost)
    precondition(deletions() == 0 && database.isReset)
    // Without a copy of the journal first, nothing is touched either.
    let backups = a.0.folder.appending(component: "backups"), aside = a.0.folder.appending(component: "aside")
    try FileManager.default.moveItem(at: backups, to: aside)
    try Data().write(to: backups)
    do { try await mac.startAgain(.upload); preconditionFailure() } catch { precondition(error is BackupFailure) }
    precondition(deletions() == 0)
    try FileManager.default.removeItem(at: backups)
    try FileManager.default.moveItem(at: aside, to: backups)
    // Pressed twice at the same moment, it happens once.
    async let one: Void = mac.startAgain(.upload)
    async let two: Void = mac.startAgain(.upload)
    _ = try await (one, two)
    precondition(deletions() == 1 && !database.isReset)
    await sync(mac)
    precondition(database.names().contains("day." + tenth))
    // The phone still says that everything is gone. Its press finds the new copy and leaves it alone.
    try await phone.startAgain(.upload)
    precondition(deletions() == 1 && database.names().contains("day." + tenth))
    await sync(phone, .ask)
    _ = try b.0.journal.apply(Data(#"{"answers":{"first":"combine"}}"#.utf8))
    await sync(phone)
    try syncCheck(b.0.entry(tenth)?["pageWords"] as? Int == 6)
    // A zone that is only gone is made again, and nothing is deleted.
    database.deleteZone()
    await sync(mac, .zoneLost)
    try await mac.startAgain(.upload)
    await sync(mac)
    precondition(deletions() == 1 && database.names().contains("day." + tenth))
}

/// A journal that has synced in Development, opened by an app for Production.
private func testCloudKitEnvironments(_ folder: URL, _ root: URL) async throws {
    let mac = try SyncPhone(folder, root), development = try Database(folder), production = try Database(folder)
    func cloud(_ database: Database, _ environment: String) -> CloudKitCloud {
        CloudKitCloud(database, CloudPlace(environment: environment, zone: "Trial"), folder: folder.appending(component: UUID().uuidString))
    }
    func loop(_ cloud: CloudKitCloud) -> SyncLoop { SyncLoop(store: mac.journal, cloud: cloud, clock: mac.journal.clock, secondTry: nil) { .busy } }
    let before = cloud(development, "Development"), after = cloud(production, "Production")
    try mac.write(tenth, 5)
    try await loop(before).turnOn(writer: mac.writer)
    var state = await loop(before).run(.timer).state
    precondition(state == .idle && Set(development.names()).isSuperset(of: ["day." + tenth, "library"]))
    let known = try mac.journal.state()
    try syncCheck(known.token != nil && mac.count("sync_base") > 0)

    // Same person, same container, same zone. Nothing is asked of the other
    // environment but who is signed in, and what was agreed stays as it was.
    try mac.write(tenth, 6)
    for _ in 0..<2 {
        state = await loop(after).run(.timer).state
        precondition(state == .otherPlace && Set(production.asked.map { "\($0)" }) == ["status", "user"])
        try syncCheck(mac.journal.state().token == known.token)
        try mac.journal.pause(nil)
    }
    // Only after the writer chooses to combine it. Then it starts from nothing.
    let account = try await after.account()
    precondition(account != nil && account != known.account)
    try await after.prepare()
    try mac.journal.restart(library: UUID().uuidString.lowercased(), account: account!)
    try syncCheck(mac.journal.state().token == nil && mac.count("sync_base") == 0)
    state = await loop(after).run(.timer).state
    precondition(state == .idle && Set(production.names()).isSuperset(of: ["day." + tenth, "library"]))
    try syncCheck(mac.entry(tenth)?["pageWords"] as? Int == 6)
    // And the way back is no shorter.
    let asked = development.asked.count { $0 != .status && $0 != .user }
    state = await loop(before).run(.timer).state
    precondition(state == .otherPlace && development.asked.count { $0 != .status && $0 != .user } == asked)
}

/// Two devices with the real loop, the real store and CloudKit's own types.
private func testCloudKitDevices(_ folder: URL, _ root: URL) async throws {
    let database = try Database(folder)
    func device() throws -> (SyncPhone, CloudKitCloud) {
        (try SyncPhone(folder, root), CloudKitCloud(database, CloudPlace(), folder: folder.appending(component: UUID().uuidString)))
    }
    func loop(_ mine: (SyncPhone, CloudKitCloud), _ other: (SyncPhone, CloudKitCloud)) -> SyncLoop {
        let (phone, from) = (mine.0, other.0)
        return SyncLoop(store: phone.journal, cloud: mine.1, clock: phone.journal.clock, secondTry: nil) { if case .applied = try? phone.bring(from: from) { .applied } else { .busy } }
    }
    let a = try device(), b = try device(), mac = loop(a, b), phone = loop(b, a)
    func sync(_ loop: SyncLoop, _ state: SyncStatus.State = .idle, retry: Double? = nil, line: UInt = #line) async {
        let status = await loop.run(.timer)
        precondition(status == SyncStatus(state: state, retry: retry), "\(status)", line: line)
    }
    let long = String(repeating: "The bus was late, and the rain didn’t stop. ", count: 40_000)
    try a.0.write(tenth, 5)
    try a.0.saveBook(bookID, [(one, long)])
    try await mac.turnOn(writer: a.0.writer)
    await sync(mac)
    precondition(database.record("chapter." + one)?["file"] is CKAsset)
    try await phone.turnOn(writer: b.0.writer)
    await sync(phone)
    try syncCheck(SyncRecords.chapters(b.0.project(bookID)!)[0]["text"] as? String == long && b.0.entry(tenth)?["pageWords"] as? Int == 5)
    // Quiet: a pass asks, and saves nothing.
    let saves = database.asked.count { $0 == .save }
    await sync(mac)
    await sync(phone)
    precondition(database.asked.count { $0 == .save } == saves)

    // Less than fits in a save, and still more than one record may hold.
    let book = String(repeating: "Rain on the roof, and someone knocked. ", count: 28_000)
    precondition((SyncLoop.recordBytes..<SyncLoop.inlineBytes).contains(book.utf8.count))
    try a.0.saveBook(bookID, [(one, long), (two, book)])
    await sync(mac)
    await sync(phone)
    try syncCheck(SyncRecords.chapters(b.0.project(bookID)!).last?["text"] as? String == book && a.0.count("sync_sent") == 0)
    // Neither more records nor larger ones than Apple takes.
    var error = await failure { try await a.1.save((0...400).map { item("chapter.4a7b315f-70de-4b87-912d-\(String(format: "%012d", $0))") }) }
    precondition(error == .tooLarge)
    error = await failure { try await a.1.save([item("day.2027-02-01"), item("day.2027-02-02", String(repeating: "a", count: 1_048_000))]) }
    precondition(error == .tooLarge && !database.names().contains("day.2027-02-01"))
    error = await failure { try await a.1.save((1...5).map { item("day.2027-02-0\($0)", String(repeating: "a", count: 1_000_000)) }) }
    precondition(error == .tooLarge && !database.names().contains("day.2027-02-01"))

    // Whatever happens to a save, it arrives once and is remembered until then.
    var words = 5
    let faults: [(StandInDatabase.Fault, SyncStatus.State, Double?)] = [
        (.after(Database.error(.serverResponseLost)), .offline, 60), (.error(Database.error(.networkFailure)), .offline, 60),
        (.error(Database.error(.zoneBusy, [CKErrorRetryAfterKey: 9])), .waiting, 9), (.after(Database.error(.serviceUnavailable)), .waiting, 30),
        (.error(Database.error(.internalError)), .offline, 60),
    ]
    for (fault, state, retry) in faults {
        words += 1
        try a.0.write(tenth, words)
        database.fail(.save, fault)
        await sync(mac, state, retry: retry)
        try syncCheck(a.0.count("sync_sent") > 0)
        words += 1
        try a.0.write(tenth, words)
        await sync(mac)
        await sync(phone)
        try syncCheck(a.0.count("sync_sent") == 0 && b.0.entry(tenth)?["pageWords"] as? Int == words)
    }
    // As in the app: one connection breaks, and he never hears that iCloud can't
    // be reached. Seen with Apple on 25 Dec 2026, 15:21:24: "The network
    // connection was lost", for two programs in the same millisecond.
    let quick = SyncLoop(store: a.0.journal, cloud: a.1, clock: a.0.journal.clock, secondTry: .milliseconds(1)) { if case .applied = try? a.0.bring(from: b.0) { .applied } else { .busy } }
    let broken = Database.error(.networkFailure)
    for (call, fault) in [(Database.Call.user, StandInDatabase.Fault.error(broken)), (.changes, .error(broken)), (.save, .error(broken)), (.save, .after(broken)), (.save, .after(Database.error(.serverResponseLost)))] {
        words += 1
        try a.0.write(tenth, words)
        database.fail(call, fault)
        await sync(quick)
        await sync(phone)
        try syncCheck(a.0.count("sync_sent") == 0 && b.0.entry(tenth)?["pageWords"] as? Int == words)
    }
    // Twice is told, and after that each try is one. So is every try without a
    // connection, and a time that Apple names is waited for.
    func tries(_ faults: [CKError], _ state: SyncStatus.State, _ retry: Double?, _ count: Int, line: UInt = #line) async {
        for fault in faults { database.fail(.changes, .error(fault)) }
        let asked = database.asked.count { $0 == .changes }
        await sync(quick, state, retry: retry, line: line)
        precondition(database.asked.count { $0 == .changes } == asked + count, line: line)
    }
    await tries([broken, broken], .offline, 60, 2)
    await tries([broken], .offline, 120, 1)
    await tries([], .idle, nil, 1)
    await tries([Database.error(.networkUnavailable)], .offline, 60, 1)
    await tries([], .idle, nil, 1)
    await tries([Database.error(.requestRateLimited, [CKErrorRetryAfterKey: 240])], .waiting, 240, 1)
    await tries([Database.error(.networkFailure, [CKErrorRetryAfterKey: 90])], .waiting, 90, 1)
    await tries([broken, Database.error(.zoneBusy)], .waiting, 30, 2)
    await tries([], .idle, nil, 1)
    // So it is when he turns sync on: one broken connection isn't told, two are.
    let c = try device(), third = SyncLoop(store: c.0.journal, cloud: c.1, clock: c.0.journal.clock, secondTry: .milliseconds(1)) { .busy }
    for call in [Database.Call.user, .zone] { for _ in 0..<2 { database.fail(call, .error(broken)) }
        error = await failure { try await third.turnOn(writer: c.0.writer) }
        precondition(error == .noReply)
        try syncCheck(!c.0.journal.state().enabled)
    }
    for call in [Database.Call.user, .zone] { database.fail(call, .error(broken)) }
    try await third.turnOn(writer: c.0.writer)
    try syncCheck(c.0.journal.state().enabled)

    // No room in iCloud. The words stay here, and go when there is room again.
    words += 1
    try a.0.write(tenth, words)
    database.fail(.save, .each(["day." + tenth: Database.error(.quotaExceeded)]))
    await sync(mac, .full, retry: 3600)
    try syncCheck(a.0.count("sync_sent") == 0 && a.0.entry(tenth)?["pageWords"] as? Int == words)
    a.0.later(3700)
    await sync(mac)
    // Too much at once: the same again, in smaller pieces.
    words += 1
    try a.0.write(tenth, words)
    database.fail(.save, .error(Database.error(.limitExceeded)))
    await sync(mac)
    await sync(phone)
    try syncCheck(b.0.entry(tenth)?["pageWords"] as? Int == words)
    // A token that is too old: everything comes again, and nothing changes.
    database.fail(.changes, .error(Database.error(.changeTokenExpired)))
    await sync(phone)
    try syncCheck(b.0.entry(tenth)?["pageWords"] as? Int == words)

    // Signed out, another person, and back.
    database.status = .noAccount
    await sync(mac, .signedOut)
    database.status = .available
    database.user = "_other"
    words += 1
    try a.0.write(tenth, words)
    let before = database.asked.count { $0 == .save || $0 == .changes }
    await sync(mac, .otherAccount)
    precondition(database.asked.count { $0 == .save || $0 == .changes } == before)
    database.user = "_someone"
    try a.0.journal.pause(nil)
    await sync(mac)
    // The zone is gone, for each reason. Nothing is made or deleted by itself.
    for error in [Database.error(.userDeletedZone), Database.error(.zoneNotFound), Database.error(.zoneNotFound, [CKErrorUserDidResetEncryptedDataKey: NSNumber(value: true)])] {
        database.fail(.changes, .error(error))
        let zones = database.asked.count { $0 == .zone }
        await sync(mac, .zoneLost)
        await sync(mac, .zoneLost)
        try syncCheck(database.asked.count { $0 == .zone } == zones && a.0.entry(tenth)?["pageWords"] as? Int == words)
        try a.0.journal.pause(nil)
    }
    await sync(mac)
    await sync(phone)
    try syncCheck(b.0.entry(tenth)?["pageWords"] as? Int == words)
}
