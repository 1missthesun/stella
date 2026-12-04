import Foundation

/// The App Group the app shares with its extensions (share sheet, widget): its id is the bundle's
/// Info.plist `StellaAppGroup`, which scripts/build-ios.sh writes (group.<app bundle id>) and
/// scripts/package-ios.sh rewrites from the profile. Nil when the build has none (a profile
/// without the App Groups capability), and then nothing is shared.
/// Compiled into the app and every extension (ios/Shared).
enum AppGroup {
  static let id: String? = {
    guard let id = Bundle.main.object(forInfoDictionaryKey: "StellaAppGroup") as? String, !id.isEmpty else { return nil }
    return id
  }()

  /// The group's shared folder; nil without a group or when this build isn't entitled to it.
  static var container: URL? {
    id.flatMap { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) }
  }

  /// The group's shared defaults.
  static var defaults: UserDefaults? {
    guard container != nil else { return nil }
    return id.flatMap { UserDefaults(suiteName: $0) }
  }
}
