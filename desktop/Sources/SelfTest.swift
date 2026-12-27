import AppKit
import WebKit

struct Check: Codable {
    let check: String
    let ok: Bool
    var detail: String?
    var customSchemeFailures: [Check]?

    static func failure(_ message: String) -> Check {
        Check(check: "WebKit", ok: false, detail: message)
    }

    func report() {
        if var data = try? JSONEncoder().encode(self) {
            data.append(10)
            FileHandle.standardOutput.write(data)
        }
    }
}

@MainActor
private final class WebChecks: NSObject, WKNavigationDelegate {
    private let view: WKWebView
    private var window: NSWindow?
    private let url: URL
    private let script: String
    private let quick: Bool
    private let seconds: Double
    private var completion: CheckedContinuation<[Check], Never>?
    private var timer: Task<Void, Never>?

    init(_ service: WebService, url: URL, quick: Bool, seconds: Double? = nil) throws {
        guard let source = Bundle.main.url(forResource: "SelfTest", withExtension: "js")
        else { throw CocoaError(.fileNoSuchFile) }
        // WebKit runs a function body with `quick` supplied as an argument.
        script = try String(contentsOf: source, encoding: .utf8) + "\nreturn await runSelfTest(quick)"
        view = makeWebView(service: service, url: url, offscreen: true)
        // WebKit pauses media in a page no window shows, so the full self-test
        // puts the probe in a small borderless window to test audio playback.
        // The quick probe at launch skips playback and stays out of sight.
        if !quick {
            // Exercise the real editor at 375 × 250 CSS pixels without
            // requesting microphone access or touching system preferences.
            view.pageZoom = 1.6
            view.configuration.userContentController.addUserScript(WKUserScript(source: """
                window.webkit = {messageHandlers: {wordhoard: {async postMessage({action, session}) {
                    if (action === 'settings') return {dictation: true, reminder: false, minutes: 1140,
                        nudge: false, denied: false, lock: false, delay: 5}
                    if (action === 'start') document.getElementById('dictate').dataset.session = session
                    return true
                }}}}
                """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
            let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 600, height: 400),
                                  styleMask: [.borderless], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            // Another app's window or a Space switch can occlude the probe,
            // which makes WebKit report the page as hidden. Keep it on top
            // and on every Space so visibility-gated features stay testable.
            window.level = .floating
            window.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
            window.contentView = view
            window.orderFrontRegardless()
            self.window = window
        }
        self.url = url
        self.quick = quick
        self.seconds = seconds ?? (quick ? 8 : 40)
    }

    func run() async -> [Check] {
        await withCheckedContinuation { continuation in
            completion = continuation
            view.navigationDelegate = self
            timer = Task {
                do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
                finish([.failure("WebKit timed out loading or testing Wordhoard.")])
            }
            view.load(URLRequest(url: url))
        }
    }

    private func finish(_ results: [Check]) {
        timer?.cancel()
        timer = nil
        view.navigationDelegate = nil
        view.stopLoading()
        window?.orderOut(nil)
        completion?.resume(returning: results)
        completion = nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.callAsyncJavaScript(script, arguments: ["quick": quick], in: nil, in: .page) { [weak self] result in
            do {
                guard let json = try result.get() as? String else { throw URLError(.cannotParseResponse) }
                let results = try JSONDecoder().decode([Check].self, from: Data(json.utf8))
                guard !results.isEmpty else { throw URLError(.zeroByteResource) }
                self?.finish(results)
            } catch {
                self?.finish([.failure(error.localizedDescription)])
            }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        finish([.failure(error.localizedDescription)])
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        finish([.failure(error.localizedDescription)])
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        finish([.failure("WebKit's web content process terminated")])
    }
}

#if STORE
// Test the installed WebKit with a scratch journal, as the downloaded app does
// at launch. The store app has no second way to show the page, so it waits longer.
@MainActor
func checkPage(publicRoot: URL) async throws -> [Check] {
    let folder = URL.temporaryDirectory.appending(component: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let probe = try WebService(home: folder, publicRoot: publicRoot)
    return try await WebChecks(probe, url: SchemeHandler.url, quick: true, seconds: 20).run()
}
#else
extension Loopback {
    // Probe the installed WebKit, which can change independently of the app.
    // Normal launches use a separate scratch journal and never test writes
    // against the writer's files. Quick mode stops at the first blocker.
    func selectTransport(for service: WebService, selfTest: Bool) async throws -> (url: URL, checks: [Check]) {
        let folder = URL.temporaryDirectory.appending(component: UUID().uuidString)
        defer { if !selfTest { try? FileManager.default.removeItem(at: folder) } }
        let probe = try selfTest ? service : WebService(home: folder, publicRoot: service.publicRoot)
        let checks = try await WebChecks(probe, url: SchemeHandler.url, quick: !selfTest).run()
        let failures = checks.filter { !$0.ok }
        if failures.isEmpty {
            let transport = Check(check: "transport", ok: true, detail: SchemeHandler.url.absoluteString)
            return (SchemeHandler.url, [transport] + checks)
        }

        // Scheme diagnostics explain the choice. The self-test exit code is
        // determined by the checks on the transport the app actually uses.
        let launchURL: URL
        do {
            launchURL = try await start(service)
        } catch {
            guard selfTest else { throw error }
            let failure = Check(check: "transport", ok: false, detail: error.localizedDescription,
                                customSchemeFailures: failures)
            return (Self.url, [failure])
        }
        let transport = Check(check: "transport", ok: true, detail: Self.url.absoluteString,
                              customSchemeFailures: failures)
        let results = selfTest ? try await WebChecks(service, url: launchURL, quick: false).run() : []
        return (launchURL, [transport] + results)
    }
}
#endif
