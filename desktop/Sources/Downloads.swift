import WebKit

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
            #if SANDBOX_TRIAL
            trial.exported.append(url)
            #else
            NSWorkspace.shared.activateFileViewerSelecting([url])
            #endif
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
