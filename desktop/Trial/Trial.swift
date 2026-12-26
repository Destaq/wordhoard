import CloudKit
import Foundation
import os
import Security

// One device that talks to Apple's iCloud, for tests/icloud-trial.ts:
//   WordhoardTrial --serve-stdio <journal> --icloud <zone> [--clock <file>] [--log <file>]
// The app's own store, loop and CloudKit code run in it, without a page and
// without a window. It works only in the Development environment and only in
// zones called Trial, and takes the same requests as the tests' own device.
// Built with TRIAL_PROOF (trial.sh --proof), it works only in Production
// instead, and only in zones whose names begin with Trial-proof-.
@main
struct Trial {
    static func main() async throws {
        let args = CommandLine.arguments
        func option(_ name: String) -> String? { args.firstIndex(of: name).flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil } }
        guard args.count > 2, args[1] == "--serve-stdio", let zone = option("--icloud"), allowed(zone) else { stop("A zone called \(zones) is needed.") }
        guard entitlement("com.apple.developer.icloud-container-environment") == environment,
              entitlement("com.apple.developer.icloud-container-identifiers") == CloudPlace().container else { stop("This program isn't signed for the \(environment) environment.") }

        let place = CloudPlace(environment: environment, zone: zone)
        let apple = WatchedDatabase(AppleDatabase(place), log: option("--log").map { URL(filePath: $0) })
        let folder = URL(filePath: args[2]).appendingPathExtension("sending")
        let probe = Probe(place, apple)
        let cloud = CloudKitCloud(apple, place, folder: folder)
        var device = try SyncDevice(args, real: cloud)
        let live = Live(device.service) { CloudKitCloud(apple, place, folder: folder) }
        device.more = { action, request in
            // As the sync loop knows it.
            if action == "accountHash" { return try await cloud.account() ?? "" }
            if action == "summary" {
                let found = try await cloud.summary()
                return ["days": found.days, "books": found.books]
            }
            let question = Question(request)
            if let answer = try await live.answer(action, question) { return answer.value }
            return try await probe.answer(action, question)?.value
        }
        try await device.serve()
    }

    #if TRIAL_PROOF
    // Beside the writer's own zone, and the one of the apps he tries out.
    static let environment = "Production", zones = "Trial-proof-…"
    static func allowed(_ zone: String) -> Bool { zone.wholeMatch(of: /Trial-proof-[a-z0-9-]+/) != nil }
    #else
    static let environment = "Development", zones = "Trial"
    static func allowed(_ zone: String) -> Bool { zone == "Trial" || zone.hasPrefix("Trial-") }
    #endif
    static func stop(_ why: String) -> Never {
        FileHandle.standardError.write(Data((why + "\n").utf8))
        exit(EXIT_FAILURE)
    }
    private static func entitlement(_ name: String) -> String? {
        guard let task = SecTaskCreateFromSelf(nil) else { return nil }
        let value = SecTaskCopyValueForEntitlement(task, name as CFString, nil)
        return value as? String ?? (value as? [String]).flatMap { $0.count == 1 ? $0[0] : nil }
    }
}

/// JSON on its way between threads. Nobody changes it.
struct Question: @unchecked Sendable {
    let values: [String: Any]
    init(_ values: [String: Any]) { self.values = values }
    subscript<T>(_ name: String) -> T? { values[name] as? T }
}
struct Answer: @unchecked Sendable { let value: Any }

// MARK: What Apple says

