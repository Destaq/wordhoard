import CloudKit
import Foundation
import os

// The writer's private iCloud, as the sync loop sees it. This is the only file
// that knows CloudKit. It never deletes a record. It deletes its own zone in one
// case: see removeUnreadable. When Apple's answer isn't clear it says so: a save
// may or may not have arrived then.

/// The few calls Wordhoard makes. Tests answer them without Apple.
protocol CloudDatabase: Sendable {
    func accountStatus() async throws -> CKAccountStatus
    func userRecordID() async throws -> CKRecord.ID
    /// Creates the zone, or finds it, and says what it can do.
    func makeZone(_ zone: CKRecordZone.ID) async throws -> CKRecordZone
    /// With everything in it. Only CloudKitCloud.removeUnreadable may ask for this.
    func deleteZone(_ zone: CKRecordZone.ID) async throws
    func changes(in zone: CKRecordZone.ID, since token: CKServerChangeToken?, keys: [CKRecord.FieldKey]?, limit: Int) async throws -> CloudChanges
    func records(_ ids: [CKRecord.ID]) async throws -> [CKRecord.ID: Result<CKRecord, any Error>]
    /// All or none of them, and each only if nobody saved it in the meantime.
    func save(_ records: [CKRecord]) async throws -> [CKRecord.ID: Result<CKRecord, any Error>]
}

struct CloudChanges: Sendable {
    var records = [CKRecord.ID: Result<CKRecord, any Error>]()
    var deleted = [CKRecord.ID]()
    let token: CKServerChangeToken
    var more = false
}

/// Where the writing is kept. A build for trying things out has its own zone.
struct CloudPlace: Sendable {
    var container = "iCloud.com.simonilincev.wordhoard"
    var environment = "Production"
    var zone = "Writing"
}

struct AppleDatabase: CloudDatabase {
    private let container: CKContainer
    private var database: CKDatabase { container.privateCloudDatabase }

    /// The app ends here if it wasn't signed for this container.
    init(_ place: CloudPlace) { container = CKContainer(identifier: place.container) }

    // By default CloudKit keeps trying for seven days. The loop comes back by
    // itself, and it has to know how the last try ended.
    private static var patience: CKOperation.Configuration { patience(60, 300) }
    private static func patience(_ request: Double, _ all: Double) -> CKOperation.Configuration {
        let configuration = CKOperation.Configuration()
        configuration.qualityOfService = .userInitiated
        configuration.timeoutIntervalForRequest = request
        configuration.timeoutIntervalForResource = all
        return configuration
    }

    func accountStatus() async throws -> CKAccountStatus { try await container.accountStatus() }
    func userRecordID() async throws -> CKRecord.ID { try await container.userRecordID() }

    func makeZone(_ zone: CKRecordZone.ID) async throws -> CKRecordZone {
        try await database.configuredWith(configuration: Self.patience) { database in
            let saved = try await database.modifyRecordZones(saving: [CKRecordZone(zoneID: zone)], deleting: [])
            _ = try saved.saveResults[zone]?.get()
            // Only a zone that comes from the server says what it can do.
            guard let found = try await database.recordZones(for: [zone])[zone] else { throw CKError(.zoneNotFound) }
            return try found.get()
        }
    }

    // Not for long: what arrives late could meet a zone made since.
    func deleteZone(_ zone: CKRecordZone.ID) async throws {
        try await database.configuredWith(configuration: Self.patience(20, 20)) { database in
            guard let answer = try await database.modifyRecordZones(saving: [], deleting: [zone]).deleteResults[zone] else { throw CloudError.noReply }
            try answer.get()
        }
    }

    func changes(in zone: CKRecordZone.ID, since token: CKServerChangeToken?, keys: [CKRecord.FieldKey]?, limit: Int) async throws -> CloudChanges {
        try await database.configuredWith(configuration: Self.patience) { database in
            let answer = try await database.recordZoneChanges(inZoneWith: zone, since: token, desiredKeys: keys, resultsLimit: limit)
            return CloudChanges(records: answer.modificationResultsByID.mapValues { $0.map(\.record) },
                                deleted: answer.deletions.map(\.recordID), token: answer.changeToken, more: answer.moreComing)
        }
    }

