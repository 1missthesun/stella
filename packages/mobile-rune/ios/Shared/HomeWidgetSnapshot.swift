import Foundation

/// What the Home Screen widget (ios/Extensions/StellaWidget) shows: whether the phone uses a
/// computer, whether that computer is reachable and its name. The app writes it into the App
/// Group's defaults whenever it changes (StellaRune/HomeWidget.swift) and the widget reads it.
/// Without an App Group (the internal TestFlight build) nothing is written and the widget, which
/// that build doesn't ship, would show "Tap to chat".
/// Compiled into the app and every extension (ios/Shared).
struct HomeWidgetSnapshot: Codable, Equatable {
  var paired: Bool
  var online: Bool
  /// The computer's name (1.0.49 called it `platform`).
  var platform: String?

  /// The widget's kind, as the React Native app's expo-widgets named it, so a widget already on
  /// someone's Home Screen keeps working after the update.
  static let kind = "StellaWidget"
  static let defaultsKey = "stella.homeWidget"
  static let unpaired = HomeWidgetSnapshot(paired: false, online: false, platform: nil)

  static func read() -> HomeWidgetSnapshot {
    guard let data = AppGroup.defaults?.data(forKey: defaultsKey),
          let snapshot = try? JSONDecoder().decode(HomeWidgetSnapshot.self, from: data)
    else { return .unpaired }
    return snapshot
  }

  /// Writes it when it differs from what's stored; true when it did.
  @discardableResult
  func write() -> Bool {
    guard let defaults = AppGroup.defaults, HomeWidgetSnapshot.read() != self,
          let data = try? JSONEncoder().encode(self)
    else { return false }
    defaults.set(data, forKey: HomeWidgetSnapshot.defaultsKey)
    return true
  }

  /// The line under "Ask Stella".
  var status: String {
    guard paired else { return "Tap to chat" }
    let name = platform?.trimmingCharacters(in: .whitespacesAndNewlines)
    return "\(name?.isEmpty == false ? name! : "Computer") · \(online ? "Connected" : "Asleep")"
  }
}
