import UIKit
import UserNotifications

/// The app runs in scenes (Info.plist `UIApplicationSceneManifest`) so it can have a CarPlay
/// screen beside the phone's: the phone's window lives in a `UIWindowScene` (`PhoneSceneDelegate`),
/// the car's list in a `CPTemplateApplicationScene` (CarPlay.swift). The app itself starts at
/// launch without either (App.start): the JS, the engine and the chat run whichever screen asked
/// for the app, so a launch from the car screen alone, with the phone locked or the app not
/// running, reaches the voice loop. The phone's window joins when its scene connects.
///
/// With a car screen up the app counts as in front even while the phone is locked, so what is
/// about the phone's own screen (drawing, the OTA trial, "on screen" in diagnostics, foreground
/// pushes) follows the phone's scene, not the app's state.
enum PhoneScreen {
  /// The phone's window scene: the only `UIWindowScene` (the car's scene is not one).
  static var scene: UIWindowScene? {
    UIApplication.shared.connectedScenes.first { $0 is UIWindowScene } as? UIWindowScene
  }

  /// The phone's screen shows the app and takes touches.
  static var isActive: Bool { scene?.activationState == .foregroundActive }

  /// The phone's screen shows the app (active, or with something over it for a moment).
  static var inFront: Bool {
    guard let s = scene else { return false }
    return s.activationState == .foregroundActive || s.activationState == .foregroundInactive
  }

  enum Change {
    /// Coming onto the phone's screen (`willEnterForeground`).
    case foreground
    /// On screen and taking touches (`didActivate`).
    case active
    /// About to lose touches (`willDeactivate`: the app switcher, a call, Control Center).
    case inactive
    /// Off the phone's screen (`didEnterBackground`).
    case background
  }

  /// Calls `fn` on the main thread whenever the phone's scene goes through `change`.
  @discardableResult
  static func observe(_ change: Change, _ fn: @escaping () -> Void) -> NSObjectProtocol {
    let name: Notification.Name
    switch change {
    case .foreground: name = UIScene.willEnterForegroundNotification
    case .active: name = UIScene.didActivateNotification
    case .inactive: name = UIScene.willDeactivateNotification
    case .background: name = UIScene.didEnterBackgroundNotification
    }
    return NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { n in
      guard n.object is UIWindowScene else { return }
      fn()
    }
  }
}

/// The phone's screen: a window for the app's one Rune view, handed to App once its scene connects,
/// and the links the system opens the app with.
@objc(PhoneSceneDelegate)
final class PhoneSceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
    guard let ws = scene as? UIWindowScene else { return }
    let w = UIWindow(windowScene: ws)
    window = w
    App.shared.attach(w)
    for context in options.urlContexts { App.shared.open(url: context.url) }
    if let response = options.notificationResponse { Push.shared.sceneConnected(for: response) }
  }

  func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
    for context in contexts { App.shared.open(url: context.url) }
  }

  func sceneDidDisconnect(_ scene: UIScene) {
    // iOS let the phone's scene go (it can, while the app runs for the car screen alone): the next
    // one gets the same Rune view.
    App.shared.detach(window)
    window = nil
  }
}
