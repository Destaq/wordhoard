import AppKit
import SwiftUI

@MainActor
final class JournalWindow: NSObject, JournalDialogs, NSWindowDelegate {
    private let model = Model()
    private let parent: NSWindow?
    private var window: NSWindow?
    private var answer: CheckedContinuation<JournalScreen.Choice, Never>?

    // Over the page it is a sheet. At launch it is a window of its own.
    init(over parent: NSWindow?) {
        self.parent = parent
        model.sheet = parent != nil
    }

    func ask(_ screen: JournalScreen) async -> JournalScreen.Choice {
        model.screen = screen
        model.checking = false
        show()
        NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested,
                             userInfo: [.announcement: screen.title, .priority: NSAccessibilityPriorityLevel.high.rawValue])
        return await withCheckedContinuation { answer = $0 }
    }

    func checking() { model.checking = true }

    func folder(near: URL) async -> URL? {
        guard let window else { return nil }
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = false
        // Library is hidden, and that is where the journal usually is.
        panel.showsHiddenFiles = true
        panel.directoryURL = near
        panel.message = "Choose your journal’s folder"
        return await panel.beginSheetModal(for: window) == .OK ? panel.url : nil
    }

    func close() {
        guard let window else { return }
        self.window = nil
        window.delegate = nil
        if let parent { parent.endSheet(window) } else { window.close() }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        choose(.quit)
        return false
    }

    private func choose(_ choice: JournalScreen.Choice) {
        answer?.resume(returning: choice)
        answer = nil
    }

    private func show() {
        guard window == nil else { return }
        let content = NSHostingController(rootView: JournalView(model: model) { [weak self] in self?.choose($0) })
        content.sizingOptions = .preferredContentSize
        let window = NSWindow(contentViewController: content)
        window.styleMask = [.titled, .closable]
        window.title = "Wordhoard"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isReleasedWhenClosed = false
        window.delegate = self
        self.window = window
        if let parent { return parent.beginSheet(window) }
        window.setContentSize(content.view.fittingSize) // Without its size it would be centered by its corner.
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }

    @MainActor final class Model: ObservableObject {
        @Published var screen: JournalScreen?
        @Published var checking = false
        var sheet = false
    }
}

struct JournalView: View {
    @ObservedObject var model: JournalWindow.Model
    let choose: (JournalScreen.Choice) -> Void

    var body: some View {
        if let screen = model.screen {
            VStack(alignment: .leading, spacing: 14) {
                Text(screen.title)
                    .font(.custom("Georgia-Bold", size: 22))
                    .accessibilityAddTraits(.isHeader)
                ForEach(screen.text, id: \.self) { Text($0) }
                if let path = screen.path {
                    Label(path, systemImage: "folder")
                        .textSelection(.enabled)
                        .padding(.vertical, 8)
                        .padding(.horizontal, 10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 6))
                }
                buttons(screen.buttons).padding(.top, 6)
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 32)
            .padding(.top, model.sheet ? 28 : 6)
            .padding(.bottom, 24)
            .frame(width: 540)
            .disabled(model.checking)
        }
    }

    // The first choice takes Return, and Quit, Cancel or Back takes Escape.
    private func buttons(_ all: [JournalScreen.Button]) -> some View {
        HStack {
            ForEach(all.dropFirst().reversed(), id: \.choice) { button in
                if button.choice == .quit || button.choice == .back {
                    Button(button.title) { choose(button.choice) }.keyboardShortcut(.cancelAction)
                } else {
                    Button(button.title) { choose(button.choice) }
                }
            }
            Spacer(minLength: 12)
            if model.checking { ProgressView().controlSize(.small).accessibilityLabel("Looking in the folder") }
            if let main = all.first {
                Button(main.title) { choose(main.choice) }.keyboardShortcut(.defaultAction)
            }
        }
        .controlSize(.large)
    }
}
