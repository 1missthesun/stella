import CryptoKit
import Foundation
import UIKit

/// Over-the-air JS updates: a newer `app.js` (and its assets) without a new binary, so a UI fix
/// ships in minutes. What runs is always either the baked bundle in the app or one OTA bundle that
/// was signed by us, built for this exact native side, and checked byte for byte:
///   - `ota-base.json` (beside the baked app.js, from scripts/ota.ts `base`) names this binary's
///     native ABI (a fingerprint of the engine, this shell and the fonts), the baked bundle's
///     jsVersion and the channel (`production` / `development`) it reads.
///   - `check()` reads `https://dl.stella.sh/mobile-ota/<channel>/ios/<abi>.json`, a manifest signed
///     with a key this binary trusts (ECDSA P-256), and takes it only when it is for this platform,
///     channel and ABI, newer than anything taken before, and not a bundle that already failed here.
///     Its files are downloaded, each checked against its SHA-256 and size, into a staging folder
///     renamed into place in one step; the next launch runs it.
///   - Every launch of an OTA bundle is on trial until its UI is on screen and has stayed up for
///     `settle` seconds: a throw while the bundle evaluates, a failed start or render error
///     (`bundle.failed` from js/entry.ts), or no UI within `window` seconds in the foreground sets
///     the bundle aside for good and starts the baked bundle in its place at once. A launch that
///     dies in the foreground before that (a crash, a hang the system kills) counts the same at the
///     next launch.
/// A rollback is a signed manifest with no bundle: the next launch runs the baked one.
final class Ota {
  static let shared = Ota()

  struct File: Codable, Equatable { let path: String; let sha256: String; let size: Int }
  /// A bundle to run (nil `bundleId`: the baked one).
  struct Entry: Codable { let bundleId: String?; let jsVersion: Int; let files: [File]; let commit: String? }
  struct Manifest: Decodable {
    let format: Int
    let platform: String
    let channel: String
    let abi: String
    let jsVersion: Int
    let bundleId: String?
    let files: [File]
    let commit: String?
  }
  struct Base: Decodable { let abi: String; let jsVersion: Int; let channel: String; let commit: String? }
  struct State: Codable {
    var abi: String
    var bakedVersion: Int
    /// What launches run (nil: the baked bundle).
    var current: Entry?
    /// Taken by `check()`, run from the next launch.
    var next: Entry?
    /// The newest manifest taken: one that isn't newer is ignored.
    var floor: Int
    /// Bundles that failed on this phone, never run again.
    var bad: [String]
    /// The OTA bundle on screen and not yet proven: still set at the next launch means that run died.
    var inFlight: String?
    var lastCheck: Double
  }

  /// The keys manifests may be signed with, by channel (scripts/ota.ts `TRUSTED`). A development
  /// key only counts in development builds, so nothing signed for testing reaches a store build.
  private static let keys: [(id: String, channel: String, spki: String)] = {
    var k: [(String, String, String)] = [
      ("prod-2026-12", "production", "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE2+EfOoC/rqmFpyuBMhobkgDACr1tGIpdjD5/blWuJE/dLqrm8i1bsZOTW2q000wrMFYIpwcovL/fXGhUh+Yzog=="),
    ]
    #if STELLA_DEV
    k.append(("dev-2026-12", "development", "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEMEP76tb7DIUvly/H4sTwT28TN4Rfc423jbt3ZOYt64R7QJCkNO8UvtAtrTx2eeJMYeWIFPuJUKDENTXArzETKA=="))
    #endif
    return k
  }()

  private let fm = FileManager.default
  private let root: URL = {
    let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return support.appendingPathComponent("stella-ota", isDirectory: true)
  }()
  private var stateURL: URL { root.appendingPathComponent("state.json") }
  private var bundlesURL: URL { root.appendingPathComponent("bundles", isDirectory: true) }
  private let queue = DispatchQueue(label: "stella.ota", qos: .utility)
  private let lock = NSLock()
  private var base: Base?
  private var state: State?

