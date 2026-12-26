import Foundation

// What the page asks about sync. The website's store gives the same answers.
extension Journal {
    func syncResponse(_ request: Request) throws -> Response {
        switch request.path {
        case "/api/sync/status": return try .json(200, syncStatus())
        case "/api/sync/work": return try Response(200, work(), "application/json; charset=utf-8")
        case "/api/sync/notes": return try .json(200, ["notes": rows("SELECT json_object('at',at,'note',json(body)) FROM sync_note ORDER BY at DESC,id")])
        case "/api/sync/copies":
            // The list alone. Each text is fetched when it is opened.
            return try .json(200, ["copies": rows("""
                SELECT json_object('id',id,'name',name,'title',title,'at',at,'reason',reason,'book',json_extract(body,'$.book'),
                    'start',substr(json_extract(body,'$.text'),1,200)) FROM sync_copy ORDER BY at DESC,id
                """)])
        default:
            if let name = request.key(in: "sync/versions", matching: Self.versionPattern) { return try .json(200, versions(name)) }
            guard let id = request.key(in: "sync/copies", matching: Self.idPattern),
                  let copy = try rows("SELECT json_object('id',id,'name',name,'title',title,'at',at,'reason',reason,'body',json(body)) FROM sync_copy WHERE id=?", [id]).first
            else { return .missing }
            return try .json(200, copy)
        }
    }

    private static let versionPattern = "(day\\.\(dayPattern)|(book|chapter)\\.\(idPattern))"

    /// A page or chapter as it is here and as it last came from iCloud, for
    /// someone who wants to read both. What can't be read is left out.
    private func versions(_ name: String) throws -> Record {
        let db = try SQLite(path)
        return try db.transaction(immediate: false) {
            try checkIdentity(db)
            var found: Record = ["name": name]
            guard try SyncTables.exist(db) else { return found }
            found["here"] = try SyncLibrary(self, db, writer: SyncSettings(db, clock)["writer"] ?? "").body(name)
            let cloud = try db.scalar("SELECT envelope FROM sync_inbox WHERE name=?", [name]).flatMap { Envelope($0) }
            let kept = try cloud == nil ? db.scalar("SELECT envelope FROM sync_import WHERE name=? ORDER BY rowid LIMIT 1", [name]).flatMap { Envelope($0) } : nil
            found["cloud"] = (cloud ?? kept)?.body
            // This device may be the only place where it still is.
            if try kept != nil || [.zoneLost, .otherLibrary].contains(SyncSettings(db, clock).pause) { found["kept"] = true }
            return found
        }
    }

    func mergeResponse(_ body: Data) throws -> Response {
        switch try apply(body) {
        case .applied(let reply): return Response(200, reply, "application/json; charset=utf-8")
        case .stale: return try .json(409, ["error": "The writing changed while it was being combined.", "stale": true])
        case .refused(let reason): return try .json(422, ["error": "Wordhoard couldn’t combine the two versions. Both are safe.", "reason": reason])
        }
    }

    private func rows(_ sql: String, _ values: [String] = []) throws -> [Record] {
        let db = try SQLite(path)
        return try db.transaction(immediate: false) {
            try checkIdentity(db)
            return try SyncTables.exist(db) ? records(db, sql, values) : []
        }
    }

    func closeNote(_ id: String, _ raw: Any) throws -> Record {
        guard let raw = raw as? Record, raw["closed"] as? Bool == true else { throw JournalError.invalid }
        let db = try SQLite(path)
        try db.transaction {
            try checkIdentity(db)
            if try SyncTables.exist(db) { try db.run("DELETE FROM sync_note WHERE id=?", [id]) }
        }
        return ["id": id]
    }

