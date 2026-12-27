import Foundation

// Which version do two devices have in common? A wrong answer here deletes
// text: with too old a base, a paragraph that was cut and put back looks as if
// it had been deleted. When it can't be proved, there is no base, and the
// merge keeps everything from both sides. The same rules are in src/ancestry.ts.
enum SyncAncestry {
    private static let newest = 64, writers = 16, days = 40
    static func short(_ writer: String) -> String { String(writer.prefix(8)) }

    /// The trail of a new version: the one before it, itself, and a choice of the rest.
    static func nextTrail(_ before: [TrailStep], _ step: TrailStep) -> [TrailStep] {
        let all = before + [step]
        var keep = Set(all.indices.suffix(newest)), seen = Set<String>(), dates = Set<String>()
        keep.insert(0)
        for (i, old) in all.enumerated().reversed() {
            if !seen.contains(old.writer), seen.count < writers { seen.insert(old.writer); keep.insert(i) }
            if old.day != step.day, !dates.contains(old.day), dates.count < days { dates.insert(old.day); keep.insert(i) }
        }
        return all.indices.filter(keep.contains).map { all[$0] }
    }

    struct Sender {
        let library: String, writer: String, from: String, at: Int, day: String, batch: String
        var group: String?
    }

    /// The next version of a record, after the one last merged here.
    static func nextVersion(_ body: Journal.Record, _ base: Envelope?, unanswered: [Envelope], _ sender: Sender,
                            root: String? = nil, above: Int = 0, merged: [String]? = nil,
                            newLine: () -> String = { UUID().uuidString.lowercased() }) throws -> Envelope {
        let n = max(base?.n ?? 0, above) + 1
        let step = TrailStep(n: n, body: try SyncRecords.bodyHash(body), text: SyncRecords.textHash(body), batch: sender.batch,
                             writer: short(sender.writer), day: sender.day)
        // A first upload that got no answer may have arrived. Stay on its line.
        return try Envelope(library: sender.library, line: base?.line ?? unanswered.last?.line ?? newLine(), n: n,
                            trail: nextTrail(base?.trail ?? [], step), merged: merged ?? base?.merged ?? [], root: root ?? base?.root,
                            batch: sender.batch, group: sender.group, writer: sender.writer, from: sender.from, at: sender.at, body: body)
    }

    enum Verdict: String {
        case ignore, otherLibrary, base, none
        // Not versions of our record. The same text may still be known, so it is
        // worth looking for. After none it must not be: an older match would
        // delete a paragraph that was put back.
        case otherLine
    }
    struct Answer {
        var verdict: Verdict
        var base: Envelope?
        // Uploads that may still arrive. All others are settled and can go.
        var sent: [Envelope]
    }

    /// `was`: the names this journal had before it was copied to this device,
    /// for as long as it knows nothing newer than it did then.
    /// `standsFor`: the content of this upload is in iCloud, under another batch.
    /// Does it hold as the base all the same?
    static func compare(_ cloud: Envelope, writer: String, was: Set<String> = [], library: String, base mine: Envelope?, sent all: [Envelope],
                        unchanged: @autoclosure () -> Bool, standsFor: (Envelope) -> Bool = { _ in false }) -> Answer {
        if cloud.library != library { return Answer(verdict: .otherLibrary, sent: all) }
        let sent = all.filter { $0.line == cloud.line }
        var base = mine?.line == cloud.line ? mine : nil
        if base == nil, sent.isEmpty { return Answer(verdict: .otherLine, sent: []) }
        if let base, cloud.n < base.n { return Answer(verdict: .ignore, sent: all) }

        let trail = Dictionary(cloud.trail.map { ($0.n, $0) }) { first, _ in first }
        let names = was.union([short(writer)]).union(sent.map { short($0.writer) }), floor = base?.n ?? 0
        var own = [String: TrailStep]()
        for step in cloud.trail where names.contains(step.writer) { own[step.writer] = step }
        let waiting = sent.filter { $0.n > cloud.n }, none = Answer(verdict: .none, sent: waiting)
        // Another device can make the same change with the same number. Only the
        // batch says whose it is: taken for ours, it could be undone everywhere.
        // So it has to be safe as well.
        func same(_ row: Envelope, _ step: TrailStep) -> Bool { row.n == step.n && row.hash == step.body && (row.batch == step.batch || standsFor(row)) }
        func ours(_ step: TrailStep) -> Bool { sent.contains { same($0, step) } }
        // We made a version that we can't remember, so this journal was put back
        // from an older copy, or copied to another device while the first one
        // went on. What was deleted or put back since is unknown here.
        if own.values.contains(where: { $0.n > floor && !ours($0) }) {
            return base != nil && unchanged() ? Answer(verdict: .base, base: base, sent: waiting) : none
        }
        if let base, let known = trail[base.n], known.body != base.hash { return none }

        let seen = Set(cloud.trail.map(\.writer)).count
        var accepted: Envelope?, unknown = false
        for row in sent where row.n <= cloud.n {
            if let step = trail[row.n] {
                if same(row, step), row.n > accepted?.n ?? 0 { accepted = row }
                continue
            }
            // The newest version of a device is always in the trail. If that isn't
            // this one, it never arrived, or a newer one that is known here did.
            if own[short(row.writer)] == nil, seen >= writers { unknown = true }
        }
        if unknown { return none }
        if let accepted, accepted.n > floor { base = accepted }
        return base == nil ? none : Answer(verdict: .base, base: base, sent: waiting)
    }

    // The words of a text, and which two stand next to each other.
    private struct Words {
        struct Pair: Hashable { let first: Data, second: Data }
        private(set) var count = [Data: Int](), pairs = [Pair: Int]()