    func records(_ ids: [CKRecord.ID]) async throws -> [CKRecord.ID: Result<CKRecord, any Error>] {
        try await database.configuredWith(configuration: Self.patience) { try await $0.records(for: ids) }
    }

    func save(_ records: [CKRecord]) async throws -> [CKRecord.ID: Result<CKRecord, any Error>] {
        try await database.configuredWith(configuration: Self.patience) {
            try await $0.modifyRecords(saving: records, deleting: [], savePolicy: .ifServerRecordUnchanged, atomically: true).saveResults
        }
    }
}

final class CloudKitCloud: Cloud {
    static let type = "Item"
    private enum Field { static let kind = "kind", format = "format", data = "data", file = "file" }
    private static let pageSize = 100

    private let database: any CloudDatabase, place: CloudPlace, zone: CKRecordZone.ID, folder: URL, freshFor: Duration
    // How often the account has changed, and what that was when it was last asked for.
    private let account = OSAllocatedUnfairLock(initialState: (changes: 0, seen: 0))
    private let observer: any NSObjectProtocol & Sendable

    /// `folder` holds the files of large records while they are sent. `freshFor`
    /// is how long ago iCloud may have been asked before its zone is deleted.
    init(_ database: any CloudDatabase, _ place: CloudPlace, folder: URL? = nil, freshFor: Duration = .seconds(30)) {
        // Another Wordhoard on this Mac may be sending from the same temporary folder.
        let own = ["iCloud", Bundle.main.bundleIdentifier ?? "", place.environment, place.zone].joined(separator: "-")
        let folder = folder ?? .temporaryDirectory.appending(component: own)
        (self.database, self.place, self.folder, self.freshFor) = (database, place, folder, freshFor)
        zone = CKRecordZone.ID(zoneName: place.zone)
        let account = self.account
        let token = NotificationCenter.default.addObserver(forName: .CKAccountChanged, object: nil, queue: nil) { _ in
            account.withLock { $0.changes += 1 }
        }
        observer = Observer(token)
        // Left behind if the app was stopped during a save.
        try? FileManager.default.removeItem(at: folder)
    }

    private final class Observer: NSObject, @unchecked Sendable {
        let token: any NSObjectProtocol
        init(_ token: any NSObjectProtocol) { self.token = token }
        deinit { NotificationCenter.default.removeObserver(token) }
    }

    // MARK: Account and zone

    func account() async throws -> String? {
        let changes = account.withLock { $0.changes }
        do {
            switch try await database.accountStatus() {
            case .available: break
            case .noAccount, .restricted: return nil
            // Signed in, but not ready. Apple asks for no other call now.
            case .temporarilyUnavailable: throw CloudError.retry(after: 60)
            case .couldNotDetermine: throw CloudError.noReply
            @unknown default: throw CloudError.noReply
            }
            let user = try await database.userRecordID().recordName
            account.withLock { $0.seen = changes }
            // Versions and tokens of another container, environment or zone mean
            // nothing here, so each of them counts as an account of its own.
            // The place is told apart from the person, so the writer hears which of them is new.
            let place = [place.container, place.environment, place.zone].joined(separator: "\n")
            return CloudAccount.name(place: SyncRecords.hash(place), user: SyncRecords.hash(place + "\n" + user))
        } catch let error as CloudError { throw error } catch {
            if (error as? CKError)?.code == .notAuthenticated { return nil }
            throw Self.meaning(of: error)
        }
    }

    // Before sync is on. Not even the account's own name is asked for.
    func available() async throws -> Bool { try await database.accountStatus() == .available }

    func prepare() async throws {
        do {
            let found = try await database.makeZone(zone)
            // Without this, half of a moved paragraph could arrive alone.
            guard found.capabilities.contains(.atomic) else { throw CloudError.unsupported("The zone can't save records together.") }
        } catch let error as CloudError { throw error } catch { throw Self.meaning(of: error) }
    }

    // MARK: After a reset

    // When somebody resets their iCloud security, the keys of the writing are
    // gone. Apple then answers zoneNotFound with a key of its own, and asks for
    // three steps in this order: delete the zone, make it again, upload what is
    // on the device (developer.apple.com, "Encrypting User Data").

