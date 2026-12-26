import CloudKit
import Foundation

// A small app for Apple's Production environment, made by production-profile.sh.
// Xcode gives it the Developer ID profile that desktop/build.sh
// --trial-production needs. Started by hand it says whether iCloud is there for
// an app signed like that. It asks for nothing else and saves nothing.
@main
struct Account {
    static func main() async {
        do {
            let status = try await CKContainer(identifier: "iCloud.com.simonilincev.wordhoard").accountStatus()
            let name = switch status {
            case .available: "available"
            case .noAccount: "no account"
            case .restricted: "restricted"
            case .couldNotDetermine: "could not determine"
            case .temporarilyUnavailable: "temporarily unavailable"
            @unknown default: "status \(status.rawValue)"
            }
            print("iCloud account: \(name)")
        } catch {
            print("iCloud account: \(error)")
            exit(EXIT_FAILURE)
        }
    }
}
