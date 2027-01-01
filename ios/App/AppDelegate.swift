import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    // One of each for the life of the app. iOS can take away the scene and
    // connect another one later.
    let lock = FaceLock()
    private(set) lazy var reminders: Reminders = Reminders(scheduleChanged: { [weak self] in self?.writer.web?.send(["kind": "reminders"]) },
                                                           openToday: { [weak self] in self?.writer.open("today") })
    private(set) lazy var writer: WriterController = WriterController(reminders: reminders, lock: lock, widgets: WidgetNews(url: TodayFile.url(), hidden: { [lock] in lock.enabled }))

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        umask(0o077) // Before anything creates a file.
        #if DEBUG
        // Tests run inside the app and bring their own of everything.
        if ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil { return true }
        #endif
        // iOS hands over the tapped reminder that opened the app only to a
        // delegate that is there by now.
        reminders.launch()
        return true
    }
}
