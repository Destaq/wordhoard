import UIKit

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var app: AppDelegate? { UIApplication.shared.delegate as? AppDelegate }
    // Tests open their own windows.
    private var lock: FaceLock? { window == nil ? nil : app?.lock }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene, let app else { return }
        #if DEBUG
        if ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil { return }
        #endif
        let window = UIWindow(windowScene: scene)
        window.rootViewController = app.writer
        window.makeKeyAndVisible()
        self.window = window
        app.lock.attach(to: window)
        open(options.urlContexts)
    }

    // A tapped widget, whose address says what to open. The app has no public
    // address, so nothing else can send one.
    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) { open(contexts) }
    private func open(_ contexts: Set<UIOpenURLContext>) {
        guard let url = contexts.first?.url, let page = url.host(), ["today", "manuscript", "stats", "badges", "idea"].contains(page) else { return }
        writer?.open(page, id: url.pathComponents.last ?? "")
    }

    // Before a call, the app switcher, the home screen or the lock screen. The
    // save starts first and doesn't wait for anything the lock does.
    func sceneWillResignActive(_ scene: UIScene) {
        writer?.leave()
        lock?.resigned()
    }

    // iOS takes the picture for the app switcher when this returns.
    func sceneDidEnterBackground(_ scene: UIScene) { lock?.left() }

    func sceneWillEnterForeground(_ scene: UIScene) {
        lock?.returning()
        writer?.web?.returned()
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        lock?.returned()
        writer?.returned()
    }

    private var writer: WriterController? { window?.rootViewController as? WriterController }
}