/// Everything that is known about an error, for the notes.
func describe(_ error: any Error) -> [String: Any] {
    guard let error = error as? CKError else { return ["error": "\(error)"] }
    var answer: [String: Any] = ["code": error.code.rawValue, "name": name(error.code), "text": error.localizedDescription]
    if let wait = error.userInfo[CKErrorRetryAfterKey] { answer["retryAfter"] = "\(wait)" }
    if let reset = error.userInfo[CKErrorUserDidResetEncryptedDataKey] { answer["keychainReset"] = "\(reset)" }
    if let server = error.serverRecord { answer["serverRecord"] = server.recordChangeTag ?? "" }
    if let below = error.userInfo[NSUnderlyingErrorKey] as? NSError {
        answer["below"] = "\(below.domain) \(below.code) \(below.localizedDescription)"
    }
    if let said = error.userInfo["ServerErrorDescription"] { answer["server"] = "\(said)" }
    answer["keys"] = error.userInfo.keys.sorted()
    if let each = error.partialErrorsByItemID, !each.isEmpty {
        var some = [String: Any]()
        for (id, error) in each {
            some[(id as? CKRecord.ID)?.recordName ?? (id as? CKRecordZone.ID)?.zoneName ?? "\(id)"] = describe(error)
        }
        answer["each"] = some
    }
    return answer
}
func name(_ code: CKError.Code) -> String {
    switch code {
    case .internalError: "internalError"
    case .partialFailure: "partialFailure"
    case .networkUnavailable: "networkUnavailable"
    case .networkFailure: "networkFailure"
    case .badContainer: "badContainer"
    case .serviceUnavailable: "serviceUnavailable"
    case .requestRateLimited: "requestRateLimited"
    case .missingEntitlement: "missingEntitlement"
    case .notAuthenticated: "notAuthenticated"
    case .permissionFailure: "permissionFailure"
    case .unknownItem: "unknownItem"
    case .invalidArguments: "invalidArguments"
    case .serverRecordChanged: "serverRecordChanged"
    case .serverRejectedRequest: "serverRejectedRequest"
    case .assetFileNotFound: "assetFileNotFound"
    case .assetFileModified: "assetFileModified"
    case .incompatibleVersion: "incompatibleVersion"
    case .constraintViolation: "constraintViolation"
    case .operationCancelled: "operationCancelled"
    case .changeTokenExpired: "changeTokenExpired"
    case .batchRequestFailed: "batchRequestFailed"
    case .zoneBusy: "zoneBusy"
    case .badDatabase: "badDatabase"
    case .quotaExceeded: "quotaExceeded"
    case .zoneNotFound: "zoneNotFound"
    case .limitExceeded: "limitExceeded"
    case .userDeletedZone: "userDeletedZone"
    case .managedAccountRestricted: "managedAccountRestricted"
    case .serverResponseLost: "serverResponseLost"
    case .assetNotAvailable: "assetNotAvailable"
    case .accountTemporarilyUnavailable: "accountTemporarilyUnavailable"
    default: "code \(code.rawValue)"
    }
}

/// The app's own connection, with a note of every call: how long it took, how
/// much went through and what went wrong.
final class WatchedDatabase: CloudDatabase, @unchecked Sendable {
    private let apple: AppleDatabase, log: URL?, lock = NSLock()
    private var calls = [[String: Any]](), cut: (after: Double, how: String)?, isReset = false, losesDeletion = false

    init(_ apple: AppleDatabase, log: URL?) { (self.apple, self.log) = (apple, log) }

    func taken() -> [[String: Any]] {
        lock.withLock {
            defer { calls = [] }
            return calls
        }
    }
    /// The next save ends early: the program stops, the call is given up, or the answer gets lost.
    func cutSave(after: Double, how: String) { lock.withLock { cut = (after, how) } }

    /// Nobody can reset the security of an account for a test. So this device
    /// hears Apple's answer to it, until the zone is deleted. The deletion is real.
    func pretendReset(losesAnswer: Bool) { lock.withLock { (isReset, losesDeletion) = (true, losesAnswer) } }
    private func checkReset() throws {
        if lock.withLock({ isReset }) { throw CKError(_nsError: NSError(domain: CKErrorDomain, code: CKError.Code.zoneNotFound.rawValue, userInfo: [CKErrorUserDidResetEncryptedDataKey: NSNumber(value: true)])) }
    }

