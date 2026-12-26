import NaturalLanguage

// How close words are in meaning, for the search in Choose icon. The word list
// is part of macOS and iOS. Nothing is downloaded or sent.
actor Closeness {
    static let shared = Closeness()
    private var embedding: NLEmbedding?
    // The words an icon can be found by stay the same from one search to the next.
    private var known: [String: [Float]] = [:]
    private var rest: Task<Void, Never>?

    /// A number from -1 to 1 for each word, or nil if the system doesn't know every word of the text.
    func measure(_ text: String, _ words: [String]) -> [Double]? {
        if embedding == nil { embedding = NLEmbedding.wordEmbedding(for: .english) }
        guard let embedding else { return nil }
        tidyLater()
        var sum: [Float] = []
        for word in text.split(separator: " ") {
            guard let vector = Self.unit(embedding.vector(for: String(word))) else { return nil }
            sum = sum.isEmpty ? vector : zip(sum, vector).map(+)
        }
        guard let target = Self.unit(sum.map(Double.init)) else { return nil }
        return words.map { word in
            if known[word] == nil { known[word] = Self.unit(embedding.vector(for: word)) ?? [] }
            guard let vector = known[word], vector.count == target.count else { return 0 }
            var near: Float = 0
            for i in vector.indices { near += vector[i] * target[i] }
            return (Double(near) * 1000).rounded() / 1000
        }
    }

    private static func unit(_ vector: [Double]?) -> [Float]? {
        guard let vector else { return nil }
        let length = vector.reduce(0) { $0 + $1 * $1 }.squareRoot()
        return length > 0 ? vector.map { Float($0 / length) } : nil
    }

    // Give the memory back once the writer has chosen.
    private func tidyLater() {
        rest?.cancel()
        rest = Task { [weak self] in
            guard (try? await Task.sleep(for: .seconds(60))) != nil else { return }
            await self?.tidy()
        }
    }
    private func tidy() {
        embedding = nil
        known = [:]
    }
}
