import AVFoundation
import Speech

// Speech may finalize an earlier preview without ever sending that phrase
// again. Keep only the revisable ranges, replacing or revoking overlaps.
struct SpeechDraft {
    private var phrases: [(range: CMTimeRange, text: String)] = []
    var preview: String { phrases.map(\.text).joined() }

    mutating func update(_ text: String, in range: CMTimeRange, finalizedThrough time: CMTime) -> [String] {
        phrases.removeAll { $0.range.start == range.start || ($0.range.start < range.end && range.start < $0.range.end) }
        if !text.isEmpty {
            phrases.append((range, text))
            phrases.sort { $0.range.start < $1.range.start }
        }
        return finish(through: time)
    }

    mutating func finish(through time: CMTime = .positiveInfinity) -> [String] {
        let final = phrases.prefix { $0.range.end <= time }.map(\.text)
        phrases.removeFirst(final.count)
        return final
    }
}

private struct DictationError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
    init(_ message: String) { self.message = message }
}

@MainActor
final class Dictation {
    static var supported: Bool {
        if #available(macOS 26, *) { return SpeechTranscriber.isAvailable }
        return false
    }

    let id: String
    private let timeout: TimeInterval
    private let canRecord: () -> Bool
    private let send: ([String: String]) -> Void
    private var task: Task<Void, Never>?
    private var endInput: (() -> Void)?
    private var draft = SpeechDraft()
    private var deadline: Timer?
    private var afterStop: [() -> Void] = []

    init(id: String, timeout: TimeInterval = 2.8, canRecord: @escaping () -> Bool,
         send: @escaping ([String: String]) -> Void) {
        self.id = id
        self.timeout = timeout
        self.canRecord = canRecord
        self.send = send
    }

    private func emit(_ kind: String, _ text: String) {
        var detail = ["kind": kind, "text": text, "session": id]
        // Replace the preview and commit finalized ranges in one page event.
        if kind == "final" { detail["preview"] = draft.preview }
        send(detail)
    }

    func start(_ listen: @escaping @MainActor (Dictation) async throws -> Void) -> Bool {
        guard canRecord(), task == nil else { return false }
        task = Task {
            do {
                try await listen(self)
                if !Task.isCancelled { finish() }
            } catch {
                if !Task.isCancelled { finish(error: error.localizedDescription) }
            }
        }
        return true
    }

    func beginCapture(_ start: () throws -> Void, close: @escaping () -> Void) throws {
        // Authorizing the microphone and installing speech files can take
        // minutes. Check the writing window again immediately before use.
        try Task.checkCancellation()
        guard canRecord() else { throw DictationError("Return to your writing to start dictation.") }
        try start()
        endInput = close
    }

    func receive(_ text: String, in range: CMTimeRange, finalizedThrough time: CMTime) {
        guard task != nil else { return }
        let final = draft.update(text, in: range, finalizedThrough: time).joined()
        if final.isEmpty { emit("preview", draft.preview) }
        else { emit("final", final) }
    }

    func stop(then save: (() -> Void)? = nil) {
        guard task != nil else { save?(); return }
        if let save { afterStop.append(save) }
        guard deadline == nil else { return }
        // A stop during setup must prevent a later permission grant or
        // download completion from starting the microphone.
        guard let endInput else { return cancel() }
        self.endInput = nil
        endInput()
        emit("stopping", "Finishing dictation…")
        // Keep the deadline running inside AppKit's modal termination loop.
        let timer = Timer(timeInterval: timeout, target: self, selector: #selector(timedOut(_:)),
                          userInfo: nil, repeats: false)
        deadline = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    @objc private func timedOut(_ timer: Timer) {
        guard timer === deadline else { return }
        task?.cancel()
        finish(error: "Dictation took too long. Check your last sentence.")
    }

    func cancel() {
        task?.cancel()
        finish()
    }

    private func finish(error: String? = nil) {
        guard task != nil else { return }
        deadline?.invalidate()
        deadline = nil
        endInput?()
        endInput = nil
        task = nil
        // Even a failed analyzer can leave usable words in its live draft.
        let text = draft.finish().joined()
        if !text.isEmpty { emit("final", text) }
        if let error { emit("error", error) }
        emit("stopped", "")
        for save in afterStop { save() }
        afterStop.removeAll()
    }

    @available(macOS 26, *)
    private func supportedLocale() async throws -> Locale {
        for locale in [Locale.current] + Locale.preferredLanguages.map({ Locale(identifier: $0) }) {
            try Task.checkCancellation()
            if let match = await SpeechTranscriber.supportedLocale(equivalentTo: locale) { return match }
        }
        throw DictationError("On-device dictation is unavailable in this language. Try Edit → Start Dictation.")
    }

    @available(macOS 26, *)
    func listen() async throws {
        try Task.checkCancellation()
        emit("status", "Preparing on-device dictation…")
        let locale = try await supportedLocale()
        try Task.checkCancellation()
        guard await AVCaptureDevice.requestAccess(for: .audio) else {
            throw DictationError("Allow Wordhoard in System Settings → Privacy & Security → Microphone.")
        }
        try Task.checkCancellation()
        guard AVCaptureDevice.default(for: .audio) != nil else {
            throw DictationError("Connect a microphone and choose it in System Settings → Sound → Input.")
        }
        let transcriber = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            try Task.checkCancellation()
            try await install(request)
            try Task.checkCancellation()
            emit("status", "Preparing on-device dictation…")
        }
        try Task.checkCancellation()
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
            throw DictationError("Speech files aren’t ready. Check your connection and try again.")
        }
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        try await analyzer.prepareToAnalyze(in: format)
        try Task.checkCancellation()
        guard canRecord() else { return }

