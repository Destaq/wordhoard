import Foundation
import Security
#if os(macOS)
import IOKit
#endif

// Every device writes under a name of its own, and the merge rules depend on
// it: two devices must never share one. The name is in the journal and, a
// second time, somewhere that doesn't travel with a copy of the journal.
// Where the two disagree, this is a copy, and it gets a new name.

/// The place that stays on this device.
protocol WriterKeys: Sendable {
    /// nil only if it is certain that there is none. Throws if it can't be read.
    func read(_ name: String) throws -> String?
    func write(_ writer: String, _ name: String) throws
}

enum WriterProblem: Error, Equatable {
    case locked             // or anything else that can pass
    case unavailable        // this build may not use the Keychain
}

/// Kept on this device alone, and out of iCloud Keychain. A backup can bring it
/// back to the same device and to no other.
struct KeychainKeys: WriterKeys {
    var service = (Bundle.main.bundleIdentifier ?? "Wordhoard") + ".sync-writer"
    /// The app whose items these are. nil: this one's own.
    var group: String?

    /// The two Mac apps can have one journal open, and one Mac is one device. So
    /// the app from the App Store keeps the name where the one from the website
    /// does, under the same words, and whichever comes first makes it. Its
    /// entitlements name this group. The download needs to know nothing of it.
    static let shared = KeychainKeys(service: "local.wordhoard.desktop.sync-writer", group: "74XZC9N7BV.local.wordhoard.desktop")

    private func query(_ name: String) -> [String: Any] {
        var query = ownQuery(name)
        if let group { query[kSecAttrAccessGroup as String] = group }
        return query
    }
    private func ownQuery(_ name: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: name,
         // On a Mac the older keychain ignores the protection below, and moves
         // to a new Mac with everything else.
         kSecUseDataProtectionKeychain as String: true, kSecAttrSynchronizable as String: false]
    }
    private static func problem(_ status: OSStatus) -> WriterProblem {
        status == errSecMissingEntitlement || status == errSecNotAvailable ? .unavailable : .locked
    }

    func read(_ name: String) throws -> String? {
        var query = query(name), found: CFTypeRef?
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = found as? Data, let writer = String(data: data, encoding: .utf8) else { throw Self.problem(status) }
        return writer
    }

    func write(_ writer: String, _ name: String) throws {
        let value: [String: Any] = [kSecValueData as String: Data(writer.utf8),
                                    kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(query(name) as CFDictionary, value as CFDictionary)
        if status == errSecItemNotFound { status = SecItemAdd(query(name).merging(value) { $1 } as CFDictionary, nil) }
        guard status == errSecSuccess else { throw Self.problem(status) }
    }
}

#if os(macOS)
/// For a Mac build without iCloud, which may not use that Keychain. The name
/// counts only together with the number of the Mac it was made on.
struct MacKeys: WriterKeys {
    let journal: Journal
    var mac: @Sendable () -> String? = Self.number

    func read(_ name: String) throws -> String? {
        guard let mac = mac() else { throw WriterProblem.locked }
        guard let row = try journal.syncValue("mac")?.split(separator: " "), row.count == 2, row[0] == SyncRecords.hash(mac + name) else { return nil }
        return String(row[1])
    }
    func write(_ writer: String, _ name: String) throws {
        guard let mac = mac() else { throw WriterProblem.locked }
        try journal.setSyncValue("mac", SyncRecords.hash(mac + name) + " " + writer)
    }

    @Sendable static func number() -> String? {
        let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPlatformExpertDevice"))
        guard service != 0 else { return nil }
        defer { IOObjectRelease(service) }
        return IORegistryEntryCreateCFProperty(service, kIOPlatformUUIDKey as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? String
    }
}
#endif

extension Journal {
    /// This device's name in the journal's records. Throws if it isn't certain
    /// now. Nothing may be sent then, and a later try can succeed.
    func syncWriter(_ keys: any WriterKeys) throws -> String {
        try makeSyncTables()
        let known = try syncValue("writer"), name = keyName, kept = try keys.read(name)
        if let kept, known == kept || known == nil, (try? Self.identifier(kept)) != nil { return try keep(kept, known) }
        // Copied from another device, or put together from two. The Keychain is
        // first: if the app stops in between, the two still disagree.
        let fresh = UUID().uuidString.lowercased()
        // A journal from before this check has a name and has never sent anything.
        try keys.write(fresh, name)
        guard try keys.read(name) == fresh else { throw WriterProblem.locked }
        return try keep(fresh, known)
    }
    private func keep(_ writer: String, _ known: String?) throws -> String {
        if known != writer { try setWriter(writer) }
        return writer
    }

    func syncWriter() throws -> String {
        #if STORE
        // Never a name of its own instead. The two would go on renaming this Mac.
        return try syncWriter(KeychainKeys.shared)
        #elseif os(macOS)
        // Without the right to use the Keychain, never fall back to one that
        // travels to another Mac.
        do { return try syncWriter(KeychainKeys()) } catch WriterProblem.unavailable { return try syncWriter(MacKeys(journal: self)) }
        #else
        return try syncWriter(KeychainKeys())
        #endif
    }

    // Two copies of a journal on one Mac are two devices. On an iPhone there is
    // only one, and its folder gets a new name with every update of the app.
    private var keyName: String {
        #if os(macOS)
        journalID + " " + SyncRecords.hash(home.path)
        #else
        journalID
        #endif
    }
}
