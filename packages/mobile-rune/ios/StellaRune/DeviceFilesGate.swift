import Foundation

/// The JPEGs the phone draws into an account's caches (`media.videoPoster`, `media.thumbnail`) carry
/// that account's files token (desktop-rune's device-files-generation, as `token`). Leaving the
/// account (`media.retire {token}`, ui/servers/account-files.ts) retires it: a writer still running
/// then (a poster the JS stopped waiting for after its timeout, a Quick Look picture) commits nothing.
/// The check and the write share one lock, so once `media.retire` is answered no write under that
/// token is under way or can start, and the JS sweeps its folders knowing nothing more lands there.
final class DeviceFilesGate {
  static let shared = DeviceFilesGate()
  private let lock = NSLock()
  private var retired = Set<String>()

  func handle(_ m: [String: Any]) -> Bool {
    guard m["cmd"] as? String == "media.retire" else { return false }
    if let token = m["token"] as? String {
      lock.lock()
      retired.insert(token)
      lock.unlock()
    }
    PhoneRequests.reply(m, [:])
    return true
  }

  /// Writes `data` to `url` (atomically, creating its folder) unless `token` has been retired.
  func write(_ data: Data, to url: URL, token: String?) throws {
    lock.lock()
    defer { lock.unlock() }
    if let token, retired.contains(token) { throw CocoaError(.userCancelled) }
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try data.write(to: url, options: .atomic)
  }
}