        let (audio, input) = AsyncThrowingStream<AnalyzerInput, Error>.makeStream(bufferingPolicy: .bufferingOldest(50))
        let engine = AVAudioEngine()
        let node = engine.inputNode
        let source = node.outputFormat(forBus: 0)
        let tap = try microphoneTap(from: source, to: format, input: input)
        node.installTap(onBus: 0, bufferSize: AVAudioFrameCount(source.sampleRate / 10), format: nil, block: tap)
        let change = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
        ) { _ in
            input.finish(throwing: DictationError("Audio input changed. Start dictation again to use the new microphone."))
        }
        var open = true
        func close() {
            guard open else { return }
            open = false
            NotificationCenter.default.removeObserver(change)
            engine.stop()
            node.removeTap(onBus: 0)
            input.finish()
        }
        defer { close() }
        try beginCapture({ try engine.start() }, close: close)
        let language = Locale.current.localizedString(forIdentifier: locale.identifier) ?? locale.identifier
        emit("status", "Listening · " + language)

        async let analysis: Void = analyze(audio, with: analyzer)
        do {
            for try await result in transcriber.results {
                try Task.checkCancellation()
                let text = String(result.text.characters)
                receive(text, in: result.range, finalizedThrough: result.resultsFinalizationTime)
            }
            try await analysis
        } catch {
            close()
            await analyzer.cancelAndFinishNow()
            throw error
        }
    }

    @available(macOS 26, *)
    private func install(_ request: AssetInstallationRequest) async throws {
        let progress = request.progress
        let monitor = Task {
            var last = ""
            while !Task.isCancelled {
                let fraction = progress.fractionCompleted
                let suffix = progress.isIndeterminate ? "…" : " \(Int(min(1, max(0, fraction)) * 100))%"
                if suffix != last {
                    emit("status", "Downloading on-device speech files" + suffix)
                    last = suffix
                }
                try await Task.sleep(for: .milliseconds(300))
            }
        }
        defer { monitor.cancel() }
        do {
            try await withTaskCancellationHandler {
                try await request.downloadAndInstall()
            } onCancel: {
                monitor.cancel()
                progress.cancel()
            }
        } catch {
            throw DictationError("Couldn’t install speech files. Check your connection and try again.")
        }
    }
}

@available(macOS 26, *)
private func analyze(_ audio: AsyncThrowingStream<AnalyzerInput, Error>, with analyzer: SpeechAnalyzer) async throws {
    do {
        if let end = try await analyzer.analyzeSequence(audio) {
            try Task.checkCancellation()
            try await analyzer.finalizeAndFinish(through: end)
        } else {
            await analyzer.cancelAndFinishNow()
        }
    } catch {
        // Close the results stream even when the microphone or analyzer failed.
        await analyzer.cancelAndFinishNow()
        throw error
    }
}

// Create the tap outside the main actor. The audio callback owns the
// converter, and the analyzer gets a fresh buffer for each chunk.
@available(macOS 26, *)
private func microphoneTap(from source: AVAudioFormat, to format: AVAudioFormat,
                           input: AsyncThrowingStream<AnalyzerInput, Error>.Continuation) throws -> AVAudioNodeTapBlock {
    guard source.sampleRate > 0, source.channelCount > 0,
          let converter = AVAudioConverter(from: source, to: format) else {
        throw DictationError("Check the microphone selected in System Settings → Sound → Input.")
    }
    converter.primeMethod = .none
    return { buffer, _ in
        do {
            guard let chunk = try dictationBuffer(buffer, using: converter) else { return }
            if case .dropped = input.yield(AnalyzerInput(buffer: chunk)) {
                input.finish(throwing: DictationError("Speech processing fell behind. Please start dictation again."))
            }
        } catch {
            input.finish(throwing: error)
        }
    }
}

func dictationBuffer(_ source: AVAudioPCMBuffer, using converter: AVAudioConverter) throws -> AVAudioPCMBuffer? {
    guard source.frameLength > 0 else { return nil }
    let format = converter.outputFormat
    let frames = ceil(Double(source.frameLength) * format.sampleRate / source.format.sampleRate)
    guard source.format == converter.inputFormat,
          let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)) else {
        throw DictationError("Couldn’t read microphone audio. Try starting dictation again.")
    }
    var consumed = false
    var error: NSError?
    let status = converter.convert(to: buffer, error: &error) { _, state in
        // A resampler can ask for more input. Never feed it the same audio twice.
        guard !consumed else { state.pointee = .noDataNow; return nil }
        consumed = true
        state.pointee = .haveData
        return source
    }
    if let error { throw error }
    guard status != .error else { throw DictationError("Couldn’t convert microphone audio.") }
    return buffer.frameLength > 0 ? buffer : nil
}
