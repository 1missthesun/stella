import Foundation

/// The app's end of the share extension (ios/Extensions/StellaShareExtension): what was shared to
/// Stella from another app waits in the App Group (ios/Shared/ShareHandoff.swift) until the
/// composer takes it (`ui/phone/share-inbox.ts`). `share.take` moves every waiting share into the
/// picked files' staging (Pickers.stagingRoot, where the add button's picks wait until sent), images
/// made small enough to send as picked photos are (`PickedImages`), deletes it from the App Group and
/// answers `{text, paths, failed}` (null when nothing waits). `phone.share` tells TS one arrived:
/// the extension opening the app (`stella-rune://share`), or the app coming to the front.
/// Without an App Group (the com.stella.rune TestFlight build, which has no share extension)
/// nothing ever waits.
final class ShareInbox {
  static let shared = ShareInbox()
  private let queue = DispatchQueue(label: "stella.share-inbox", qos: .userInitiated)

  func handle(_ m: [String: Any]) -> Bool {
    guard m["cmd"] as? String == "share.take" else { return false }
    queue.async {
      let taken = Self.take()
      DispatchQueue.main.async { PhoneRequests.reply(m, taken ?? NSNull()) }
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
    var texts: [String] = []
    var paths: [String] = []
    var failed = 0
    for share in shares() {
      defer { try? fm.removeItem(at: share) }
      guard let data = try? Data(contentsOf: share.appendingPathComponent(ShareHandoff.manifestName)),
            let manifest = try? JSONDecoder().decode(ShareHandoff.Manifest.self, from: data)
      else { continue }
      if let text = manifest.text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty { texts.append(text) }
      for file in manifest.files {
        let src = share.appendingPathComponent((file.name as NSString).lastPathComponent)
        guard fm.fileExists(atPath: src.path) else { failed += 1; continue }
        // Each in a folder of its own, as picks are, under the name it was shared with.
        let dir = Pickers.stagingRoot.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let base = Self.displayName(file.name)
        if file.image, let fitted = PickedImages.fit(src, into: dir, base: base) {
          paths.append(fitted.path)
          continue
        }
        let dest = dir.appendingPathComponent(base).appendingPathExtension(src.pathExtension)
        if (try? fm.moveItem(at: src, to: dest)) != nil {
          paths.append(dest.path)
        } else {
          try? fm.removeItem(at: dir)
          failed += 1
        }
      }
    }
    guard !texts.isEmpty || !paths.isEmpty || failed > 0 else { return nil }
    return ["text": texts.joined(separator: "\n"), "paths": paths, "failed": failed]
  }

  /// The extension writes `<n>-<name>.<ext>` (its order, then the name it was shared with).
  private static func displayName(_ file: String) -> String {
    let stem = (file as NSString).deletingPathExtension
    guard let dash = stem.firstIndex(of: "-"), stem[..<dash].allSatisfy(\.isNumber) else { return stem }
    let rest = String(stem[stem.index(after: dash)...])
    return rest.isEmpty ? stem : rest
  }
}
