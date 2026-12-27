import CloudKit
import Foundation
#if os(iOS)
@testable import Wordhoard // The Mac's tests are one program with the app.
#endif

/// Apple's side of iCloud, in memory. It holds real records, tags and tokens,
/// so the code that talks to CloudKit runs whole, and any call can fail. Its
/// answers are those that Apple gave on 25 Dec 2026 (tests/icloud-trial.ts).
final class StandInDatabase: CloudDatabase, @unchecked Sendable {
    enum Call { case status, user, zone, changes, records, save, delete }
    enum Fault {
        case error(any Error)       // nothing happened
        case after(any Error)       // it happened, and the answer got lost
        case each([String: any Error])  // for these records alone
        case partial([String: any Error])   // what no zone of ours should do
        case unreadable([String])   // the record comes, its file doesn't
    }
    struct Row { var record: CKRecord, seq: Int, deleted = false }

    private let lock = NSLock()
    private var faults = [(call: Call, fault: Fault)]()
    private var rows = [String: Row](), seq = 0, zones = 0
    private var folder: URL
    var status = CKAccountStatus.available, user = "_someone", hasZone = false, atomic = true
    /// iCloud's security was reset: the zone is there, and nobody can read or use it.
    var isReset = false
    /// Something happens on this device while iCloud answers.
    var during: ((Call) -> Void)?
    private(set) var asked = [Call](), limit = 0

    init(_ folder: URL) throws {
        self.folder = folder.appending(component: UUID().uuidString)
        try FileManager.default.createDirectory(at: self.folder, withIntermediateDirectories: true)
    }
    func fail(_ call: Call, _ fault: Fault) { lock.withLock { faults.append((call, fault)) } }
    func names() -> [String] { lock.withLock { rows.filter { !$0.value.deleted }.keys.sorted() } }
    func record(_ name: String) -> CKRecord? { lock.withLock { rows[name]?.record } }
    /// Another app, or iCloud itself, does something to a record.
    func change(_ name: String, _ action: (CKRecord) -> Void) {
        lock.withLock {
            let record = rows[name]?.record ?? CKRecord(recordType: "Item", recordID: CKRecord.ID(recordName: name, zoneID: .init(zoneName: "Writing")))
            action(record)
            seq += 1
            Self.setTag(record, "\(seq)")
            rows[name] = Row(record: record, seq: seq)
        }
    }
    /// The writer deletes everything in Settings.
    func deleteZone() { lock.withLock { hasZone = false; rows = [:] } }
    func delete(_ name: String) { lock.withLock { seq += 1; rows[name]?.seq = seq; rows[name]?.deleted = true } }

    static func error(_ code: CKError.Code, _ info: [String: Any] = [:]) -> CKError {
        CKError(_nsError: NSError(domain: CKErrorDomain, code: code.rawValue, userInfo: info))
    }
    static func several(_ errors: [String: any Error]) -> CKError {
        let each = Dictionary(uniqueKeysWithValues: errors.map { (CKRecord.ID(recordName: $0, zoneID: .init(zoneName: "Writing")), $1) })
        return error(.partialFailure, [CKPartialErrorsByItemIDKey: each])
    }
    // For one record at most, and for a whole save. Both count without files.
    static let recordBytes = 1_047_808, saveBytes = 4_096_000, saveRecords = 400

    // Only a server gives these out. The tests need them without one.
    private static func setTag(_ record: CKRecord, _ tag: String) { _ = record.perform(NSSelectorFromString("setEtag:"), with: tag) }
    /// What it holds is "zone:number". Anything else isn't one of Apple's.
    static func token(_ text: String) -> CKServerChangeToken {
        let made = (CKServerChangeToken.self as AnyObject).perform(NSSelectorFromString("alloc")).takeUnretainedValue() as AnyObject
        return made.perform(NSSelectorFromString("initWithData:"), with: Data(text.utf8) as NSData).takeUnretainedValue() as! CKServerChangeToken
    }
    private func seq(_ token: CKServerChangeToken?) throws -> Int {
        guard let token else { return 0 }
        let parts = String(decoding: token.value(forKey: "data") as? Data ?? Data(), as: UTF8.self).split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2 else { throw Self.error(.invalidArguments) }
        // Of another zone, or of this one before it was deleted and made again.
        guard parts[0] == zones else { throw Self.error(.changeTokenExpired) }
        return parts[1]
    }

    private func take(_ call: Call) throws -> Fault? {
        asked.append(call)
        during?(call)
        guard let i = faults.firstIndex(where: { $0.call == call }) else { return nil }
        let fault = faults.remove(at: i).fault
        if case .error(let error) = fault { throw error }
        return fault
    }
    private func end(_ fault: Fault?) throws { if case .after(let error) = fault { throw error } }
    static let reset = error(.zoneNotFound, [CKErrorUserDidResetEncryptedDataKey: NSNumber(value: true)])
    private var gone: CKError? { isReset ? Self.reset : hasZone ? nil : Self.error(.zoneNotFound) }
    private func check(_ fault: Fault?) throws { if let gone { throw gone } }

