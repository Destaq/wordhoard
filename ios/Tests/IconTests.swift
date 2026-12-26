import WebKit
import XCTest
@testable import Wordhoard

// The icons of manuscripts, in the app's own web view with a temporary journal.
final class IconTests: PageTestCase {
    private let book = "64f81d73-dff9-4442-8ab3-60913d25cb5d", chapter = "a35466c2-8db4-48ef-bcdb-c825017b8648"
    private let icon = ".book-row .book-icon"

    // Opens the Library, with one manuscript in it.
    private func openLibrary(icon: String) async throws -> (WebHost, WebService) {
        let journal = try Journal(home: folder.appending(component: "Wordhoard"), publicRoot: WebService.assets())
        _ = try journal.importEntries(["entries": [Journal.Record](), "projects": [
            ["id": book, "title": "Low water", "kind": "book", "archived": false, "icon": icon,
             "chapters": [["id": chapter, "title": "One", "text": "The tide went out."]]] as Journal.Record]])
        let (web, service) = try await openPage()
        try await waitForEditor(web)
        try await tap(web, "[data-go=library]")
        try await wait(for: "the Library") { try await has(web, self.icon) }
        return (web, service)
    }
    private func has(_ web: WebHost, _ selector: String) async throws -> Bool {
        try await call(web, "return String(!!document.querySelector('\(selector)'))") == "true"
    }
    private func tap(_ web: WebHost, _ selector: String) async throws {
        try await wait(for: selector) { try await has(web, selector) }
        _ = try await call(web, "document.querySelector('\(selector)').click(); return ''")
    }
    private func saved(_ service: WebService) throws -> Journal.Record {
        try XCTUnwrap((service.journal.projects()["projects"] as? [Journal.Record])?.first)
    }