    func unreadable() async throws -> Bool {
        // The same request that a pass begins with, for one record.
        do { _ = try await database.changes(in: zone, since: nil, keys: nil, limit: 1) } catch {
            if isReset(error) { return true }
            let meaning = Self.meaning(of: error)
            // Something else was said as well, so it isn't certain.
            if meaning == .zoneMissing(.keychainReset) { throw CloudError.noReply }
            guard case .zoneMissing = meaning else { throw meaning }
        }
        return false
    }

    // Exactly that answer, for our zone and with nothing else beside it.
    private func isReset(_ error: any Error) -> Bool {
        guard let error = error as? CKError else { return false }
        if error.code == .partialFailure {
            guard let each = error.partialErrorsByItemID, each.count == 1, let own = each[zone] as? CKError, own.code != .partialFailure else { return false }
            return isReset(own)
        }
        return error.code == .zoneNotFound && (error.userInfo[CKErrorUserDidResetEncryptedDataKey] as? NSNumber)?.boolValue == true
    }

    /// The only place where Wordhoard deletes something in iCloud.
    func removeUnreadable(of account: String) async throws {
        let asked = ContinuousClock.now
        guard let now = try await self.account() else { throw CloudError.signedOut }
        guard now == account else { throw CloudError.retry(after: 1) }
        // Another device may have made it again since he was told.
        guard try await unreadable() else { return }
        try sameAccount()
        // iOS can stop the app between the question and here, for hours.
        guard ContinuousClock.now - asked < freshFor else { throw CloudError.retry(after: 1) }
        do { try await database.deleteZone(zone) } catch {
            // Gone already, which is as good. prepare() shows whether it is.
            if case .zoneMissing = Self.meaning(of: error) { return }
            throw Self.meaning(of: error)
        }
    }

    // Another person may sign in while iCloud answers. Their writing must not
    // come in here, and what they don't have isn't gone.
    private func sameAccount() throws {
        guard account.withLock({ $0.changes == $0.seen }) else { throw CloudError.retry(after: 1) }
    }

    // MARK: Receiving

    func changes(since token: Data?) async throws -> CloudPage {
        var from: CKServerChangeToken?
        if let token {
            // One that can't be read any more is as good as expired.
            guard let known = try? NSKeyedUnarchiver.unarchivedObject(ofClass: CKServerChangeToken.self, from: token) else { throw CloudError.tokenExpired }
            from = known
        }
        do {
            let changes = try await database.changes(in: zone, since: from, keys: nil, limit: Self.pageSize)
            try sameAccount()
            var page = CloudPage(token: try NSKeyedArchiver.archivedData(withRootObject: changes.token, requiringSecureCoding: true), more: changes.more)
            for (id, result) in changes.records.sorted(by: { $0.key.recordName < $1.key.recordName }) {
                if let record = try? result.get(), let item = Self.item(record) { page.items.append(item) } else { page.failed.append(id.recordName) }
            }
            page.deleted = changes.deleted.map(\.recordName).sorted()
            return page
        } catch let error as CloudError { throw error } catch {
            // What Apple says to a token it can't make sense of. Nothing else
            // in this request could be at fault.
            if from != nil, (error as? CKError)?.code == .invalidArguments { throw CloudError.tokenExpired }
            throw Self.meaning(of: error)
        }
    }

    func summary() async throws -> (days: Int, books: Int) {
        var token: CKServerChangeToken?, kinds = [String: String]()
        do {
            while true {
                let page = try await database.changes(in: zone, since: token, keys: [Field.kind], limit: 200)
                for (id, result) in page.records { kinds[id.recordName] = try result.get()[Field.kind] as? String }
                for id in page.deleted { kinds[id.recordName] = nil }
                token = page.token
                if !page.more { break }
            }
        } catch {
            let meaning = Self.meaning(of: error)
            guard meaning == .zoneMissing(.notFound) else { throw meaning }
            return (0, 0)
        }
        return (kinds.values.count { $0 == "day" }, kinds.values.count { $0 == "book" })
    }