    private func note(_ call: [String: Any]) {
        lock.withLock {
            calls.append(call)
            guard let log, var data = try? JSONSerialization.data(withJSONObject: call, options: [.sortedKeys, .withoutEscapingSlashes]) else { return }
            data.append(10)
            if !FileManager.default.fileExists(atPath: log.path) { FileManager.default.createFile(atPath: log.path, contents: nil) }
            guard let file = try? FileHandle(forWritingTo: log) else { return }
            _ = try? file.seekToEnd()
            try? file.write(contentsOf: data)
            try? file.close()
        }
    }
    private func watch<T>(_ name: String, _ more: [String: Any] = [:], _ action: () async throws -> T, _ about: (T) -> [String: Any] = { _ in [:] }) async throws -> T {
        let start = ContinuousClock.now
        func took() -> Int { Int((ContinuousClock.now - start) / .milliseconds(1)) }
        do {
            let answer = try await action()
            note(more.merging(about(answer)) { $1 }.merging(["call": name, "ms": took(), "at": Int(Date().timeIntervalSince1970 * 1000)]) { $1 })
            return answer
        } catch {
            note(more.merging(["call": name, "ms": took(), "at": Int(Date().timeIntervalSince1970 * 1000), "failed": describe(error)]) { $1 })
            throw error
        }
    }
    private static func failures(_ results: [CKRecord.ID: Result<CKRecord, any Error>]) -> [String: Any] {
        var failed = [String: Any]()
        for (id, result) in results { if case .failure(let error) = result { failed[id.recordName] = describe(error) } }
        return failed.isEmpty ? [:] : ["each": failed]
    }
    private static func bytes(_ record: CKRecord) -> (inline: Int, file: Int) {
        let file = (record["file"] as? CKAsset)?.fileURL.flatMap { try? $0.resourceValues(forKeys: [.fileSizeKey]).fileSize } ?? 0
        return ((record.encryptedValues["data"] as? Data)?.count ?? 0, file)
    }
    private static func sizes(_ records: some Sequence<CKRecord>) -> [String: Any] {
        var inline = 0, file = 0, files = 0, count = 0
        for record in records {
            let size = bytes(record)
            (inline, file, files, count) = (inline + size.inline, file + size.file, files + (size.file > 0 ? 1 : 0), count + 1)
        }
        return ["records": count, "inline": inline, "files": files, "fileBytes": file]
    }

    func accountStatus() async throws -> CKAccountStatus { try await watch("status", [:], { try await apple.accountStatus() }) { ["status": $0.rawValue] } }
    func userRecordID() async throws -> CKRecord.ID { try await watch("user", [:], { try await apple.userRecordID() }) }
    func makeZone(_ zone: CKRecordZone.ID) async throws -> CKRecordZone {
        try await watch("zone", [:], { try checkReset(); return try await apple.makeZone(zone) }) { ["atomic": $0.capabilities.contains(.atomic), "capabilities": $0.capabilities.rawValue] }
    }
    func deleteZone(_ zone: CKRecordZone.ID) async throws {
        guard Trial.allowed(zone.zoneName) else { throw JournalError.invalid }
        try await watch("delete", [:], { try await apple.deleteZone(zone) })
        let lost = lock.withLock { () -> Bool in
            defer { (isReset, losesDeletion) = (false, false) }
            return losesDeletion
        }
        if lost { throw CKError(.serverResponseLost) }
    }
    func changes(in zone: CKRecordZone.ID, since token: CKServerChangeToken?, keys: [CKRecord.FieldKey]?, limit: Int) async throws -> CloudChanges {
        try await watch("changes", ["first": token == nil], { try checkReset(); return try await apple.changes(in: zone, since: token, keys: keys, limit: limit) }) { answer in
            Self.sizes(answer.records.values.compactMap { try? $0.get() }).merging(Self.failures(answer.records)) { $1 }
                .merging(["more": answer.more, "deleted": answer.deleted.count]) { $1 }
        }
    }
    func records(_ ids: [CKRecord.ID]) async throws -> [CKRecord.ID: Result<CKRecord, any Error>] {
        try await watch("records", ["asked": ids.count], { try checkReset(); return try await apple.records(ids) }) { Self.failures($0) }
    }
    func save(_ records: [CKRecord]) async throws -> [CKRecord.ID: Result<CKRecord, any Error>] {
        let cut = lock.withLock { () -> (after: Double, how: String)? in
            defer { self.cut = nil }
            return self.cut
        }
        return try await watch("save", Self.sizes(records), {
            try checkReset()
            guard let cut else { return try await apple.save(records) }
            let apple = apple, sending = Records(records)
            let work = Task { Results(try await apple.save(sending.all)) }
            if cut.how == "lost" {
                _ = try await work.value
                throw CKError(.serverResponseLost)
            }
            try? await Task.sleep(for: .milliseconds(cut.after))
            if cut.how == "exit" { _exit(9) }
            work.cancel()
            return try await work.value.all
        }) { Self.failures($0) }
    }
    private struct Records: @unchecked Sendable { let all: [CKRecord]; init(_ all: [CKRecord]) { self.all = all } }
    private struct Results: @unchecked Sendable {
        let all: [CKRecord.ID: Result<CKRecord, any Error>]
        init(_ all: [CKRecord.ID: Result<CKRecord, any Error>]) { self.all = all }
    }
}

