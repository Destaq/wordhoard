import Foundation

// Runs outside the app, against an invented home folder. build-store.sh runs
// it before it builds anything that could be started.
@main
struct OldJournalTests {
    static func main() throws {
        let files = FileManager.default
        let base = files.temporaryDirectory.appending(component: "old-journal-" + UUID().uuidString)
        defer { try? files.removeItem(at: base) }
        let home = base.appending(component: "home"), support = home.appending(path: "Library/Application Support")
        let real = support.appending(component: "Wordhoard")
        try files.createDirectory(at: real.appending(component: "backups"), withIntermediateDirectories: true)

        func setting(_ path: Any?, id: String? = OldJournal.testID) -> String? {
            do {
                return try OldJournal.folder(info: path.map { [OldJournal.setting: $0] } ?? [:], bundleID: id, home: home).path
            } catch { return nil }
        }
        func refused(_ path: Any?, _ what: String, id: String? = OldJournal.testID) {
            precondition(setting(path, id: id) == nil, "Allowed: " + what)
        }
        func allowed(_ path: String, _ what: String) {
            precondition(setting(path) != nil, "Refused: " + what)
        }
        func link(_ name: String, _ target: String) throws -> String {
            let link = base.appending(component: name).path
            try files.createSymbolicLink(atPath: link, withDestinationPath: target)
            return link
        }

        refused(nil, "no setting")
        refused("", "an empty setting")
        refused(7, "a number")
        refused("Library/Invented", "a relative path")
        refused("~", "~ alone")
        refused("~other/Invented", "another user's home")

        refused(real.path, "the real folder")
        refused(real.path + "/", "the real folder with a slash")
        refused("~/Library/Application Support/Wordhoard", "the real folder from ~")
        refused(real.path + "/backups", "a folder inside it")
        refused(real.path + "/not/there/yet", "a missing folder inside it")
        refused(support.path + "/wordhoard", "other capitals")
        refused(support.path + "/WORDHOARD/x", "other capitals, further in")
        refused(support.path + "/Invented/../Wordhoard", "a way round through ..")
        refused("//" + real.path + "//.", "extra slashes")
        for folder in [support, home.appending(component: "Library"), home, base] {
            refused(folder.path, "a parent folder, " + folder.lastPathComponent)
        }
        refused("/", "the whole disk")

        refused(try link("direct", real.path), "a link to it")
        refused(try link("chain", base.path + "/direct"), "a link to a link")
        refused(try link("relative", "home/Library/Application Support/Wordhoard"), "a relative link")
        refused(try link("parent", support.path) + "/Wordhoard", "a link to its parent")
        refused(base.path + "/parent/Wordhoard/x", "a link to its parent, further in")
        refused(try link("future", real.path + "/later"), "a link to a missing folder inside it")
        refused(try link("loop", base.path + "/loop"), "a link to itself")
        refused(try link("home-link", home.path) + "/Library/Application Support/Wordhoard", "a link to the home folder")

        // The same disk under its other name.
        let other = "/System/Volumes/Data"
        let physical = "/" + (try OldJournal.resolve(real.path)).joined(separator: "/")
        precondition(files.fileExists(atPath: other + physical))
        refused(other + physical, "the real folder through " + other)

        // An invented folder whose contents are links to the real ones.
        for name in ["journal.sqlite3", "backups"] {
            let trap = base.appending(component: "trap-" + name)
            try files.createDirectory(at: trap, withIntermediateDirectories: false)
            try files.createSymbolicLink(at: trap.appending(component: name), withDestinationURL: real.appending(component: name))
            refused(trap.path, "a folder with a link in it to " + name)
        }

        // The real folder may not exist yet. Its name is still refused.
        try files.removeItem(at: real)
        refused(real.path, "the real folder before it exists")
        refused(base.path + "/direct", "a link to it before it exists")
        // Or it may be a link itself.
        try files.createDirectory(at: base.appending(component: "elsewhere"), withIntermediateDirectories: false)
        try files.createSymbolicLink(at: real, withDestinationURL: base.appending(component: "elsewhere"))
        refused(real.path, "the real folder when it is a link")
        refused(real.path + "/x", "a folder behind the real one when it is a link")
        refused(base.path + "/direct", "a link to it when it is a link")

        for name in ["Wordhoard Sandbox Test Journal", "Wordhoard2", "Word", "Invented"] {
            allowed(support.appending(component: name).path, name)
        }
        allowed("~/Library/Application Support/Invented", "an invented folder from ~")
        allowed(base.path + "/invented/Wordhoard", "the same name in another place")
        let invented = base.appending(component: "invented")
        try files.createDirectory(at: invented, withIntermediateDirectories: false)
        allowed(try link("fine", invented.path), "a link to an invented folder")

        for id in [nil, "", OldJournal.storeID, "local.wordhoard.desktop"] {
            refused(invented.path, "the bundle ID " + (id ?? "nil"), id: id)
        }

        // The app for the store looks in the real place, and only there.
        try files.removeItem(at: real)
        try files.createDirectory(at: real, withIntermediateDirectories: false)
        let place = try OldJournal.folder(info: [:], bundleID: OldJournal.storeID, home: home)
        precondition(place.path == real.path)
        refused(real.path, "a setting for tests in the app for the store", id: OldJournal.storeID)
        try OldJournal.check(real, bundleID: OldJournal.storeID, home: home)
        for id in [OldJournal.testID, nil, "", "local.wordhoard.desktop"] {
            do {
                try OldJournal.check(real, bundleID: id, home: home)
                preconditionFailure("The real folder was open to " + (id ?? "nil"))
            } catch is OldJournal.Refusal {}
        }
        print("Old journal guard: tests passed")
    }
}
