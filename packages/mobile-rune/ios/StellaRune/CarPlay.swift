import CarPlay
import UIKit

/// Stella on a car's screen (the React Native app's stella-carplay module): a list with "Talk to
/// Stella" and "Hear the last reply", and, where the car allows it, the system's voice screen
/// while it listens. What the rows say and what a tap does are the JS's (ui/carplay/): it sends
/// the rows (`carplay.home {sections}`), and hears taps as `phone.carplay {kind:"row", id}`.
///
///   `carplay.ready` / `carplay.unready`  the JS listens for taps (a tap before then says "Starting Stella…")
///   `carplay.home {sections}`            the list: `[{header?, rows: [{id, title, detail?, icon?, playing?, enabled?}]}]`
///   `carplay.voice {state}`              "listening" puts the voice screen up, null takes it down
///   `carplay.hold {hold}`                keeps the app running out of sight while a reply is on its way
///   `carplay.state` (request)            `{connected, voiceControl}`
/// Events (`phone.carplay`): `{kind:"connection", connected}`, `{kind:"row", id}`, `{kind:"voice", action: send|cancel|dismissed}`.
///
/// The car's scene starts the app by itself when the phone's screen doesn't show it (App.start
/// runs at launch either way), so the voice loop is there from the car alone.
final class CarPlay: NSObject, CPInterfaceControllerDelegate {
  static let shared = CarPlay()

  struct Row: Equatable {
    let id: String
    let title: String
    let detail: String?
    let icon: String?
    let playing: Bool
    let enabled: Bool
  }

  struct Section: Equatable {
    let header: String?
    let rows: [Row]
  }

  /// The system's voice screen is for voice-conversation apps from iOS 26.4, and for every
  /// CarPlay app from iOS 27. Before that the list's first row says it listens.
  static var supportsVoiceControl: Bool {
    if (Bundle.main.object(forInfoDictionaryKey: "StellaCarPlayCategory") as? String) == "voice" {
      if #available(iOS 26.4, *) { return true }
      return false
    }
    if #available(iOS 27.0, *) { return true }
    return false
  }

  private static let listeningState = "listening"

  private(set) var connected = false
  private var jsListening = false
  private var interfaceController: CPInterfaceController?
  private var listTemplate: CPListTemplate?
  private var renderedItems: [(id: String, enabled: Bool, icon: String?, item: CPListItem)] = []
  private var renderedHeaders: [String?] = []
  private var voiceTemplate: CPVoiceControlTemplate?
  private var dismissingVoice = false
  private var desiredVoiceState: String?
  private var startingRowId: String?
  private var backgroundTask: UIBackgroundTaskIdentifier = .invalid
  private var sections: [Section] = [
    Section(header: nil, rows: [Row(id: "talk", title: "Talk to Stella", detail: "Starting…", icon: "mic", playing: false, enabled: true)]),
  ]

  private let accent = UIColor(red: 52 / 255, green: 199 / 255, blue: 89 / 255, alpha: 1)
  private var symbolCache: [String: UIImage] = [:]

  // MARK: JS

  func handle(_ m: [String: Any]) -> Bool {
    switch m["cmd"] as? String {
    case "carplay.ready":
      jsListening = true
      if let row = startingRowId {
        // Tapped while the JS was still starting: that tap goes now.
        startingRowId = nil
        render()
        emit(["kind": "row", "id": row])
      }
    case "carplay.unready":
      jsListening = false
    case "carplay.home":
      setHome(Self.parse(m["sections"]))
    case "carplay.voice":
      desiredVoiceState = m["state"] as? String
      applyVoiceState()
      #if STELLA_DEV
      logScreen()
      #endif
    case "carplay.hold":
      holdBackground(m["hold"] as? Bool == true)
    case "carplay.state":
      PhoneRequests.reply(m, ["connected": connected, "voiceControl": Self.supportsVoiceControl])
    default:
      return false
    }
    return true
  }

  /// The JS runtime is being replaced (App.reload): taps wait for the new one's `carplay.ready`.
  func jsGone() {
    jsListening = false
    holdBackground(false)
  }

  private func emit(_ fields: [String: Any]) {
    PhoneRequests.event("carplay", fields)
  }

