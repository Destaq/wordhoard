import Foundation

// A chapter twelve times as long may take twelve times as long, but not a
// hundred. Newer browsers don't show this, so ask the WebKit in macOS.
extension DesktopTests {
    @MainActor
    static func testLongChapter(in folder: URL) async throws {
        let page = try await HiddenPage.open(folder.appending(component: "long"))
        defer { page.close() }
        _ = try await page.run("""
            const editor = document.querySelector('#editor')
            const words = 'the harbor was quiet and the boats lay still under a pale sky'.split(' ')
            const kinds = {dialogue: line => '“' + line + '.”', lists: line => '- ' + line, tag: line => line}
            // A new text each time, because the app keeps what it last read.
            let texts = 0
            const chapter = (kind, paragraphs) => {
                const word = 'Take' + ++texts
                return (kind === 'tag' ? '<sigh> ' : '') + Array.from({length: paragraphs}, (_, i) => kinds[kind](word + ' ' +
                    Array.from({length: 4 + i * 7 % 10}, (_, n) => words[(i + n * 5) % words.length]).join(' '))).join('\\n\\n')
            }
            window.measure = (kind, paragraphs) => {
                const times = {}
                // The fastest of a few tries counts. Other work on this Mac only ever adds time.
                const time = (name, change) => {
                    const start = performance.now()
                    change()
                    editor.getBoundingClientRect()
                    times[name] = Math.min(times[name] ?? Infinity, performance.now() - start)
                }
                editor.focus()
                for (let i = 0; i < 3; i++) {
                    const text = chapter(kind, paragraphs)
                    time('Opening', () => { editor.value = text })
                }
                // In the middle of a word, where Return changes the line it's in.
                editor.setSelectionRange(editor.value.indexOf('\\n\\n', editor.value.length / 2) - 6)
                return times
            }
            // From the key until each line has its new place.
            document.addEventListener('keydown', () => {
                const start = performance.now()
                setTimeout(() => {
                    editor.getBoundingClientRect()
                    window.last = {time: performance.now() - start, lines: editor.children.length}
                })
            }, true)
            """)
        func press(_ characters: String, code: UInt16, until lines: Double) async throws -> Double {
            _ = try await page.run("window.last = undefined")
            page.press(characters, code: code)
            for _ in 0..<1000 {
                let last = try await page.numbers("return window.last ?? {}")
                if last["lines"] == lines { return last["time"]! }
                try await Task.sleep(for: .milliseconds(10))
            }
            preconditionFailure("The page didn’t take the key")
        }
        func measure(_ kind: String, _ paragraphs: Int) async throws -> [String: Double] {
            var times = try await page.numbers("return measure('\(kind)', \(paragraphs))")
            let lines = Double(paragraphs * 2 - 1)
            guard kind == "dialogue" else { return times }
            for _ in 0..<4 {
                times["Return"] = min(times["Return"] ?? .infinity, try await press("\r", code: 36, until: lines + 1))
                times["Delete"] = min(times["Delete"] ?? .infinity, try await press("\u{7F}", code: 51, until: lines))
            }
            return times
        }
        for kind in ["dialogue", "lists", "tag"] {
            let short = try await measure(kind, 600), long = try await measure(kind, 7200)
            for (name, after) in long {
                // Short times round down to nothing.
                let before = max(short[name]!, 3)
                precondition(after < before * 40, "\(name) took \(Int(after)) ms in long \(kind), up from \(Int(before)) ms")
            }
        }
    }
}
