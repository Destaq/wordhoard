import Darwin
import Foundation

// Where the store app looks for the journal of the downloaded app. A sandboxed
// app can't open that folder until the user picks it, but it can see it.
//
// The bundle ID decides where. The app for the store looks in the place where
// the downloaded app has always kept its journal. A test build looks in an
// invented folder, and must not start when its setting is missing or leads to
// the journal of the person at this Mac.
enum OldJournal {
    static let setting = "WordhoardOldJournal"
    static let storeID = "com.simonilincev.wordhoard"
    static let testID = "com.simonilincev.wordhoard.sandboxtest"

    struct Refusal: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    // In the sandbox HOME is the container. The account still knows its home folder.
    static func accountHome() throws -> URL {
        guard let account = getpwuid(getuid()), let path = account.pointee.pw_dir else {
            throw Refusal("This Mac account has no home folder.")
        }
        return URL(filePath: String(cString: path), directoryHint: .isDirectory)
    }

    static func folder(info: [String: Any], bundleID: String?, home: URL) throws -> URL {
        if bundleID == storeID {
            guard info[setting] == nil else { throw Refusal("\(setting) belongs only in a test build.") }
            return home.appending(path: "Library/Application Support/Wordhoard", directoryHint: .isDirectory)
        }
        guard bundleID == testID else { throw Refusal("This build may only run as \(storeID) or \(testID).") }
        guard let path = info[setting] as? String, !path.isEmpty else {
            throw Refusal("\(setting) is missing from Info.plist.")
        }
        let full = path.hasPrefix("~/") ? home.path + path.dropFirst() : path
        guard full.hasPrefix("/") else { throw Refusal("\(setting) must be a full path.") }
        let folder = URL(filePath: full, directoryHint: .isDirectory)
        try refuseRealJournal(folder, home: home)
        return folder
    }

    // Only the app for the store may open the journal of the person at this Mac.
    static func check(_ folder: URL, bundleID: String?, home: URL) throws {
        if bundleID != storeID { try refuseRealJournal(folder, home: home) }
    }

    // Check a folder before anything in it is opened, including one the user
    // picked or a saved permission that followed a renamed folder.
    static func refuseRealJournal(_ folder: URL, home: URL) throws {
        for path in [folder.path, folder.path + "/journal.sqlite3", folder.path + "/backups"] {
            // The real folder may itself be a link, so check each step on the way.
            var steps = [[String]]()
            steps.append(try resolve(path) { steps.append($0) })
            if try steps.contains(where: { try leadsToRealJournal($0, home: home, end: $0 == steps.last) }) {
                throw Refusal("This test build must not use \(path). It leads to the real journal.")
            }
        }
    }

    // Follow every link by hand. realpath() stops at the first missing part,
    // so a link to a folder that doesn't exist yet would pass unnoticed.
    static func resolve(_ path: String, link follow: ([String]) -> Void = { _ in }) throws -> [String] {
        var done = [String](), links = 0
        var parts = path.split(separator: "/").map(String.init)
        while !parts.isEmpty {
            let part = parts.removeFirst()
            if part == "." { continue }
            if part == ".." { _ = done.popLast(); continue }
            let here = "/" + (done + [part]).joined(separator: "/")
            var file = stat()
            if lstat(here, &file) != 0 {
                guard errno == ENOENT || errno == ENOTDIR else { throw Refusal("Couldn’t check \(here).") }
            } else if file.st_mode & S_IFMT == S_IFLNK {
                links += 1
                var target = [UInt8](repeating: 0, count: Int(PATH_MAX))
                let length = readlink(here, &target, target.count)
                guard links <= 40, length > 0 else { throw Refusal("Couldn’t follow the link at \(here).") }
                follow(done + [part])
                let next = String(decoding: target[..<length], as: UTF8.self)
                if next.hasPrefix("/") { done = [] }
                parts = next.split(separator: "/").map(String.init) + parts
                continue
            }
            done.append(part)
        }
        return done
    }

    // Never touch the real folder itself. If it is a link to another place,
    // a different path to that place is therefore not noticed. Compare names,
    // and the parent folder by identity, which also covers /System/Volumes/Data
    // and other spellings of the same path. Refuse the parents as well, because
    // permission for one of them would include the journal. A link on the way
    // (not the end) may sit in a parent folder without harm.
    private static func leadsToRealJournal(_ parts: [String], home: URL, end: Bool) throws -> Bool {
        func same(_ a: String, _ b: String) -> Bool {
            a.compare(b, options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive]) == .orderedSame
        }
        let support = try resolve(home.path + "/Library/Application Support")
        let real = support + ["Wordhoard"]
        if (end || parts.count >= real.count) && zip(parts, real).allSatisfy(same) { return true }
        let parent = identity(support)
        for count in 0...parts.count {
            let here = identity(Array(parts.prefix(count)))
            guard here != nil, here == parent else { continue }
            if count == parts.count ? end : same(parts[count], "Wordhoard") { return true }
        }
        guard end else { return false }
        // The same folders by identity, for a parent spelled another way.
        let last = identity(parts)
        return last != nil && (0..<support.count).contains { identity(Array(support.prefix($0))) == last }
    }

    private struct Identity: Equatable { let device: dev_t, file: ino_t }

    private static func identity(_ parts: [String]) -> Identity? {
        var file = stat()
        return stat("/" + parts.joined(separator: "/"), &file) == 0 ? Identity(device: file.st_dev, file: file.st_ino) : nil
    }
}