        // Byte for byte, as the page compares them. Swift would find a composed and a
        // decomposed accent equal. Without the punctuation around them: a full stop
        // moves to the word before when the end of a sentence is cut. What is only
        // punctuation, like ***, counts whole.
        init(_ body: Journal.Record?) {
            guard let body, body["gone"] as? Bool != true, let text = body["text"] as? String else { return }
            var last = Data()
            func add(_ word: Data) { pairs[Pair(first: last, second: word), default: 0] += 1; last = word }
            for piece in text.utf8.split(whereSeparator: { $0 == 32 || $0 == 10 || $0 == 13 || $0 == 9 }) {
                let parts = piece.split { switch $0 { case 33...47, 58...64, 91...96, 123...126: true; default: false } }
                for word in parts.isEmpty ? [piece] : parts { count[Data(word), default: 0] += 1; add(Data(word)) }
            }
            add(Data())
        }
        /// Is there more of this here than in the other one? Then these words, and of
        /// the pairs with one of them the ones that the third text has as well, and all.
        func more(than old: Words, in other: Words) -> (words: [Data: Int], found: Int, all: Int) {
            let words = count.filter { $0.value > old.count[$0.key] ?? 0 }
            var found = 0, all = 0
            for (pair, n) in pairs where words[pair.first] != nil || words[pair.second] != nil {
                let before = old.pairs[pair] ?? 0, new = max(n - before, 0)
                all += new
                found += min(new, max((other.pairs[pair] ?? 0) - before, 0))
            }
            return (words, found, all)
        }
        /// Does the other text have what was added to the old one to get this? Every
        /// word, and most of them where they were: common words are in other sentences too.
        func added(to old: Words, isIn other: Words) -> Bool {
            let new = more(than: old, in: other)
            return new.words.allSatisfy { other.count[$0.key] ?? 0 >= $0.value } && new.found * 2 >= new.all
        }
    }
    /// Is every word of this document in the other version of it, as often?
    static func holds(_ other: Journal.Record?, _ body: Journal.Record?) -> Bool {
        let there = Words(other).count
        return Words(body).count.allSatisfy { there[$0.key] ?? 0 >= $0.value }
    }
    /// An upload changed the base. Is that change still made here, whatever came after it?
    static func stillMade(_ sent: Journal.Record, base: Journal.Record?, here: Journal.Record?) -> Bool {
        if SyncRecords.same(sent, here) { return true }
        guard let here else { return false }
        func field(_ body: Journal.Record?, _ key: String) -> Journal.Record { body?[key].map { [key: $0] } ?? [:] }
        for key in ["title", "goal", "gone"] {
            if !SyncRecords.same(field(sent, key), field(base, key)), !SyncRecords.same(field(sent, key), field(here, key)) { return false }
        }
        let before = Words(base), after = Words(sent), now = Words(here), back = before.more(than: after, in: now)
        if back.words.isEmpty, after.more(than: before, in: now).words.isEmpty { return false }
        return after.added(to: before, isIn: now) && back.found * 2 <= back.all
    }
    /// Does iCloud's version still have what this upload had added? Anything else it
    /// lacks was in the base as well, and goes whichever of the two it is compared with.
    static func keepsAdded(_ cloud: Journal.Record, _ sent: Journal.Record, base: Journal.Record?) -> Bool {
        if cloud["gone"] as? Bool == true, sent["gone"] as? Bool != true { return false }
        return Words(sent).added(to: Words(base), isIn: Words(cloud))
    }
    /// Has nothing been taken out of this document since the base, not even in an
    /// upload that got no answer and after which it was put back?
    static func onlyAdded(_ here: Journal.Record?, _ sent: [Envelope], base: Journal.Record?) -> Bool {
        holds(here, base) && sent.allSatisfy { holds($0.body, base) }
    }
    /// iCloud has the content of an upload that got no answer, but from another
    /// upload: the same change made on another device, or sent again by a journal
    /// this one is a copy of. May it be the base? A paragraph can have moved
    /// between two documents, and only one of them be known again. So what it had
    /// added has to be there still, or `complete` says that this device has given
    /// up nothing iCloud doesn't know of, and only has to catch up.
    static func standsFor(_ sent: Journal.Record, base: Journal.Record?, here: Journal.Record?, cloud: Journal.Record, complete: () -> Bool) -> Bool {
        guard sent["text"] is String else { return SyncRecords.same(sent, here) }
        return stillMade(sent, base: base, here: here) && (keepsAdded(cloud, sent, base: base) || SyncRecords.same(sent, here) && complete())
    }

    /// True if the texts of these versions, the newest first, were here in another
    /// order. Something was put back there that was only cut here, or it isn't
    /// certain, and none of them may be the base. `places` says when a text was
    /// here, 0 for now: nothing if it never was, an empty list if nobody knows.
    static func reordered(_ texts: [String], _ places: (String) -> [Int]?) -> Bool {
        var newest: (text: String, place: Int?)?
        for text in texts {
            guard let found = places(text) else { continue }
            guard let last = newest else { newest = (text, found.min()); continue }
            if text == last.text { continue }
            guard let place = last.place, found.contains(where: { $0 > place }) else { return true }
        }
        return false
    }

    /// Another line of versions: look for the same text.
    static func textBase(_ cloud: Envelope, _ find: (String) -> Journal.Record?) -> Journal.Record? {
        for hash in cloud.trail.reversed().map(\.text) + [cloud.root ?? ""] where !hash.isEmpty {
            if let body = find(hash), let text = body["text"] as? String, !text.isEmpty { return body }
        }
        return nil
    }
}