    // iOS has the list of English words that the Mac has. The page asks it for a
    // word that no icon is listed under.
    func testSearchesByMeaning() async throws {
        let (web, _) = try await openLibrary(icon: "feather")
        let asked = try await call(web, """
            const answer = await window.webkit.messageHandlers.wordhoard.postMessage({action:'closeness', text:'nuptials', words:['wedding', 'engine']})
            return JSON.stringify(answer)
            """)
        guard asked != "null" else { throw XCTSkip("This simulator has no English word list.") }
        let near = try JSONDecoder().decode([Double].self, from: Data(asked.utf8))
        XCTAssertEqual(near.count, 2)
        XCTAssertGreaterThan(near[0], 0.6)
        XCTAssertGreaterThan(near[0], near[1])
        let refused = try await call(web, """
            return await window.webkit.messageHandlers.wordhoard.postMessage({action:'closeness', text:'nuptials', words:'ring'}).then(() => 'taken', String)
            """)
        XCTAssertTrue(refused.contains("Invalid Wordhoard request."), refused)

        try await tap(web, icon)
        try await wait(for: "the window") { try await has(web, "#icon-query") }
        // The app goes on drawing and typing while the words are looked up.
        nonisolated(unsafe) var longest = Duration.zero
        let beat = Task {
            var last = ContinuousClock.now
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(5))
                longest = max(longest, last.duration(to: .now))
                last = .now
            }
        }
        let start = ContinuousClock.now
        _ = try await call(web, """
            const field = document.querySelector('#icon-query')
            field.value = 'nuptials'
            field.dispatchEvent(new InputEvent('input'))
            return ''
            """)
        try await wait(for: "an icon for a wedding", seconds: 20) { try await has(web, "#icon-list [data-icon=church], #icon-list [data-icon=gem], #icon-list [data-icon=heart-handshake]") }
        beat.cancel()
        print("ICONS found by meaning after \(start.duration(to: .now)). The app never waited longer than \(longest).")
        let count = try await call(web, "return document.querySelector('#icon-count').textContent")
        XCTAssertTrue(count.hasSuffix(" icons"), count)
    }

    // A name from a later version shows the standard icon and stays as it is.
    func testKeepsAnIconItDoesNotKnow() async throws {
        let (web, service) = try await openLibrary(icon: "a-newer-icon")
        var drawing = try await call(web, "return document.querySelector('\(icon) use').getAttribute('href')")
        XCTAssertEqual(drawing, "/icons.svg#book")
        let label = try await call(web, "return document.querySelector('\(icon)').getAttribute('aria-label')")
        XCTAssertEqual(label, "Change icon of Low water")
        try await tap(web, ".book-row [data-action=open]")
        try await wait(for: "the book") { try await call(web, "return document.querySelector('#editor')?.dataset.project ?? ''") == book }
        _ = try await call(web, "document.querySelector('#editor').insertText('Fog. '); await window.wordhoard.flush(); return ''")
        try await wait(for: "the save") { try ((saved(service)["chapters"] as? [Journal.Record])?.first?["text"] as? String)?.contains("Fog.") == true }
        let written = try saved(service)
        XCTAssertEqual(written["icon"] as? String, "a-newer-icon")

        // Another one is chosen in the Library. The date stays.
        try await tap(web, "[data-go=library]")
        try await tap(web, icon)
        try await tap(web, "#icon-list [data-icon=lighthouse]")
        try await wait(for: "the new icon") { try saved(service)["icon"] as? String == "lighthouse" }
        XCTAssertEqual(try saved(service)["updatedAt"] as? Int, written["updatedAt"] as? Int)
        try await wait(for: "the drawing") {
            drawing = try await call(web, "return document.querySelector('\(icon) use').getAttribute('href')")
            return drawing == "/manuscript-icons.svg#lighthouse"
        }
        // The page was built with that file.
        XCTAssertTrue(FileManager.default.fileExists(atPath: try WebService.assets().appending(path: "manuscript-icons.svg").path))
    }

    // An iPad window as narrow as a third of its screen, with its keyboard and
    // the largest text. PICTURES keeps what it looks like.
    func testFitsANarrowWindow() async throws {
        let (web, _) = try await openLibrary(icon: "feather")
        let window = try XCTUnwrap(window), size = try XCTUnwrap(window.windowScene?.screen).bounds.size
        window.frame = CGRect(x: 0, y: 0, width: 320, height: size.height)
        for (scale, category) in [("usual", UIContentSizeCategory.large), ("largest", .accessibilityExtraExtraExtraLarge)] {
            web.traitOverrides.preferredContentSizeCategory = category
            try await wait(for: "the text size") { try await call(web, "return document.documentElement.style.fontSize") == (scale == "usual" ? "100%" : "135%") }
            try await tap(web, icon)
            try await wait(for: "the window") { try await has(web, "#icon-query") }
            for keyboard in [0, 336.0] {
                let frame = CGRect(x: 0, y: size.height - keyboard, width: size.width, height: keyboard)
                NotificationCenter.default.post(name: UIResponder.keyboardWillChangeFrameNotification, object: window.windowScene?.screen,
                                                userInfo: [UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: frame)])
                try await wait(for: "the keyboard") { try await call(web, "return document.documentElement.dataset.keyboard ?? 'no'") == (keyboard > 0 ? "up" : "no") }
                try await wait(for: "room for the keyboard") { try await call(web, "return String(innerHeight)") == String(Int(size.height - keyboard)) }
                let name = "\(scale) text, keyboard \(Int(keyboard))"
                // The window's own size can come a moment after the web view's.
                var look = "", sizes = ""
                for _ in 0..<40 where look != "true,true,true" {
                    try await Task.sleep(for: .milliseconds(50))
                    let answer = try await call(web, """
                        const box = selector => document.querySelector(selector).getBoundingClientRect(), modal = box('#modal'), list = box('#icon-list'), field = box('#icon-query'), close = box('#modal [data-action=close]')
                        const seen = [...document.querySelectorAll('#icon-list button')].map(b => b.getBoundingClientRect()).filter(b => b.top >= list.top - 1 && b.bottom <= Math.min(list.bottom, innerHeight) + 1)
                        return [modal.left >= 0 && modal.right <= innerWidth && modal.top >= 0 && modal.bottom <= innerHeight, seen.length >= 4, field.right <= close.left + 1 || field.top >= close.bottom].join()
                            + ' ' + JSON.stringify({modal, list, field, close, seen:seen.length, height:innerHeight, style:getComputedStyle(document.querySelector('#modal')).maxHeight})
                        """)
                    look = String(answer.prefix { $0 != " " })
                    sizes = answer
                }
                XCTAssertEqual(look, "true,true,true", name + " " + sizes)
                if let folder = ProcessInfo.processInfo.environment["PICTURES"] {
                    let picture = try await web.takeSnapshot(configuration: nil)
                    try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
                    try picture.pngData()?.write(to: URL(filePath: folder).appending(component: "narrow, " + name + ".png"))
                }
            }
            try await tap(web, "#modal [data-action=close]")
            NotificationCenter.default.post(name: UIResponder.keyboardWillChangeFrameNotification, object: window.windowScene?.screen,
                                            userInfo: [UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: CGRect(x: 0, y: size.height, width: size.width, height: 0))])
        }
    }
}