  /// The bundle this run started (nil: the baked one) and how its trial goes.
  private(set) var running: Entry?
  private var trialOver = false
  private var watchdog: DispatchWorkItem?
  private var settleItem: DispatchWorkItem?
  /// Starts the baked bundle in place of a failed OTA one (App.reload).
  var fallBack: ((String) -> Void)?

  private let settings = App.launchSettings
  /// Seconds an OTA bundle has, in the foreground, to put its UI on screen.
  private lazy var window: TimeInterval = Double(settings["STELLA_OTA_WATCHDOG_S"] ?? "") ?? 10
  /// Seconds its UI must then stay up before the bundle counts as good for this launch.
  private lazy var settle: TimeInterval = Double(settings["STELLA_OTA_SETTLE_S"] ?? "") ?? 2
  /// Where pointers and files come from (development builds may point at a local server).
  private lazy var server: String = (settings["STELLA_OTA_BASE"] ?? "https://dl.stella.sh").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
  private var enabled: Bool { settings["STELLA_OTA"] != "0" }

  // MARK: launch

  /// Which app.js this launch runs: the folder it is in, what the JS hears about it (`env.ota`),
  /// and (for an OTA bundle already read for SHA-256 verification) its verified `app.js` bytes so
  /// `JSRuntime` doesn't read it from disk a second time.
  func launchBundle() -> (dir: URL, info: [String: Any], appJsData: Data?) {
    let baked = Bundle.main.resourceURL!
    guard let base = readBase() else {
      AppLog.shared.write("info", "ota: no ota-base.json in this build; running the baked bundle")
      return (baked, [:], nil)
    }
    self.base = base
    var info: [String: Any] = ["source": "baked", "jsVersion": base.jsVersion, "abi": base.abi, "channel": base.channel]
    guard enabled, base.channel != "none" else { return (baked, info, nil) }
    // Coming back to the app looks again (at most every 30 min), once this run's UI is up.
    PhoneScreen.observe(.active) { [weak self] in
      guard let self, App.shared.firstContentMs > 0, self.running == nil || self.trialOver else { return }
      self.check()
    }
    lock.lock()
    defer { lock.unlock() }
    var (s, dirty) = loadState(base)
    if let f = s.inFlight {
      // The last run of it died on screen before its UI was up for long.
      AppLog.shared.write("error", "ota: bundle \(f.prefix(12)) didn't survive its last launch; setting it aside")
      s.bad.append(f)
      s.inFlight = nil
      if s.current?.bundleId == f { s.current = nil }
      dirty = true
    }
    if let n = s.next {
      s.next = nil
      s.current = n.bundleId == nil ? nil : n
      dirty = true
    }
    if let c = s.current, let id = c.bundleId, s.bad.contains(id) || c.jsVersion <= base.jsVersion {
      s.current = nil
      dirty = true
    }
    if let c = s.current, let id = c.bundleId {
      let dir = bundlesURL.appendingPathComponent(id, isDirectory: true)
      let check = verifyAndReadAppJs(c.files, in: dir)
      if let problem = check.problem {
        AppLog.shared.write("error", "ota: bundle \(id.prefix(12)) on disk is damaged (\(problem)); running the baked bundle")
        try? fm.removeItem(at: dir)
        s.current = nil
        dirty = true
      } else if let appJsData = check.appJsData {
        // On trial from when the phone's screen shows it (`started`): a launch for the car screen
        // alone has no UI to judge it by.
        running = c
        if dirty { save(s) }
        let keep = keepSet(s)
        queue.async { [weak self] in self?.collectGarbage(keeping: keep) }
        info["source"] = "ota"
        info["jsVersion"] = c.jsVersion
        info["bundleId"] = id
        AppLog.shared.write("info", "ota: running bundle \(id.prefix(12)) (jsVersion \(c.jsVersion), baked \(base.jsVersion), abi \(base.abi))")
        return (dir, info, appJsData)
      } else {
        AppLog.shared.write("error", "ota: bundle \(id.prefix(12)) has no app.js; running the baked bundle")
        try? fm.removeItem(at: dir)
        s.current = nil
        dirty = true
      }
    }
    if dirty { save(s) }
    let keep = keepSet(s)
    queue.async { [weak self] in self?.collectGarbage(keeping: keep) }
    AppLog.shared.write("info", "ota: running the baked bundle (jsVersion \(base.jsVersion), abi \(base.abi), channel \(base.channel))")
    return (baked, info, nil)
  }