  private static func parse(_ raw: Any?) -> [Section] {
    ((raw as? [[String: Any]]) ?? []).map { section in
      Section(
        header: section["header"] as? String,
        rows: ((section["rows"] as? [[String: Any]]) ?? []).compactMap { row in
          guard let id = row["id"] as? String, let title = row["title"] as? String else { return nil }
          return Row(id: id, title: title, detail: row["detail"] as? String, icon: row["icon"] as? String, playing: row["playing"] as? Bool ?? false, enabled: row["enabled"] as? Bool ?? true)
        }
      )
    }
  }

  // MARK: the car's scene

  func connect(_ controller: CPInterfaceController) {
    interfaceController = controller
    controller.delegate = self
    let template = CPListTemplate(title: "Stella", sections: buildSections())
    listTemplate = template
    controller.setRootTemplate(template, animated: false, completion: nil)
    connected = true
    Diagnostics.shared.carScreenShown()
    AppLog.shared.write("info", "[carplay] connected")
    emit(["kind": "connection", "connected": true])
    if desiredVoiceState != nil { applyVoiceState() }
  }

  func disconnect() {
    interfaceController?.delegate = nil
    interfaceController = nil
    listTemplate = nil
    renderedItems = []
    renderedHeaders = []
    voiceTemplate = nil
    desiredVoiceState = nil
    startingRowId = nil
    connected = false
    holdBackground(false)
    AppLog.shared.write("info", "[carplay] disconnected")
    emit(["kind": "connection", "connected": false])
  }

  // MARK: the list

  private func setHome(_ next: [Section]) {
    guard next != sections else { return }
    sections = next
    render()
    #if STELLA_DEV
    logScreen()
    #endif
  }

  /// Rows that keep their ids and whether they can be tapped change in place (a list rebuilt on
  /// every change flickers and loses the driver's place); any other change rebuilds it.
  private func render() {
    guard let template = listTemplate else { return }
    let rows = sections.flatMap { $0.rows }
    let sameShape = sections.map { $0.header } == renderedHeaders && rows.count == renderedItems.count
      && zip(rows, renderedItems).allSatisfy { $0.0.id == $0.1.id && $0.0.enabled == $0.1.enabled }
    guard sameShape else {
      template.updateSections(buildSections())
      return
    }
    for (i, row) in rows.enumerated() {
      let item = renderedItems[i].item
      let detail = row.id == startingRowId ? "Starting Stella…" : row.detail
      if item.text != row.title { item.setText(row.title) }
      if item.detailText != detail { item.setDetailText(detail) }
      if renderedItems[i].icon != row.icon {
        item.setImage(row.icon.flatMap { symbol($0) })
        renderedItems[i].icon = row.icon
      }
      if item.isPlaying != row.playing { item.isPlaying = row.playing }
    }
  }

  private func buildSections() -> [CPListSection] {
    renderedItems = []
    renderedHeaders = sections.map { $0.header }
    return sections.map { section in
      let items: [CPListItem] = section.rows.map { row in
        let detail = row.id == startingRowId ? "Starting Stella…" : row.detail
        let item = CPListItem(text: row.title, detailText: detail, image: row.icon.flatMap { symbol($0) })
        item.isEnabled = row.enabled
        item.playingIndicatorLocation = .trailing
        item.isPlaying = row.playing
        if row.enabled {
          let id = row.id
          item.handler = { [weak self] _, completion in
            self?.select(id)
            completion()
          }
        }
        renderedItems.append((id: row.id, enabled: row.enabled, icon: row.icon, item: item))
        return item
      }
      return CPListSection(items: items, header: section.header, sectionIndexTitle: nil)
    }
  }

  private func select(_ id: String) {
    guard jsListening else {
      startingRowId = id
      render()
      return
    }
    emit(["kind": "row", "id": id])
  }

  private func symbol(_ name: String) -> UIImage? {
    if let cached = symbolCache[name] { return cached }
    let system: String
    switch name {
    case "mic": system = "mic.fill"
    case "waveform": system = "waveform"
    case "thinking": system = "ellipsis.circle.fill"
    case "speaker": system = "speaker.wave.2.fill"
    case "replay": system = "play.circle.fill"
    case "person": system = "person.crop.circle"
    default: system = name
    }
    let img = UIImage(systemName: system)?.withTintColor(accent, renderingMode: .alwaysOriginal)
    if let img { symbolCache[name] = img }
    return img
  }

  // MARK: out of sight

