import UIKit
import UserNotifications

/// Answers to a user ask taken from its notification (the buttons the notification service
/// extension, ios/Extensions/StellaNotificationService, adds from the push's `actions`), as the
/// React Native app 1.0.49 sent them (modules/stella-ask-notifications): Swift posts
/// `{token, action, text, deviceId}` to the push's https `replyUrl` itself, in the background, with
/// no JS. The backend (workers/cloud-builder user-asks `replyFromNotification`) checks the reply
/// token, maps the action onto the ask and answers it.
///
/// A reply that can't be sent leaves "Couldn't send your answer" in its place; one the backend
/// refused because the ask was already answered or closed leaves "Already answered". Both open
/// the ask's conversation when tapped. The phone's id (`answeredOnDeviceId`) comes from the JS
/// (`push.askDeviceId`), kept under the React Native module's own key, so a phone that updated
/// from it answers with its id before the JS has run once.
final class AskReplies {
  static let shared = AskReplies()

  static let pushKind = "user_ask"
  static let actionPrefix = "ask."
  static let openAction = "ask.open"
  static let deviceIdKey = "stella.askReply.deviceId"
  private static let timeout: TimeInterval = 20

  private let defaults = UserDefaults.standard

  func handle(_ m: [String: Any]) -> Bool {
    switch m["cmd"] as? String {
    case "push.askDeviceId":
      if let id = (m["deviceId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty {
        defaults.set(id, forKey: AskReplies.deviceIdKey)
      }
      PhoneRequests.reply(m, nil)
    case "push.dismissResolvedAsks":
      dismissResolved(open: Set(m["open"] as? [String] ?? []))
      PhoneRequests.reply(m, nil)
    default:
      return false
    }
    return true
  }

  /// Sends an answer from a notification, then calls `done`. False when the response isn't one
  /// (a tap, Open, another kind of notification, or a push without a reply route), for Push to
  /// handle as before.
  func reply(_ response: UNNotificationResponse, done: @escaping () -> Void) -> Bool {
    reply(action: response.actionIdentifier, request: response.notification.request, text: (response as? UNTextInputNotificationResponse)?.userText, done: done)
  }

  func reply(action: String, request: UNNotificationRequest, text: String?, done: @escaping () -> Void) -> Bool {
    guard action.hasPrefix(AskReplies.actionPrefix), action != AskReplies.openAction else { return false }
    guard
      let data = request.content.userInfo["body"] as? [String: Any],
      data["kind"] as? String == AskReplies.pushKind,
      let askId = data["askId"] as? String, !askId.isEmpty,
      let urlString = data["replyUrl"] as? String,
      let url = URL(string: urlString), url.scheme == "https",
      let token = data["replyToken"] as? String, !token.isEmpty
    else { return false }
    var body: [String: Any] = ["token": token, "action": action]
    if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      body["text"] = text
    }
    if let deviceId = defaults.string(forKey: AskReplies.deviceIdKey), !deviceId.isEmpty {
      body["deviceId"] = deviceId
    }
    AppLog.shared.write("info", "ask: answering \(askId.prefix(8))… from its notification (\(action))")
    send(body, to: url, askId: askId, data: data, notificationId: request.identifier, done: done)
    return true
  }

  private func send(_ body: [String: Any], to url: URL, askId: String, data: [String: Any], notificationId: String, done: @escaping () -> Void) {
    // iOS gives a background action about 30 s; the task keeps the app awake while the reply is out.
    var task = UIBackgroundTaskIdentifier.invalid
    var finished = false
    let finish = {
      DispatchQueue.main.async {
        guard !finished else { return }
        finished = true
        if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
        task = .invalid
        done()
      }
    }
    task = UIApplication.shared.beginBackgroundTask(withName: "stella-ask-reply") { finish() }
    var request = URLRequest(url: url, timeoutInterval: AskReplies.timeout)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    request.setValue("application/json", forHTTPHeaderField: "accept")
    request.httpBody = try? JSONSerialization.data(withJSONObject: body)
    URLSession.shared.dataTask(with: request) { payload, response, error in
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      let result = payload.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
      let center = UNUserNotificationCenter.current()
      if error != nil || !(200..<300).contains(status) {
        AppLog.shared.write("warn", "ask: the answer didn't send (\(error.map { $0.localizedDescription } ?? "HTTP \(status)"))")
        self.reportFailure(askId: askId, data: data, alreadyClosed: status == 409, then: finish)
      } else if result?["accepted"] as? Bool == false {
        AppLog.shared.write("info", "ask: already answered or closed")
        center.removeDeliveredNotifications(withIdentifiers: [notificationId])
        self.reportFailure(askId: askId, data: data, alreadyClosed: true, then: finish)
      } else {
        AppLog.shared.write("info", "ask: answered (\(result?["label"] as? String ?? ""))")
        center.removeDeliveredNotifications(withIdentifiers: [notificationId])
        finish()
      }
    }.resume()
  }

