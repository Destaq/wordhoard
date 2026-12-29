import CryptoKit
import Foundation
import os

struct Backups: Sendable {
    typealias Record = Journal.Record

    struct Damage: Error {
        let item: String
        var warning: String { "The \(item) is damaged. Wordhoard kept your earlier backups." }
        var message: String { "The \(item) is damaged. Wordhoard could not make a backup." }
    }

    // No room for today's copy. The save itself may still fit, so go on with it.
    struct Full: Error {
        let warning = "There isn't enough space for today's automatic backup. Your writing is still saved. Free up some space on this device."
    }

    static func outOfSpace(_ error: any Error) -> Bool {
        var next: NSError? = error as NSError
        while let error = next {
            if error.domain == NSPOSIXErrorDomain, [ENOSPC, EDQUOT, EFBIG].contains(Int32(error.code)) { return true }
            if error.domain == NSCocoaErrorDomain, error.code == NSFileWriteOutOfSpaceError { return true }
            next = error.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return false
    }

    static func checked<T>(_ item: String, _ read: () throws -> T) throws -> T {
        do { return try read() }
        catch { throw Damage(item: item) }
    }

    static func revision(_ value: Any, project: Bool) throws -> Record {
        // The first edit of a legacy entry can archive its revision zero.
        guard let item = value as? Record, item["updatedAt"] != nil, item["revision"] != nil,
              !project || (item["revision"] as? Int ?? 0) > 0
        else { throw JournalError.invalid }
        return try project ? Journal.project(item) : Journal.entry(item)
    }

    enum Section: String {
        case entries, projects, dayDrafts, revisions, projectRevisions

        // The document must match its primary key as well as pass the import
        // validator. A well-formed draft for another date is still damaged.
        private var source: (item: String, table: String, identity: String, order: String) {
            let page = "day=json_extract(body,'$.date')", book = "id=json_extract(body,'$.id')"
            let number = "revision=json_extract(body,'$.revision')"
            switch self {
            case .entries: return ("journal entry", "entries", page, "day")
            case .projects: return ("manuscript", "projects", book, "rowid")
            case .dayDrafts:
                return ("dated manuscript draft", "day_drafts", page +
                        " AND projectId=json_extract(body,'$.projectId') AND chapterId=json_extract(body,'$.chapterId')",
                        "day,projectId,rowid")
            case .revisions:
                return ("entry revision", "revisions", "\(page) AND \(number) AND revision < " +
                        "(SELECT json_extract(e.body,'$.revision') FROM entries e WHERE e.day=revisions.day)", "day,revision")
            case .projectRevisions:
                return ("manuscript revision", "project_revisions", "\(book) AND \(number) AND revision < " +
                        "(SELECT json_extract(p.body,'$.revision') FROM projects p WHERE p.id=project_revisions.id)", "id,revision")
            }
        }

        // Stored rows must still have their version stamps. The exception
        // is an early journal page from before revisions existed.
        func stored(_ row: Record) throws -> Record? {
            switch self {
            case .entries, .revisions:
                guard (row["revision"] != nil && row["updatedAt"] != nil) ||
                      (self == .entries && row["revision"] == nil && row["updatedAt"] == nil)
                else { throw JournalError.invalid }
                return try Journal.storedEntry(row)
            case .projects, .projectRevisions:
                guard (row["revision"] as? Int ?? 0) > 0, row["updatedAt"] != nil else { throw JournalError.invalid }
                return try Journal.storedProject(row)
            case .dayDrafts: return try Journal.storedDraft(row)
            }
        }

        func read(_ db: SQLite, _ consume: @escaping (Record) throws -> Void) throws {
            let (item, table, identity, order) = source
            do {
                try db.run("""
                    SELECT CASE WHEN typeof(body)='text' AND json_valid(body) AND \(identity)
                    THEN body ELSE '' END FROM \(table) ORDER BY \(order)
                    """) { body in
                    guard let row = try WebService.parse(Data(body.utf8)) as? Record
                    else { throw JournalError.invalid }
                    if let record = try stored(row) { try consume(record) }
                }
            } catch is JournalError { throw Damage(item: item) }
        }
    }

    private static func validate(_ bytes: Data) throws {
        guard let copy = try WebService.parse(bytes) as? Record,
              copy["entries"] != nil,
              ["entries", "projects", "dayDrafts"].contains(where: { (copy[$0] as? [Any])?.isEmpty == false })
        else { throw JournalError.invalid }
        let version = try Journal.integer(copy["version"] ?? 1, 2, minimum: 1)
        guard version == 2 || (copy["revisions"] == nil && copy["projectRevisions"] == nil && copy["goal"] == nil)
        else { throw JournalError.invalid }
        if let goal = copy["goal"] { _ = try Journal.integer(goal, 100_000, minimum: 1) }
        if let earned = copy["earned"] { _ = try Journal.earnedData(earned) }
        // Existing files follow the import rules, including version defaults
        // and the first-wins treatment of duplicates in older backups.
        var parents = [String: Int]()
        for section in [Section.entries, .projects, .dayDrafts, .revisions, .projectRevisions] {
            guard let rows = (copy[section.rawValue] ?? []) as? [Record] else { throw JournalError.invalid }
            var seen = Set<String>()
            for row in rows {
                let item: Record
                switch section {
                case .entries: item = try Journal.entry(row)
                case .projects: item = try Journal.project(row)
                case .dayDrafts:
                    _ = try Journal.dayDraft(row)
                    continue
                case .revisions, .projectRevisions:
                    item = try revision(row, project: section == .projectRevisions)
                }
                guard version == 2 else { continue }
                let book = section == .projects || section == .projectRevisions
                guard var key = item[book ? "id" : "date"] as? String, let number = item["revision"] as? Int
                else { throw JournalError.invalid }
                if section == .entries || section == .projects {
                    parents[key] = max(1, number)
                } else {
                    guard let parent = parents[key], number < parent else { throw JournalError.invalid }
                    key += "/\(number)"
                }
                guard seen.insert(key).inserted else { throw JournalError.invalid }
            }
        }
    }

    // Cache only successfully verified files. Ordinary saves check the
    // file's identity and both change times without reopening the snapshot.
    private struct Stamp: Hashable {
        let device: dev_t, inode: ino_t, size: off_t
        let modified: Int, modifiedNs: Int, changed: Int, changedNs: Int

        init(_ info: stat) {
            device = info.st_dev
            inode = info.st_ino
            size = info.st_size
            modified = info.st_mtimespec.tv_sec
            modifiedNs = info.st_mtimespec.tv_nsec
            changed = info.st_ctimespec.tv_sec
            changedNs = info.st_ctimespec.tv_nsec
        }
    }
    private let verified = OSAllocatedUnfairLock(initialState: Set<Stamp>())
    private let failed = OSAllocatedUnfairLock<(day: String, retry: ContinuousClock.Instant, error: any Error)?>(initialState: nil)

    private func remember(_ info: stat) {
        verified.withLock {
            if $0.count >= 32 { $0.removeAll() }
            $0.insert(Stamp(info))
        }
    }

    // Earlier versions made plain JSON, and so is a copy that was unpacked
    // here. Both kinds stay as they are. For rotation, those of one day are
    // one backup, so unpacking a copy never costs an older day.
    static let endings = [".json.gz", ".json"]

    private func isVerified(_ info: stat) -> Bool { verified.withLock { $0.contains(Stamp(info)) } }

    private static func read(_ url: URL, limit: Int? = nil) throws -> Data {
        let fd = open(url.path, O_RDONLY | O_NOFOLLOW)
        guard fd >= 0 else { throw JournalError.database }
        let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        guard url.pathExtension == "gz" else {
            if let limit { return try file.read(upToCount: limit) ?? Data() }
            return try file.readToEnd() ?? Data()
        }
        var bytes = Data()
        func take(_ piece: Data) -> Bool {
            bytes.append(piece)
            return limit.map { bytes.count < $0 } ?? true
        }
        if let limit { try Gzip.read(file, block: 512, take); return bytes.prefix(limit) }
        try Gzip.read(file, take)
        return bytes
    }

    // Keep the marker first so it travels with renamed copies and finding
    // the newest snapshot never has to load years of writing.
    private static let prefix = #"{"snapshotSequence":"#

    private static func sequence(_ url: URL, _ info: stat) -> Int? {
        guard info.st_mode & S_IFMT == S_IFREG else { return 0 }
        let bytes: Data
        do { bytes = try read(url, limit: 40) }
        catch is Gzip.Damaged { return 0 }
        catch { return nil } // Never prune an unreadable copy.
        let header = String(decoding: bytes, as: UTF8.self)
        guard header.hasPrefix(prefix), let comma = header.firstIndex(of: ",") else { return 0 }
        let digits = String(header[..<comma].dropFirst(prefix.count))
        return Journal.matches(digits, "[0-9]{1,16}") ? Int(digits) ?? 0 : 0
    }

    private struct Copy {
        let url: URL, info: stat, number: Int?
        var place = (0, 0)

        var day: Substring { url.lastPathComponent.prefix(10) }
        var modified: (Int, Int) { (info.st_mtimespec.tv_sec, info.st_mtimespec.tv_nsec) }
    }

    // The numbers inside tell the age, since the calendar can run backwards.
    // But versions up to 1.2.1 don't see compressed copies. After going back to
    // one, plain copies start again at a low number. When both the name and the
    // time of the file say that a plain copy came after a compressed one, place
    // it there. A time in the future says only that the clock was wrong.
    private static func copies(_ folder: URL, _ names: [String]) throws -> [Copy] {
        var copies = try names.compactMap { name -> Copy? in
            let url = folder.appending(component: name)
            return try DataFolder.info(url).map { Copy(url: url, info: $0, number: sequence(url, $0)) }
        }
        let now = time(nil), compressed = copies.filter { $0.url.pathExtension == "gz" }
        for i in copies.indices {
            let copy = copies[i]
            guard let number = copy.number else { continue }
            copies[i].place = (number, 0)
            guard copy.url.pathExtension != "gz", copy.modified.0 <= now else { continue }
            // One of the same day with the same number is what it was unpacked from.
            let earlier = compressed.filter {
                $0.day <= copy.day && $0.modified < copy.modified && ($0.day != copy.day || $0.number != number)
            }.compactMap(\.number).max() ?? 0
            if earlier > 0, earlier >= number { copies[i].place = (earlier, 1) }
        }
        return copies
    }

    static func latest(_ folder: URL) throws -> (sequence: Int, name: String)? {
        let copies = try copies(folder, DataFolder.backupFiles(folder))
        // Fall back to the original filename advice on unmarked copies.
        let newest = copies.max { ($0.place.0, $0.place.1, $0.number ?? 0, $0.url.path) < ($1.place.0, $1.place.1, $1.number ?? 0, $1.url.path) }
        return newest.map { (copies.compactMap(\.number).max() ?? 0, $0.url.lastPathComponent) }
    }

    private func valid(_ url: URL, _ info: stat) throws -> Bool {
        guard info.st_mode & S_IFMT == S_IFREG else { return false }
        if isVerified(info) { return true }
        let bytes: Data
        do { bytes = try Self.read(url) } catch is Gzip.Damaged { return false }
        guard (try? Self.validate(bytes)) != nil else { return false }
        remember(info)
        return true
    }

    private func setAside(_ url: URL) throws {
        let aside = url.appendingPathExtension("damaged-" + UUID().uuidString)
        guard renamex_np(url.path, aside.path, UInt32(RENAME_EXCL)) == 0 else { throw JournalError.database }
    }

    // The copies of each day, oldest day first. Its newest copy gives its place.
    private static func days(_ folder: URL, except keeping: Set<String>) throws -> [[Copy]] {
        let kept = Set(keeping.map { $0.prefix(10) })
        let names = try DataFolder.backupFiles(folder).filter { !kept.contains($0.prefix(10)) }
        let copies = try copies(folder, names).filter { $0.number != nil }.sorted {
            if $0.place != $1.place { return $0.place < $1.place }
            if $0.number != $1.number { return $0.number! < $1.number! }
            // Only legacy, unnumbered copies retain their old rotation order.
            if $0.number == 0, $0.modified != $1.modified { return $0.modified < $1.modified }
            return $0.url.path < $1.url.path
        }
        var days = [[Copy]]()
        for copy in copies.reversed() {
            if let i = days.firstIndex(where: { $0[0].day == copy.day }) { days[i].append(copy) } else { days.append([copy]) }
        }
        return days.reversed()
    }

    private static func available(_ folder: URL) -> Int? {
        var volume = statfs()
        guard statfs(folder.path, &volume) == 0 else { return nil }
        return Int(clamping: volume.f_bavail) * Int(volume.f_bsize)
    }

    // Make room for today's copy with the oldest days, but keep a week of them
    // and never delete the last that can be read. Today's copy will be about as
    // large as the newest, so delete nothing when that still wouldn't fit.
    private func removeOldest(_ folder: URL, keeping: Set<String>) throws -> Bool {
        let days = try Self.days(folder, except: keeping)
        let room = days.dropLast(7).prefix(2).joined().reduce(Self.available(folder) ?? 0) { $0 + Int($1.info.st_size) }
        func usable(_ copy: Copy) throws -> Bool { try valid(copy.url, copy.info) }
        guard let newest = days.last?.map({ Int($0.info.st_size) }).min(), room >= Self.reserve + newest,
              let oldest = try days.dropLast(7).first(where: { try $0.contains(where: usable) }),
              try days.suffix(7).joined().contains(where: usable) else { return false }
        return try oldest.filter(usable).allSatisfy { unlink($0.url.path) == 0 }
    }

    // The calendar can run backwards. Protect today's snapshot independently
    // and retain at least one verified older day, even among damaged files.
    private func rotate(_ folder: URL, keeping: Set<String>) throws -> String? {
        var days = try Self.days(folder, except: keeping)
        var warning: String?
        func usable(_ copy: Copy) throws -> Bool {
            if try valid(copy.url, copy.info) { return true }
            try setAside(copy.url)
            warning = Damage(item: "automatic backup").warning
            return false
        }
        while days.count > 13, let last = days.last, try last.filter(usable).isEmpty { days.removeLast() }
        for old in days.dropLast(13).joined() {
            if try usable(old), unlink(old.url.path) != 0 { throw JournalError.database }
        }
        return warning
    }

    // Compress validated pre-change rows as they come, and check the entire
    // synced file before publication. Memory use depends on the largest row.
    private func write(_ db: SQLite, to file: Gzip.Writer, settings: String, sequence: Int) throws -> SHA256.Digest? {
        var expected = SHA256()
        func writeBytes(_ bytes: Data) throws {
            expected.update(data: bytes)
            try file.write(bytes)
        }
        func append(_ text: String) throws { try writeBytes(Data(text.utf8)) }
        var hasWriting = false
        try append(Self.prefix + "\(sequence)," + settings.dropFirst().dropLast())
        for section in [Section.entries, .projects, .dayDrafts] {
            if section == .dayDrafts, try db.scalar("SELECT 1 FROM day_drafts LIMIT 1") == nil { continue }
            try append(",\"\(section.rawValue)\":[")
            var first = true
            try section.read(db) { row in
                if !first { try append(",") }
                try writeBytes(JSONSerialization.data(withJSONObject: row, options: .withoutEscapingSlashes))
                first = false
                hasWriting = true
            }
            try append("]")
        }
        try append("}\n")
        try file.finish()
        return hasWriting ? expected.finalize() : nil
    }

    func publish(_ db: SQLite, in folder: URL, day: String, protected: Set<String>, again: Bool = false,
                 settings: () throws -> String) throws -> String? {
        let names = Self.endings.map { day + $0 }
        let target = folder.appending(component: names[0])
        if let directory = try DataFolder.info(folder), directory.st_mode & S_IFMT != S_IFDIR { throw JournalError.database }
        // An earlier version may have made today's copy.
        let prior = try names.compactMap { name in
            let url = folder.appending(component: name)
            return try DataFolder.info(url).map { (url: url, info: $0) }
        }
        guard prior.allSatisfy({ $0.info.st_mode & S_IFMT != S_IFLNK }) else { throw JournalError.database }
        if prior.contains(where: { isVerified($0.info) }) { return nil }
        if try prior.contains(where: { try valid($0.url, $0.info) }) { return nil }
        // A damaged row should not make every autosave scan the whole book.
        if !again, let last = failed.withLock({ $0 }), last.day == day, last.retry > .now { throw last.error }
        guard try db.scalar("SELECT 1 FROM entries UNION ALL SELECT 1 FROM projects UNION ALL SELECT 1 FROM day_drafts LIMIT 1") != nil
        else { return nil }
        var removed = 0
        while true {
            do {
                return try copy(db, to: target, prior.map(\.url), protected.union(names), day, settings)
            } catch where Self.outOfSpace(error) {
                if removed < 2, try removeOldest(folder, keeping: protected.union(names)) {
                    removed += 1
                    continue
                }
                failed.withLock { $0 = (day, .now + .seconds(60), Full()) }
                throw Full()
            }
        }
    }

    // A copy that takes the last of the space would leave none for the save.
    private static let reserve = 32 * 1024 * 1024

    private static func systemError() -> any Error {
        let error = POSIXError(.init(rawValue: errno) ?? .EIO)
        return outOfSpace(error) ? error : JournalError.database
    }

    private func copy(_ db: SQLite, to target: URL, _ prior: [URL], _ keeping: Set<String>, _ day: String,
                      _ settings: () throws -> String) throws -> String? {
        let folder = target.deletingLastPathComponent()
        guard mkdir(folder.path, 0o700) == 0 || errno == EEXIST else { throw Self.systemError() }
        let temporary = folder.appending(component: UUID().uuidString)
        let fd = open(temporary.path, O_RDWR | O_CREAT | O_EXCL, 0o600)
        guard fd >= 0 else { throw Self.systemError() }
        defer { unlink(temporary.path) }
        let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        let expected: SHA256.Digest
        do {
            let sequence = (try Self.latest(folder)?.sequence ?? 0) + 1
            guard let digest = try write(db, to: Gzip.Writer(to: file), settings: settings(), sequence: sequence) else { return nil }
            expected = digest
        } catch {
            failed.withLock { $0 = (day, .now + .seconds(60), error) }
            throw error
        }
        failed.withLock { $0 = nil }
        try file.synchronize()
        try file.seek(toOffset: 0)
        var actual = SHA256()
        do {
            try Gzip.read(file) { actual.update(data: $0); return true }
            guard actual.finalize() == expected else { throw Gzip.Damaged() }
        } catch is Gzip.Damaged { throw Damage(item: "automatic backup") }
        if let left = Self.available(folder), left < Self.reserve { throw POSIXError(.ENOSPC) }
        try file.close()
        for damaged in prior { try setAside(damaged) }
        guard renamex_np(temporary.path, target.path, UInt32(RENAME_EXCL)) == 0,
              let info = try DataFolder.info(target) else { throw JournalError.database }
        remember(info)
        let warning = try rotate(folder, keeping: keeping)
        return prior.isEmpty ? warning : "Wordhoard found a problem with today's automatic backup. It kept the damaged file and made a new copy."
    }
}