  /// Re-verifies the currently running OTA bundle before an in-process reload (`App.reload(baked: false)`),
  /// returning its verified `app.js` bytes or nil if damaged (so the caller falls back to baked).
  func verifiedRunningAppJs() -> Data? {
    lock.lock()
    let c = running
    lock.unlock()
    guard let c, let id = c.bundleId else { return nil }
    let dir = bundlesURL.appendingPathComponent(id, isDirectory: true)
    let check = verifyAndReadAppJs(c.files, in: dir)
    if let problem = check.problem {
      AppLog.shared.write("error", "ota: reload of bundle \(id.prefix(12)) failed verification (\(problem)); falling back to baked")
      return nil
    }
    return check.appJsData
  }

  /// The JS has started (main thread, at launch, before any screen): an OTA bundle's trial runs
  /// while the phone's screen shows the app, from its scene coming to the front.
  func started() {
    guard running != nil else { return }
    PhoneScreen.observe(.background) { [weak self] in self?.paused() }
    PhoneScreen.observe(.foreground) { [weak self] in self?.resumed() }
    if PhoneScreen.inFront { resumed() }
  }

  /// The bundle threw while it evaluated (JSRuntime, on the JS thread).
  func evaluationThrew(_ message: String) {
    DispatchQueue.main.async { self.failed("it threw while starting: \(message)") }
  }

  /// js/entry.ts saw the app fail to start or render (`bundle.failed`).
  func bundleFailed(_ m: [String: Any]) {
    failed("\(m["reason"] as? String ?? "failed"): \(m["message"] as? String ?? "")")
  }

  /// The UI is drawn on screen: once it stays up for `settle`, this launch of the bundle is good.
  func contentVisible() {
    guard running != nil, !trialOver, settleItem == nil else { return }
    let item = DispatchWorkItem { [weak self] in self?.passed() }
    settleItem = item
    DispatchQueue.main.asyncAfter(deadline: .now() + settle, execute: item)
  }

  private func armWatchdog() {
    watchdog?.cancel()
    guard running != nil, !trialOver else { return }
    let item = DispatchWorkItem { [weak self] in
      guard let self, !self.trialOver, self.settleItem == nil else { return }
      self.failed("its UI wasn't on screen \(Int(self.window)) s after it started")
    }
    watchdog = item
    DispatchQueue.main.asyncAfter(deadline: .now() + window, execute: item)
  }

  /// Off screen before the trial ended: neither a pass nor a failure. A kill in the background
  /// isn't the bundle's doing, so it no longer counts against it; back on screen, the clock restarts.
  private func paused() {
    guard let id = running?.bundleId, !trialOver else { return }
    watchdog?.cancel()
    settleItem?.cancel()
    settleItem = nil
    update { if $0.inFlight == id { $0.inFlight = nil } }
  }

  private func resumed() {
    guard let id = running?.bundleId, !trialOver else { return }
    update { $0.inFlight = id }
    armWatchdog()
    if App.shared.firstContentMs > 0 { contentVisible() }
  }

  private func passed() {
    guard let id = running?.bundleId, !trialOver else { return }
    trialOver = true
    watchdog?.cancel()
    update { if $0.inFlight == id { $0.inFlight = nil } }
    AppLog.shared.write("info", "ota: bundle \(id.prefix(12)) is up and running")
    queue.asyncAfter(deadline: .now() + 2) { [weak self] in self?.check(force: true) }
  }

