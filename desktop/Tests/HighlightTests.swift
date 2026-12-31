import AppKit
import CoreImage
import WebKit

// Taking a CSS highlight away can leave it on the screen. A snapshot draws the
// page afresh and never shows that, so look at the pixels WebKit has on screen.
@MainActor
final class HiddenPage {
    // WebKit does more in a window with the focus. This one never takes it, but says that it has it.
    private final class Window: NSWindow {
        override var isKeyWindow: Bool { true }
    }
    private let window = Window(contentRect: NSRect(x: -30000, y: -30000, width: 900, height: 700),
                                styleMask: .borderless, backing: .buffered, defer: false)
    private let view: WKWebView
    private let context = CIContext()
    private let surface: @convention(c) (CFTypeRef) -> Unmanaged<IOSurfaceRef>?

    // Waits until the app has opened its page for today.
    static func open(_ home: URL, accelerated: Bool = true) async throws -> HiddenPage {
        let page = HiddenPage(try WebService(home: home, publicRoot: URL(filePath: "../public")), accelerated: accelerated)
        var ready = false
        for _ in 0..<100 where !ready {
            try await Task.sleep(for: .milliseconds(100))
            ready = try await page.run("return !!document.querySelector('#editor')")
        }
        precondition(ready, "The app didn’t open")
        return page
    }

    // A virtual Mac may have no graphics that WebKit in macOS 27 can use. Every
    // page then stays blank, in Safari as well, unless WebKit draws without them.
    // Nil if it draws nothing even so. Only the control tells that from a mark
    // that is missing: it's a plain color behind the text, drawn with the marks.
    static func openDrawn(_ home: URL) async throws -> HiddenPage? {
        for accelerated in [true, false] {
            let page = try await open(home.appending(component: accelerated ? "accelerated" : "plain"), accelerated: accelerated)
            _ = try await page.run("document.querySelector('#editor').style.background = '#0ff'")
            for _ in 0..<100 {
                try await Task.sleep(for: .milliseconds(100))
                if page.marks.control > 100 {
                    if !accelerated { print("WebKit draws nothing with the graphics of this Mac, so the marks of Find are checked without them") }
                    return page
                }
            }
            page.close()
        }
        return nil
    }

    private init(_ service: WebService, accelerated: Bool) {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CAIOSurfaceGetIOSurface")
        surface = unsafeBitCast(symbol!, to: (@convention(c) (CFTypeRef) -> Unmanaged<IOSurfaceRef>?).self)
        view = makeWebView(service: service, url: SchemeHandler.url, offscreen: true)
        if !accelerated { view.configuration.preferences.setValue(false, forKey: "acceleratedDrawingEnabled") }
        window.isReleasedWhenClosed = false
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.contentView = view
        // WebKit stops drawing a page that no screen shows.
        view.setValue(false, forKey: "windowOcclusionDetectionEnabled")
        window.orderBack(nil)
        view.load(URLRequest(url: SchemeHandler.url))
    }

    func run(_ script: String) async throws -> Bool {
        try await view.callAsyncJavaScript(script, contentWorld: .page) as? Bool ?? false
    }
    func numbers(_ script: String) async throws -> [String: Double] {
        try await view.callAsyncJavaScript(script, contentWorld: .page) as? [String: Double] ?? [:]
    }

    // What a layer shows. Without the graphics processor it's an image.
    private func picture(_ layer: CALayer) -> CIImage? {
        guard let contents = layer.contents as CFTypeRef? else { return nil }
        if CFGetTypeID(contents) == CGImage.typeID { return CIImage(cgImage: contents as! CGImage) }
        guard CFCopyTypeIDDescription(CFGetTypeID(contents)) as String == "CAIOSurface" else { return nil }
        return (surface(contents)?.takeUnretainedValue()).map { CIImage(ioSurface: $0) }
    }

