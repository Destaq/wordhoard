import CryptoKit
import Foundation
import zlib

/// The automatic copies are ordinary .gz files, so that Finder, Files and
/// `gunzip` can open them without Wordhoard.
enum Gzip {
    /// Cut off, changed since it was written, or something else altogether.
    struct Damaged: Error {}

    // A higher level takes three times as long for a tenth less, and the first
    // save of the day waits for it.
    private static let level: Int32 = 4
    private static let format = MAX_WBITS + 16 // With the header and checksum of a .gz file.
    private static let block = 128 * 1024

    // zlib keeps the address of its stream, so it must not move.
    private static func newStream() -> UnsafeMutablePointer<z_stream> {
        let stream = UnsafeMutablePointer<z_stream>.allocate(capacity: 1)
        stream.initialize(to: z_stream())
        return stream
    }

    /// The header names no file and no date. Unpacked, a copy keeps its own name.
    final class Writer {
        private let stream = newStream(), file: FileHandle

        init(to file: FileHandle) throws {
            self.file = file
            guard deflateInit2_(stream, level, Z_DEFLATED, format, 8, Z_DEFAULT_STRATEGY, ZLIB_VERSION,
                                Int32(MemoryLayout<z_stream>.size)) == Z_OK else { throw JournalError.database }
        }

        deinit {
            deflateEnd(stream)
            stream.deallocate()
        }

        func write(_ bytes: Data) throws { try pack(bytes, Z_NO_FLUSH) }
        /// The file is complete only after this.
        func finish() throws { try pack(Data(), Z_FINISH) }

        private func pack(_ bytes: Data, _ flush: Int32) throws {
            var room = [UInt8](repeating: 0, count: block)
            try bytes.withUnsafeBytes { bytes in
                stream.pointee.next_in = UnsafeMutablePointer(mutating: bytes.bindMemory(to: UInt8.self).baseAddress)
                stream.pointee.avail_in = uInt(bytes.count)
                repeat {
                    let made = try room.withUnsafeMutableBufferPointer { room in
                        stream.pointee.next_out = room.baseAddress
                        stream.pointee.avail_out = uInt(room.count)
                        guard deflate(stream, flush) != Z_STREAM_ERROR else { throw JournalError.database }
                        return room.count - Int(stream.pointee.avail_out)
                    }
                    if made > 0 { try file.write(contentsOf: room[..<made]) }
                } while stream.pointee.avail_out == 0
            }
        }
    }

    /// Makes a compressed copy of a file, and reads it back from the disk.
    static func pack(_ source: URL, to target: URL) throws {
        guard FileManager.default.createFile(atPath: target.path, contents: nil, attributes: [.posixPermissions: 0o600])
        else { throw JournalError.database }
        let plain = try FileHandle(forReadingFrom: source), packed = try FileHandle(forUpdating: target)
        defer { try? plain.close(); try? packed.close() }
        let writer = try Writer(to: packed)
        var expected = SHA256(), actual = SHA256()
        while let piece = try plain.read(upToCount: 1024 * 1024), !piece.isEmpty {
            expected.update(data: piece)
            try writer.write(piece)
        }
        try writer.finish()
        try packed.synchronize()
        try packed.seek(toOffset: 0)
        try read(packed) { actual.update(data: $0); return true }
        guard actual.finalize() == expected.finalize() else { throw Damaged() }
    }

    /// Unpacks a file piece by piece, until `take` wants no more. zlib compares
    /// the length and the checksum at the end. Nothing may follow them.
    static func read(_ file: FileHandle, block: Int = block, _ take: (Data) throws -> Bool) throws {
        let stream = newStream()
        defer {
            inflateEnd(stream)
            stream.deallocate()
        }
        guard inflateInit2_(stream, format, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK
        else { throw JournalError.database }
        var room = [UInt8](repeating: 0, count: block), result = Z_OK
        while result != Z_STREAM_END {
            guard let packed = try file.read(upToCount: block), !packed.isEmpty else { throw Damaged() }
            let wantsMore = try packed.withUnsafeBytes { packed in
                stream.pointee.next_in = UnsafeMutablePointer(mutating: packed.bindMemory(to: UInt8.self).baseAddress)
                stream.pointee.avail_in = uInt(packed.count)
                repeat {
                    let made = room.withUnsafeMutableBufferPointer { room in
                        stream.pointee.next_out = room.baseAddress
                        stream.pointee.avail_out = uInt(room.count)
                        result = inflate(stream, Z_NO_FLUSH)
                        return room.count - Int(stream.pointee.avail_out)
                    }
                    if result == Z_MEM_ERROR { throw JournalError.database }
                    guard [Z_OK, Z_STREAM_END, Z_BUF_ERROR].contains(result) else { throw Damaged() }
                    if made > 0, try !take(Data(room[..<made])) { return false }
                } while result != Z_STREAM_END && stream.pointee.avail_out == 0
                return true
            }
            guard wantsMore else { return }
        }
        guard stream.pointee.avail_in == 0, try file.read(upToCount: 1)?.isEmpty ?? true else { throw Damaged() }
    }
}
