import Foundation

/// The app's end of the share extension (ios/Extensions/StellaShareExtension): what was shared to
/// Stella from another app waits in the App Group (ios/Shared/ShareHandoff.swift) until a composer
/// has taken it (`ui/phone/ShareInbox.tsx`). Two steps, so a share is never lost on the way:
/// `share.take` answers the oldest waiting share as `{id, text, paths, failed, total, noSpace}`
/// (`{id, unreadable}` when its manifest can't be read; null when none waits), its files copied
/// into the picked files' staging (Pickers.stagingRoot, where the add button's picks wait until
/// sent; images made small enough to send as picked photos are, `PickedImages`), and leaves it in
/// the App Group; `share.ack {shareId}` deletes it once the composer has it whole. A take that's
/// never acknowledged (no composer after all, the app ended, a file that couldn't be copied) is
/// answered again the next time, into the same staging folder, copying only what the last one
/// didn't. `share.discard {shareId}` deletes a share the user gave up on, with its staged copies;
/// nothing else deletes a share. `phone.share` tells TS one arrived: the extension opening the app
/// (`stella-rune://share`), or the app coming to the front.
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
    case "share.discard":
      let id = m["shareId"] as? String ?? ""
      queue.async {
        let done = Self.discard(id)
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
        // The extension moves a share into place only once its manifest is written, so one that
        // can't be read now (a read error, a damaged file) still holds what was shared: it's
        // answered as stuck and stays until the user retries or discards it.
        return ["id": id, "unreadable": true]
      }
      // Its own staging folder, kept across takes: each file is staged once, whole (built aside
      // and renamed into place), so a take after one that failed part-way (the phone out of space)
      // copies only what's missing, and the paths it answers are the same every time.
      let staged = Self.staged(id)
      var paths: [String] = []
      var failed = 0
      var noSpace = false
      for (index, file) in manifest.files.enumerated() {
        let dir = staged.appendingPathComponent("\(index)", isDirectory: true)
        if let done = Self.stagedFile(in: dir) {
          paths.append(done.path)
          continue
        }
        let src = share.appendingPathComponent((file.name as NSString).lastPathComponent)
        guard fm.fileExists(atPath: src.path) else { failed += 1; continue }
        // Each in a folder of its own, as picks are, under the name it was shared with.
        let part = staged.appendingPathComponent(".\(index)-part", isDirectory: true)
        try? fm.removeItem(at: part)
        try? fm.removeItem(at: dir)
        do {
          try fm.createDirectory(at: part, withIntermediateDirectories: true)
          let base = Self.displayName(file.name)
          let made: URL
          if file.image, let fitted = PickedImages.fit(src, into: part, base: base) {
            made = fitted
          } else {
            made = part.appendingPathComponent(base).appendingPathExtension(src.pathExtension)
            try fm.copyItem(at: src, to: made)
          }
          try fm.moveItem(at: part, to: dir)
          paths.append(dir.appendingPathComponent(made.lastPathComponent).path)
        } catch {
          try? fm.removeItem(at: part)
          failed += 1
          if Self.outOfSpace(error) { noSpace = true }
        }
      }
      let text = manifest.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      return ["id": id, "text": text, "paths": paths, "failed": failed, "total": manifest.files.count, "noSpace": noSpace]
    }
    return nil
  }

  private static func staged(_ id: String) -> URL {
    Pickers.stagingRoot.appendingPathComponent("share-\(id)", isDirectory: true)
  }

  /// The file a take already staged in `dir`, if one did.
  private static func stagedFile(in dir: URL) -> URL? {
    let entries = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.isRegularFileKey])) ?? []
    return entries.first { !$0.lastPathComponent.hasPrefix(".") && (try? $0.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true }
  }

  private static func outOfSpace(_ error: Error) -> Bool {
    let ns = error as NSError
    if ns.domain == NSCocoaErrorDomain && ns.code == NSFileWriteOutOfSpaceError { return true }
    if ns.domain == NSPOSIXErrorDomain && ns.code == Int(ENOSPC) { return true }
    if let under = ns.userInfo[NSUnderlyingErrorKey] as? Error { return outOfSpace(under) }
    return false
  }

  /// Deletes a share the user gave up on (one that couldn't be taken whole), and its staged copies.
  private static func discard(_ id: String) -> Bool {
    guard Self.validId(id) else { return false }
    guard Self.remove(id) else { return false }
    try? FileManager.default.removeItem(at: Self.staged(id))
    return true
  }

  private static func validId(_ id: String) -> Bool { !id.isEmpty && !id.hasPrefix(".") && !id.contains("/") }

  /// Deletes a share the composer has taken; its staged copies stay for the draft.
  private static func acknowledge(_ id: String) -> Bool {
    guard Self.validId(id) else { return false }
    return Self.remove(id)
  }

  /// Takes a share out of the inbox whole: renamed aside first (a hidden `.part-` folder, which
  /// `take` never answers and the extension prunes), so a delete that fails part-way never leaves
  /// a share with some of its files, or without its manifest. False when it's still waiting.
  private static func remove(_ id: String) -> Bool {
    guard let inbox = ShareHandoff.inbox else { return false }
    let fm = FileManager.default
    let share = inbox.appendingPathComponent(id, isDirectory: true)
    guard fm.fileExists(atPath: share.path) else { return true }
    let aside = inbox.appendingPathComponent("\(ShareHandoff.partPrefix)gone-\(id)", isDirectory: true)
    try? fm.removeItem(at: aside)
    guard (try? fm.moveItem(at: share, to: aside)) != nil else { return false }
    try? fm.removeItem(at: aside)
    return true
  }
  /// The extension writes `<n>-<name>.<ext>` (its order, then the name it was shared with).
  private static func displayName(_ file: String) -> String {
    let stem = (file as NSString).deletingPathExtension
    guard let dash = stem.firstIndex(of: "-"), stem[..<dash].allSatisfy(\.isNumber) else { return stem }
    let rest = String(stem[stem.index(after: dash)...])
    return rest.isEmpty ? stem : rest
  }
}
