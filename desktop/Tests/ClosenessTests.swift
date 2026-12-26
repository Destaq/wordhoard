import Foundation

extension DesktopTests {
    @MainActor
    static func testCloseness() async {
        precondition(NativeRequest(["action": "closeness", "text": "wedding", "words": ["ring", ""]])
            == .closeness("wedding", ["ring", ""]))
        for (text, words): (Any, Any) in [(1, ["ring"]), ("wedding", "ring"), ("wedding", [1]),
                                          (String(repeating: "a", count: 101), ["ring"]),
                                          ("wedding", [String(repeating: "a", count: 101)]),
                                          ("wedding", [String](repeating: "a", count: 20_001))] {
            precondition(NativeRequest(["action": "closeness", "text": text, "words": words]) == nil)
        }
        let closeness = Closeness()
        let words = ["wedding", "engine", "qwzxvkj", "wedding"]
        // A Mac without the word list finds icons by their own words only.
        guard let near = await closeness.measure("wedding", words) else {
            return print("  This Mac has no English word list. Skipped the search by meaning.")
        }
        precondition(near.count == 4 && near[0] > 0.99 && near[3] == near[0] && near[2] == 0)
        precondition(near[1] < near[0])
        let nuptials = await closeness.measure("nuptials", words)
        precondition(nuptials.map { $0[0] > 0.6 && $0[0] > $0[1] } == true)
        for nonsense in ["asdfgh", "nuptials asdfgh", "", " "] {
            let found = await closeness.measure(nonsense, words)
            precondition(found == nil, nonsense)
        }
        let phrase = await closeness.measure("bridal party", ["bride", "engine"])
        precondition(phrase.map { $0[0] > $0[1] } == true)
    }
}
