import UIKit
import WebKit

// Unencrypted copies of the writing on their way out of the app or into it.
enum TemporaryCopies {
    private static let temporary = FileManager.default.temporaryDirectory
    private static let exports = temporary.appending(component: "Exports")

    static func newFolder() throws -> URL {
        let new = exports.appending(component: UUID().uuidString)
        try FileManager.default.createDirectory(at: new, withIntermediateDirectories: true)
        return new
    }

    // Another app can still be reading an export after the share sheet closes,
    // and the page reads an import again when the writer confirms it. So while
    // the app is open, only old ones go. WebKit names the folders for imports.
    static func remove(olderThan age: TimeInterval = 0) {
        let files = FileManager.default
        func contents(_ folder: URL) -> [URL] {
            (try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        }
        for folder in contents(exports) + contents(temporary).filter({ $0.lastPathComponent.hasPrefix("WKFileUploadPanel") }) {
            let made = (try? folder.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
            if Date.now.timeIntervalSince(made) >= age { try? files.removeItem(at: folder) }
        }
    }
}

// Offers files in the share sheet, where they can be saved, sent or printed.
@MainActor
enum ShareSheet {
    // done says whether the writer saved or sent the files.
    static func show(_ files: [URL], over view: UIView, done: @escaping (Bool) -> Void) {
        guard let presenter = presenter(for: view) else { return done(false) }
        let sheet = UIActivityViewController(activityItems: files, applicationActivities: nil)
        sheet.completionWithItemsHandler = { activity, completed, _, _ in done(completed && files.allSatisfy { counts(activity, for: $0) }) }
        // An iPad shows it as a popover, which needs somewhere to point.
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
        sheet.popoverPresentationController?.permittedArrowDirections = []
        // It belongs to the window, which doesn't know about Night.
        sheet.overrideUserInterfaceStyle = view.traitCollection.userInterfaceStyle
        presenter.present(sheet, animated: true)
    }

    // A book can be printed or copied. For a backup, that leaves no file.
    nonisolated static func counts(_ activity: UIActivity.ActivityType?, for file: URL) -> Bool {
        guard let activity, file.pathExtension == "json" else { return true }
        return ![.copyToPasteboard, .print, .markupAsPDF, .assignToContact, .addToReadingList].contains(activity)
    }

    static func explain(_ title: String, _ message: String, over view: UIView) {
        ask(title, message, buttons: [("OK", .default, {})], over: view)
    }

    // Exactly one of the actions runs, or otherwise if nothing can be shown.
    static func ask(_ title: String, _ message: String? = nil, buttons: [(name: String, style: UIAlertAction.Style, action: @MainActor () -> Void)],
                    over view: UIView, otherwise: () -> Void = {}) {
        guard let presenter = presenter(for: view) else { return otherwise() }
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        for button in buttons { alert.addAction(UIAlertAction(title: button.name, style: button.style) { _ in button.action() }) }
        alert.overrideUserInterfaceStyle = view.traitCollection.userInterfaceStyle
        presenter.present(alert, animated: true)
        // UIKit only logs it when another sheet is still opening or closing.
        if alert.presentingViewController == nil { otherwise() }
    }

    private static func presenter(for view: UIView) -> UIViewController? {
        var top = view.window?.rootViewController
        while let next = top?.presentedViewController, !next.isBeingDismissed { top = next }
        return top
    }
}

// Writes what the page exports to a file, then offers it.
@MainActor
final class PageDownloads: NSObject, WKDownloadDelegate {
    private weak var web: WebHost?
    private var files: [ObjectIdentifier: URL] = [:]

    init(for web: WebHost) { self.web = web }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping @MainActor (URL?) -> Void) {
        do {
            let file = downloadDestination(suggestedFilename, in: try TemporaryCopies.newFolder(), reserved: [])
            files[ObjectIdentifier(download)] = file
            completionHandler(file)
        } catch {
            completionHandler(nil)
            failed()
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = files.removeValue(forKey: ObjectIdentifier(download)), let web else { return }
        ShareSheet.show([file], over: web) { [weak web] done in web?.send(["kind": "shared", "done": done ? "yes" : "no"]) }
    }

    func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
        if let file = files.removeValue(forKey: ObjectIdentifier(download)) {
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            failed()
        }
    }

    private func failed() {
        guard let web else { return }
        web.send(["kind": "shared", "done": "no"])
        ShareSheet.explain("Couldn’t make the file", "Check that this device has free space, then try again.", over: web)
    }
}