    // The pixels of the match, which are magenta, of the others, in yellow, and
    // of the control, in cyan.
    typealias Marks = (match: Int, found: Int, control: Int)
    private func marked(_ layer: CALayer) -> Marks {
        var count: Marks = (0, 0, 0)
        guard !layer.isHidden, layer.opacity > 0 else { return count }
        for below in layer.sublayers ?? [] {
            let more = marked(below)
            count = (count.match + more.match, count.found + more.found, count.control + more.control)
        }
        if let image = picture(layer) {
            let width = Int(image.extent.width), height = Int(image.extent.height)
            var pixels = [UInt8](repeating: 0, count: width * height * 4)
            context.render(image, toBitmap: &pixels, rowBytes: width * 4, bounds: image.extent, format: .RGBA8,
                           colorSpace: CGColorSpace(name: CGColorSpace.sRGB))
            for i in stride(from: 0, to: pixels.count, by: 4) {
                switch (pixels[i], pixels[i + 1], pixels[i + 2]) {
                case (241..., ..<15, 241...): count.match += 1
                case (241..., 241..., ..<15): count.found += 1
                case (..<15, 241..., 241...): count.control += 1
                default: break
                }
            }
        }
        return count
    }

    var marks: Marks { view.layer.map { marked($0) } ?? (0, 0, 0) }

    // Drawing takes a moment, most of all on a busy Mac.
    func wait(match: Bool, found: Bool) async throws -> Bool {
        for _ in 0..<40 {
            try await Task.sleep(for: .milliseconds(100))
            let marks = marks
            if (marks.match > 100) == match && (marks.found > 100) == found { return true }
        }
        return false
    }

    // A key as the keyboard sends it.
    func press(_ characters: String, code: UInt16) {
        window.makeFirstResponder(view)
        for type in [NSEvent.EventType.keyDown, .keyUp] {
            let event = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                         windowNumber: window.windowNumber, context: nil, characters: characters,
                                         charactersIgnoringModifiers: characters, isARepeat: false, keyCode: code)!
            if type == .keyDown { view.keyDown(with: event) } else { view.keyUp(with: event) }
        }
    }

    func close() { window.orderOut(nil) }
}

extension DesktopTests {
    @MainActor
    static func testMatchMark(in folder: URL) async throws {
        guard let page = try await HiddenPage.openDrawn(folder.appending(component: "marks")) else {
            return print("Skipped: the marks of Find, as WebKit draws nothing at all on this Mac")
        }
        defer { page.close() }
        _ = try await page.run("""
            const style = new CSSStyleSheet()
            style.replaceSync('::highlight(match){background:#f0f}::highlight(found){background:#ff0}')
            document.adoptedStyleSheets = [style]
            const editor = document.querySelector('#editor')
            editor.focus()
            editor.insertText('The harbour was dark.\\n\\nA lantern swung by the door.\\n\\nThe other lantern was out.')
            editor.setSelectionRange(0)
            // Saving redraws parts of the page. Have it out of the way.
            await window.wordhoard.flush()
            window.press = (key, more) => document.activeElement.dispatchEvent(
                new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true, ...more}))
            window.search = word => {
                const query = document.querySelector('#find-query')
                query.value = word
                query.dispatchEvent(new InputEvent('input'))
                return CSS.highlights.has('match')
            }
            window.look = () => {
                press('f', {metaKey: true})
                return search('lantern')
            }
            """)
        for close in ["press('Escape')", "document.querySelector('#find-close').click()",
                      "document.querySelector('#document-find').remove()"] {
            let found = try await page.run("return look()")
            let shown = try await page.wait(match: true, found: true)
            precondition(found && shown, "The matches aren’t marked")
            let one = page.marks
            _ = try await page.run("press('Enter')")
            try await Task.sleep(for: .milliseconds(500))
            let next = page.marks
            precondition(next.match < one.match * 3 / 2, "The match before this one stays marked")
            precondition(abs(next.found - one.found) < one.found / 2, "The other match isn’t the only one")
            _ = try await page.run("return search('zebra')")
            let none = try await page.wait(match: false, found: false)
            precondition(none, "The matches of an earlier search stay marked")
            _ = try await page.run("return search('lantern')")
            _ = try await page.run("document.querySelector('#modal').showModal()")
            let behind = try await page.wait(match: false, found: false)
            precondition(behind, "A match is drawn in the dialog")
            _ = try await page.run("document.querySelector('#modal').close()")
            let back = try await page.wait(match: true, found: true)
            precondition(back, "The matches don’t come back after the dialog")
            _ = try await page.run("document.querySelector('#editor').focus()")
            try await Task.sleep(for: .milliseconds(300))
            _ = try await page.run(close)
            let gone = try await page.wait(match: false, found: false)
            precondition(gone, "A match stays marked after \(close)")
        }
    }
}
