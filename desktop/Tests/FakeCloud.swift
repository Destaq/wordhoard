import Foundation

// iCloud as a folder. The same files are used by tests/fake-cloud.ts later, so
// apps and browsers can meet in one test. Every call reads the files, acts, and
// replaces them, one call at a time.
//
// cloud.json   {format, seq, account, capacity?, zone: {name, made}, loss?, records}
// faults.json  [{device?, call, kind, data?, stays?}], each used once by the first call it fits,
//              or by all of them if it stays. The call "*" is any.
// late.json    [{device?, items}], saves that arrive when deliverLate is called,
//              and {device?, delete: true} for the zone
struct FakeCloud: Cloud {
    typealias Record = [String: Any]
    let folder: URL
    var device = ""
    private static let lock = NSLock()
    /// One call at a time, also when each device is a program of its own.
    private static func alone<T>(_ folder: URL, _ action: () throws -> T) throws -> T {
        try lock.withLock {
            let file = open(folder.appending(component: "lock").path, O_RDWR | O_CREAT | O_CLOEXEC, 0o600)
            guard file >= 0 else { throw CloudError.offline }
            defer { close(file) }
            while flock(file, LOCK_EX) != 0 { guard errno == EINTR else { throw CloudError.offline } }
            return try action()
        }
    }

