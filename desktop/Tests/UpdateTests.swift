import Foundation

extension DesktopTests {
    @MainActor
    static func testUpdates(in folder: URL) throws {
        func version(_ text: String) -> AppVersion { AppVersion(text)! }
        precondition(version("1.0.10") > version("1.0.9") && version("1.1") > version("1.0.9"))
        precondition(version("1.0") == version("1.0.0"))
        for text in ["", "1.", "v1", "1.0-beta", "1.0.0.1", "-1", "1.٢"] { precondition(AppVersion(text) == nil) }

        // Every name in About Wordhoard opens something.
        var opened: [String] = []
        About.credits.enumerateAttribute(.link, in: NSRange(location: 0, length: About.credits.length)) { value, _, _ in
            if let url = value as? URL { opened.append(url.absoluteString) }
        }
        precondition(opened == About.links.map(\.1))

        func release(_ changes: [String: Any] = [:], link: String? = nil) -> Release? {
            var raw: [String: Any] = ["tag_name": "v2.0.1", "draft": false, "prerelease": false, "assets": [[
                "name": "Wordhoard.dmg", "digest": "sha256:abc",
                "browser_download_url": link ?? "https://github.com/Destaq/wordhoard/releases/download/v2.0.1/Wordhoard.dmg"]]]
            raw.merge(changes) { $1 }
            return try? Release(JSONSerialization.data(withJSONObject: raw))
        }
        precondition(release()?.version == version("2.0.1") && release()?.digest == "abc")
        for changes in [["draft": true], ["prerelease": true], ["tag_name": "2.0.1"], ["assets": [Any]()]] as [[String: Any]] {
            precondition(release(changes) == nil)
        }
        precondition(release(link: "https://example.org/Wordhoard.dmg") == nil)
        precondition(Release(Data("[]".utf8)) == nil)

        // The updater prefers its own file and falls back to the main one.
        func asset(_ name: String, digest: String = "same", state: String = "uploaded") -> [String: Any] {
            ["name": name, "digest": "sha256:" + digest, "state": state,
             "browser_download_url": Release.page.absoluteString + "/download/v2.0.1/" + name]
        }
        let main = asset("Wordhoard.dmg"), update = asset("Wordhoard-update.dmg"), other = asset("Wordhoard.zip")
        let different = asset("Wordhoard-update.dmg", digest: "different")
        let unfinished = asset("Wordhoard-update.dmg", state: "starter")
        for (assets, name) in [([main, update], "Wordhoard-update.dmg"), ([update, main], "Wordhoard-update.dmg"),
                               ([other, main], "Wordhoard.dmg"), ([different, main], "Wordhoard.dmg"),
                               ([unfinished, main], "Wordhoard.dmg"), ([update], "Wordhoard-update.dmg")] {
            let found = release(["assets": assets])
            precondition(found?.image.lastPathComponent == name && found?.digest == "same")
        }
        precondition(release(["assets": [other]]) == nil && release(["assets": [unfinished]]) == nil)

        let now = Date(timeIntervalSince1970: 1_000_000)
        precondition(Updater.isDue(last: nil, now: now) && Updater.isDue(last: now + 60, now: now))
        precondition(Updater.isDue(last: now - Updater.day, now: now) && !Updater.isDue(last: now - 60, now: now))

        // The swap exchanges complete folders, and only a signed copy can take part.
        let files = FileManager.default
        func app(_ name: String, _ number: String) throws -> URL {
            let url = folder.appending(component: name)
            try files.createDirectory(at: url.appending(component: "Contents"), withIntermediateDirectories: true)
            let info = ["CFBundleShortVersionString": number, "LSMinimumSystemVersion": number]
            try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
                .write(to: url.appending(path: "Contents/Info.plist"))
            return url
        }
        let old = try app("Old.app", "1.0"), new = try app("New.app", "99")
        try UpdatePackage.swap(new, with: old)
        precondition(UpdatePackage.version(of: old) == version("99") && UpdatePackage.version(of: new) == version("1.0"))
        precondition(!UpdatePackage.runsHere(old) && UpdatePackage.runsHere(new))
        precondition(!UpdatePackage.isGenuine(old, notarized: false) && !UpdatePackage.canReplace(old))
        let missing = folder.appending(component: "Missing.app")
        precondition((try? UpdatePackage.swap(missing, with: old)) == nil && UpdatePackage.version(of: old) == version("99"))

        let updater = Updater(app: old)
        precondition(!updater.supported && updater.values == nil)
        updater.finish(saved: true)
        precondition(UpdatePackage.version(of: old) == version("99"))
        try files.removeItem(at: old)
        try files.removeItem(at: new)
    }