  /// In the app's language: TS sends the words with the categories (Push `push.categories`).
  private func reportFailure(askId: String, data: [String: Any], alreadyClosed: Bool, then: @escaping () -> Void) {
    let words = defaults.dictionary(forKey: Push.wordsKey) ?? [:]
    let content = UNMutableNotificationContent()
    if alreadyClosed {
      content.title = words["askClosedTitle"] as? String ?? "Already answered"
      content.body = words["askClosedBody"] as? String ?? "That question was answered or closed before your reply arrived."
    } else {
      content.title = words["askFailedTitle"] as? String ?? "Couldn't send your answer"
      content.body = words["askFailedBody"] as? String ?? "Open Stella to answer there."
    }
    content.categoryIdentifier = AskReplies.pushKind
    content.threadIdentifier = AskReplies.pushKind
    content.sound = .default
    content.userInfo = [
      "body": [
        "kind": AskReplies.pushKind,
        "askId": askId,
        "conversationId": data["conversationId"] as? String ?? "",
        "level": (data["level"] as? NSNumber) ?? 1,
      ] as [String: Any],
    ]
    let request = UNNotificationRequest(identifier: "\(AskReplies.pushKind):\(askId):failed", content: content, trigger: nil)
    UNUserNotificationCenter.current().add(request) { _ in then() }
  }

  /// Takes away the notifications of asks no longer open (answered here, on another device, or
  /// closed), as the React Native app did whenever its list of open asks changed.
  private func dismissResolved(open: Set<String>) {
    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { delivered in
      let stale = delivered.compactMap { n -> String? in
        let content = n.request.content
        let data = content.userInfo["body"] as? [String: Any] ?? content.userInfo["data"] as? [String: Any] ?? [:]
        guard data["kind"] as? String == AskReplies.pushKind, let askId = data["askId"] as? String, !askId.isEmpty, !open.contains(askId) else { return nil }
        return n.request.identifier
      }
      if stale.isEmpty { return }
      center.removeDeliveredNotifications(withIdentifiers: stale)
      AppLog.shared.write("info", "ask: took away \(stale.count) notification(s) of asks no longer open")
    }
  }

  #if STELLA_DEV
  /// Dev driver `askreply?action=&text=&after=`: takes the newest delivered ask notification and
  /// its category's buttons (what the notification service extension made of the push) at once,
  /// then, `after` seconds later inside a background task (time to send the app to the
  /// background), sends the answer as a tap on that button would.
  func debugReply(action: String, text: String?, after: Double = 0) {
    var task = UIBackgroundTaskIdentifier.invalid
    task = UIApplication.shared.beginBackgroundTask(withName: "stella-ask-debug") { UIApplication.shared.endBackgroundTask(task) }
    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { delivered in
      guard let n = delivered.filter({ ($0.request.content.userInfo["body"] as? [String: Any])?["kind"] as? String == AskReplies.pushKind && !$0.request.identifier.hasSuffix(":failed") }).max(by: { $0.date < $1.date }) else {
        return AppLog.shared.write("warn", "askreply: no ask notification delivered")
      }
      let category = n.request.content.categoryIdentifier
      center.getNotificationCategories { categories in
        let buttons = categories.first { $0.identifier == category }?.actions.map { "\($0.identifier)=\($0.title)" } ?? []
        AppLog.shared.write("info", "askreply: notification \(n.request.identifier.prefix(8))… category \(category) buttons \(buttons); sending in \(after) s")
        DispatchQueue.main.asyncAfter(deadline: .now() + after) {
          let state = UIApplication.shared.applicationState
          AppLog.shared.write("info", "askreply: app state \(state == .background ? "background" : state == .active ? "active" : "inactive")")
          let sent = self.reply(action: action, request: n.request, text: text) {
            AppLog.shared.write("info", "askreply: done")
            UIApplication.shared.endBackgroundTask(task)
          }
          if !sent {
            AppLog.shared.write("warn", "askreply: not an answer this notification can send")
            UIApplication.shared.endBackgroundTask(task)
          }
        }
      }
    }
  }
  #endif
}