    /// Everything Settings and the date line show. It reads, and changes nothing.
    func syncStatus() throws -> Record {
        let db = try SQLite(path)
        return try db.transaction(immediate: false) {
            try checkIdentity(db)
            let settings = try SyncSettings(db, clock)
            guard settings.enabled else { return ["enabled": false, "state": "off"] }
            func count(_ sql: String) throws -> Int { Int(try db.scalar(sql) ?? "") ?? 0 }
            var status: Record = ["enabled": true]
            // iCloud was read to the end, and nothing in it came from another device.
            if settings["complete"] == "1", settings["others"] == nil { status["alone"] = true }
            // Where a writer finds the copy made before anything was sent. On an
            // iPhone or iPad nobody can open that folder.
            #if os(macOS)
            if let copy = copyFile(settings["copy"]) { status["copy"] = (copy.path as NSString).abbreviatingWithTildeInPath }
            #endif
            var held = Record()
            for row in try records(db, "SELECT json_object('why',held,'n',count(*)) FROM sync_inbox WHERE held IS NOT NULL GROUP BY held") {
                if let why = row["why"] as? String { held[why] = row["n"] }
            }
            // The same for what came before iCloud's library was lost.
            var ready = 0, names = [Record]()
            for (key, mark) in settings.record("kept") {
                let key = key.split(separator: " ", maxSplits: 1).map(String.init), why = (mark as? Record)?["held"] as? String
                guard (mark as? Record)?["ask"] == nil, why != "behind", try db.scalar("SELECT 1 FROM sync_import WHERE name=? AND batch=?", key) != nil else { continue }
                if let why { held[why] = (held[why] as? Int ?? 0) + 1 } else { ready += 1 }
                if let why, ["refused", "size", "damaged"].contains(why) { names.append(["name": key[0], "why": why, "kept": true]) }
            }
            status["held"] = held
            // What waits only for a part that may never come goes in after a day.
            // Beside another reason there is no such promise.
            if held["linked"] != nil || held["group"] != nil {
                // Neither is there for a chapter whose manuscript hasn't come.
                let rows = settings.waiting.values.compactMap { $0 as? Record }, times = rows.compactMap { $0["at"] as? Int }
                if Set(held.keys).isSubset(of: ["linked", "group"]), !rows.contains(where: { $0["incomplete"] != nil }), let last = times.max() {
                    status["until"] = last + 86_400_000
                }
                // A file from another device has a version of the same page or chapter.
                let kept = settings.record("kept")
                if held["linked"] != nil {
                    try db.run("SELECT name||' '||batch FROM sync_import WHERE name IN (SELECT name FROM sync_inbox)") { if kept[$0] == nil { status["file"] = true } }
                }
            }
            // Which ones can't be combined, so the page can name them. All of them
            // are safe here, and the ones that weren't kept in iCloud as well.
            var stopped = try records(db, """
                SELECT json_object('name',name,'why',held) FROM sync_inbox WHERE held IN ('refused','size','damaged') ORDER BY name LIMIT 100
                """)
            stopped += names.sorted { ($0["name"] as? String ?? "") < ($1["name"] as? String ?? "") }
            for name in settings.record("unread")["names"] as? [String] ?? [] { stopped.append(["name": name, "why": "unread"]) }
            if !stopped.isEmpty { status["stopped"] = stopped }
            // While the library record can't be read, nobody has looked at the others. After
            // a new start from the beginning, they are mostly what is here already.
            let closed = try db.scalar("SELECT 1 FROM sync_inbox WHERE name='library' AND held IS NOT NULL") != nil
            status["ready"] = try (closed ? 0 : count("SELECT count(*) FROM sync_inbox WHERE held IS NULL")) + ready
            status["waiting"] = Int(settings["changes"] ?? "") ?? 0
            status["notes"] = try count("SELECT count(*) FROM sync_note")
            // Until the first count after joining nobody knows what still has to go, so
            // no time is given: the page would say that everything is up to date.
            if settings["changes"] != nil {
                status["lastSent"] = settings["lastSent"].flatMap(Int.init)
                status["lastReceived"] = settings["lastReceived"].flatMap(Int.init)
            }
            // Whether to combine the two is no question while iCloud's side is gone, or isn't his.
            let questions = (settings.record("questions")["list"] as? [Record] ?? []).filter { settings.pause == nil || $0["kind"] as? String != "first" }
            status["question"] = questions.first
            if let offer = settings["aheadOffer"] { status["ahead"] = SyncRecords.parse(offer) }
            // A page with a later date, which the writer chose to wait for.
            if held["later"] != nil, let date = settings["waitFor"] { status["later"] = date }
            // Text that waits for another record, or was refused by iCloud.
            let rejected = settings.record("rejected").keys.sorted()
            if !rejected.isEmpty { status["rejected"] = rejected }
            status["state"] = settings.pause?.rawValue ?? (settings["newer"] != nil ? "update" : !questions.isEmpty ? "ask" : settings["loop"] ?? "idle")
            return status
        }
    }

    /// The last thing the loop could say, for the page.
    func note(_ state: SyncStatus.State) throws {
        let db = try SQLite(path)
        try db.transaction {
            guard try SyncTables.exist(db), try db.scalar("SELECT value FROM sync_state WHERE name='loop'") != state.rawValue else { return }
            try SyncTables.set(db, "loop", state.rawValue)
        }
    }
}
