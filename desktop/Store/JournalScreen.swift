import Foundation

// Everything the app says while it looks for the journal. JournalWindow shows
// it, and tests read it.
struct JournalScreen: Equatable, Sendable {
    enum Choice: String, Sendable { case choose, open, again, separate, start, keep, back, quit }
    struct Button: Equatable, Sendable {
        let choice: Choice
        let title: String
    }

    let title: String
    let text: [String]
    var path: String?
    let buttons: [Button]

    private static let find = Button(choice: .choose, title: "Find the Folder…")
    private static let another = Button(choice: .choose, title: "Choose Another Folder…")
    private static let again = Button(choice: .again, title: "Try Again")
    private static let back = Button(choice: .back, title: "Back")
    // Import only adds what a journal doesn't have. Sync combines two of them, and asks first.
    private static let apart = "The two journals stay separate unless iCloud sync is on for both."
    private static func leave(_ starting: Bool) -> Button { Button(choice: .quit, title: starting ? "Quit" : "Cancel") }

    static func found(_ path: String, starting: Bool) -> JournalScreen {
        let separate = Button(choice: .separate, title: "Start a Separate Journal…")
        return JournalScreen(title: "You already have a journal on this Mac", text: [
            "It belongs to the Wordhoard you downloaded. This app can open it where it is, so nothing is moved and both apps show the same writing.",
            "macOS lets this app read it only after you choose the folder. The next window starts there, so just click Open.",
            "If the downloaded app lists unsaved drafts in its Settings, open it and save those first. This app can’t see them."
        ], path: path, buttons: [find] + (starting ? [separate] : []) + [leave(starting)])
    }

    static func unsure(_ path: String) -> JournalScreen {
        JournalScreen(title: "Do you already have a journal?", text: [
            "Wordhoard couldn’t check whether the downloaded app has one on this Mac. If it does, it’s probably in this folder."
        ], path: path, buttons: [find, Button(choice: .separate, title: "Start a New Journal…"), leave(true)])
    }

    // The downloaded app's folder is a link, and nothing is at its end.
    static func away(_ path: String) -> JournalScreen {
        JournalScreen(title: "Wordhoard can’t find the downloaded app’s journal", text: [
            "The downloaded app keeps it in the folder below, but there’s no journal there now. If that folder is on another disk, connect the disk and try again."
        ], path: path, buttons: [again, find, Button(choice: .separate, title: "Start a New Journal…"), leave(true)])
    }

    // The app's own notes can't be read, so it doesn't know what it had open.
    static func forgotten(_ path: String?, hasOwn: Bool) -> JournalScreen {
        JournalScreen(title: "Which journal is yours?", text: [
            "Wordhoard can’t read its note of the journal you had open last time. The journal itself wasn’t touched. Show Wordhoard the folder it’s in."
        ], path: path, buttons: [find, Button(choice: .separate, title: hasOwn ? "Open This App’s Own Journal" : "Start a New Journal…"), leave(true)])
    }

    static func second(_ path: String) -> JournalScreen {
        JournalScreen(title: "There’s another journal on this Mac", text: [
            "It belongs to the Wordhoard you downloaded. So far this app has used a journal of its own.",
            "Open the one you want to write in. You can switch in Settings. " + apart
        ], path: path, buttons: [find, Button(choice: .keep, title: "Keep Using My Own"), leave(true)])
    }

    static let elsewhere = JournalScreen(title: "Open another journal", text: [
        "Choose the folder it’s in. The journal you have open now stays where it is, and you can come back to it in Settings."
    ], buttons: [Button(choice: .choose, title: "Choose a Folder…"), leave(false)])

