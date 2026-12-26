import CryptoKit
import Foundation

// Words the journal doesn't have yet. The page sends them within a second of
// typing, so they outlive a force quit, a crash or a page that iOS stopped.
// One queue does everything in the order it was asked for: a removal can't
// overtake the write before it, and reading sees every earlier change.
final class RecoveryFiles: Sendable {
    struct Draft: Codable, Equatable, Sendable {
        let key: String
        let when: Int // In milliseconds, as the page counts them.
        let json: String
    }
    let folder: URL
    private let queue = DispatchQueue(label: "Recovery files", qos: .userInitiated)

    init(home: URL) { folder = home.appending(component: "recovery", directoryHint: .isDirectory) }

    // Without json, removes the draft. done says whether the device did it.
    func put(_ key: String, _ json: String?, done: @escaping @Sendable (Bool) -> Void = { _ in }) {
        queue.async { [self] in
            do {
                if let json {
                    let draft = Draft(key: key, when: Int(Date().timeIntervalSince1970 * 1000), json: json)
                    do { try write(draft) } catch let error as POSIXError where [.ENOSPC, .EDQUOT].contains(error.code) {
                        guard unlink(spare.path) == 0 else { throw error }
                        try write(draft)
                    }
                } else if unlink(file(for: key).path) != 0, errno != ENOENT { throw Self.systemError() }
                done(true)
            } catch { return done(false) }
            if json != nil { keepSpare() }
        }
    }

    // Every file, so a damaged one can still be reported. It has no key, or
    // json that the page can't read.
    func all() async -> [Draft] {
        await withCheckedContinuation { continuation in
            queue.async { [self] in continuation.resume(returning: read()) }
        }
    }

    // Everything asked for so far is on disk.
    func settled() async {
        await withCheckedContinuation { continuation in queue.async { continuation.resume() } }
    }

    static func files(in folder: URL) -> [URL] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        return names.filter { $0.hasSuffix(".json") }.sorted().map { folder.appending(component: $0) }
    }

    private func file(for key: String) -> URL {
        let name = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        return folder.appending(component: name + ".json")
    }

    private static func systemError() -> POSIXError { POSIXError(.init(rawValue: errno) ?? .EIO) }

    // Other apps can't read the folder, and it stays usable while the device
    // is locked. New files take its protection.
    private func makeFolder() throws {
        if mkdir(folder.path, 0o700) == 0 {
            #if os(iOS)
            try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                                                   ofItemAtPath: folder.path)
            #endif
        } else if errno != EEXIST { throw Self.systemError() }
    }

    // The old draft stays whole until the new one is complete, so a full
    // device or a kill at any point leaves one or the other.
    private func write(_ draft: Draft) throws {
        let bytes = try JSONEncoder().encode(draft), target = file(for: draft.key).path, new = target + ".new"
        try makeFolder()
        let fd = open(new, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw Self.systemError() }
        do {
            defer { close(fd) }
            try bytes.withUnsafeBytes { buffer in
                var rest = buffer[...]
                while !rest.isEmpty {
                    let count = Darwin.write(fd, UnsafeRawBufferPointer(rebasing: rest).baseAddress, rest.count)
                    if count < 0 && errno == EINTR { continue }
                    guard count > 0 else { throw Self.systemError() }
                    rest = rest.dropFirst(count)
                }
            }
            // The words must reach the disk before the new name does.
            guard fcntl(fd, F_BARRIERFSYNC) == 0 || fsync(fd) == 0 else { throw Self.systemError() }
        } catch {
            unlink(new)
            throw error
        }
        guard rename(new, target) == 0 else {
            let error = Self.systemError()
            unlink(new)
            throw error
        }
    }

    // Room put aside while there is plenty, for the day the device is full. It
    // is enough for the last words, and for the journal to take them.
    private var spare: URL { folder.appending(component: "spare") }
    private static let spareSize = 1 << 20
    private func keepSpare() {
        var info = statfs()
        guard access(spare.path, F_OK) != 0, statfs(folder.path, &info) == 0,
              UInt64(info.f_bavail) * UInt64(info.f_bsize) > 16 * UInt64(Self.spareSize) else { return }
        let fd = open(spare.path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0o600)
        guard fd >= 0 else { return }
        let bytes = [UInt8](repeating: 1, count: Self.spareSize)
        if Darwin.write(fd, bytes, bytes.count) != bytes.count { unlink(spare.path) }
        close(fd)
    }

    private func read() -> [Draft] {
        // Left by a kill in the middle of a write. The draft before it is whole.
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        for name in names where name.hasSuffix(".json.new") { unlink(folder.appending(component: name).path) }
        return Self.files(in: folder).compactMap { file in
            guard let bytes = try? Data(contentsOf: file) else { return nil }
            return (try? JSONDecoder().decode(Draft.self, from: bytes)) ??
                Draft(key: "", when: 0, json: String(decoding: bytes, as: UTF8.self))
        }
    }
}
