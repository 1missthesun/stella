import UIKit

/// The engine's `menu.popup` (a message's long-press menu, and every other context menu the shared
/// UI opens) as iOS's own edit menu, the callout Messages shows over a held bubble, at the press
/// point. The picked item's id, or null when the menu closes without a pick, goes back to TS as
/// the command's reply, as a desktop menu's pick does.
final class Menus: NSObject, UIEditMenuInteractionDelegate {
  static let shared = Menus()
  private var interaction: UIEditMenuInteraction?
  private var host: UIView?
  private var pending: UInt64?
  private var menu: UIMenu?

  func handle(_ m: [String: Any]) -> Bool {
    guard m["cmd"] as? String == "menu.popup" else { return false }
    let rid = (m["rid"] as? NSNumber)?.uint64Value
    // A menu still open is closed unpicked before the next one opens.
    if pending != nil { answer(nil) }
    let items = m["items"] as? [[String: Any]] ?? []
    if let sheet = m["sheet"] as? [String: Any] {
      presentSheet(sheet, items, rid)
      return true
    }
    // Older than iOS 17.4 there's no opening a button's menu from code; the edit menu stands in.
    if #available(iOS 17.4, *), let r = m["rect"] as? [NSNumber], r.count == 4, let view = App.shared.rune, !items.isEmpty {
      presentAnchored(CGRect(x: r[0].doubleValue, y: r[1].doubleValue, width: r[2].doubleValue, height: r[3].doubleValue), in: view, items, rid)
      return true
    }
    guard let view = App.shared.rune, !items.isEmpty else {
      Pickers.reply(rid, nil)
      return true
    }
    pending = rid
    picks = []
    menu = UIMenu(children: build(items))
    if interaction == nil || host !== view {
      if let old = interaction { host?.removeInteraction(old) }
      let i = UIEditMenuInteraction(delegate: self)
      view.addInteraction(i)
      interaction = i
      host = view
    }
    let r = (m["rect"] as? [NSNumber])?.map(\.doubleValue)
    let x = (m["x"] as? NSNumber)?.doubleValue ?? r.map { $0[0] + $0[2] / 2 } ?? Double(view.bounds.midX)
    let y = (m["y"] as? NSNumber)?.doubleValue ?? r.map { $0[1] + $0[3] } ?? Double(view.bounds.midY)
    Haptics.play("medium")
    interaction?.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: CGPoint(x: x, y: y)))
    return true
  }

  /// `sheet` on a `menu.popup`: the items as an action sheet or an alert (UIAlertController), the
  /// way packages/mobile asks with ActionSheetIOS and Alert: a title, a message, the items (one may be
  /// destructive) and a cancel button that answers null.
  private func presentSheet(_ sheet: [String: Any], _ items: [[String: Any]], _ rid: UInt64?) {
    var top = App.shared.window?.rootViewController
    while let next = top?.presentedViewController { top = next }
    guard let top else {
      Pickers.reply(rid, nil)
      return
    }
    let style: UIAlertController.Style = (sheet["alert"] as? Bool) == true ? .alert : .actionSheet
    let title = sheet["title"] as? String
    let message = sheet["message"] as? String
    let alert = UIAlertController(title: title?.isEmpty == false ? title : nil, message: message?.isEmpty == false ? message : nil, preferredStyle: style)
    let destructive = sheet["destructive"] as? String
    for it in items where it["type"] as? String != "separator" && (it["visible"] as? Bool) != false {
      let id = it["id"] as? String
      let action = UIAlertAction(title: it["label"] as? String ?? "", style: id != nil && id == destructive ? .destructive : .default) { _ in Pickers.reply(rid, id) }
      action.isEnabled = (it["enabled"] as? Bool) != false
      alert.addAction(action)
    }
    alert.addAction(UIAlertAction(title: sheet["cancel"] as? String ?? "Cancel", style: .cancel) { _ in Pickers.reply(rid, nil) })
    // An iPhone's sheet rises from the bottom, as ActionSheetIOS's does; only an iPad's needs a point to pop from.
    if UIDevice.current.userInterfaceIdiom == .pad {
      alert.popoverPresentationController?.sourceView = top.view
      alert.popoverPresentationController?.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 0, height: 0)
    }
    Haptics.play("light")
    top.present(alert, animated: true)
    shownSheet = (alert, rid, items.filter { $0["type"] as? String != "separator" && ($0["visible"] as? Bool) != false }.map { $0["id"] as? String })
  }
  /// The action sheet or alert on screen, for the debug driver's `menu?pick=`.
  private var shownSheet: (alert: UIAlertController, rid: UInt64?, ids: [String?])?

  /// `rect` on a `menu.popup`: the menu a button opens, as packages/mobile's `NativeMenu` (SwiftUI's
  /// `Menu`) does: it grows out of the button in Liquid Glass and sits beside it. An invisible
  /// UIButton over the drawn button carries the menu; `performPrimaryAction` opens it as a tap would.
  @available(iOS 17.4, *)
  private func presentAnchored(_ rect: CGRect, in view: UIView, _ items: [[String: Any]], _ rid: UInt64?) {
    pending = rid
    picks = []
    let built = UIMenu(children: build(items))
    menu = built
    release(anchor)
    let button = MenuAnchor(frame: rect)
    button.isAccessibilityElement = false
    button.menu = built
    button.showsMenuAsPrimaryAction = true
    // SwiftUI's `Menu` label disappears into the menu and comes back out of it as it closes: UIKit
    // morphs a picture of the drawn button (`preview`), while TS hides the drawn one
    // (`phone.menuAnchor`) until the menu starts going back into it.
    button.preview = view.resizableSnapshotView(from: rect, afterScreenUpdates: false, withCapInsets: .zero)
    // The drawn button comes back the moment the menu starts going (`willEndFor`): the menu has
    // left the screen well before UIKit's dismiss animator completes (about a second later on an
    // iPhone), and waiting for that left a blank where the button was.
    button.onClosing = { [weak self, weak button] in self?.reveal(button) }
    button.onEnd = { [weak self, weak button] in
      guard let self else { return }
      if self.anchor === button { self.anchor = nil }
      self.release(button)
      // A pick answered in its action, before the menu finished closing; a later menu answered
      // this one when it opened. Otherwise it closed unpicked.
      if self.pending == rid, rid != nil { self.answer(nil) }
    }
    view.addSubview(button)
    anchor = button
    PhoneRequests.event("menuAnchor", ["open": true])
    Haptics.play("light")
    button.performPrimaryAction()
  }
  private var anchor: MenuAnchor?

  /// The drawn button comes back (`phone.menuAnchor`), once per menu.
  private func reveal(_ button: MenuAnchor?) {
    guard let button, !button.revealed else { return }
    button.revealed = true
    PhoneRequests.event("menuAnchor", ["open": false])
  }

  /// The drawn button comes back if it hasn't yet, then its picture goes once it's drawn.
  private func release(_ button: MenuAnchor?) {
    guard let button, !button.released else { return }
    button.released = true
    reveal(button)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) { button.removeFromSuperview() }
  }

  /// The dev driver's `menu?pick=N`: picks the open menu's Nth item (in reading order), as a tap would.
  func debugPick(_ n: Int) {
    #if STELLA_DEV
    if Pickers.shared.debugChoose(n) { return }
    #endif
    // A sheet or alert answers its nth item (past the last: Cancel), as tapping it would.
    if let shown = shownSheet, shown.alert.presentingViewController != nil {
      shownSheet = nil
      shown.alert.dismiss(animated: true)
      Pickers.reply(shown.rid, n >= 0 && n < shown.ids.count ? shown.ids[n] : nil)
      return
    }
    func leaves(_ e: [UIMenuElement]) -> [UIAction] { e.flatMap { ($0 as? UIMenu).map { leaves($0.children) } ?? [($0 as? UIAction)].compactMap { $0 } } }
    guard let menu, n >= 0, n < leaves(menu.children).count else { return }
    let ids = picks
    interaction?.dismissMenu()
    if let a = anchor { a.contextMenuInteraction?.dismissMenu(); release(a); anchor = nil }
    answer(n < ids.count ? ids[n] : nil)
  }
  private var picks: [String?] = []

  private func answer(_ id: String?) {
    let rid = pending
    pending = nil
    menu = nil
    Pickers.reply(rid, id)
  }

  /// The Electron-style template (`{id, label, enabled, type, checked, submenu, visible}`); a run
  /// between separators becomes an inline group, a submenu a nested menu.
  private func build(_ items: [[String: Any]]) -> [UIMenuElement] {
    var groups: [[UIMenuElement]] = [[]]
    for it in items {
      if it["type"] as? String == "separator" {
        groups.append([])
        continue
      }
      if (it["visible"] as? Bool) == false { continue }
      let label = it["label"] as? String ?? ""
      if let sub = it["submenu"] as? [[String: Any]] {
        groups[groups.count - 1].append(UIMenu(title: label, children: build(sub)))
        continue
      }
      let id = it["id"] as? String
      picks.append(id)
      // packages/mobile's NativeMenu marks the chosen item with a checkmark image (`selected`); an
      // item may carry its own SF Symbol (`icon`).
      let symbol = (it["selected"] as? Bool) == true ? "checkmark" : it["icon"] as? String
      let image = symbol.flatMap { UIImage(systemName: $0) }
      let action = UIAction(title: label, image: image, attributes: (it["destructive"] as? Bool) == true ? .destructive : []) { [weak self] _ in self?.answer(id) }
      if (it["enabled"] as? Bool) == false { action.attributes.insert(.disabled) }
      if (it["checked"] as? Bool) == true { action.state = .on }
      groups[groups.count - 1].append(action)
    }
    let runs = groups.filter { !$0.isEmpty }
    if runs.count == 1 { return runs[0] }
    return runs.map { UIMenu(options: .displayInline, children: $0) }
  }

  func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration, suggestedActions: [UIMenuElement]) -> UIMenu? {
    menu
  }

  func editMenuInteraction(_ interaction: UIEditMenuInteraction, willDismissMenuFor configuration: UIEditMenuConfiguration, animator: UIEditMenuInteractionAnimating) {
    // A pick runs its action after the menu starts closing; answer null only if none came.
    animator.addCompletion { [weak self] in
      guard let self, self.pending != nil else { return }
      self.answer(nil)
    }
  }
}

