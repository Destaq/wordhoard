import Foundation
import SQLite3

// Each operation owns its connection. BEGIN IMMEDIATE takes the writer lock
// before checking either revision, including when the other writer is Python.
final class SQLite {
    private let db: OpaquePointer

    init(_ path: String) throws {
        var handle: OpaquePointer?
        guard sqlite3_open_v2(path, &handle, SQLITE_OPEN_READWRITE | SQLITE_OPEN_NOFOLLOW, nil) == SQLITE_OK,
              let handle else {
            sqlite3_close(handle)
            throw JournalError.database
        }
        db = handle
        sqlite3_busy_timeout(db, 15_000)
        // macOS lets a drive write in any order unless a program asks for more.
        // SQLite must reach the disk before the change that it can undo.
        try run("PRAGMA fullfsync=1")
    }

    deinit { sqlite3_close(db) }

    func createSchema(_ script: String) throws {
        guard sqlite3_exec(db, script, nil, nil, nil) == SQLITE_OK else { throw JournalError.database }
    }

    func transaction<T>(immediate: Bool = true, _ action: () throws -> T) throws -> T {
        try run(immediate ? "BEGIN IMMEDIATE" : "BEGIN")
        do {
            let result = try action()
            try run("COMMIT")
            return result
        } catch {
            try? run("ROLLBACK")
            throw error
        }
    }

    // Journal queries always select one column. Stream rows for snapshots.
    func run(_ sql: String, _ values: [String] = [], skipInvalidUTF8: Bool = false,
             row: ((String) throws -> Void)? = nil) throws {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else { throw JournalError.database }
        defer { sqlite3_finalize(statement) }
        for (i, value) in values.enumerated() {
            let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
            guard sqlite3_bind_text(statement, Int32(i + 1), value, -1, transient) == SQLITE_OK
            else { throw JournalError.database }
        }
        while true {
            switch sqlite3_step(statement) {
            case SQLITE_ROW:
                guard let bytes = sqlite3_column_text(statement, 0) else { throw JournalError.database }
                let buffer = UnsafeBufferPointer(start: bytes, count: Int(sqlite3_column_bytes(statement, 0)))
                guard let text = String(bytes: buffer, encoding: .utf8) else {
                    // Only scans for credit on unrelated documents may skip a
                    // damaged row. Reads and backups still report the damage.
                    if skipInvalidUTF8 { continue }
                    throw JournalError.database
                }
                try row?(text)
            case SQLITE_DONE: return
            default: throw JournalError.database
            }
        }
    }

    func scalar(_ sql: String, _ values: [String] = [], skipInvalidUTF8: Bool = false) throws -> String? {
        var value: String?
        try run(sql, values, skipInvalidUTF8: skipInvalidUTF8) { value = $0 }
        return value
    }
}