  private func failed(_ why: String) {
    guard let id = running?.bundleId, !trialOver else {
      AppLog.shared.write("warn", "ota: the running bundle reported a failure (\(why.prefix(200))); it is the baked one, so it stays")
      return
    }
    trialOver = true
    watchdog?.cancel()
    settleItem?.cancel()
    AppLog.shared.write("error", "ota: bundle \(id.prefix(12)) failed (\(why.prefix(300))); setting it aside for good and starting the baked bundle")
    update {
      if !$0.bad.contains(id) { $0.bad.append(id) }
      $0.inFlight = nil
      if $0.current?.bundleId == id { $0.current = nil }
      if $0.next?.bundleId == id { $0.next = nil }
    }
    running = nil
    fallBack?(why)
  }

  // MARK: checking for a newer bundle

  /// Reads the channel's pointer for this ABI and stages what it names. At most every 30 min
  /// unless `force` (after a launch's trial, a development build); runs on its own queue.
  func check(force: Bool = false) {
    queue.async { [weak self] in self?.checkNow(force: force) }
  }

  private func checkNow(force: Bool) {
    guard enabled, let base, base.channel != "none" else { return }
    lock.lock()
    let last = state?.lastCheck ?? 0
    lock.unlock()
    #if STELLA_DEV
    let every: Double = 0
    #else
    let every: Double = 30 * 60
    #endif
    if !force, Date().timeIntervalSince1970 - last < every { return }
    update { $0.lastCheck = Date().timeIntervalSince1970 }
    // A key per minute: the CDN keeps a pointer (and a 404 from before the first publish for an
    // ABI) for a while, and the pointer is the one file that changes.
    let minute = Int(Date().timeIntervalSince1970 / 60)
    let url = URL(string: "\(server)/mobile-ota/\(base.channel)/ios/\(base.abi).json?m=\(minute)")!
    guard let data = fetch(url) else { return }
    guard let manifest = accept(pointer: data, base: base) else { return }
    lock.lock()
    let s = state!
    lock.unlock()
    if let id = manifest.bundleId, s.bad.contains(id) {
      AppLog.shared.write("info", "ota: the newest bundle \(id.prefix(12)) was set aside before; staying on what runs")
      return
    }
    if manifest.jsVersion <= s.floor || (manifest.bundleId != nil && manifest.jsVersion <= base.jsVersion) {
      AppLog.shared.write("info", "ota: up to date (newest jsVersion \(manifest.jsVersion))")
      return
    }
    if manifest.bundleId == nil {
      AppLog.shared.write("info", "ota: rollback to the baked bundle from the next launch (manifest \(manifest.jsVersion))")
      update {
        $0.next = Entry(bundleId: nil, jsVersion: manifest.jsVersion, files: [], commit: manifest.commit)
        $0.floor = manifest.jsVersion
      }
      return
    }
    guard let id = manifest.bundleId else { return }
    if manifest.jsVersion <= base.jsVersion { return }
    if stage(manifest, id: id) {
      update {
        $0.next = Entry(bundleId: id, jsVersion: manifest.jsVersion, files: manifest.files, commit: manifest.commit)
        $0.floor = manifest.jsVersion
      }
      AppLog.shared.write("info", "ota: bundle \(id.prefix(12)) (jsVersion \(manifest.jsVersion)) is staged for the next launch")
      lock.lock()
      let keep = state.map { keepSet($0) } ?? Set<String>()
      lock.unlock()
      collectGarbage(keeping: keep)
    }
  }