// MARK: Questions only Apple can answer

/// Single requests with the app's own record type and fields, and nothing else,
/// so that the trial leaves no other names in the schema.
struct Probe: Sendable {
    private let place: CloudPlace, watched: WatchedDatabase, zone: CKRecordZone.ID
    private let kept = OSAllocatedUnfairLock(uncheckedState: [String: CKRecord]())

    init(_ place: CloudPlace, _ watched: WatchedDatabase) {
        (self.place, self.watched) = (place, watched)
        zone = CKRecordZone.ID(zoneName: place.zone)
    }
    private var database: CKDatabase { CKContainer(identifier: place.container).privateCloudDatabase }

    func answer(_ action: String, _ question: Question) async throws -> Answer? {
        do { return try await self.do(action, question) } catch let error as CKError { return Answer(value: ["failed": describe(error)]) }
    }

    private func `do`(_ action: String, _ question: Question) async throws -> Answer? {
        switch action {
        case "account":
            let status = try await CKContainer(identifier: place.container).accountStatus()
            let names: [CKAccountStatus: String] = [.available: "available", .noAccount: "noAccount", .restricted: "restricted",
                                                    .couldNotDetermine: "couldNotDetermine", .temporarilyUnavailable: "temporarilyUnavailable"]
            return Answer(value: names[status] ?? "unknown")
        case "calls": return Answer(value: watched.taken())
        case "cut": watched.cutSave(after: question["after"] ?? 0, how: question["how"] ?? "exit")
            return Answer(value: NSNull())
        // {losesAnswer?}: from now on this device hears that iCloud's security was reset.
        case "pretendReset": watched.pretendReset(losesAnswer: question["losesAnswer"] ?? false)
            return Answer(value: NSNull())
        case "zones":
            return Answer(value: try await database.allRecordZones().map(\.zoneID.zoneName).sorted())
        case "makeZone":
            let zone = try await watched.makeZone(zone)
            return Answer(value: ["capabilities": zone.capabilities.rawValue])
        // As the app does it. Twice, to hear what Apple says when it is gone already.
        case "deleteOwnZone": try await watched.deleteZone(zone)
            return Answer(value: NSNull())
        case "deleteZone":
            // Its own zone, or one named in the question. Never another one.
            let name: String = question["zone"] ?? place.zone
            guard Trial.allowed(name) else { throw JournalError.invalid }
            _ = try await database.modifyRecordZones(saving: [], deleting: [CKRecordZone.ID(zoneName: name)]).deleteResults.mapValues { try $0.get() }
            return Answer(value: NSNull())
        // {records: [{name, bytes?, file? (its size, or "none" to take it away), text?, from?: "new" | "kept"}], atomic?}: saved as they are.
        // "kept" is the version last seen by this program through "save" or "look".
        case "save":
            let folder = URL.temporaryDirectory.appending(component: "trial-" + UUID().uuidString)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: folder) }
            var records = [CKRecord]()
            for row in question["records"] as [[String: Any]]? ?? [] {
                let name = row["name"] as! String, id = CKRecord.ID(recordName: name, zoneID: zone)
                let old = row["from"] as? String == "kept" ? kept.withLockUnchecked { $0[name] } : nil
                let record = try old.map { try Self.fromSystemFields($0) } ?? CKRecord(recordType: CloudKitCloud.type, recordID: id)
                record["kind"] = SyncRecords.kind(name)
                record["format"] = 1
                if row["noFields"] == nil {
                    record.encryptedValues["data"] = (row["text"] as? String).map { Data($0.utf8) } ?? Self.noise(row["bytes"] as? Int ?? 1)
                }
                if let size = row["file"] as? Int {
                    let url = folder.appending(component: UUID().uuidString)
                    try Self.noise(size).write(to: url)
                    record["file"] = CKAsset(fileURL: url)
                } else if row["file"] is String { record["file"] = nil }
                records.append(record)
            }
            let start = ContinuousClock.now
            var answer = [String: Any](), each = [String: Any]()
            do {
                let saved = question["atomic"] == false
                    ? try await database.modifyRecords(saving: records, deleting: [], savePolicy: .ifServerRecordUnchanged, atomically: false).saveResults
                    : try await watched.save(records)
                for (id, result) in saved {
                    switch result {
                    case .success(let record): kept.withLockUnchecked { $0[id.recordName] = record }
                        each[id.recordName] = record.recordChangeTag ?? "saved"
                    case .failure(let error): each[id.recordName] = describe(error)
                    }
                }
            } catch { answer["thrown"] = describe(error) }
            answer["ms"] = Int((ContinuousClock.now - start) / .milliseconds(1))
            if records.count < 10 { answer["each"] = each }
            else {
                answer["saved"] = each.values.count { $0 is String }
                let reasons = each.values.compactMap { $0 as? [String: Any] }.map { "\($0["name"] ?? ""): \($0["server"] ?? $0["text"] ?? "")" }
                answer["refused"] = Dictionary(reasons.map { ($0, 1) }, uniquingKeysWith: +)
            }
            return Answer(value: answer)
        // A value of the wrong type for each field. Apple refuses it and says
        // what the schema has. No field is new, so nothing changes. An
        // encrypted field takes text as well as bytes (seen on 25 Dec 2026).
        case "types":
            let wrong: [(String, (CKRecord) -> Void)] = [
                ("kind", { $0["kind"] = 7 }), ("format", { $0["format"] = "text" }), ("data", { $0["data"] = Data([1]) }),
                ("data, encrypted text", { $0.encryptedValues["data"] = "text" }), ("file", { $0["file"] = "text" }),
            ]
            var answer = [String: Any]()
            for (i, (field, change)) in wrong.enumerated() {
                let record = CKRecord(recordType: CloudKitCloud.type, recordID: CKRecord.ID(recordName: "day.2027-01-0\(i + 1)", zoneID: zone))
                change(record)
                do {
                    let result = try await watched.save([record])[record.recordID]
                    if case .failure(let error) = result { answer[field] = describe(error) } else { answer[field] = "accepted" }
                } catch { answer[field] = describe(error) }
            }
            return Answer(value: answer)
        // {names}: what is there, without keeping the writing.
        case "look":
            var answer = [String: Any]()
            for (id, result) in try await database.records(for: (question["names"] as [String]? ?? []).map { CKRecord.ID(recordName: $0, zoneID: zone) }) {
                switch result {
                case .success(let record):
                    if question["keep"] != false { kept.withLockUnchecked { $0[id.recordName] = record } }
                    let file = record["file"] as? CKAsset
                    answer[id.recordName] = ["tag": record.recordChangeTag ?? "", "keys": record.allKeys().sorted(), "encrypted": record.encryptedValues.allKeys().sorted(),
                                             "bytes": (record.encryptedValues["data"] as? Data)?.count ?? -1,
                                             "file": try file?.fileURL.map { try Data(contentsOf: $0).count } ?? -1]
                case .failure(let error): answer[id.recordName] = describe(error)
                }
            }
            return Answer(value: answer)
        // {token: Base64 or null, zone?}: a change token as the store keeps it, a damaged one, or one of another zone.
        case "changes":
            var token: CKServerChangeToken?
            if let text: String = question["token"], let data = Data(base64Encoded: text) {
                token = try NSKeyedUnarchiver.unarchivedObject(ofClass: CKServerChangeToken.self, from: data)
            }
            let page = try await watched.changes(in: zone, since: token, keys: nil, limit: question["limit"] ?? 100)
            let next = try NSKeyedArchiver.archivedData(withRootObject: page.token, requiringSecureCoding: true).base64EncodedString()
            return Answer(value: ["names": page.records.keys.map(\.recordName).sorted(), "tags": page.records.values.compactMap { try? $0.get().recordChangeTag },
                                  "deleted": page.deleted.map(\.recordName), "token": next, "more": page.more] as [String: Any])
        // Is there an index? The app never searches. This shows what the schema says.
        case "query":
            let query = CKQuery(recordType: CloudKitCloud.type, predicate: NSPredicate(format: question["where"] ?? "TRUEPREDICATE"))
            if let key: String = question["by"] { query.sortDescriptors = [NSSortDescriptor(key: key, ascending: true)] }
            let found = try await database.records(matching: query, inZoneWith: zone, desiredKeys: [], resultsLimit: 5)
            return Answer(value: ["found": found.matchResults.count])
        case "deleteRecord":
            // For a record that disappears. The app itself never does this.
            _ = try await database.modifyRecords(saving: [], deleting: [CKRecord.ID(recordName: question["name"] ?? "", zoneID: zone)]).deleteResults.mapValues { try $0.get() }
            return Answer(value: NSNull())
        default: return nil
        }
    }

    // As CloudKitCloud does it: only the system fields, and new values.
    private static func fromSystemFields(_ record: CKRecord) throws -> CKRecord {
        let coder = try NSKeyedUnarchiver(forReadingFrom: CloudKitCloud.tag(record))
        coder.requiresSecureCoding = true
        defer { coder.finishDecoding() }
        guard let record = CKRecord(coder: coder) else { throw JournalError.invalid }
        return record
    }
    // Nothing on the way can make it smaller.
    private static func noise(_ count: Int) -> Data {
        var data = Data(count: count)
        data.withUnsafeMutableBytes { bytes in arc4random_buf(bytes.baseAddress, count) }
        return data
    }
}

