import UIKit

/// VoiceOver (and Switch Control, Voice Control, Full Keyboard Access) inside what Rune draws:
/// the engine's accessibility tree (engine/src/mobile/a11y.rs), flattened into the list a reader
/// moves through, as `RuneView`'s accessibility elements, with the app's own text views and web
/// pages in their places. The counterpart of android/…/Accessibility.kt.
final class RuneAccessibility {
  private unowned let view: RuneView
  private(set) var active = false
  /// What VoiceOver reads, in order; kept between reads so its place survives an update.
  private(set) var elements: [Any] = []
  private var byId: [UInt64: RuneElement] = [:]
  private var screen = ""
  private var reading = false

  init(view: RuneView) {
    self.view = view
    let center = NotificationCenter.default
    for name in [UIAccessibility.voiceOverStatusDidChangeNotification, UIAccessibility.switchControlStatusDidChangeNotification] {
      center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in self?.sync() }
    }
  }

  private var wanted: Bool { UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning }

  /// Starts or stops the engine's tree with VoiceOver and Switch Control.
  func sync() {
    if wanted { start() } else if active { stop() }
  }

  /// Something asks for the elements (VoiceOver, the Accessibility Inspector, UI tests).
  func start() {
    guard !active, let host = view.host else { return }
    active = true
    sme_a11y_active(host, true)
    read()
  }

  private func stop() {
    guard let host = view.host else { return }
    active = false
    sme_a11y_active(host, false)
    elements = []
    byId = [:]
  }

  /// The engine's tree changed (`a11yDirty`): read it again, a few frames at most behind.
  func dirty() {
    guard active, !reading else { return }
    reading = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
      guard let self else { return }
      self.reading = false
      self.read()
    }
  }

  private final class Out { var data = Data() }

  private func read() {
    guard active, let host = view.host else { return }
    let out = Out()
    sme_a11y_elements(host, { ctx, ptr, len in
      guard let ctx, let ptr else { return }
      Unmanaged<Out>.fromOpaque(ctx).takeUnretainedValue().data = Data(bytes: ptr, count: Int(len))
    }, Unmanaged.passUnretained(out).toOpaque())
    guard let o = try? JSONSerialization.jsonObject(with: out.data) as? [String: Any], let list = o["items"] as? [[String: Any]] else { return }
    var next: [Any] = []
    var ids: [UInt64: RuneElement] = [:]
    var unseen = Set(view.subviews.map(ObjectIdentifier.init))
    for item in list {
      if (item["kind"] as? String) == "field" {
        let n = (item["native"] as? NSNumber)?.uint32Value ?? 0
        let native = (item["web"] as? Bool) == true ? NativeWebViews.shared.view(n) : NativeFields.shared.view(n)
        if let native, !native.isHidden, unseen.remove(ObjectIdentifier(native)) != nil { next.append(native) }
        continue
      }
      guard let id = (item["id"] as? NSNumber)?.uint64Value else { continue }
      let e = byId[id] ?? RuneElement(container: view, id: id)
      e.apply(item)
      ids[id] = e
      next.append(e)
    }
    byId = ids
    let changed = next.count != elements.count || zip(next, elements).contains { ($0 as AnyObject) !== ($1 as AnyObject) }
    elements = next
    let s = o["screen"] as? String ?? ""
    if s != screen {
      screen = s
      UIAccessibility.post(notification: .screenChanged, argument: nil)
    } else if changed {
      UIAccessibility.post(notification: .layoutChanged, argument: nil)
    }
  }

  #if STELLA_DEV
  /// The activation VoiceOver's double tap sends, on the element labelled `label` (DebugDriver).
  func press(_ label: String) -> Bool {
    start()
    read()
    guard let e = elements.compactMap({ $0 as? RuneElement }).last(where: { $0.accessibilityLabel == label }) else { return false }
    return e.accessibilityActivate()
  }
  #endif

  /// The lists Rune draws aren't elements of their own, so the view scrolls for them: a page
  /// forward brings the first element below the screen into view, back the last above it.
  func scroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
    guard let host = view.host else { return false }
    let shown = byId.values.filter { !$0.offscreen }
    let top = shown.map(\.frameInView.minY).min() ?? 0
    let bottom = shown.map(\.frameInView.maxY).max() ?? 0
    let off = byId.values.filter(\.offscreen)
    let target: RuneElement?
    switch direction {
    case .up, .previous: target = off.filter { $0.frameInView.maxY <= top + 1 }.max { $0.frameInView.minY < $1.frameInView.minY }
    case .down, .next: target = off.filter { $0.frameInView.minY >= bottom - 1 }.min { $0.frameInView.minY < $1.frameInView.minY }
    default: target = nil
    }
    guard let target, sme_a11y_action(host, target.id, 3) else { return false }
    view.wake()
    UIAccessibility.post(notification: .pageScrolled, argument: nil)
    return true
  }
}

