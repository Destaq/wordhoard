import Foundation

// What the sync loop, the store and iCloud say to each other. JSON crosses
// these boundaries as Data, because the store's dictionaries aren't Sendable.

struct CloudItem: Sendable, Equatable {
    let name: String
    let kind: String
    let format: Int
    let envelope: Data          // canonical JSON
    var tag: Data?              // nil for a record never seen in iCloud
    var inline = true           // false: too large to travel inside the record
}

struct CloudPage: Sendable {
    var items = [CloudItem]()
    var failed = [String]()     // names that could not be read
    var deleted = [String]()    // reported in Settings, never obeyed
    let token: Data
    var more = false
}

enum ZoneLoss: String, Sendable { case notFound, deletedByUser, keychainReset }

enum CloudError: Error, Sendable, Equatable {
    case signedOut, offline, full, tokenExpired
    case retry(after: Double)
    case changed([String])      // someone saved first: the records at fault, fetch again
    case tooLarge               // halve, through a group
    case rejected([String])     // these records are refused for their own sake
    case zoneMissing(ZoneLoss)
    case noReply                // may or may not have been accepted
    case unsupported(String)
}

/// What a device was connected to: a place in iCloud and a person, both hashed.
/// A build for trying things out has a place of its own.
enum CloudAccount {
    static func name(place: String, user: String) -> String { place + "." + user }
    /// Whether these are two places, whoever is signed in. An account without a
    /// place has the same one as all others like it.
    static func moved(from old: String, to new: String) -> Bool {
        func place(_ name: String) -> Substring { name.contains(".") ? name.prefix { $0 != "." } : "" }
        return !old.isEmpty && place(old) != place(new)
    }
    /// What the writer has to be asked before the journal goes there. nil if it is
    /// where he synced before, or if he never has.
    static func question(from old: String, to new: String) -> PauseReason? {
        old.isEmpty || old == new ? nil : moved(from: old, to: new) ? .otherPlace : .otherAccount
    }
}

/// Which button the writer pressed to begin again with iCloud. An answer counts
/// only for the question that it belongs to.
enum SyncChoice: String, Sendable {
    case combine    // Combine again
    case upload     // Upload it again
    case account    // Use this account
    case place      // Connect to the new place
}

protocol Cloud: Sendable {
    /// The CloudAccount that is signed in now. nil when signed out.
    func account() async throws -> String?
    /// Whether someone is signed in and iCloud can be used. Asks for nothing else.
    func available() async throws -> Bool
    /// Creates the zone. Called only when sync is turned on, combined or uploaded again.
    func prepare() async throws
    /// True only if iCloud says that its copy can't be read by anyone any more,
    /// because the account's security was reset. Throws if it gave no clear answer.
    func unreadable() async throws -> Bool
    /// Asks once more, and deletes that copy if the answer is still the same.
    /// After any other answer nothing is deleted. Called only from SyncLoop.startAgain.
    func removeUnreadable(of account: String) async throws
    func changes(since token: Data?) async throws -> CloudPage
    /// How many days and manuscripts iCloud holds. Brings no writing here.
    func summary() async throws -> (days: Int, books: Int)
    /// All or nothing, only if unchanged. Returns new tags by name.
    func save(_ items: [CloudItem]) async throws -> [String: Data]
    /// Records by name, and the names iCloud is sure it doesn't have. One that
    /// it has and that can't be read is in neither. Throws only if the request failed.
    func fetch(_ names: [String]) async throws -> (items: [CloudItem], missing: [String])
}
extension Cloud {
    func available() async throws -> Bool { try await account() != nil }
}

// A record holds its envelope, or a single @ and the envelope in a file. An
// old file can stay behind when a record becomes small again, so the inline
// value always decides.
enum CloudFields {
    static let elsewhere = Data("@".utf8)

    static func encode(_ item: CloudItem) -> (data: Data, file: Data?) {
        item.inline ? (item.envelope, nil) : (elsewhere, item.envelope)
    }

    static func decode(data: Data?, file: @autoclosure () throws -> Data?) rethrows -> Data? {
        guard let data else { return nil }
        if data.first == UInt8(ascii: "{") { return data }
        return data == elsewhere ? try file() : nil
    }
}

enum PauseReason: String, Sendable { case otherAccount, otherPlace, otherLibrary, zoneLost, update, unsupported }

struct SyncState: Sendable, Equatable {
    var enabled = false
    var library = ""
    var account = ""
    var writer = ""
    var token: Data?
    var complete = false
    var pause: PauseReason?
    var lastSent: Int?
    var lastReceived: Int?
}

struct InboxSummary: Sendable, Equatable {
    var ready = 0               // rows the page can merge now
    var held = [String: Int]()  // the others, by reason
    var unreadable = [String]() // worth fetching again by name
    var question = false        // he has to choose something
    var first = false           // and nothing goes on before that: the first sync
    var newer = false           // a newer app writes to this library
    var closed = false          // whose library it is can't be read, so nothing goes in or out
}

/// `again`: the very same save as before, which got no answer.
struct Outgoing: Sendable { var batch = ""; var items = [CloudItem](); var more = false; var again = false }
enum ApplyResult: Sendable { case applied(Data), stale, refused(String) }

protocol SyncStoring: Sendable {
    func enable(library: String, account: String, writer: String) throws
    /// Forgets what was agreed with the earlier library. Keeps all writing.
    /// `copied`: the copy that has to exist before this was made just now.
    func restart(library: String, account: String, copied: Bool) throws
    func copyBeforeRestart() throws
    /// Keeps every table.
    func disable() throws
    func state() throws -> SyncState
    /// Inbox and token in one transaction. False if this answer came too late,
    /// or if a record failed and the same page should be asked for again.
    @discardableResult func receive(_ page: CloudPage, after token: Data?) throws -> Bool
    /// Records fetched by name. The ones not found any more are forgotten.
    func receive(named names: [String], _ items: [CloudItem]) throws
    /// iCloud no longer knows the token. Fetch everything again.
    func forgetToken(_ token: Data?) throws
    func sortInbox() throws -> InboxSummary
    func work() throws -> Data
    func apply(_ body: Data) throws -> ApplyResult
    /// Also writes down what is about to be sent.
    func outgoing(limit: Int, inlineBytes: Int) throws -> Outgoing
    func accepted(_ batch: String, tags: [String: Data]) throws
    /// Full or too large only, and never sent before. Anything else may still have been accepted.
    func refused(_ batch: String) throws
    /// iCloud won't take these records, whatever else is in the batch.
    func reject(_ names: [String], in batch: String) throws
    func pause(_ reason: PauseReason?) throws
    /// How the last pass ended, for the page.
    func note(_ state: SyncStatus.State) throws
    func countWaiting() throws
    /// The version of each record that was last merged here.
    func tags(_ names: [String]) throws -> [String: Data]
}

enum MergeAnswer: Sendable, Equatable { case applied, busy, noPage, refused(String) }
enum Trigger: String, Sendable { case opened, returned, edited, typing, timer, leaving, network, manual }

struct SyncStatus: Sendable, Equatable {
    enum State: String, Sendable {
        case off, idle, syncing, waiting, offline, signedOut, otherAccount, otherPlace, otherLibrary, full, zoneLost, update, ask, refused, unsupported
    }
    var state: State
    var retry: Double?          // seconds until it is worth trying again
    /// The store has written down how it went and what still waits.
    var noted = true
}

// Tests stop the program between any two steps. Nothing is set in the app.
enum Checkpoint {
    nonisolated(unsafe) static var reached: (@Sendable (String) -> Void)?
    static func hit(_ name: String) { reached?(name) }
}
