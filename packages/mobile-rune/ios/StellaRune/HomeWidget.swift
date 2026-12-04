import Foundation
import WidgetKit

/// Keeps the Home Screen widget (ios/Extensions/StellaWidget) on what the app knows: TS sends
/// `homeWidget.update` with `{paired, online, platform}` whenever the computer the phone uses, or
/// whether it's reachable, changes (ui/native/home-widget.ts). The snapshot goes into the App
/// Group's defaults and WidgetKit reloads the widget; without an App Group nothing happens.
final class HomeWidget {
  static let shared = HomeWidget()

  func handle(_ m: [String: Any]) -> Bool {
    guard (m["cmd"] as? String) == "homeWidget.update" else { return false }
    let platform = (m["platform"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    let snapshot = HomeWidgetSnapshot(paired: m["paired"] as? Bool ?? false, online: m["online"] as? Bool ?? false, platform: platform)
    if snapshot.write() {
      WidgetCenter.shared.reloadTimelines(ofKind: HomeWidgetSnapshot.kind)
    }
    return true
  }
}
