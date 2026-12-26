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