/// The invisible button a `rect` menu opens from: says when its menu has closed, picked or not.
final class MenuAnchor: UIButton {
  /// The menu started closing (`willEndFor`); `onEnd` follows when UIKit's animator completes.
  var onClosing: (() -> Void)?
  var onEnd: (() -> Void)?
  var revealed = false
  var released = false
  /// What the menu grows out of and goes back into: the drawn button as it was, so nothing stays
  /// behind in its place (UIKit would only dim the button's own content).
  var preview: UIView?

  private func targeted() -> UITargetedPreview? {
    guard let preview else { return nil }
    preview.frame = bounds
    let p = UIPreviewParameters()
    p.backgroundColor = .clear
    p.visiblePath = UIBezierPath(roundedRect: bounds, cornerRadius: min(bounds.height / 2, 16))
    return UITargetedPreview(view: preview, parameters: p, target: UIPreviewTarget(container: self, center: CGPoint(x: bounds.midX, y: bounds.midY)))
  }
  override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, previewForHighlightingMenuWithConfiguration configuration: UIContextMenuConfiguration) -> UITargetedPreview? {
    targeted() ?? super.contextMenuInteraction(interaction, previewForHighlightingMenuWithConfiguration: configuration)
  }
  override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, previewForDismissingMenuWithConfiguration configuration: UIContextMenuConfiguration) -> UITargetedPreview? {
    targeted() ?? super.contextMenuInteraction(interaction, previewForDismissingMenuWithConfiguration: configuration)
  }
  override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willEndFor configuration: UIContextMenuConfiguration, animator: UIContextMenuInteractionAnimating?) {
    super.contextMenuInteraction(interaction, willEndFor: configuration, animator: animator)
    onClosing?()
    if let animator {
      animator.addCompletion { [weak self] in self?.onEnd?() }
    } else {
      onEnd?()
    }
  }
}
