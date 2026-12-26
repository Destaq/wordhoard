// Keep the first deadline across overlapping events (switching apps, then
// closing the lid). ContinuousClock includes sleep and ignores clock changes.
struct LockSession {
    static let delays = [0, 1, 5, 15, 60]
    private(set) var enabled: Bool
    private(set) var delay: Int
    private(set) var deadline: ContinuousClock.Instant?
    private var verifiedUntil: ContinuousClock.Instant?

    init(enabled: Bool, delay: Int?, now: ContinuousClock.Instant = .now) {
        self.enabled = enabled
        self.delay = delay.flatMap { Self.delays.contains($0) ? $0 : nil } ?? 5
        if enabled { deadline = now } // Always authenticate at launch.
    }

    mutating func configure(enabled: Bool, delay: Int, active: Bool, at now: ContinuousClock.Instant = .now) -> Bool {
        guard deadline == nil, Self.delays.contains(delay) else { return false }
        self.enabled = enabled
        self.delay = delay
        // The window may have lost focus while the settings message was in flight.
        if !active { _ = leave(at: now) }
        return true
    }

    mutating func leave(at now: ContinuousClock.Instant = .now) -> Bool {
        verifiedUntil = nil
        guard enabled, deadline == nil else { return false }
        deadline = now + .seconds(delay * 60)
        return true
    }

    func locked(at now: ContinuousClock.Instant = .now) -> Bool {
        deadline.map { now >= $0 } ?? false
    }

    // LocalAuthentication can reply just before AppKit hands focus back.
    // Never save this success for a later visit or across a new interruption.
    mutating func authenticated(at now: ContinuousClock.Instant = .now) {
        verifiedUntil = now + .seconds(2)
    }

    mutating func resume(at now: ContinuousClock.Instant = .now) -> Bool {
        let verified = verifiedUntil.map { now < $0 } ?? false
        guard deadline != nil, verified || !locked(at: now) else { return false }
        verifiedUntil = nil
        deadline = nil
        return true
    }
}
