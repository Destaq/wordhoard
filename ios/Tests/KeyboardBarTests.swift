import WebKit
import XCTest
@testable import Wordhoard

final class KeyboardBarTests: PageTestCase {
    private func buttons(_ bar: KeyboardBar) -> [String: UIButton] {
        func all(_ view: UIView) -> [UIButton] { view.subviews.flatMap { ($0 as? UIButton).map { [$0] } ?? all($0) } }
        return Dictionary(uniqueKeysWithValues: all(bar).map { ($0.accessibilityLabel ?? "", $0) })
    }
    private func label(_ bar: KeyboardBar) -> UILabel? {
        func all(_ view: UIView) -> [UILabel] { view is UIButton ? [] : (view as? UILabel).map { [$0] } ?? view.subviews.flatMap(all) }
        return all(bar).first
    }

    func testReplacesWebKitsBar() async throws {
        let (web, _) = try await openPage()
        XCTAssertTrue(web.inputAccessoryView is KeyboardBar)
        // WebKit's content view has the keyboard. It must hand out the same bar.
        let content = try XCTUnwrap(web.scrollView.subviews.first { String(describing: Swift.type(of: $0)) == "WKContentView" })
        XCTAssertTrue(content.inputAccessoryView === web.bar)
        XCTAssertEqual(content.inputAssistantItem.leadingBarButtonGroups.count + content.inputAssistantItem.trailingBarButtonGroups.count, 0)
    }

    // The buttons change the page, and the page changes the buttons.
    func testButtonsWrite() async throws {
        let (web, _) = try await openPage()
        try await waitForEditor(web)
        let found = buttons(web.bar)
        XCTAssertEqual(Set(found.keys), ["Undo", "Redo", "Italic", "Scene break", "Hide keyboard"])
        XCTAssertEqual(found["Italic"]?.isHidden, true)
        _ = try await call(web, "const ed = document.querySelector('#editor'); ed.focus(); ed.insertText('Low water at noon'); ed.setSelectionRange(4, 9); return ''")
        try await wait(for: "the bar") { web.bar.state.editing && web.bar.state.canUndo }
        XCTAssertEqual(web.bar.state.words, 4)
        XCTAssertEqual(label(web.bar)?.text, "4")
        XCTAssertEqual(label(web.bar)?.accessibilityLabel, "4 of 750 words today")
        for name in ["Undo", "Italic", "Scene break", "Hide keyboard"] { XCTAssertEqual(found[name]?.isHidden, false, name) }
        XCTAssertEqual(found["Redo"]?.isEnabled, false)

        func press(_ name: String) { found[name]?.sendActions(for: .primaryActionTriggered) }
        func page() async throws -> String {
            try await call(web, "const ed = document.querySelector('#editor'); return ed.value + '|' + ed.value.slice(ed.selectionStart, ed.selectionEnd) + '|' + (document.activeElement === ed)")
        }
        press("Italic")
        try await wait(for: "italic") { web.bar.state.italic }
        var now = try await page()
        XCTAssertEqual(now, "Low *water* at noon|water|true")
        XCTAssertEqual(found["Italic"]?.isSelected, true)
        press("Undo")
        try await wait(for: "undo") { web.bar.state.canRedo && !web.bar.state.italic }
        now = try await page()
        XCTAssertEqual(now, "Low water at noon|water|true")
        press("Redo")
        try await wait(for: "redo") { !web.bar.state.canRedo }
        now = try await page()
        XCTAssertTrue(now.hasPrefix("Low *water* at noon|"), now)
        _ = try await call(web, "const ed = document.querySelector('#editor'); ed.setSelectionRange(ed.value.length); return ''")
        press("Scene break")
        try await wait(for: "the break") { try await page().contains("noon\n---\n") }
        press("Hide keyboard")
        try await wait(for: "the keyboard to go") { !web.bar.state.editing }
        XCTAssertEqual(found["Undo"]?.isHidden, true)
        XCTAssertEqual(found["Hide keyboard"]?.isHidden, false)
        XCTAssertEqual(label(web.bar)?.isAccessibilityElement, false)
    }

    // In a search field, Undo would change the page behind it.
    func testOtherFieldsOnlyHideTheKeyboard() async throws {
        let (web, _) = try await openPage()
        try await waitForEditor(web)
        _ = try await call(web, "const ed = document.querySelector('#editor'); ed.focus(); ed.insertText('Low water'); window.wordhoard.command('find'); return ''")
        try await wait(for: "the find bar") { try await call(web, "return document.activeElement?.id ?? ''") == "find-query" }
        try await wait(for: "the bar") { !web.bar.state.editing }
        XCTAssertEqual(buttons(web.bar).filter { !$0.value.isHidden }.map(\.key), ["Hide keyboard"])
    }

