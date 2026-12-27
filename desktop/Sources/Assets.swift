import Foundation

extension WebService {
    static let keepDrawings = "private, max-age=3600"

    /// The fully resolved path, or nil when nothing exists there.
    static func realPath(_ url: URL) -> URL? {
        guard let resolved = realpath(url.path, nil) else { return nil }
        defer { free(resolved) }
        return URL(fileURLWithPath: String(cString: resolved))
    }

    func asset(_ path: String, range: String?) throws -> Response {
        guard path.hasPrefix("/") else { return .missing }
        guard let decoded = String(path.dropFirst()).removingPercentEncoding else {
            return path.range(of: "%(?![0-9a-fA-F]{2})", options: .regularExpression) == nil ? .invalid : .missing
        }
        let name = path == "/" ? "index.html" : decoded
        func hidden(_ component: some StringProtocol) -> Bool { component.utf8.first == UInt8(ascii: ".") }
        guard !name.isEmpty, !name.hasPrefix("/"), !name.contains("\0"), !name.contains("\\"),
              !name.split(separator: "/").contains(where: hidden)
        else { return .missing }

        // The root itself may sit behind a symlink and a link inside it may point out.
        guard let rootURL = Self.realPath(publicRoot),
              let file = Self.realPath(publicRoot.appending(path: name))
        else { return .missing }
        let root = rootURL.pathComponents
        let parts = file.pathComponents
        guard try DataFolder.contains(rootURL, directory: file.deletingLastPathComponent()),
              !parts.dropFirst(root.count).contains(where: hidden)
        else { return .missing }

        // Refuse links swapped in after resolution, devices and named pipes.
        let fd = open(file.path, O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC)
        guard fd >= 0 else { return errno == EACCES ? .fileError : .missing }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close() }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG else { return .missing }
        let size = Int(info.st_size)
        let mime: String
        switch file.pathExtension.lowercased() {
        case "html": mime = "text/html"
        case "css": mime = "text/css"
        case "js", "mjs": mime = "text/javascript; charset=utf-8"
        case "json": mime = "application/json"
        case "png": mime = "image/png"
        case "ico": mime = "image/x-icon"
        case "webp": mime = "image/webp"
        case "svg": mime = "image/svg+xml"
        case "mp3": mime = "audio/mpeg"
        case "woff2": mime = "font/woff2"
        case "txt": mime = "text/plain"
        default: mime = "application/octet-stream"
        }

        var headers = ["Accept-Ranges": "bytes"]
        // Every window with icons asks for the drawings again. They hold nothing private.
        if mime == "image/svg+xml" { headers["Cache-Control"] = Self.keepDrawings }
        guard let range, let bytes = Self.byteRange(range, size: size) else {
            return try Response(200, handle.readToEnd() ?? Data(), mime, headers: headers)
        }
        if bytes.isEmpty {
            return Response(416, Data(), "text/plain; charset=utf-8", headers: ["Content-Range": "bytes */\(size)"])
        }
        try handle.seek(toOffset: UInt64(bytes.lowerBound))
        let body = try handle.read(upToCount: bytes.count) ?? Data()
        guard body.count == bytes.count else { return .fileError }
        headers["Content-Range"] = "bytes \(bytes.lowerBound)-\(bytes.upperBound - 1)/\(size)"
        return Response(206, body, mime, headers: headers)
    }

    // Ignore malformed or multipart ranges. An empty range is unsatisfiable.
    private static func byteRange(_ header: String, size: Int) -> Range<Int>? {
        let value = header.trimmingCharacters(in: .whitespacesAndNewlines)
        guard Journal.matches(value, #"bytes=[0-9]*-[0-9]*"#), value != "bytes=-" else { return nil }
        let pair = value.dropFirst(6).split(separator: "-", omittingEmptySubsequences: false)
        if pair[0].isEmpty { return max(0, size - (Int(pair[1]) ?? Int.max))..<size }
        let first = Int(pair[0]) ?? Int.max
        let last = min(Int(pair[1]) ?? Int.max, size - 1)
        return first <= last ? first..<(last + 1) : 0..<0
    }
}
