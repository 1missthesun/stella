import Foundation

/// The app's end of the share extension (ios/Extensions/StellaShareExtension): what was shared to
/// Stella from another app waits in the App Group (ios/Shared/ShareHandoff.swift) until a composer
/// has taken it (`ui/phone/ShareInbox.tsx`). Two steps, so a share is never lost on the way:
/// `share.take` answers the oldest waiting share as `{id, text, paths, failed}` (null when none
/// waits), its files copied into the picked files' staging (Pickers.stagingRoot, where the add
/// button's picks wait until sent; images made small enough to send as picked photos are,
/// `PickedImages`), and leaves it in the App Group; `share.ack {shareId}` deletes it once the
/// composer has it. A take that's never acknowledged (no composer after all, the app ended) is
/// answered again the next time, into the same staging folder. `phone.share` tells TS one
/// arrived: the extension opening the app (`stella-rune://share`), or the app coming to the front.
/// Without an App Group (the com.stella.rune TestFlight build, which has no share extension)
/// nothing ever waits.
final class ShareInbox {
  static let shared = ShareInbox()
  private let queue = DispatchQueue(label: "stella.share-inbox", qos: .userInitiated)

  func handle(_ m: [String: Any]) -> Bool {
    switch m["cmd"] as? String {
    case "share.take":
      queue.async {
        let taken = Self.take()
        DispatchQueue.main.async { PhoneRequests.reply(m, taken ?? NSNull()) }
      }
    case "share.ack":
      let id = m["shareId"] as? String ?? ""
      queue.async {
        let done = Self.acknowledge(id)
        DispatchQueue.main.async { PhoneRequests.reply(m, done) }
      }
    default:
      return false
    }
    return true
  }

  /// A share may be waiting: TS asks for it (`share.take`) when its composer can take one.
  func nudge() {
    queue.async {
      guard Self.waiting() else { return }
      DispatchQueue.main.async { PhoneRequests.event("share", [:]) }
    }
  }

  private static func shares() -> [URL] {
    guard let inbox = ShareHandoff.inbox else { return [] }
    let entries = (try? FileManager.default.contentsOfDirectory(at: inbox, includingPropertiesForKeys: nil)) ?? []
    return entries.filter { !$0.lastPathComponent.hasPrefix(".") }.sorted { $0.lastPathComponent < $1.lastPathComponent }
  }

  private static func waiting() -> Bool { !shares().isEmpty }

  private static func take() -> [String: Any]? {
    let fm = FileManager.default
    for share in shares() {
      let id = share.lastPathComponent
      guard let data = try? Data(contentsOf: share.appendingPathComponent(ShareHandoff.manifestName)),
            let manifest = try? JSONDecoder().decode(ShareHandoff.Manifest.self, from: data)
      else {
        // The extension moves a share into place only once its manifest is written: one without
        // a readable manifest can never be taken.
        try? fm.removeItem(at: share)
        continue
      }
      // Its own staging folder, emptied first: a take that was never acknowledged left its copies here.
      let staged = Pickers.stagingRoot.appendingPathComponent("share-\(id)", isDirectory: true)
      try? fm.removeItem(at: staged)
      var paths: [String] = []
      var failed = 0
      for (index, file) in manifest.files.enumerated() {
        let src = share.appendingPathComponent((file.name as NSString).lastPathComponent)
        guard fm.fileExists(atPath: src.path) else { failed += 1; continue }
        // Each in a folder of its own, as picks are, under the name it was shared with.
        let dir = staged.appendingPathComponent("\(index)", isDirectory: true)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let base = Self.displayName(file.name)
        if file.image, let fitted = PickedImages.fit(src, into: dir, base: base) {
          paths.append(fitted.path)
          continue
        }
        let dest = dir.appendingPathComponent(base).appendingPathExtension(src.pathExtension)
        if (try? fm.copyItem(at: src, to: dest)) != nil {
          paths.append(dest.path)
        } else {
          try? fm.removeItem(at: dir)
          failed += 1
        }
      }
      let text = manifest.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      return ["id": id, "text": text, "paths": paths, "failed": failed]
    }
    return nil
  }

  /// Deletes a share the composer has taken; its staged copies stay for the draft.
  private static func acknowledge(_ id: String) -> Bool {
    guard let inbox = ShareHandoff.inbox, !id.isEmpty, !id.hasPrefix("."), !id.contains("/") else { return false }
    let share = inbox.appendingPathComponent(id, isDirectory: true)
    guard FileManager.default.fileExists(atPath: share.path) else { return true }
    return (try? FileManager.default.removeItem(at: share)) != nil
  }

  /// The extension writes `<n>-<name>.<ext>` (its order, then the name it was shared with).
  private static func displayName(_ file: String) -> String {
    let stem = (file as NSString).deletingPathExtension
    guard let dash = stem.firstIndex(of: "-"), stem[..<dash].allSatisfy(\.isNumber) else { return stem }
    let rest = String(stem[stem.index(after: dash)...])
    return rest.isEmpty ? stem : rest
  }
}