  /// While a reply is on its way with the phone locked and nothing playing, iOS could suspend the
  /// app before the reply comes to be read: a background task holds it meanwhile.
  private func holdBackground(_ hold: Bool) {
    if hold {
      guard backgroundTask == .invalid else { return }
      backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "stella-carplay-voice") { [weak self] in
        self?.holdBackground(false)
      }
    } else if backgroundTask != .invalid {
      UIApplication.shared.endBackgroundTask(backgroundTask)
      backgroundTask = .invalid
    }
  }

  // MARK: the voice screen

  private func applyVoiceState() {
    guard let controller = interfaceController else { return }
    guard let state = desiredVoiceState, Self.supportsVoiceControl else {
      dismissVoice()
      return
    }
    if let template = voiceTemplate {
      template.activateVoiceControlState(withIdentifier: state)
      return
    }
    let template = makeVoiceTemplate()
    template.activateVoiceControlState(withIdentifier: state)
    voiceTemplate = template
    controller.presentTemplate(template, animated: true) { [weak self] presented, _ in
      guard let self, !presented, self.voiceTemplate === template else { return }
      self.voiceTemplate = nil
    }
  }

  private func dismissVoice() {
    guard let controller = interfaceController, voiceTemplate != nil else { return }
    voiceTemplate = nil
    dismissingVoice = true
    controller.dismissTemplate(animated: true) { [weak self] _, _ in self?.dismissingVoice = false }
  }

  private func makeVoiceTemplate() -> CPVoiceControlTemplate {
    let listening = CPVoiceControlState(identifier: Self.listeningState, titleVariants: ["Listening… tap Send when you're done", "Listening…"], image: symbol("waveform"), repeats: true)
    let send = CPButton(image: symbol("paperplane.fill") ?? UIImage()) { [weak self] _ in self?.emit(["kind": "voice", "action": "send"]) }
    send.title = "Send"
    let cancel = CPButton(image: UIImage(systemName: "xmark") ?? UIImage()) { [weak self] _ in self?.emit(["kind": "voice", "action": "cancel"]) }
    cancel.title = "Cancel"
    // Action buttons on a voice state are newer than the SDK's header for it.
    if listening.responds(to: NSSelectorFromString("setActionButtons:")) {
      listening.setValue([send, cancel], forKey: "actionButtons")
    }
    return CPVoiceControlTemplate(voiceControlStates: [listening])
  }

  func templateDidDisappear(_ template: CPTemplate, animated: Bool) {
    guard !dismissingVoice, let current = voiceTemplate, template === current else { return }
    voiceTemplate = nil
    guard desiredVoiceState != nil else { return }
    desiredVoiceState = nil
    emit(["kind": "voice", "action": "dismissed"])
  }
}

/// The car's screen (Info.plist `CPTemplateApplicationSceneSessionRoleApplication`).
@objc(CarPlaySceneDelegate)
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
  func templateApplicationScene(_ scene: CPTemplateApplicationScene, didConnect controller: CPInterfaceController) {
    CarPlay.shared.connect(controller)
  }

  func templateApplicationScene(_ scene: CPTemplateApplicationScene, didDisconnectInterfaceController controller: CPInterfaceController) {
    CarPlay.shared.disconnect()
  }
}

#if STELLA_DEV
/// The driver's way onto the car screen (DebugDriver `carplay?…`): the Simulator's CarPlay window
/// takes no injected touches, so its taps come through here. `connect=1|0` stands in for the car's
/// scene connecting or going (the JS side as with a car, without the car's list on screen);
/// each command logs the rows the car's list holds.
extension CarPlay {
  func debug(_ q: [String: String]) {
    if let on = q["connect"] {
      connected = on == "1"
      emit(["kind": "connection", "connected": connected])
    } else if let id = q["row"] {
      // A tap on a row: its own handler when the car's list shows it, otherwise the same path.
      if let item = renderedItems.first(where: { $0.id == id })?.item, let handler = item.handler {
        handler(item) {}
      } else {
        select(id)
      }
    } else if let action = q["voice"] {
      emit(["kind": "voice", "action": action])
    }
    AppLog.shared.write("info", "[carplay] driver \(q) connected=\(connected)")
  }

  /// What the car's list and voice screen hold, logged on each change in dev builds.
  func logScreen() {
    let rows = sections.map { s in (s.header.map { "[\($0)] " } ?? "") + s.rows.map { "\($0.id): \($0.title) / \($0.detail ?? "")\($0.playing ? " (playing)" : "")\($0.enabled ? "" : " (disabled)")" }.joined(separator: " | ") }
    AppLog.shared.write("info", "[carplay] screen voice=\(desiredVoiceState ?? "none") rows: \(rows.joined(separator: " || "))")
  }
}
#endif