    func testCountFollowsTheSetting() throws {
        let bar = KeyboardBar { _ in }
        var state = KeyboardBar.State()
        (state.editing, state.words, state.goal) = (true, 1234, 750)
        bar.show(state)
        XCTAssertEqual(label(bar)?.text, 1234.formatted())
        XCTAssertEqual(label(bar)?.accessibilityLabel, "\(1234.formatted()) words today. You reached your goal.")
        state.count = false
        bar.show(state)
        XCTAssertNil(label(bar)?.text)
        XCTAssertEqual(label(bar)?.isAccessibilityElement, false)
    }

    // Full targets, and a bar too low to be mistaken for a keyboard. A view
    // outside a window ignores the text size: ForceQuitTests has the large ones.
    func testFitsNarrowScreens() throws {
        for width in [320, 390, 1194] {
            let bar = KeyboardBar { _ in }
            var state = KeyboardBar.State()
            (state.editing, state.words, state.goal) = (true, 12_345, 750)
            bar.show(state)
            bar.widthAnchor.constraint(equalToConstant: CGFloat(width)).isActive = true
            let height = bar.systemLayoutSizeFitting(CGSize(width: width, height: 0), withHorizontalFittingPriority: .required,
                                                     verticalFittingPriority: .fittingSizeLevel).height
            bar.frame = CGRect(x: 0, y: 0, width: CGFloat(width), height: height)
            bar.layoutIfNeeded()
            XCTAssertGreaterThanOrEqual(height, 44)
            XCTAssertLessThan(height, 80, "\(width)")
            for (name, button) in buttons(bar) {
                let frame = button.convert(button.bounds, to: bar)
                XCTAssertTrue(frame.width >= 44 && frame.height >= 44, "\(name) \(frame)")
                XCTAssertTrue(bar.bounds.contains(frame), "\(name) \(frame)")
                XCTAssertTrue(button.showsLargeContentViewer)
            }
            XCTAssertGreaterThan(label(bar)?.frame.width ?? 0, 30)
        }
    }

    func testTakesTheColorOfThePaper() async throws {
        let (web, _) = try await openPage()
        try await waitForEditor(web)
        let view = try XCTUnwrap(window?.rootViewController?.view)
        for (theme, dark) in [("night", true), ("cream", false), ("day", false)] {
            _ = try await call(web, "document.documentElement.dataset.theme = '\(theme)'; return ''")
            try await wait(for: theme) {
                web.themeColor.map { $0 == view.backgroundColor && $0 == web.bar.backgroundColor && $0.isDark == dark } ?? false
            }
            XCTAssertEqual(web.bar.overrideUserInterfaceStyle, dark ? .dark : .light)
            // WCAG AA for the symbols and the count, with room to spare.
            for ink in [web.bar.tintColor!, try XCTUnwrap(label(web.bar)?.textColor)] {
                XCTAssertGreaterThan(contrast(ink, web.bar.backgroundColor!), 4.5, theme)
            }
        }
    }
    private func contrast(_ ink: UIColor, _ paper: UIColor) -> CGFloat {
        func parts(_ color: UIColor) -> [CGFloat] {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            color.getRed(&r, green: &g, blue: &b, alpha: &a)
            return [r, g, b, a]
        }
        let front = parts(ink), back = parts(paper)
        func light(_ rgb: [CGFloat]) -> CGFloat {
            let linear = rgb.prefix(3).map { (part: CGFloat) -> CGFloat in part <= 0.04045 ? part / 12.92 : pow((part + 0.055) / 1.055, 2.4) }
            return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
        }
        let mixed = (0..<3).map { (i: Int) -> CGFloat in front[i] * front[3] + back[i] * (1 - front[3]) }
        let a = light(mixed), b = light(back)
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }

    // With a hardware keyboard only the bar would be left, over the dock.
    func testStepsAsideForAHardwareKeyboard() async throws {
        let (web, _) = try await openPage()
        try await waitForEditor(web)
        // Focus in the page would bring up a real keyboard on iOS 18 and 26, and
        // the app then goes by that one.
        var state = KeyboardBar.State()
        state.editing = true
        web.bar.show(state)
        let screen = try XCTUnwrap(window?.windowScene?.screen), size = screen.bounds.size
        func move(height: CGFloat) {
            NotificationCenter.default.post(name: UIResponder.keyboardWillChangeFrameNotification, object: screen, userInfo: [
                UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: CGRect(x: 0, y: size.height - height, width: size.width, height: height))])
        }
        move(height: 380)
        XCTAssertFalse(web.bar.isClosed)
        move(height: 82)
        XCTAssertTrue(web.bar.isClosed)
        move(height: 0)
        XCTAssertTrue(web.bar.isClosed)
        move(height: 336)
        XCTAssertFalse(web.bar.isClosed)
    }
}
