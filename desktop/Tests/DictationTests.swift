import AVFoundation

extension DesktopTests {
    @MainActor static func testQuitDuringDictation() async {
        // Stop followed by Quit while the transcriber is still revising a
        // preview. A timeout or an error must keep the unfinalized suffix.
        enum Result { case late, timeout, failure }
        for result in [Result.late, .timeout, .failure] {
            let id = UUID().uuidString
            let first = CMTimeRange(start: .zero, end: CMTime(value: 1, timescale: 1))
            let second = CMTimeRange(start: first.end, duration: first.duration)
            var events: [String] = []
            let session = Dictation(id: id, timeout: result == .timeout ? 0 : 3,
                                    canRecord: { true }) { detail in
                precondition(detail["session"] == id)
                if detail["kind"] == "final" {
                    events.append(detail["text"] ?? "")
                    precondition(detail["preview"] == (detail["text"] == "The" ? " end" : ""))
                } else { events.append(detail["kind"] ?? "") }
            }
            let (late, answer) = AsyncThrowingStream<String, Error>.makeStream()
            await withCheckedContinuation { started in
                let listening = session.start { input in
                    try input.beginCapture({}, close: { events.append("closed") })
                    input.receive("The", in: first, finalizedThrough: .zero)
                    input.receive(" end", in: second, finalizedThrough: first.end)
                    started.resume()
                    for try await text in late { input.receive(text, in: second, finalizedThrough: second.end) }
                }
                precondition(listening)
            }
            if result == .late { session.stop() }
            await withCheckedContinuation { done in
                session.stop { events.append("saved"); done.resume() }
                precondition(!events.contains("saved"), "Quit flushed before the final sentence arrived")
                switch result {
                case .late: answer.yield(" end."); answer.finish()
                case .failure: answer.finish(throwing: CancellationError())
                case .timeout: break
                }
            }
            let tail = result == .late ? [" end."] : [" end", "error"]
            session.receive("late duplicate", in: second, finalizedThrough: second.end)
            precondition(events == ["preview", "The", "closed", "stopping"] + tail + ["stopped", "saved"])
        }
    }

    @MainActor static func testCaptureDuringSetup() async {
        for stopped in [false, true] {
            var available = false
            var recording = false
            let (ended, end) = AsyncStream<Void>.makeStream()
            let session = Dictation(id: UUID().uuidString, canRecord: { available }) { detail in
                if detail["kind"] == "stopped" { end.finish() }
            }
            precondition(!session.start { _ in preconditionFailure("Hidden window") })
            available = true
            let listening = session.start { input in
                // Lose the window or stop while awaiting microphone permission.
                if stopped { input.stop() }
                else { available = false }
                try input.beginCapture({ recording = true }, close: {})
            }
            precondition(listening)
            for await _ in ended {}
            precondition(!recording)
        }
    }

    @MainActor static func testDictation() async throws {
        await testQuitDuringDictation()
        await testCaptureDuringSetup()
        func time(_ value: Int64) -> CMTime { CMTime(value: value, timescale: 10) }
        func range(_ start: Int64, _ end: Int64) -> CMTimeRange {
            CMTimeRange(start: time(start), end: time(end))
        }
        var draft = SpeechDraft()
        precondition(draft.update("Red", in: range(0, 1), finalizedThrough: .zero).isEmpty)
        precondition(draft.update("Read on.", in: range(0, 3), finalizedThrough: .zero).isEmpty)
        precondition(draft.preview == "Read on.")
        // Finalization can advance without reissuing the earlier phrase.
        precondition(draft.update(" Wait", in: range(3, 5), finalizedThrough: time(3)) == ["Read on."])
        precondition(draft.preview == " Wait")
        precondition(draft.update("", in: range(3, 5), finalizedThrough: time(5)).isEmpty)
        precondition(draft.preview.isEmpty)
        precondition(draft.update(" Go", in: range(5, 7), finalizedThrough: time(5)).isEmpty)
        precondition(draft.update(" Go!", in: range(5, 8), finalizedThrough: time(8)) == [" Go!"])
        precondition(draft.update(" One", in: range(9, 11), finalizedThrough: time(8)).isEmpty)
        precondition(draft.update(" more.", in: range(12, 14), finalizedThrough: time(8)).isEmpty)
        precondition(draft.preview == " One more.")
        precondition(draft.update(" more.", in: range(11, 14), finalizedThrough: time(8)).isEmpty)
        precondition(draft.finish() == [" One", " more."])
        precondition(draft.finish().isEmpty)

        // Ten synthetic chunks exercise the live conversion path without
        // opening a device, requesting permissions or downloading assets.
        for rate in [44_100.0, 48_000.0] {
            let frames: AVAudioFrameCount = 4096
            guard let source = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2),
                  let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000,
                                             channels: 1, interleaved: false),
                  let converter = AVAudioConverter(from: source, to: format),
                  let input = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: frames),
                  let channels = input.floatChannelData else {
                preconditionFailure("Create synthetic microphone input")
            }
            converter.primeMethod = .none
            let empty = try dictationBuffer(input, using: converter)
            precondition(empty == nil)
            input.frameLength = frames
            for channel in 0..<2 {
                channels[channel].update(repeating: 0.25, count: Int(frames))
            }
            var total = 0
            for _ in 0..<10 {
                guard let output = try dictationBuffer(input, using: converter), output.frameLength > 500 else {
                    preconditionFailure("No converted audio")
                }
                precondition(output.format == format)
                precondition((output.int16ChannelData?[0][500] ?? 0) > 0)
                total += Int(output.frameLength)
            }
            let expected = Int(Double(frames) * 10 * format.sampleRate / rate)
            precondition(abs(total - expected) < 100, "Dropped or repeated audio")
        }
    }
}