    static func testUpdateCopy(_ journal: Journal, home: URL) throws {
        let backups = journal.home.appending(component: "backups")
        let journalPath = journal.home.appending(component: "journal.sqlite3").path
        let tables = ["entries", "revisions", "settings", "projects", "day_drafts", "project_revisions"]
        func contents(_ path: String) throws -> [String] {
            let db = try SQLite(path)
            return try tables.map { table in
                var rows = [String]()
                try db.run("SELECT quote(\(table == "settings" ? "value" : "body")) FROM \(table) ORDER BY 1") { rows.append($0) }
                return rows.joined(separator: "\n")
            }
        }
        let before = try contents(journalPath)
        precondition(before[0].count > 2)
        for version in ["1.0.4", "1.0.5", "1.0.6", "1.0.7", "1.0.7"] {
            try journal.copy(before: version)
            Thread.sleep(forTimeInterval: 0.01)
        }
        let names = try FileManager.default.contentsOfDirectory(atPath: backups.path).filter { $0.contains("before-") }.sorted()
        precondition(names == ["before-1.0.5.sqlite3.gz", "before-1.0.6.sqlite3.gz", "before-1.0.7.sqlite3.gz"])
        let copy = backups.appending(component: "before-1.0.7.sqlite3.gz").path
        let whole = journal.home.appending(component: "unpacked.sqlite3") // SQLite follows no links, and "home" has one.
        try unpacked(URL(filePath: copy)).write(to: whole)
        let copied = try contents(whole.path), after = try contents(journalPath)
        precondition(copied == before && after == before)
        let mode = try FileManager.default.attributesOfItem(atPath: copy)[.posixPermissions] as? Int
        precondition(mode == 0o600)
        for name in names {
            try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: 604_800)],
                                                  ofItemAtPath: backups.appending(component: name).path)
        }
        try journal.copy(before: "1.0.8")
        precondition(FileManager.default.fileExists(atPath: backups.appending(component: "before-1.0.8.sqlite3.gz").path))

        // Without room to compress it, the copy is still made. It takes the place
        // of the one from before the same version, and the other way round.
        func kept() throws -> [String] {
            try FileManager.default.contentsOfDirectory(atPath: backups.path).filter { $0.contains("before-") }.sorted()
        }
        let earlier = try kept().filter { !$0.contains("1.0.8") }
        try Journal.copy(in: journal.home, before: "1.0.8") { source, target in
            try Gzip.pack(source, to: target)
            throw POSIXError(.ENOSPC)
        }
        let plain = backups.appending(component: "before-1.0.8.sqlite3").path
        try syncCheck(kept() == (earlier + ["before-1.0.8.sqlite3"]).sorted() && contents(plain) == before)
        try syncCheck(FileManager.default.attributesOfItem(atPath: plain)[.posixPermissions] as? Int == 0o600)
        try journal.copy(before: "1.0.8")
        try syncCheck(kept() == (earlier + ["before-1.0.8.sqlite3.gz"]).sorted())

        // Someone unpacked two of them. Each still counts as one with its
        // original, and the two leave together.
        for (name, age) in zip(["1.0.5", "1.0.6", "1.0.7", "1.0.8"], [-400.0, -300, -200, -100]) {
            let file = backups.appending(component: "before-\(name).sqlite3.gz")
            try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: age)], ofItemAtPath: file.path)
            if name == "1.0.6" || name == "1.0.8" { try unpacked(file).write(to: file.deletingPathExtension()) }
        }
        try journal.copy(before: "1.0.8")
        try syncCheck(kept() == ["before-1.0.6.sqlite3", "before-1.0.6.sqlite3.gz", "before-1.0.7.sqlite3.gz", "before-1.0.8.sqlite3.gz"])
        try unpacked(URL(filePath: plain + ".gz")).write(to: URL(filePath: plain))
        try journal.copy(before: "1.0.9")
        try syncCheck(kept() == ["before-1.0.7.sqlite3.gz", "before-1.0.8.sqlite3", "before-1.0.8.sqlite3.gz", "before-1.0.9.sqlite3.gz"])
    }
}
