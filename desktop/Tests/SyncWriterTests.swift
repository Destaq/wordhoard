import Foundation
import os

/// A Keychain in memory. One belongs to one device.
private final class TestKeys: WriterKeys, @unchecked Sendable {
    var names = [String: String](), problem: WriterProblem?, forgets = false
    func read(_ name: String) throws -> String? { if let problem { throw problem }; return names[name] }
    func write(_ writer: String, _ name: String) throws { if let problem { throw problem }; if !forgets { names[name] = writer } }
}

func testSyncWriter(in folder: URL, root: URL) throws {
    let folder = folder.appending(component: "writers")
    func open(_ name: String) throws -> Journal { try Journal(home: folder.appending(component: name), publicRoot: root, clock: .system, keepsOriginals: false) }
    func copy(_ from: String, _ to: String) throws -> Journal {
        try FileManager.default.copyItem(at: folder.appending(component: from), to: folder.appending(component: to))
        return try open(to)
    }
    func fails(_ expected: WriterProblem, _ action: () throws -> String) {
        do { _ = try action(); preconditionFailure("no error") } catch { precondition(error as? WriterProblem == expected, "\(error)") }
    }
    let mac = TestKeys(), journal = try open("a")
    // The same device and the same journal: the same name, however often it is asked.
    let first = try journal.syncWriter(mac)
    try syncCheck(journal.syncWriter(mac) == first && open("a").syncWriter(mac) == first && journal.syncValue("writer") == first && mac.names.count == 1)

    // A journal copied or moved to another device gets a name of its own there.
    // The one it came from keeps its own.
    let other = TestKeys(), moved = try copy("a", "b"), second = try moved.syncWriter(other)
    try syncCheck(second != first && moved.syncWriter(other) == second && journal.syncWriter(mac) == first)
    // Also if that device knows another journal, or this one under another name.
    let third = TestKeys()
    _ = try open("c").syncWriter(third)
    try syncCheck(![first, second].contains(copy("a", "d").syncWriter(third)) && third.names.count == 2)
    #if os(macOS)
    // Two copies on one Mac are two devices as well.
    let twin = try copy("a", "e"), fourth = try twin.syncWriter(mac)
    try syncCheck(fourth != first && journal.syncWriter(mac) == first && twin.syncWriter(mac) == fourth)
    #endif

    // An older copy of the journal, put back on its own device, keeps the name.
    let db = try SQLite(journal.path)
    try db.run("DELETE FROM sync_state WHERE name='writer'")
    try syncCheck(journal.syncWriter(mac) == first)
    // The two disagree: neither can be trusted, so there is a new one in both.
    try db.run("INSERT OR REPLACE INTO sync_state (name,value) VALUES ('writer',?)", [second])
    let fifth = try journal.syncWriter(mac)
    try syncCheck(![first, second].contains(fifth) && journal.syncValue("writer") == fifth && mac.names.values.contains(fifth))
    // The Keychain was emptied.
    mac.names = [:]
    let sixth = try journal.syncWriter(mac)
    try syncCheck(sixth != fifth && journal.syncWriter(mac) == sixth)

    // Locked: no name now, and nothing changes. Later it is the old one.
    mac.problem = .locked
    fails(.locked) { try journal.syncWriter(mac) }
    mac.problem = nil
    try syncCheck(journal.syncWriter(mac) == sixth)
    // A Keychain that takes a name and doesn't keep it.
    let broken = TestKeys()
    broken.forgets = true
    fails(.locked) { try copy("a", "f").syncWriter(broken) }

    #if os(macOS)
    // Without the right to the Keychain, the name counts on this Mac alone.
    let number = OSAllocatedUnfairLock<String?>(initialState: "Mac 1"), plain = try open("g")
    func keys(_ journal: Journal) -> MacKeys { MacKeys(journal: journal) { number.withLock { $0 } } }
    let here = try plain.syncWriter(keys(plain))
    try syncCheck(plain.syncWriter(keys(plain)) == here)
    // The whole folder is carried to a new Mac, to the same place on it.
    number.withLock { $0 = "Mac 2" }
    let there = try plain.syncWriter(keys(plain))
    try syncCheck(there != here && plain.syncWriter(keys(plain)) == there)
    number.withLock { $0 = nil }
    fails(.locked) { try plain.syncWriter(keys(plain)) }
    precondition(MacKeys.number()?.isEmpty == false)
    #endif
}