  /// The manifest of a pointer `{manifest, signature, keyId}`, if a trusted key signed exactly its text and it is for this binary.
  private func accept(pointer data: Data, base: Base) -> Manifest? {
    guard let p = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let text = p["manifest"] as? String, let sig64 = p["signature"] as? String, let keyId = p["keyId"] as? String else {
      AppLog.shared.write("warn", "ota: the pointer isn't one")
      return nil
    }
    guard let key = Self.keys.first(where: { $0.id == keyId && $0.channel == base.channel }),
          let spki = Data(base64Encoded: key.spki), let pub = try? P256.Signing.PublicKey(derRepresentation: spki),
          let sigData = Data(base64Encoded: sig64), let sig = try? P256.Signing.ECDSASignature(derRepresentation: sigData),
          pub.isValidSignature(sig, for: Data(text.utf8)) else {
      AppLog.shared.write("error", "ota: the manifest's signature doesn't verify with a key this build trusts (\(keyId)); ignoring it")
      return nil
    }
    guard let m = try? JSONDecoder().decode(Manifest.self, from: Data(text.utf8)) else {
      AppLog.shared.write("error", "ota: the signed manifest can't be read")
      return nil
    }
    guard m.format == 1, m.platform == "ios", m.channel == base.channel, m.abi == base.abi else {
      AppLog.shared.write("error", "ota: the signed manifest is for \(m.platform)/\(m.channel)/\(m.abi), not this binary")
      return nil
    }
    if m.bundleId != nil {
      let id = Self.hex(SHA256.hash(data: Data(m.files.map { "\($0.path)\u{0}\($0.sha256)\n" }.joined().utf8)))
      guard id == m.bundleId, m.files.contains(where: { $0.path == "app.js" }), m.files.allSatisfy({ Self.safe($0.path) && $0.sha256.count == 64 && $0.size >= 0 }) else {
        AppLog.shared.write("error", "ota: the signed manifest's file list is malformed")
        return nil
      }
    }
    return m
  }

