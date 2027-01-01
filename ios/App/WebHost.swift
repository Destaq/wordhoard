import UIKit
import WebKit

final class WebHost: WKWebView, WKNavigationDelegate, WKUIDelegate {
    private lazy var downloads = PageDownloads(for: self)
    let files: RecoveryFiles
    /// Only in a build with iCloud.
    let sync: SyncRunner?
    private(set) lazy var bar = KeyboardBar { [weak self] in self?.run($0) }
    private(set) var spelling: Spelling?
    // The chosen paper: day, cream, night or auto.
    var themeChanged: ((String) -> Void)?
    // The page reads what send tells it. A new page doesn't yet.
    private(set) var isReady = false
    var becameReady: (() -> Void)?

    /// `cloud` stands in for iCloud in the tests.
    init(_ service: WebService, reminders: Reminders, lock: FaceLock, widgets: WidgetNews? = nil, offscreen: Bool = false, cloud: (@Sendable () -> any Cloud)? = nil) throws {
        files = RecoveryFiles(home: try service.journal.home)
        let configuration = WKWebViewConfiguration()
        // It would rewrite the page around the Markdown.
        configuration.writingToolsBehavior = .none
        // It only ever shows its own pages. Without this WebKit can fetch
        // Safari's list of dangerous websites.
        configuration.preferences.isFraudulentWebsiteWarningEnabled = false
        configureWebView(configuration, service: service, url: SchemeHandler.url, offscreen: offscreen)
        let scripts = configuration.userContentController
        scripts.addUserScript(WKUserScript(source: Self.description(of: UIDevice.current.userInterfaceIdiom, syncs: service.syncs),
                                           injectionTime: .atDocumentStart, forMainFrameOnly: true))
        scripts.addUserScript(WKUserScript(source: Self.scaleScript(Self.textScale(for: .current)),
                                           injectionTime: .atDocumentStart, forMainFrameOnly: true))
        for script in [Self.viewport, Self.paper] {
            scripts.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        }
        let page = PageRef(), news = SyncRunner.Page(merge: { await page.web?.merge() }, send: { page.web?.send($0) })
        sync = if let cloud { SyncRunner(service, page: news, cloud: cloud) } else { SyncRunner(service, page: news) }
        super.init(frame: .zero, configuration: configuration)
        page.web = self
        let bridge = IOSBridge(files: files, reminders: reminders, lock: lock, widgets: widgets)
        bridge.sync = sync
        bridge.stateChanged = { [weak self] in self?.bar.show($0) }
        bridge.ready = { [weak self] in
            self?.isReady = true
            self?.sync?.pageOpened()
            self?.becameReady?()
        }
        bridge.spelling.changed = { [weak self] in self?.send(["kind": "learned", "word": $0]) }
        spelling = bridge.spelling
        scripts.addScriptMessageHandler(bridge, contentWorld: .page, name: "wordhoard")
        scripts.add(PaperHandler { [weak self] in self?.themeChanged?($0) }, name: "paper")
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (web: WebHost, _) in
            web.evaluateJavaScript(Self.scaleScript(Self.textScale(for: web.traitCollection)))
        }
        navigationDelegate = self
        uiDelegate = self
        isOpaque = false // Show the app's background until the page draws its own.
        backgroundColor = .clear
        scrollView.keyboardDismissMode = .interactive
        #if DEBUG
        isInspectable = true
        #endif
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("Created in code") }

    // WebKit asks its web view for these when the page takes the keyboard. The
    // second is iPadOS's own row of undo and paste buttons.
    override var inputAccessoryView: UIView? { bar }
    override var inputAssistantItem: UITextInputAssistantItem {
        let item = super.inputAssistantItem
        item.leadingBarButtonGroups = []
        item.trailingBarButtonGroups = []
        return item
    }

    // The menu over selected text.
    override func buildMenu(with builder: any UIMenuBuilder) {
        super.buildMenu(with: builder)
        guard builder.system == .context, let menu = spelling?.menu else { return }
        builder.insertSibling(menu, afterMenu: .standardEdit)
    }

    // What src/host.ts reads, so the page never guesses the device. "settings"
    // are the reminders and the lock.
    static func description(of idiom: UIUserInterfaceIdiom, syncs: Bool = false) -> String {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        return """
        window.wordhoardHost = {platform: 'ios', idiom: '\(idiom == .pad ? "pad" : "phone")', version: '\(version)',
            can: {sync: \(syncs), dictation: false, print: false, sounds: false, settings: true}}
        """
    }

    // WriterController already shrinks the view. With this setting
    // WebKit would take the keyboard's height off the page a second time. The
    // page reaches the edges of the screen and touch.css keeps clear of them.
    private static let viewport = """
        (() => {
            const tag = document.querySelector('meta[name=viewport]')
            if (tag) tag.content = tag.content.split(',').filter(s => !s.trim().startsWith('interactive-widget')).concat('viewport-fit=cover').join(',')
        })()
        """

    // Reports the paper color as themeColor, for the status bar and the view
    // behind the page, and the chosen theme for the keyboard.
    private static let paper = """
        (() => {
            const tag = document.head.appendChild(document.createElement('meta'))
            const report = () => {
                tag.content = getComputedStyle(document.body).backgroundColor
                window.webkit.messageHandlers.paper.postMessage(document.documentElement.dataset.theme ?? 'auto')
            }
            tag.name = 'theme-color'
            new MutationObserver(report).observe(document.documentElement, {attributeFilter: ['data-theme']})
            matchMedia('(prefers-color-scheme: dark)').addEventListener('change', report)
            report()
        })()
        """

    func open() { load(URLRequest(url: SchemeHandler.url)) }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if url.scheme == SchemeHandler.url.scheme, url.host == SchemeHandler.url.host, url.port == nil {
            if action.targetFrame == nil {
                load(action.request)
                return decisionHandler(.cancel)
            }
            return decisionHandler(.allow)
        }
        if url.scheme == "blob", action.shouldPerformDownload { return decisionHandler(.download) }
        if shouldOpenExternally(url, navigationType: action.navigationType) { UIApplication.shared.open(url) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { isReady = false }

    // WebKit shows nothing for these on its own, and throws if one is never
    // answered.
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping @MainActor () -> Void) {
        ShareSheet.ask(message, buttons: [("OK", .default, completionHandler)], over: self, otherwise: completionHandler)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping @MainActor (Bool) -> Void) {
        ShareSheet.ask(message, buttons: [("Cancel", .cancel, { completionHandler(false) }), ("OK", .default, { completionHandler(true) })],
                       over: self, otherwise: { completionHandler(false) })
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = downloads
    }

    // What the page's own script returns. WebKit has a Swift version of this call.
    // Below iOS 18.4 it is in another library, which the simulators of 18.4 and
    // 18.5 can't find, so an app with it in doesn't even open there.
    func answer(_ script: String, _ arguments: [String: Any] = [:]) async throws -> Any? {
        try await __callAsyncJavaScript(script, arguments: arguments, inFrame: nil, in: .page)
    }

    // The page reads these as "wordhoard-native" events.
    func send(_ detail: [String: String]) {
        __callAsyncJavaScript("window.dispatchEvent(new CustomEvent('wordhoard-native', {detail}))",
                              arguments: ["detail": detail], inFrame: nil, in: .page)
    }

    // One of the names in src/commands.ts.
    func run(_ command: String) {
        __callAsyncJavaScript("window.wordhoard?.command?.(name)", arguments: ["name": command], inFrame: nil, in: .page)
    }

    // Lets the page combine what came from other devices. One try: "busy" if it
    // has to finish something first, and nil without a page.
    func merge() async -> String? {
        guard isReady else { return nil }
        return try? await answer("return await window.wordhoard?.merge?.() ?? null") as? String
    }

    // Saves what has been typed. False if the page couldn't confirm it. By then
    // whatever isn't in the journal is in a recovery file.
    func flush() async -> Bool {
        let saved = try? await answer("return await window.wordhoard?.flush() === true")
        await files.settled()
        return saved as? Bool == true
    }

    // The page measures in root ems, so this scales everything on it. Larger
    // accessibility sizes stop here, where the page would no longer fit.
    static func textScale(for traits: UITraitCollection) -> Int {
        let size = UIFontMetrics(forTextStyle: .body).scaledValue(for: 100, compatibleWith: traits)
        return Int(min(max(size, 85), 135).rounded())
    }
    private static func scaleScript(_ scale: Int) -> String {
        "document.documentElement.style.fontSize = '\(scale)%'"
    }

    // iOS may stop the page at any time. A new one returns to the same place
    // and offers the drafts. In the background it waits, or iOS would only
    // stop it again.
    private var stopped = false
    var isInBackground = { UIApplication.shared.applicationState == .background }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        stopped = true
        spelling?.select("", NSRange())
        isReady = false
        bar.show(KeyboardBar.State())
        if !isInBackground() { returned() }
    }
    func returned() {
        guard stopped else { return }
        stopped = false
        open()
    }
}

// The runner is made before the web view it talks to.
@MainActor
private final class PageRef { weak var web: WebHost? }

// The configuration keeps its handlers, so this one must not keep the web view.
private final class PaperHandler: NSObject, WKScriptMessageHandler {
    private let changed: (String) -> Void
    init(_ changed: @escaping (String) -> Void) { self.changed = changed }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if let theme = message.body as? String { changed(theme) }
    }
}