// MARK: As in the app

/// The app's own runner, with its times and its name in the Keychain.
@MainActor
final class Live {
    private let service: WebService, cloud: @Sendable () -> any Cloud
    private var runner: SyncRunner?
    // The runner syncs when it likes. The test can answer only during a request.
    private var open = false, asking = false
    private nonisolated static let keys = KeychainKeys(service: "com.simonilincev.wordhoard.trial.sync-writer")

    init(_ service: WebService, cloud: @escaping @Sendable () -> any Cloud) { (self.service, self.cloud) = (service, cloud) }

    private func running() -> SyncRunner {
        if let runner { return runner }
        let service = service
        let made = SyncRunner(service, page: .init(merge: { [weak self] in
            while self?.open == false { try? await Task.sleep(for: .milliseconds(10)) }
            self?.asking = true
            defer { self?.asking = false }
            return await Task.detached { SyncDevice.ask("merge", service) }.value
        }, send: { _ in }), writer: { try $0.syncWriter(Self.keys) }, cloud: cloud)
        runner = made
        return made
    }

    private func close() async {
        open = false
        while asking { try? await Task.sleep(for: .milliseconds(10)) }
    }

    func answer(_ action: String, _ question: Question) async throws -> Answer? {
        switch action {
        // {action, choice?}: what the page asks for in Settings.
        case "perform":
            open = true
            let runner = running(), answer = await runner.perform(question["action"] ?? "status", question["choice"])
            // What it started goes on after the answer, and ends here.
            await runner.pass(.manual)
            await close()
            return Answer(value: answer)
        // {seconds}: the runner alone decides when to sync.
        case "live":
            _ = running()
            open = true
            try await Task.sleep(for: .seconds(question["seconds"] ?? 1.0))
            await close()
            return Answer(value: NSNull())
        case "keychain":
            let journal = try service.journal
            let first = try journal.syncWriter(Self.keys), again = try journal.syncWriter(Self.keys)
            return Answer(value: ["same": first == again, "names": [first, again]] as [String: Any])
        // The token as the store keeps it. {token}: another one instead.
        case "token":
            let journal = try service.journal
            if let token: String = question["token"] { try journal.setSyncValue("token", token) }
            return Answer(value: try journal.syncValue("token") ?? "")
        case "forgetKeychain":
            let status = SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Self.keys.service,
                                        kSecUseDataProtectionKeychain as String: true] as CFDictionary)
            return Answer(value: Int(status))
        default: return nil
        }
    }
}
