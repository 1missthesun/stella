import Foundation

/// What the share extension (ios/Extensions/StellaShareExtension) hands the app through the App
/// Group: each share is a folder `Share/<id>/` holding the shared files and a `manifest.json`
/// (`Manifest`). The extension builds it as `Share/.part-<id>/` and renames it into place once
/// it's whole, so the app (ios/StellaRune/ShareInbox.swift) never reads half a share. The app
/// takes each share into its composer and deletes its folder.
/// Compiled into the app and every extension (ios/Shared).
enum ShareHandoff {
  struct Manifest: Codable {
    var version = 1
    var createdAt: Double
    /// The shared text, a web page's address, or both (one per line).
    var text: String?
    /// The shared files in this folder, in the order they were shared.
    var files: [File]
    struct File: Codable {
      var name: String
      var image: Bool
    }
  }

  static let manifestName = "manifest.json"
  static let partPrefix = ".part-"

  /// The folder shares wait in; nil without an App Group.
  static var inbox: URL? {
    AppGroup.container?.appendingPathComponent("Share", isDirectory: true)
  }

  /// The address that brings the app forward to take a share. The app shipped as com.stella.mobile
  /// answers stella-mobile:// (scripts/package-ios.sh), which no other Stella build does; the rest
  /// answer stella-rune://.
  static func openURL(appBundleId: String) -> URL {
    URL(string: "\(appBundleId == "com.stella.mobile" ? "stella-mobile" : "stella-rune")://share")!
  }

  static func isOpenURL(_ url: URL) -> Bool {
    url.host == "share" && ["stella-mobile", "stella-rune"].contains(url.scheme ?? "")
  }
}
