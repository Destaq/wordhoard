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
    static func compare(_ cloud: Envelope, writer: String, was: Set<String> = [], library: String, base mine: Envelope?, sent all: [Envelope],
                        unchanged: @autoclosure () -> Bool) -> Answer {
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
        func ours(_ step: TrailStep) -> Bool { sent.contains { $0.n == step.n && $0.hash == step.body } }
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
                if step.body == row.hash, row.n > accepted?.n ?? 0 { accepted = row }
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
