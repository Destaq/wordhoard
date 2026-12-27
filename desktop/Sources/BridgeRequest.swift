import Foundation

// WKScriptMessage numbers are NSNumbers, including booleans and integral doubles.
enum NativeRequest: Equatable {
    case settings, print, checkUpdates, installUpdate
    case updates(Bool)
    case reminders(Bool, Int, Bool)
    case lock(Bool, Int)
    case progress(String, Int, Int, Int, Bool, Bool)
    case start(String), stop(String)
    case spelling([String])
    case misspelling(String, NSRange)
    case closeness(String, [String])
    case sync(String, String?)
    #if STORE
    case showJournal, openJournal(String?)
    #endif

    init?(_ body: Any) {
        guard let data = body as? [String: Any], let action = data["action"] as? String else { return nil }
        func flag(_ name: String) -> Bool? {
            guard let n = data[name] as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
            return n.boolValue
        }
        func integer(_ name: String, _ range: ClosedRange<Int>) -> Int? {
            guard let n = data[name] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
                  let i = n as? Int, range.contains(i) else { return nil }
            return i
        }
        switch action {
        case "settings": self = .settings
        case "print": self = .print
        case "check-updates": self = .checkUpdates
        case "install-update": self = .installUpdate
        case "updates":
            guard let on = flag("automatic") else { return nil }
            self = .updates(on)
        case "reminders":
            guard let on = flag("reminder"), let minutes = integer("minutes", 0...1439),
                  let nudge = flag("nudge") else { return nil }
            self = .reminders(on, minutes, nudge)
        case "lock":
            guard let on = flag("lock"), let delay = integer("delay", 0...60),
                  LockSession.delays.contains(delay) else { return nil }
            self = .lock(on, delay)
        case "progress":
            guard let day = try? Journal.day(data["day"]), let words = integer("words", 0...20_000_000),
                  let goal = integer("goal", 1...100_000), let streak = integer("streak", 0...3),
                  let met = flag("met"), let wrote = flag("wrote") else { return nil }
            self = .progress(day, words, goal, streak, met, wrote)
        case "start", "stop":
            guard let id = data["session"] as? String, UUID(uuidString: id) != nil else { return nil }
            self = action == "start" ? .start(id) : .stop(id)
        case "spelling":
            guard let texts = data["texts"] as? [String], texts.count <= 200,
                  texts.allSatisfy({ $0.utf16.count <= 4000 }) else { return nil }
            self = .spelling(texts)
        case "misspelling":
            guard let text = data["text"] as? String, let at = integer("at", 0...4000),
                  let length = integer("length", 0...4000) else { return nil }
            self = .misspelling(text, NSRange(location: at, length: length))
        case "closeness":
            guard let text = data["text"] as? String, text.utf16.count <= 100,
                  let words = data["words"] as? [String], words.count <= 20_000,
                  words.allSatisfy({ $0.utf16.count <= 100 }) else { return nil }
            self = .closeness(text, words)
        case "sync":
            guard let what = data["do"] as? String, SyncRunner.actions.contains(what) else { return nil }
            let choice = data["choice"] as? String
            if what == "choose", choice.flatMap(SyncChoice.init) == nil { return nil }
            self = .sync(what, choice)
        #if STORE
        case "show-journal": self = .showJournal
        case "open-journal":
            guard data["journal"] == nil || data["journal"] is String else { return nil }
            self = .openJournal(data["journal"] as? String)
        #endif
        default: return nil
        }
    }
}

// WebKit requires a nonexistent file. Two exports can start before either one
// appears on disk, so reserve their destinations until WebKit calls us back.
func downloadDestination(_ suggestion: String, in folder: URL, reserved: Set<URL>) -> URL {
    let leaf = (suggestion as NSString).lastPathComponent
        .trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ".")))
        .replacingOccurrences(of: ":", with: "-")
        .decomposedStringWithCanonicalMapping
    let name = (leaf.isEmpty ? "Wordhoard" : leaf) as NSString
    let ext = name.pathExtension
    let suffix = ext.isEmpty || ext.utf8.count > 16 ? "" : "." + ext
    var stem = suffix.isEmpty ? name as String : name.deletingPathExtension
    // Imported manuscript titles can be longer than a macOS filename.
    while stem.utf8.count > 220 { stem.removeLast() }
    if stem.isEmpty { stem = "Wordhoard" }

    var number = 1
    while true {
        let title = number == 1 ? stem : "\(stem) (\(number))"
        let url = folder.appending(component: title + suffix)
        if !reserved.contains(url) && !FileManager.default.fileExists(atPath: url.path) { return url }
        number += 1
    }
}
