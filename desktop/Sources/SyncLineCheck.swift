import Foundation

// A second opinion on every merge, from the texts alone. It was written from
// the rules and shares nothing with the page's merge, so one mistake can't
// hide in both. Nothing is stored unless each line of both versions can be
// accounted for.
enum SyncLineCheck {
    // Paragraphs are compared byte for byte. Swift would find a composed and a
    // decomposed accent equal.
    private typealias Line = [UInt8]

    private static func isSpace(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 9...13, 32, 0xa0, 0x1680, 0x2000...0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff: true
        default: false
        }
    }

    private static func lines(_ text: String) -> [Line] {
        text.utf8.split(separator: 10, omittingEmptySubsequences: true).compactMap { slice in
            // A Windows line break is one break, not a break and a letter.
            let line = Line(slice.last == 13 ? slice.dropLast() : slice)
            return String(decoding: line, as: UTF8.self).unicodeScalars.allSatisfy(isSpace) ? nil : line
        }
    }
    private static func words(_ line: Line) -> [Line] {
        String(decoding: line, as: UTF8.self).unicodeScalars.split(whereSeparator: isSpace).map { Line(String($0).utf8) }
    }
    private static func tally(_ lines: [Line]) -> [Line: Int] { lines.reduce(into: [:]) { $0[$1, default: 0] += 1 } }

    private static func contains(_ line: [Line], in other: [Line]) -> Bool {
        var rest = other[...]
        return line.allSatisfy { word in
            guard let at = rest.firstIndex(of: word) else { return false }
            rest = rest[(at + 1)...]
            return true
        }
    }

    /// The lines of either version that are missing without a reason. More than
    /// one result: a chapter kept beside the other version of itself.
    static func missing(base: String?, cloud: String, local: String, results: [String]) -> [String] {
        let old = base.map(lines) ?? [], before = tally(old), after = tally(results.flatMap(lines))
        let sides = [lines(cloud), lines(local)]
        var split = [Line: [Line]](), result = [String]()
        func parts(_ line: Line) -> [Line] {
            if let known = split[line] { return known }
            let fresh = words(line)
            split[line] = fresh
            return fresh
        }
        for (i, side) in sides.enumerated() {
            let mine = tally(side), theirs = tally(sides[1 - i])
            for (line, n) in mine {
                var short = n - (after[line] ?? 0)
                // The other device took it out. Where a line stood twice, that can be
                // another one than here, and what both still have must stay.
                if short > 0, base != nil, after[line] != nil || theirs[line] == nil { short -= max(0, (before[line] ?? 0) - (theirs[line] ?? 0)) }
                if short <= 0 { continue }
                // It may be part of a longer line now, one that this side didn't have.
                if after.keys.contains(where: { $0 != line && mine[$0] == nil && contains(parts(line), in: parts($0)) }) { continue }
                // Or words were added at its end, and the other device changed the rest.
                if let start = old.first(where: { line.starts(with: $0) && theirs[$0] == nil }) {
                    let tail = Line(line.dropFirst(start.count))
                    if !words(tail).isEmpty, theirs.keys.contains(where: { before[$0] == nil && after[$0 + tail] != nil }) { continue }
                }
                result.append(String(decoding: line, as: UTF8.self))
            }
        }
        return result.sorted()
    }

    /// How many words of this text are in none of the others. A line that only
    /// moved to another page doesn't count as deleted.
    static func words(_ text: String) -> [String: Int] {
        var result = [String: Int](), word = String.UnicodeScalarView()
        func end() { if !word.isEmpty { result[String(word), default: 0] += 1; word.removeAll() } }
        for scalar in text.unicodeScalars {
            switch scalar.properties.generalCategory {
            case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter, .decimalNumber, .letterNumber, .otherNumber:
                word.append(scalar)
            default: end()
            }
        }
        end()
        return result
    }
}