    enum Note { case differentFromLast, copy(of: String), older(than: String, Int, Int?) }
    static func confirm(_ found: FoundJournal, _ path: String, note: Note?) -> JournalScreen {
        var text = [contents(found)]
        if found.damaged > 0 {
            text.append("Wordhoard can’t read \(found.damaged == 1 ? "one page or manuscript" : "\(found.damaged.formatted()) pages or manuscripts") in it. The rest opens as usual.")
        }
        var buttons = [Button(choice: .open, title: "Open This Journal"), another, back]
        switch note {
        case .differentFromLast: text.append("This isn’t the journal you had open last time.")
        case .copy(let other): text.append("It’s a copy of the one in \(other). " + apart)
        case .older(let other, let last, let this):
            let then = time(last), now = this.map(time)
            text.append("It’s an older copy. The journal in \(other) was " + (now == then ? "changed after this copy was made."
                        : "last changed on " + then + (now.map { ", and this one on \($0)." } ?? ".")))
            text.append("If you write in this one, you’ll have two different journals. " + apart)
            buttons.swapAt(0, 1)  // Return must not open it by habit.
        case nil: break
        }
        return JournalScreen(title: "Is this your journal?", text: text, path: path, buttons: buttons)
    }

    static func contents(_ found: FoundJournal) -> String {
        func count(_ n: Int, _ word: String) -> String { "\(n.formatted()) \(word)\(n == 1 ? "" : "s")" }
        let pages = found.lastDay.map { count(found.pages, "journal page") + (found.pages == 1 ? " from " : ", the last from ") + date($0) }
        let books = found.manuscripts > 0 ? count(found.manuscripts, "manuscript") : nil
        switch (pages, books) {
        case (let pages?, let books?): return "It has \(pages)\(found.pages == 1 ? "" : ",") and \(books)."
        case (let one?, nil), (nil, let one?): return "It has \(one)."
        case (nil, nil): return "Nothing is written in it yet."
        }
    }

    static func date(_ day: String) -> String {
        guard let date = try? Date(day, strategy: .iso8601.year().month().day()) else { return day }
        var style = Date.FormatStyle(date: .long, time: .omitted)
        style.timeZone = .gmt
        return date.formatted(style)
    }

    static func time(_ milliseconds: Int) -> String {
        Date(timeIntervalSince1970: Double(milliseconds) / 1000).formatted(date: .long, time: .shortened)
    }

    // WebKit didn't show the page in a trial with an empty journal.
    static func noPage(_ path: String, _ failure: String) -> JournalScreen {
        JournalScreen(title: "Wordhoard couldn’t start", text: [
            "The page you write on didn’t load. Your writing is safe in the folder below.",
            "Try again. If that doesn’t help, restart your Mac.",
            "For support: " + failure
        ], path: path, buttons: [again, leave(true)])
    }

    // The journal the new one is separate from. own: the one in the app's own
    // folder, whose place in Settings the new one takes.
    enum Other { case old, lost, own, unknown }
    static func separate(_ path: String?, _ other: Other) -> JournalScreen {
        let text = switch other {
        case .old: "The one below stays as it is, and you can open it in Settings whenever you like."
        case .lost: "Wordhoard keeps the missing one in Settings, so you can open it there if it turns up."
        case .own: "If the missing one turns up, open it in Settings with “Find the folder”."
        case .unknown: "If you find another journal later, open it in Settings with “Find the folder”."
        }
        return JournalScreen(title: other == .old ? "Start a separate journal?" : "Start a new journal?", text: [
            "It starts out empty. " + text, "Two journals stay separate unless iCloud sync is on for both."
        ], path: path, buttons: [Button(choice: .start, title: other == .old ? "Start a Separate Journal" : "Start a New Journal"), back])
    }