/// One thing VoiceOver stops on in what Rune draws.
final class RuneElement: UIAccessibilityElement {
  let id: UInt64
  private(set) var kind = ""
  private(set) var actions: Set<String> = []
  private(set) var offscreen = false
  private(set) var frameInView: CGRect = .zero

  init(container: RuneView, id: UInt64) {
    self.id = id
    super.init(accessibilityContainer: container)
  }

  private var rune: RuneView? { accessibilityContainer as? RuneView }

  func apply(_ m: [String: Any]) {
    kind = m["kind"] as? String ?? "text"
    actions = Set(m["actions"] as? [String] ?? [])
    offscreen = (m["offscreen"] as? Bool) == true
    if let f = m["frame"] as? [NSNumber], f.count == 4 {
      frameInView = CGRect(x: f[0].doubleValue, y: f[1].doubleValue, width: f[2].doubleValue, height: f[3].doubleValue)
    }
    accessibilityFrameInContainerSpace = frameInView
    accessibilityLabel = m["label"] as? String
    accessibilityValue = m["value"] as? String
    accessibilityHint = m["hint"] as? String
    var t: UIAccessibilityTraits = []
    switch kind {
    case "button", "toggle": t.insert(.button)
    case "tab": t.insert(.button)
    case "link": t.insert(.link)
    case "heading": t.insert(.header)
    case "image": t.insert(.image)
    case "adjustable": t.insert(.adjustable)
    default: t.insert(.staticText)
    }
    if (m["selected"] as? Bool) == true { t.insert(.selected) }
    if (m["disabled"] as? Bool) == true { t.insert(.notEnabled) }
    if let checked = m["checked"] {
      if #available(iOS 17.0, *) { t.insert(.toggleButton) }
      if (checked as? Bool) == true { t.insert(.selected) }
      if accessibilityValue == nil { accessibilityValue = (checked as? Bool) == true ? "1" : "0" }
    }
    accessibilityTraits = t
  }

  private func act(_ action: UInt32) -> Bool {
    guard let rune, let host = rune.host else { return false }
    let done = sme_a11y_action(host, id, action)
    if done { rune.wake() }
    return done
  }

  /// A double tap: the element's own press, else what a finger tapping its middle does.
  override func accessibilityActivate() -> Bool {
    if act(0) { return true }
    guard let rune, frameInView.width > 0 else { return false }
    let p = CGPoint(x: frameInView.midX, y: frameInView.midY)
    let finger: UInt64 = 0x5E11_A11
    rune.inject(id: finger, phase: 0, at: p)
    rune.inject(id: finger, phase: 2, at: p)
    return true
  }

  override func accessibilityIncrement() { _ = act(1) }
  override func accessibilityDecrement() { _ = act(2) }

  override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
    let forward = direction == .down || direction == .right || direction == .next
    if act(forward ? 4 : 5) {
      UIAccessibility.post(notification: .pageScrolled, argument: nil)
      return true
    }
    return rune?.accessibility.scroll(direction) ?? false
  }

  /// VoiceOver moved onto an element scrolled out of sight in its list: the list brings it in.
  override func accessibilityElementDidBecomeFocused() {
    if offscreen { _ = act(3) }
  }
}