    func fetch(_ names: [String]) async throws -> (items: [CloudItem], missing: [String]) {
        var items = [CloudItem](), missing = [String]()
        for start in stride(from: 0, to: names.count, by: Self.pageSize) {
            let names = names[start..<min(start + Self.pageSize, names.count)]
            let found: [CKRecord.ID: Result<CKRecord, any Error>]
            do { found = try await database.records(names.map { CKRecord.ID(recordName: $0, zoneID: zone) }) } catch {
                guard let each = (error as? CKError)?.partialErrorsByItemID as? [CKRecord.ID: any Error] else { throw Self.meaning(of: error) }
                found = each.mapValues { .failure($0) }
            }
            try sameAccount()
            for name in names {
                switch found[CKRecord.ID(recordName: name, zoneID: zone)] {
                case .success(let record): if let item = Self.item(record) { items.append(item) }
                case .failure(let error):
                    // The one answer that says there is no such record. A
                    // missing zone or a lost connection doesn't.
                    if (error as? CKError)?.code == .unknownItem { missing.append(name) }
                    else if case .zoneMissing = Self.meaning(of: error) { throw Self.meaning(of: error) }
                case nil: break
                }
            }
        }
        return (items, missing)
    }

    /// Reads a file at once. The system may remove it at any time.
    private static func item(_ record: CKRecord) -> CloudItem? {
        guard record.recordType == type else { return nil }
        let name = record.recordID.recordName, format = record[Field.format] as? Int ?? 0
        func file() throws -> Data? { try (record[Field.file] as? CKAsset)?.fileURL.map { try Data(contentsOf: $0) } }
        var envelope = try? CloudFields.decode(data: record.encryptedValues[Field.data] as? Data, file: try file())
        // A later version may keep its text elsewhere. Say only that it is newer.
        if envelope == nil, format > 1 { envelope = Data("{\"format\":\(format)}".utf8) }
        return envelope.map { CloudItem(name: name, kind: record[Field.kind] as? String ?? SyncRecords.kind(name), format: format, envelope: $0, tag: tag(record)) }
    }

    // MARK: Tags

    // Everything CloudKit knows about a record beside its fields. A record made
    // from it is saved only if nobody has changed it since.
    static func tag(_ record: CKRecord) -> Data {
        let coder = NSKeyedArchiver(requiringSecureCoding: true)
        record.encodeSystemFields(with: coder)
        coder.finishEncoding()
        return coder.encodedData
    }
    private func record(_ item: CloudItem) -> CKRecord? {
        let id = CKRecord.ID(recordName: item.name, zoneID: zone)
        guard let tag = item.tag else { return CKRecord(recordType: Self.type, recordID: id) }
        guard let coder = try? NSKeyedUnarchiver(forReadingFrom: tag) else { return nil }
        coder.requiresSecureCoding = true
        defer { coder.finishDecoding() }
        guard let record = CKRecord(coder: coder), record.recordType == Self.type, record.recordID == id else { return nil }
        return record
    }

    // MARK: Sending

    func save(_ items: [CloudItem]) async throws -> [String: Data] {
        // A tag that can't be read is no reason to save without looking. The
        // loop fetches these again and gets new ones.
        var records = [CKRecord](), unreadable = [String]()
        for item in items { if let record = record(item) { records.append(record) } else { unreadable.append(item.name) } }
        if !unreadable.isEmpty { throw CloudError.changed(unreadable) }

        let files = folder.appending(component: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: files) }
        do {
            for (record, item) in zip(records, items) {
                let (data, file) = CloudFields.encode(item)
                record[Field.kind] = item.kind
                record[Field.format] = item.format
                record.encryptedValues[Field.data] = data
                record[Field.file] = try file.map { bytes in
                    try FileManager.default.createDirectory(at: files, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
                    let url = files.appending(component: UUID().uuidString)
                    try bytes.write(to: url, options: .atomic)
                    return CKAsset(fileURL: url)
                }
            }
        } catch { throw CloudError.retry(after: 60) }   // No room for the files. Nothing was sent.
        try sameAccount()

        let answer: [CKRecord.ID: Result<CKRecord, any Error>]
        do { answer = try await database.save(records) } catch { throw Self.refusal(error, items.count) }
        var tags = [String: Data](), errors = [String: any Error]()
        for record in records {
            switch answer[record.recordID] {
            case .success(let saved): tags[record.recordID.recordName] = Self.tag(saved)
            case .failure(let error): errors[record.recordID.recordName] = error
            case nil: errors[record.recordID.recordName] = CloudError.noReply
            }
        }
        if errors.isEmpty {
            // It may have gone into the library of whoever signed in meanwhile.
            guard account.withLock({ $0.changes == $0.seen }) else { throw CloudError.noReply }
            return tags
        }
        // Some saved and some not can't happen in such a zone. If it does, the
        // next fetch shows what arrived.
        throw tags.isEmpty ? Self.refusal(errors) : CloudError.noReply
    }

