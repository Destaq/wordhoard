import Foundation

private func names(_ folder: URL) -> [String] {
    ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).sorted()
}

// The iPhone app's drafts. They run here too, since the code is shared.
func testRecoveryFiles(in folder: URL) async throws {
    let home = folder.appending(component: "Drafts")
    try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
    let files = RecoveryFiles(home: home)
    func put(_ key: String, _ json: String?) async -> Bool {
        await withCheckedContinuation { done in files.put(key, json) { done.resume(returning: $0) } }
    }
    func drafts() async -> [String: String] {
        Dictionary(uniqueKeysWithValues: await files.all().map { ($0.key, $0.json) })
    }
    var found = await drafts()
    precondition(found.isEmpty && names(home).isEmpty)

    // Any text comes back exactly, half a character included.
    let text = #"{"entry":{"text":"Řeka 📝 \ud83d नदी\n\"Tuesday,\" said Ivo. e\u0301"},"when":3}"#
    let before = Int(Date().timeIntervalSince1970 * 1000)
    var ok = await put("draft-a", text)
    precondition(ok)
    var all = await files.all()
    precondition(all.count == 1 && all[0].json == text && all[0].key == "draft-a")
    precondition(all[0].when >= before && all[0].when <= Int(Date().timeIntervalSince1970 * 1000))
    // The name is a hash, so a key can't lead out of the folder. Next to it is
    // the room kept for a full device, which is never taken for a draft.
    precondition(names(files.folder).map(\.count) == [64 + 5, 5] && RecoveryFiles.files(in: files.folder).count == 1)
    let path = files.folder.appending(component: names(files.folder)[0]).path
    let spare = try Data(contentsOf: files.folder.appending(component: "spare"))
    precondition(spare.count == 1 << 20)
    func mode(_ path: String) -> Int? {
        (try? FileManager.default.attributesOfItem(atPath: path))?[.posixPermissions] as? Int
    }
    precondition(mode(files.folder.path) == 0o700 && mode(path) == 0o600)

    ok = await put("draft-a", "{}")
    let second = await put("draft-../../b", "[]")
    found = await drafts()
    precondition(ok && second && found == ["draft-a": "{}", "draft-../../b": "[]"])
    precondition(names(home) == ["recovery"])

    // Asked for in one go, without waiting. The last request decides, and a
    // read in between sees exactly what came before it.
    for i in 0..<400 { files.put("draft-order", "\(i)") }
    files.put("draft-order", nil)
    async let removed = files.all()
    let gone = await removed
    precondition(!gone.contains { $0.key == "draft-order" })
    for i in 0..<100 {
        files.put("draft-order", "\(i)")
        files.put("draft-order", nil)
        files.put("draft-order", "last \(i)")
    }
    found = await drafts()
    precondition(found["draft-order"] == "last 99")
    files.put("draft-order", nil)
    ok = await put("draft-order", nil) // Already gone.
    precondition(ok)

    // A damaged file doesn't hide the others, and nobody deletes it. What a
    // kill left of an unfinished write is only a copy.
    try Data(#"{"key":"draft-c","when":1,"js"#.utf8).write(to: files.folder.appending(component: "c.json"))
    try Data("{".utf8).write(to: files.folder.appending(component: "d.json.new"))
    all = await files.all()
    precondition(all.count == 3 && all.contains { $0.key.isEmpty && $0.json.hasPrefix(#"{"key":"draft-c""#) })
    precondition(names(files.folder).contains("c.json") && !names(files.folder).contains("d.json.new"))
    precondition(RecoveryFiles.files(in: files.folder).count == 3)

    // Without room for the new words the old ones stay, and there is no debris.
    var limit = rlimit()
    precondition(getrlimit(RLIMIT_FSIZE, &limit) == 0)
    var small = limit
    small.rlim_cur = 4096
    let handler = signal(SIGXFSZ, SIG_IGN)
    precondition(setrlimit(RLIMIT_FSIZE, &small) == 0)
    ok = await put("draft-a", String(repeating: "Long ", count: 4000))
    precondition(setrlimit(RLIMIT_FSIZE, &limit) == 0)
    signal(SIGXFSZ, handler)
    found = await drafts()
    precondition(!ok && found["draft-a"] == "{}")
    precondition(!names(files.folder).contains { $0.hasSuffix(".new") })
    ok = await put("draft-a", String(repeating: "Long ", count: 4000))
    precondition(ok)

    // A folder that can't be made is reported, not hidden.
    let blocked = folder.appending(component: "Blocked")
    try Data().write(to: blocked)
    let nowhere = RecoveryFiles(home: blocked)
    ok = await withCheckedContinuation { done in nowhere.put("draft-a", "{}") { done.resume(returning: $0) } }
    all = await nowhere.all()
    precondition(!ok && all.isEmpty)
}