    static func create(_ folder: URL, account: String? = "a1", made: String = "m1", zone: Bool = true, capacity: Int? = nil) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var cloud: Record = ["format": 1, "seq": 0, "account": account ?? NSNull(), "records": Record(),
                             "zone": zone ? ["name": "Writing", "made": made] as Any : NSNull()]
        cloud["capacity"] = capacity
        try write(folder, "cloud", cloud)
    }

    private static func read(_ folder: URL, _ name: String) throws -> Any? {
        guard let data = try? Data(contentsOf: folder.appending(component: name + ".json")) else { return nil }
        return try JSONSerialization.jsonObject(with: data)
    }
    private static func write(_ folder: URL, _ name: String, _ value: Any) throws {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .prettyPrinted, .withoutEscapingSlashes])
            .write(to: folder.appending(component: name + ".json"), options: .atomic)
    }
    /// For tests: changes the stored state between two calls.
    static func change(_ folder: URL, _ action: (inout Record) throws -> Void) throws {
        try alone(folder) {
            var cloud = try read(folder, "cloud") as! Record
            try action(&cloud)
            try write(folder, "cloud", cloud)
        }
    }
    static func clearFaults(_ folder: URL) throws { try write(folder, "faults", [Record]()) }
    static func add(_ folder: URL, faults: [Record]) throws {
        try alone(folder) { try write(folder, "faults", (read(folder, "faults") as? [Record] ?? []) + faults) }
    }
    static func records(_ folder: URL) throws -> [String: Record] {
        try alone(folder) { ((try read(folder, "cloud") as! Record)["records"] as! [String: Record]).filter { $0.value["deleted"] == nil } }
    }

    // Holds back an answer until the file exists. Others may call meanwhile.
    private func hold(_ fault: Fault?) async {
        guard let fault, fault.kind == "held", let name = fault.data["until"] as? String else { return }
        for _ in 0..<4000 where !FileManager.default.fileExists(atPath: folder.appending(component: name).path) {
            try? await Task.sleep(for: .milliseconds(5))
        }
    }

    private struct Fault: @unchecked Sendable {
        let kind: String, data: Record
        // Failures that any call can have. The others depend on the call.
        func failure() throws {
            switch kind {
            case "offline": throw CloudError.offline
            case "noReply": throw CloudError.noReply
            case "retry": throw CloudError.retry(after: (data["after"] as? NSNumber)?.doubleValue ?? 30)
            case "signedOut": throw CloudError.signedOut
            case "unsupported": throw CloudError.unsupported("test")
            case "zoneMissing": throw CloudError.zoneMissing(ZoneLoss(rawValue: data["loss"] as? String ?? "") ?? .notFound)
            default: break
            }
        }
    }

    private func call<T>(_ name: String, _ action: (inout Record, Fault?) throws -> T) throws -> (T, Fault?) {
        try Self.alone(folder) {
            var fault: Fault?
            if var faults = try Self.read(folder, "faults") as? [Record],
               let i = faults.firstIndex(where: { [name, "*"].contains($0["call"] as? String) && ($0["device"] == nil || $0["device"] as? String == device) }) {
                fault = Fault(kind: faults[i]["kind"] as! String, data: faults[i]["data"] as? Record ?? [:])
                if faults[i]["stays"] as? Bool != true {
                    faults.remove(at: i)
                    try Self.write(folder, "faults", faults)
                }
            }
            if name != "save" { try fault?.failure() }
            guard var cloud = try Self.read(folder, "cloud") as? Record else { throw CloudError.offline }
            let before = cloud["seq"] as? Int, zone = cloud["zone"] as? Record
            let result = try action(&cloud, fault)
            if cloud["seq"] as? Int != before || cloud["zone"] as? NSDictionary != zone as NSDictionary? { try Self.write(folder, "cloud", cloud) }
            return (result, fault)
        }
    }
    private static func zone(_ cloud: Record) throws -> String {
        if !(cloud["account"] is String) { throw CloudError.signedOut }
        guard let zone = cloud["zone"] as? Record else { throw CloudError.zoneMissing(ZoneLoss(rawValue: cloud["loss"] as? String ?? "") ?? .notFound) }
        return zone["made"] as! String
    }

    func account() async throws -> String? {
        let (account, fault) = try call("account") { cloud, fault -> String? in
            switch fault?.kind {
            case "none": nil
            case "other": fault?.data["account"] as? String
            default: cloud["account"] as? String
            }
        }
        await hold(fault)
        return account
    }

    func prepare() async throws {
        _ = try call("prepare") { cloud, _ in
            guard cloud["account"] is String else { throw CloudError.signedOut }
            if cloud["zone"] is Record { return }
            // Apple's advice is to delete the old zone first. What happens
            // otherwise nobody has seen, so this expects the worst.
            if cloud["loss"] as? String == "keychainReset" { throw CloudError.zoneMissing(.keychainReset) }
            cloud["zone"] = ["name": "Writing", "made": "m" + UUID().uuidString.prefix(8).lowercased()]
            cloud["loss"] = nil
            cloud["records"] = Record()
        }
    }

    func unreadable() async throws -> Bool {
        do {
            let (_, fault) = try call("check") { cloud, _ in try Self.zone(cloud) }
            await hold(fault)
            return false
        } catch CloudError.zoneMissing(let loss) { return loss == .keychainReset }
    }

    // Two calls, as with Apple. Another device can come in between.
    func removeUnreadable(of account: String) async throws {
        guard try await self.account() == account else { throw CloudError.retry(after: 1) }
        guard try await unreadable() else { return }
        // Between the answer and the deletion, others may be faster.
        await hold(try call("between") { _, _ in }.1)
        let (_, fault) = try call("delete") { cloud, fault in
            if fault?.kind == "never" { throw CloudError.noReply }
            if fault?.kind == "late" {
                try Self.write(folder, "late", (Self.read(folder, "late") as? [Record] ?? []) + [["device": device, "delete": true]])
                throw CloudError.noReply
            }
            Self.deleteZone(&cloud)
        }
        if fault?.kind == "lost" { throw CloudError.noReply }
        await hold(fault)
    }
    // Whatever is in it now. A request to delete a zone can't say which one it meant.
    private static func deleteZone(_ cloud: inout Record) {
        cloud["zone"] = NSNull()
        cloud["loss"] = nil
        cloud["records"] = Record()
        cloud["seq"] = cloud["seq"] as! Int + 1
    }

    func summary() async throws -> (days: Int, books: Int) {
        try call("summary") { cloud, _ in
            guard cloud["account"] is String else { throw CloudError.signedOut }
            let kinds = (cloud["records"] as! [String: Record]).values.filter { $0["deleted"] == nil }.map { $0["kind"] as? String }
            return (kinds.count { $0 == "day" }, kinds.count { $0 == "book" })
        }.0
    }

    private static func item(_ name: String, _ record: Record) -> CloudItem {
        CloudItem(name: name, kind: record["kind"] as! String, format: record["format"] as! Int,
                  envelope: Data((record["envelope"] as! String).utf8), tag: Data((record["tag"] as! String).utf8))
    }

    func changes(since token: Data?) async throws -> CloudPage {
        let (page, fault) = try call("changes") { cloud, fault -> CloudPage in
            let made = try Self.zone(cloud)
            if fault?.kind == "tokenExpired", token != nil { throw CloudError.tokenExpired }
            var start = 0
            if let token {
                guard let at = try JSONSerialization.jsonObject(with: token) as? Record, at["made"] as? String == made,
                      let seq = at["seq"] as? Int, seq <= cloud["seq"] as! Int else { throw CloudError.tokenExpired }
                start = seq
            }
            let size = fault?.data["size"] as? Int ?? 100, failing = Set(fault?.data["names"] as? [String] ?? [])
            let all = (cloud["records"] as! [String: Record]).filter { $0.value["seq"] as! Int > start }
                .sorted { ($0.value["seq"] as! Int) < ($1.value["seq"] as! Int) }
            let now = all.prefix(size), more = all.count > size, end = more ? now.last!.value["seq"] as! Int : cloud["seq"] as! Int
            return CloudPage(items: now.filter { $0.value["deleted"] == nil && !failing.contains($0.key) }.map { Self.item($0.key, $0.value) },
                             failed: now.map(\.key).filter(failing.contains), deleted: now.filter { $0.value["deleted"] != nil }.map(\.key),
                             token: try JSONSerialization.data(withJSONObject: ["made": made, "seq": end], options: .sortedKeys), more: more)
        }
        await hold(fault)
        return page
    }

    func fetch(_ names: [String]) async throws -> (items: [CloudItem], missing: [String]) {
        let (found, fault) = try call("fetch") { cloud, fault -> (items: [CloudItem], missing: [String]) in
            _ = try Self.zone(cloud)
            let records = (cloud["records"] as! [String: Record]).filter { $0.value["deleted"] == nil }
            let failing = Set(fault?.data["names"] as? [String] ?? [])
            return (names.compactMap { name in failing.contains(name) ? nil : records[name].map { Self.item(name, $0) } },
                    names.filter { records[$0] == nil && !failing.contains($0) })
        }
        await hold(fault)
        return found
    }

    func save(_ items: [CloudItem]) async throws -> [String: Data] {
        let (tags, fault) = try call("save") { cloud, fault -> [String: Data] in
            switch fault?.kind {
            case "never": throw CloudError.noReply
            case "late":
                let list = try Self.read(folder, "late") as? [Record] ?? []
                try Self.write(folder, "late", list + [["device": device, "items": items.map(Self.record)]])
                throw CloudError.noReply
            case "full": throw CloudError.full
            case "tooLarge": throw CloudError.tooLarge
            case "rejected": throw CloudError.rejected(fault?.data["names"] as? [String] ?? [])
            case "changed": throw CloudError.changed(fault?.data["names"] as? [String] ?? [])
            case "lost", "ghost", "held": break
            default: try fault?.failure()
            }
            return try Self.accept(&cloud, items)
        }
        if fault?.kind == "lost" { throw CloudError.noReply }
        // Accepted, and then reported as refused by a second try underneath.
        if fault?.kind == "ghost" { throw CloudError.changed(items.map(\.name)) }
        await hold(fault)
        return tags
    }
    private static func record(_ item: CloudItem) -> Record {
        var record: Record = ["name": item.name, "kind": item.kind, "format": item.format, "envelope": String(decoding: item.envelope, as: UTF8.self)]
        record["tag"] = item.tag.map { String(decoding: $0, as: UTF8.self) }
        return record
    }

    // All of them or none, and only if nobody saved in between.
    private static func accept(_ cloud: inout Record, _ items: [CloudItem]) throws -> [String: Data] {
        let made = try zone(cloud)
        var records = cloud["records"] as! [String: Record], seq = cloud["seq"] as! Int, tags = [String: Data]()
        if items.count > 400 || items.reduce(0, { $0 + ($1.inline ? $1.envelope.count : 0) }) > 2_000_000 { throw CloudError.tooLarge }
        // Apple refuses a record of more than about 1 MB, whatever else there is room for.
        if items.contains(where: { $0.inline && $0.envelope.count > 1_047_808 }) { throw CloudError.tooLarge }
        if let largest = cloud["largest"] as? Int, items.contains(where: { $0.envelope.count > largest }) { throw CloudError.tooLarge }
        let changed = items.filter { item in
            let known = records[item.name].flatMap { $0["deleted"] == nil ? $0["tag"] as? String : nil }
            return known != item.tag.map { String(decoding: $0, as: UTF8.self) }
        }
        if !changed.isEmpty { throw CloudError.changed(changed.map(\.name)) }
        for item in items {
            seq += 1
            var record = record(item)
            record["name"] = nil
            record["tag"] = "\(made)-\(seq)"
            record["seq"] = seq
            records[item.name] = record
            tags[item.name] = Data("\(made)-\(seq)".utf8)
        }
        if let capacity = cloud["capacity"] as? Int, records.values.reduce(0, { $0 + ($1["envelope"] as! String).utf8.count }) > capacity {
            throw CloudError.full
        }
        cloud["records"] = records
        cloud["seq"] = seq
        return tags
    }

    /// Saves that got no answer reach iCloud now, if they still can.
    static func deliverLate(_ folder: URL) throws {
        try alone(folder) {
            let late = try read(folder, "late") as? [Record] ?? []
            var cloud = try read(folder, "cloud") as! Record
            for save in late {
                if save["delete"] as? Bool == true { deleteZone(&cloud); continue }
                let items = (save["items"] as! [Record]).map { record in
                    CloudItem(name: record["name"] as! String, kind: record["kind"] as! String, format: record["format"] as! Int,
                              envelope: Data((record["envelope"] as! String).utf8), tag: (record["tag"] as? String).map { Data($0.utf8) })
                }
                _ = try? accept(&cloud, items)
            }
            try write(folder, "cloud", cloud)
            try write(folder, "late", [Record]())
        }
    }
}