  /// Downloads a manifest's files into a staging folder, checks each, then moves the folder into place.
  private func stage(_ m: Manifest, id: String) -> Bool {
    let staging = root.appendingPathComponent("staging-\(id)", isDirectory: true)
    let dest = bundlesURL.appendingPathComponent(id, isDirectory: true)
    if verify(m.files, in: dest) == nil { return true }
    try? fm.removeItem(at: staging)
    defer { try? fm.removeItem(at: staging) }
    do {
      try fm.createDirectory(at: staging, withIntermediateDirectories: true)
      for f in m.files {
        guard let data = fetch(URL(string: "\(server)/mobile-ota/files/\(f.sha256)")!) else { return false }
        guard data.count == f.size, Self.hex(SHA256.hash(data: data)) == f.sha256 else {
          AppLog.shared.write("error", "ota: \(f.path) doesn't match its manifest (size or SHA-256); not staging \(id.prefix(12))")
          return false
        }
        let to = staging.appendingPathComponent(f.path)
        try fm.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: to, options: .atomic)
      }
      // What is now on disk, read back.
      if let problem = verify(m.files, in: staging) {
        AppLog.shared.write("error", "ota: the staged files don't read back (\(problem))")
        return false
      }
      try fm.createDirectory(at: bundlesURL, withIntermediateDirectories: true)
      try? fm.removeItem(at: dest)
      try fm.moveItem(at: staging, to: dest)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      var rootURL = root
      try? rootURL.setResourceValues(values)
      return true
    } catch {
      AppLog.shared.write("error", "ota: staging \(id.prefix(12)) failed: \(error.localizedDescription)")
      return false
    }
  }

  private func fetch(_ url: URL) -> Data? {
    var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
    req.httpShouldHandleCookies = false
    let done = DispatchSemaphore(value: 0)
    var out: Data?
    let task = URLSession(configuration: .ephemeral).dataTask(with: req) { data, response, error in
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      if status == 200 { out = data } else if status != 404 {
        AppLog.shared.write("warn", "ota: \(url.lastPathComponent) → \(status) \(error?.localizedDescription ?? "")")
      }
      done.signal()
    }
    task.resume()
    done.wait()
    return out
  }

  // MARK: state

  private func readBase() -> Base? {
    guard let data = try? Data(contentsOf: Bundle.main.resourceURL!.appendingPathComponent("ota-base.json")) else { return nil }
    return try? JSONDecoder().decode(Base.self, from: data)
  }

  /// The saved state, or a fresh one when this binary's native side differs (an app update: no
  /// bundle built for the old one may run on it). Second tuple element is true when state needs saving.
  private func loadState(_ base: Base) -> (State, Bool) {
    if let data = try? Data(contentsOf: stateURL), var s = try? JSONDecoder().decode(State.self, from: data), s.abi == base.abi {
      var dirty = false
      if s.bakedVersion != base.jsVersion {
        s.bakedVersion = base.jsVersion
        s.floor = max(s.floor, base.jsVersion)
        dirty = true
      }
      state = s
      return (s, dirty)
    }
    try? fm.removeItem(at: root)
    let s = State(abi: base.abi, bakedVersion: base.jsVersion, current: nil, next: nil, floor: base.jsVersion, bad: [], inFlight: nil, lastCheck: 0)
    state = s
    return (s, true)
  }

  private func save(_ s: State) {
    state = s
    try? fm.createDirectory(at: root, withIntermediateDirectories: true)
    if let data = try? JSONEncoder().encode(s) { try? data.write(to: stateURL, options: .atomic) }
  }

  private func update(_ change: (inout State) -> Void) {
    lock.lock()
    defer { lock.unlock() }
    guard var s = state else { return }
    change(&s)
    save(s)
  }

  /// Must be called while holding `lock` so `running` and `s` are captured atomically.
  private func keepSet(_ s: State) -> Set<String> {
    Set([s.current?.bundleId, s.next?.bundleId, running?.bundleId].compactMap { $0 })
  }

  /// Bundle folders nothing names any more, and staging left by a run that stopped midway (called
  /// only on `queue`, serialized with `stage()`, using an immutable keep-set captured under `lock`).
  private func collectGarbage(keeping keep: Set<String>) {
    for name in (try? fm.contentsOfDirectory(atPath: bundlesURL.path)) ?? [] where !keep.contains(name) {
      try? fm.removeItem(at: bundlesURL.appendingPathComponent(name))
    }
    for name in (try? fm.contentsOfDirectory(atPath: root.path)) ?? [] where name.hasPrefix("staging-") {
      try? fm.removeItem(at: root.appendingPathComponent(name))
    }
  }

  /// nil when every file is there with its size and SHA-256, else what isn't.
  private func verify(_ files: [File], in dir: URL) -> String? {
    verifyAndReadAppJs(files, in: dir).problem
  }

  /// Verifies every file's size and SHA-256 and returns the verified `app.js` bytes so launch
  /// doesn't read the OTA bundle from disk a second time.
  private func verifyAndReadAppJs(_ files: [File], in dir: URL) -> (problem: String?, appJsData: Data?) {
    var appJs: Data?
    for f in files {
      guard Self.safe(f.path), let data = try? Data(contentsOf: dir.appendingPathComponent(f.path)) else { return ("\(f.path) is missing", nil) }
      if data.count != f.size || Self.hex(SHA256.hash(data: data)) != f.sha256 { return ("\(f.path) differs", nil) }
      if f.path == "app.js" { appJs = data }
    }
    if files.isEmpty { return ("no files", nil) }
    if appJs == nil { return ("app.js is missing", nil) }
    return (nil, appJs)
  }

  /// `app.js` or a file under `assets/`, never outside the bundle's folder.
  private static func safe(_ path: String) -> Bool {
    if path == "app.js" { return true }
    guard path.hasPrefix("assets/"), !path.contains(".."), !path.hasPrefix("/"), !path.contains("//") else { return false }
    return path.allSatisfy { $0.isLetter || $0.isNumber || "._-/".contains($0) } && path.unicodeScalars.allSatisfy(\.isASCII)
  }

  private static func hex<D: Sequence>(_ digest: D) -> String where D.Element == UInt8 {
    digest.map { String(format: "%02x", $0) }.joined()
  }
}
