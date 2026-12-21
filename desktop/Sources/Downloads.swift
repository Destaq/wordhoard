import WebKit

// WebKit requires a nonexistent file. Two exports can start before either one
// appears on disk, so reserve their destinations until WebKit calls us back.
func downloadDestination(_ suggestion: String, in folder: URL, reserved: Set<URL>) -> URL {
    let leaf = (suggestion as NSString).lastPathComponent
        .trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ".")))
        .replacingOccurrences(of: ":", with: "-")
        .decomposedStringWithCanonicalMapping
    let name = (leaf.isEmpty ? "Wordhoard" : leaf) as NSString
    let ext = name.pathExtension
    let suffix = ext.isEmpty || ext.utf8.count > 16 ? "" : "." + ext
    var stem = suffix.isEmpty ? name as String : name.deletingPathExtension
    // Imported manuscript titles can be longer than a macOS filename.
    while stem.utf8.count > 220 { stem.removeLast() }
    if stem.isEmpty { stem = "Wordhoard" }

    var number = 1
    while true {
        let title = number == 1 ? stem : "\(stem) (\(number))"
        let url = folder.appending(component: title + suffix)
        if !reserved.contains(url) && !FileManager.default.fileExists(atPath: url.path) { return url }
        number += 1
    }
}

@MainActor
final class Downloads: NSObject, WKDownloadDelegate {
    private var destinations: [WKDownload: URL] = [:]

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping @MainActor (URL?) -> Void) {
        let url = downloadDestination(suggestedFilename, in: .downloadsDirectory,
                                      reserved: Set(destinations.values))
        destinations[download] = url
        completionHandler(url)
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let url = destinations.removeValue(forKey: download) {
            NSWorkspace.shared.activateFileViewerSelecting([url])
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        destinations.removeValue(forKey: download)
        guard let window = download.webView?.window else { return }
        let alert = NSAlert()
        alert.messageText = "Couldn’t save the export to Downloads"
        alert.informativeText = error.localizedDescription
        alert.beginSheetModal(for: window)
    }
}