    // A journal the app had open before. own: the one in its container.
    static func lost(_ problem: JournalProblem, _ path: String, own: Bool, canStart: Bool, hasOwn: Bool, starting: Bool) -> JournalScreen {
        let trash = "Drag the folder out of the Trash in Finder, then try again."
        var title: String, text: [String]
        switch problem {
        case .missing, .empty, .inside, .backupsFolder, .fileMissing:
            title = "Wordhoard can’t find your journal"
            text = ["It was in this folder last time.",
                    "If you moved it, show Wordhoard where it is now. If it’s on another disk or a server, connect to it and try again."]
            if case .fileMissing(let newest?) = problem {
                text[0] = "The folder is still there, but the file journal.sqlite3 is gone. The newest backup in it is from \(date(newest))."
                if own { text.append("To start over instead, move the folder somewhere safe in Finder and try again. You can import the backup into the new journal in Settings.") }
            }
        case .noPermission:
            title = "Wordhoard needs your permission again"
            text = ["Your journal is still there, but macOS no longer lets Wordhoard open it. Choose its folder once more."]
        case .different:
            title = "This folder has a different journal now"
            text = ["Wordhoard left it alone. If you moved yours, show Wordhoard where it is now."]
        case .inTrash: (title, text) = ("Your journal is in the Trash", [trash])
        default: (title, text) = words(problem)
        }
        // The app's own journal can only start over if nothing is left of it.
        let separate = hasOwn && !own ? Button(choice: .separate, title: "Open My Other Journal")
            : canStart ? Button(choice: .separate, title: "Start a New Journal…") : nil
        return JournalScreen(title: title, text: text, path: path,
                             buttons: [find, again] + (starting ? [separate].compactMap { $0 } : []) + [leave(starting)])
    }

    // A folder the person just chose.
    static func problem(_ problem: JournalProblem, _ path: String) -> JournalScreen {
        let (title, text) = words(problem)
        let retry: Bool
        switch problem {
        case .empty, .inside, .backupsFolder, .alreadyOpen: retry = false
        default: retry = true
        }
        return JournalScreen(title: title, text: text, path: path, buttons: [another] + (retry ? [again] : []) + [back])
    }

    private static func words(_ problem: JournalProblem) -> (String, [String]) {
        switch problem {
        case .missing: ("This folder is gone", ["It may have been moved, or its disk isn’t connected."])
        case .noPermission: ("macOS doesn’t let Wordhoard open this folder", ["Check in Finder, under File > Get Info, that you can read and write it."])
        case .inTrash: ("This folder is in the Trash", ["Drag it out of the Trash in Finder first, then try again."])
        case .empty: ("There’s no journal in this folder", ["The right folder has a file called journal.sqlite3 in it. It’s usually named Wordhoard."])
        case .inside(let name): ("You’re one folder too high", ["The journal is in the folder \(name) inside this one. Choose that one."])
        case .backupsFolder: ("These are only the backups", ["The journal is one folder up, next to this one. Choose that folder."])
        case .fileMissing(let newest?): ("The journal is missing from this folder",
            ["Only its backups are left. The newest is from \(date(newest)). You can start a separate journal and import that backup in Settings."])
        case .fileMissing(nil): ("The journal is missing from this folder", ["The file journal.sqlite3 is gone. Leave the other files where they are. They may help to get it back."])
        case .newer: ("This journal is from a newer Wordhoard", ["This version can’t read it safely, so it left it alone. Update Wordhoard in the App Store, then try again."])
        case .unreadable: ("Wordhoard can’t read this journal",
            ["The file journal.sqlite3 may be damaged, or a newer Wordhoard has changed it. This app left it alone. Any daily backups are in the folder named backups."])
        case .readOnly: ("Wordhoard can’t save in this folder", ["The folder or the journal in it is read-only. Change that in Finder under File > Get Info, then try again."])
        case .notPrivate: ("This folder isn’t private",
            ["Other people on this Mac can open it, so Wordhoard won’t use it yet. In Finder, choose File > Get Info. Under Sharing & Permissions, set everyone but yourself to No Access, then try again."])
        case .busy: ("The journal is busy", ["Another app is still saving to it. Wait a moment, then try again."])
        case .different: ("This is a different journal", ["Wordhoard left it alone."])
        case .alreadyOpen: ("You have this journal open already", ["Choose another folder to switch."])
        case .failed(let message): ("Wordhoard couldn’t open this journal", [message])
        }
    }
}