    // MARK: What an error means

    /// Why a whole save failed. Only an answer from iCloud itself is a no.
    private static func refusal(_ error: any Error, _ count: Int) -> CloudError {
        if let each = (error as? CKError)?.partialErrorsByItemID as? [CKRecord.ID: any Error], !each.isEmpty {
            return refusal(Dictionary(each.map { ($0.key.recordName, $0.value) }) { first, _ in first })
        }
        switch meaning(of: error) {
        case .full: return .full
        case .tooLarge: return .tooLarge
        case .retry(let after): return .retry(after: after)
        case .zoneMissing(let loss): return .zoneMissing(loss)
        case .unsupported(let why): return .unsupported(why)
        // One record alone is refused, so it is clear which.
        default: return .noReply
        }
    }

    // In a refused batch the records at fault have errors of their own. All
    // others only say that the batch was refused.
    private static func refusal(_ errors: [String: any Error]) -> CloudError {
        var changed = [String](), rejected = [String](), other = [CloudError]()
        for (name, error) in errors.sorted(by: { $0.key < $1.key }) {
            switch (error as? CKError)?.code {
            case .batchRequestFailed: continue
            // A record that is gone was changed as well.
            case .serverRecordChanged, .unknownItem: changed.append(name)
            case .invalidArguments, .constraintViolation: rejected.append(name)
            default: other.append(refusal(error, 1))
            }
        }
        // What was sent is forgotten after full and too large. So these must be
        // the only reasons there are.
        if other.contains(.noReply) { return .noReply }
        if let loss = other.first(where: { if case .zoneMissing = $0 { true } else { false } }) { return loss }
        if other.contains(.full) { return .full }
        if let first = other.first { return first }
        if !changed.isEmpty { return .changed(changed) }
        return rejected.isEmpty ? .noReply : .rejected(rejected)
    }

    private static func meaning(of error: any Error) -> CloudError {
        if let error = error as? CloudError { return error }
        guard let error = error as? CKError else { return (error as? URLError)?.code == .notConnectedToInternet ? .offline : .noReply }
        let wait = (error.userInfo[CKErrorRetryAfterKey] as? NSNumber)?.doubleValue
        switch error.code {
        case .partialFailure:
            // For one zone or one page. Any of them says what is wrong.
            let each = (error.partialErrorsByItemID ?? [:]).values.filter { ($0 as? CKError)?.code != .batchRequestFailed && ($0 as? CKError)?.code != .partialFailure }
            let all = each.map { meaning(of: $0) }
            if let loss = all.first(where: { if case .zoneMissing = $0 { true } else { false } }) { return loss }
            // The time to wait can be with the whole answer, not with its parts.
            if case .retry(let after)? = all.first, let wait { return .retry(after: max(after, wait)) }
            return all.first ?? wait.map { .retry(after: $0) } ?? .noReply
        // There is no connection at all.
        case .networkUnavailable: return .offline
        // The connection broke, or nothing came in time. The next try can work, if Apple doesn't say when.
        case .networkFailure: return wait.map { .retry(after: $0) } ?? .noReply
        case .notAuthenticated: return .signedOut
        case .accountTemporarilyUnavailable: return .retry(after: wait ?? 60)
        case .quotaExceeded: return .full
        case .limitExceeded: return .tooLarge
        case .changeTokenExpired: return .tokenExpired
        case .userDeletedZone: return .zoneMissing(.deletedByUser)
        case .zoneNotFound:
            let reset = (error.userInfo[CKErrorUserDidResetEncryptedDataKey] as? NSNumber)?.boolValue == true
            return .zoneMissing(reset ? .keychainReset : .notFound)
        case .serviceUnavailable, .requestRateLimited, .zoneBusy: return .retry(after: wait ?? 30)
        case .missingEntitlement, .badContainer, .badDatabase, .incompatibleVersion, .managedAccountRestricted, .permissionFailure:
            return .unsupported("CloudKit error \(error.code.rawValue)")
        default: return wait.map { .retry(after: $0) } ?? .noReply
        }
    }
}