    func accountStatus() async throws -> CKAccountStatus { try lock.withLock { _ = try take(.status); return status } }
    func userRecordID() async throws -> CKRecord.ID {
        try lock.withLock {
            _ = try take(.user)
            if status != .available { throw Self.error(.notAuthenticated) }
            return CKRecord.ID(recordName: user)
        }
    }
    func makeZone(_ zone: CKRecordZone.ID) async throws -> CKRecordZone {
        try lock.withLock {
            let fault = try take(.zone), made = CKRecordZone(zoneID: zone)
            if isReset { throw Self.reset }
            if !hasZone { zones += 1 }
            hasZone = true
            if atomic { made.setValue(CKRecordZone.Capabilities.atomic.rawValue, forKey: "capabilities") }
            try end(fault)
            return made
        }
    }
    func deleteZone(_ zone: CKRecordZone.ID) async throws {
        try lock.withLock {
            let fault = try take(.delete)
            if !hasZone { throw Self.error(.zoneNotFound) }
            (hasZone, isReset, rows) = (false, false, [:])
            try end(fault)
        }
    }
    func changes(in zone: CKRecordZone.ID, since token: CKServerChangeToken?, keys: [CKRecord.FieldKey]?, limit: Int) async throws -> CloudChanges {
        try lock.withLock {
            let fault = try take(.changes)
            try check(fault)
            let since = try seq(token)
            self.limit = limit
            let new = rows.filter { $0.value.seq > since }.sorted { $0.value.seq < $1.value.seq }, page = new.prefix(limit)
            var answer = CloudChanges(token: Self.token("\(zones):\(page.last?.value.seq ?? max(seq, since))"), more: new.count > page.count)
            for (name, row) in page {
                if row.deleted { answer.deleted.append(row.record.recordID) } else { answer.records[row.record.recordID] = result(name, row, fault) }
            }
            try end(fault)
            return answer
        }
    }
    private func result(_ name: String, _ row: Row, _ fault: Fault?) -> Result<CKRecord, any Error> {
        if case .each(let errors) = fault, let error = errors[name] { return .failure(error) }
        let record = row.record.copy() as! CKRecord
        if case .unreadable(let names) = fault, names.contains(name) { record["file"] = CKAsset(fileURL: folder.appending(component: "gone")) }
        return .success(record)
    }
    func records(_ ids: [CKRecord.ID]) async throws -> [CKRecord.ID: Result<CKRecord, any Error>] {
        try lock.withLock {
            let fault = try take(.records)
            var answer = [CKRecord.ID: Result<CKRecord, any Error>]()
            // Said for each record, and not for the request.
            if let gone { return Dictionary(uniqueKeysWithValues: ids.map { ($0, .failure(gone)) }) }
            for id in ids {
                let row = rows[id.recordName]
                if let row, !row.deleted { answer[id] = result(id.recordName, row, fault) }
                else if case .each(let errors) = fault, let error = errors[id.recordName] { answer[id] = .failure(error) }
                else { answer[id] = .failure(Self.error(.unknownItem)) }
            }
            try end(fault)
            return answer
        }
    }
    func save(_ records: [CKRecord]) async throws -> [CKRecord.ID: Result<CKRecord, any Error>] {
        try lock.withLock {
            let fault = try take(.save)
            if records.count > Self.saveRecords { throw Self.error(.limitExceeded) }
            if let gone { return Dictionary(uniqueKeysWithValues: records.map { ($0.recordID, .failure(gone)) }) }
            var errors = [String: any Error](), bytes = 0
            for record in records {
                let size = (record.encryptedValues["data"] as? Data)?.count ?? 0
                bytes += size
                if size > Self.recordBytes { errors[record.recordID.recordName] = Self.error(.limitExceeded); continue }
                let row = rows[record.recordID.recordName], there = row?.deleted == false ? row?.record.recordChangeTag : nil
                if record.recordChangeTag == there { continue }
                errors[record.recordID.recordName] = Self.error(there == nil ? .unknownItem : .serverRecordChanged)
            }
            // Too large together: every record says so. One alone: only that one does.
            if bytes > Self.saveBytes { errors = Dictionary(uniqueKeysWithValues: records.map { ($0.recordID.recordName, Self.error(.limitExceeded)) }) }
            if case .each(let given) = fault { errors = given }
            // No error is thrown for these. Each record has its own answer.
            if !errors.isEmpty {
                return Dictionary(uniqueKeysWithValues: records.map { ($0.recordID, .failure(errors[$0.recordID.recordName] ?? Self.error(.batchRequestFailed))) })
            }
            var answer = [CKRecord.ID: Result<CKRecord, any Error>]()
            for record in records {
                let name = record.recordID.recordName, saved = record.copy() as! CKRecord
                if case .partial(let errors) = fault, let error = errors[name] { answer[record.recordID] = .failure(error); continue }
                // A field that a save doesn't mention stays as it was.
                if let before = rows[name], !before.deleted {
                    for key in before.record.allKeys() where !record.changedKeys().contains(key) && key != "data" { saved[key] = before.record[key] }
                }
                if let url = (saved["file"] as? CKAsset)?.fileURL {
                    // iCloud has its own copy. The app removes the one it sent.
                    let own = folder.appending(component: UUID().uuidString)
                    try FileManager.default.copyItem(at: url, to: own)
                    saved["file"] = CKAsset(fileURL: own)
                }
                seq += 1
                Self.setTag(saved, "\(seq)")
                rows[name] = Row(record: saved, seq: seq)
                answer[record.recordID] = .success(saved.copy() as! CKRecord)
            }
            try end(fault)
            return answer
        }
    }
}
