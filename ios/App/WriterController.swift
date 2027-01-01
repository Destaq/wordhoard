import UIKit

// Opens the journal, then shows the page. If the journal can't open, the page
// never loads, so nothing can write to a replacement by mistake.
final class WriterController: UIViewController {
    private let open: @Sendable () throws -> WebService
    private let offscreen: Bool
    private let cloud: (@Sendable () -> any Cloud)?
    private let home: URL
    private let reminders: Reminders, lock: FaceLock, widgets: WidgetNews
    private(set) var web: WebHost?
    private var startup: Task<Void, Never>?
    private var paper: NSKeyValueObservation?
    private var keyboardUp = false

    init(offscreen: Bool = false, home: URL = DataFolder.home, reminders: Reminders, lock: FaceLock, widgets: WidgetNews? = nil,
         open: @escaping @Sendable () throws -> WebService = { try WebService(publicRoot: WebService.assets(), syncs: SyncBuild.place != nil) },
         cloud: (@Sendable () -> any Cloud)? = nil) {
        self.open = open
        self.offscreen = offscreen
        self.cloud = cloud
        self.home = home
        (self.reminders, self.lock, self.widgets) = (reminders, lock, widgets ?? WidgetNews(url: nil))
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("Created in code") }

    override func viewDidLoad() {
        super.viewDidLoad()
        if !offscreen { paint(UserDefaults.standard.string(forKey: "theme") ?? "auto") }
        else { view.backgroundColor = .systemBackground }
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardMoved),
                                               name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        for name in [UIResponder.keyboardDidChangeFrameNotification, UIResponder.keyboardDidHideNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(keyboardStopped), name: name, object: nil)
        }
        // No page or other app from before can still be reading them.
        TemporaryCopies.remove()
        lock.opened = { [weak self] in self?.showAsked() }
        start()
    }

    private func start() {
        guard startup == nil else { return }
        startup = Task {
            do {
                let service = try await Task.detached(operation: open).value
                contentUnavailableConfiguration = nil
                show(try WebHost(service, reminders: reminders, lock: lock, widgets: widgets, offscreen: offscreen, cloud: cloud))
            } catch {
                showProblem(Self.message(for: error))
            }
            startup = nil
        }
    }

    private func show(_ web: WebHost) {
        self.web = web
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        // Without a keyboard, reach the bottom edge.
        let bottom = web.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        self.bottom = bottom
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.topAnchor),
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            bottom,
        ])
        makeRoom()
        web.becameReady = { [weak self] in self?.showAsked() }
        web.themeChanged = { [weak self] theme in
            guard let self else { return }
            setStyle(theme)
            self.web?.tintColor = Self.accent(theme)
            lock.repaint()
            widgets.paint(theme)
            if !offscreen { UserDefaults.standard.set(theme, forKey: "theme") }
        }
        // Seen while the page loads and when it is pulled past its ends.
        paper = web.observe(\.themeColor) { [weak self] web, _ in
            MainActor.assumeIsolated {
                guard let self, let color = web.themeColor else { return }
                self.view.backgroundColor = color
                web.bar.paint(color)
                self.setNeedsStatusBarAppearanceUpdate()
                self.lock.repaint()
            }
        }
        web.open()
    }

    // A dark keyboard for Night, whatever the system uses. The page's Auto
    // theme follows the system, so it must not see an override.
    private func setStyle(_ theme: String) {
        overrideUserInterfaceStyle = switch theme {
        case "night": .dark
        case "day", "cream": .light
        default: .unspecified
        }
    }

    // The accent of style.css. The page colors what is selected where the writer
    // types. Everywhere else, and for the cursor in a field, iOS takes this.
    static func accent(_ theme: String) -> UIColor {
        let day = UIColor(red: 0.137, green: 0.431, blue: 0.314, alpha: 1), night = UIColor(red: 0.518, green: 0.839, blue: 0.667, alpha: 1)
        return theme == "cream" ? UIColor(red: 0.271, green: 0.376, blue: 0.227, alpha: 1) :
            UIColor { $0.userInterfaceStyle == .dark ? night : day }
    }

    // The paper colors of style.css, until the page can say its own.
    private func paint(_ theme: String) {
        setStyle(theme)
        let day = UIColor(red: 1, green: 0.996, blue: 0.98, alpha: 1), night = UIColor(red: 0.11, green: 0.129, blue: 0.122, alpha: 1)
        view.backgroundColor = theme == "cream" ? UIColor(red: 0.973, green: 0.933, blue: 0.851, alpha: 1) :
            UIColor { $0.userInterfaceStyle == .dark ? night : day }
    }

    // The page ends where the keyboard begins. The keyboard layout guide would
    // do this by itself, but from the second time the keyboard opens it leaves
    // out our bar, and the end of the page is hidden.
    private var bottom: NSLayoutConstraint?
    // As the screen measures it. Hidden, it waits below the screen, a place that
    // means nothing once the device has turned.
    private var keyboard: CGRect?
    private var floats = false // The last one seen was an iPad's floating keyboard.
    @objc private func keyboardMoved(_ note: Notification) {
        guard let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect, let screen = view.window?.screen else { return }
        keyboard = frame.minY < screen.bounds.maxY - 1 ? frame : nil
        // While the device turns, the frame and the view can disagree.
        guard !turning else { return }
        let duration = note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0
        let curve = note.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt ?? 0
        UIView.animate(withDuration: duration, delay: 0, options: [.init(rawValue: curve << 16), .allowUserInteraction]) { self.makeRoom() }
    }

    // Our bar is in its place now. When a floating keyboard is put away, iOS first
    // says that the bar stays, and then takes it away too.
    @objc private func keyboardStopped() {
        guard keyboard != nil, !turning else { return }
        if web?.bar.window == nil { keyboard = nil }
        makeRoom()
    }

    private func makeRoom() {
        guard let window = view.window else { return }
        let screen = window.screen.bounds
        var frame = keyboard ?? .null
        // An iPad's floating keyboard lies over the page. And while the device
        // turns or the app zooms back in from the home screen, iOS can report a
        // few points beside the screen, or our bar alone with every key showing.
        // The bar itself is always where it belongs.
        let odd = !frame.isNull && (frame.width < screen.width - 1 || frame.maxY < screen.maxY - 1)
        if odd {
            if frame.width > 200, traitCollection.userInterfaceIdiom == .pad { floats = true }
            frame = .null
        } else if !frame.isNull { floats = false }
        if keyboard != nil, let bar = web?.bar, bar.window != nil {
            let top = bar.convert(bar.bounds, to: window.screen.coordinateSpace).minY
            if top > 0, top < min(frame.isNull ? .infinity : frame.minY, screen.maxY) {
                frame = CGRect(x: 0, y: top, width: screen.width, height: screen.maxY - top)
            }
        }
        let covered = frame.isNull ? frame : view.bounds.intersection(view.convert(window.convert(frame, from: window.screen.coordinateSpace), from: window))
        let height = covered.isNull ? 0 : covered.height
        bottom?.constant = -height
        view.layoutIfNeeded()
        keyboardCovers(odd && floats ? .infinity : height)
    }

    private var turning = false
    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        turning = true
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in
            guard let self else { return }
            turning = false
            makeRoom()
        }
    }

    // The page hides its header and holds back badges while the keyboard is up.
    // A hardware keyboard shows at most a bar, which doesn't count.
    private func keyboardCovers(_ height: CGFloat) {
        let up = height > 150
        if up { web?.bar.isClosed = false }
        else if height > 0, web?.bar.state.editing == true { web?.bar.isClosed = true }
        guard up != keyboardUp else { return }
        keyboardUp = up
        web?.send(["kind": "keyboard", "visible": up ? "yes" : "no"])
    }

    // iOS may suspend or end the app soon after it leaves the screen. Ask for
    // the time to finish the save.
    private var here = true
    func leave() {
        here = false
        guard let web else { return }
        let app = UIApplication.shared
        var task = UIBackgroundTaskIdentifier.invalid
        func end() {
            app.endBackgroundTask(task)
            task = .invalid
        }
        task = app.beginBackgroundTask(withName: "Save writing", expirationHandler: end)
        Task {
            _ = await web.flush()
            // The page has just told them the last words. The writer may be back already.
            if !here { widgets.left() }
            // The reminders depend on the words that were just saved.
            await reminders.finish()
            // The rest of the time iOS gives. What doesn't go out now is
            // remembered, and goes out when the writer comes back.
            if app.applicationState != .active { await web.sync?.left() }
            end()
        }
    }

    func returned() {
        here = true
        widgets.returned()
        TemporaryCopies.remove(olderThan: 24 * 60 * 60)
        // The app can hear that the page has stopped only after it began to come
        // back. Without this, the screen would stay empty.
        web?.returned()
        // The writer may have allowed notifications in Settings meanwhile.
        web?.send(["kind": "reminders"])
        web?.sync?.returned()
    }

    // "today" from a tapped reminder or widget, or another page from a widget. The
    // page can take the keyboard, so it waits until the writer has unlocked the
    // app, and until the page can hear about it.
    private var asked: (page: String, id: String)?
    func open(_ page: String, id: String = "") {
        asked = (page, id)
        showAsked()
    }
    private func showAsked() {
        guard let (page, id) = asked, !lock.isClosed, let web, web.isReady else { return }
        asked = nil
        web.send(["kind": page, "id": id])
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        guard let color = view.backgroundColor?.resolvedColor(with: traitCollection) else { return .default }
        return color.isDark ? .lightContent : .darkContent
    }

    private func showProblem(_ message: String) {
        var problem = UIContentUnavailableConfiguration.empty()
        problem.text = "Wordhoard couldn’t open your journal"
        problem.secondaryText = message
        problem.button = .borderedProminent()
        problem.button.title = "Try again"
        problem.buttonProperties.primaryAction = UIAction { [weak self] _ in self?.start() }
        // Without the page, this is the only way to reach the writing.
        let files = Self.journalFiles(in: home)
        if !files.isEmpty {
            problem.secondaryText = message + "\n\nYour writing may still be in these files. Save a copy, and don’t delete the app."
            problem.secondaryButton = .bordered()
            problem.secondaryButton.title = "Save a copy…"
            problem.secondaryButtonProperties.primaryAction = UIAction { [weak self] _ in self?.share(files) }
        }
        contentUnavailableConfiguration = problem
    }

    // The newest backup, the journal with SQLite's own files, then any drafts.
    static func journalFiles(in home: URL) -> [URL] {
        let backups = home.appending(component: "backups")
        let newest = (try? Backups.latest(backups)).map { [backups.appending(component: $0.name)] } ?? []
        let journal = home.appending(component: "journal.sqlite3")
        let drafts = RecoveryFiles.files(in: home.appending(component: "recovery"))
        return (newest + ["", "-wal", "-journal"].map { URL(filePath: journal.path + $0) } + drafts).filter {
            (try? DataFolder.info($0))?.map { $0.st_mode & S_IFMT == S_IFREG && $0.st_size > 0 } ?? false
        }
    }

    // Share copies, so no other app can change the originals.
    private func share(_ files: [URL]) {
        do {
            let folder = try TemporaryCopies.newFolder()
            let copies = try files.map { file in
                let copy = folder.appending(component: file.lastPathComponent)
                try FileManager.default.copyItem(at: file, to: copy)
                return copy
            }
            ShareSheet.show(copies, over: view) { _ in }
        } catch {
            ShareSheet.explain("Couldn’t copy the files", "Check that this device has free space, then try again.", over: view)
        }
    }

    // The same advice the Mac shows, such as the name of the newest backup.
    static func message(for error: any Error) -> String {
        if let reply = error as? Response,
           let body = try? JSONSerialization.jsonObject(with: reply.body) as? [String: Any],
           let message = body["error"] as? String { return message }
        if error is JournalError || error is DataFolder.Failure { return error.localizedDescription }
        return "Wordhoard couldn’t read or write the local files."
    }
}
