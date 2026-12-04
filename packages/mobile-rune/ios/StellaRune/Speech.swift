import AVFoundation
import UIKit

/// Replies read aloud: an `AVPlayer` on the backend's read-aloud stream (`tts.prepare`'s HLS
/// playlist, which grows as the voice is made) or on an audio file, as the React Native app's
/// expo-audio player was. It plays out of sight and through a car's speakers (UIBackgroundModes
/// audio), ducking other apps' sound while it speaks.
///
/// `tts.play {key, url|path}` starts one (stopping the last); `tts.stop {key?}` stops it.
/// Progress comes back as `phone.tts {key, kind}`: `playing` once its sound is moving, then
/// `ended`, `stopped` or `failed` (with `message`). A stream that stalls or errors is opened again
/// where it stopped, a few times, before it fails.
final class Speech: NSObject {
  static let shared = Speech()

  private var player: AVPlayer?
  private var key: String?
  private var source: URL?
  private var started = false
  private var lastTime: Double = 0
  private var progressAt: CFTimeInterval = 0
  private var expected: Double = 0
  private var startRetries = 0
  private var recoverAttempts = 0
  private var attachGen = 0
  private var timeObserver: Any?
  private var statusObservation: NSKeyValueObservation?
  private var itemObservers: [NSObjectProtocol] = []
  private var watchdog: Timer?
  private var startTimer: Timer?

  private static let startTimeout: TimeInterval = 8
  private static let stallTimeout: CFTimeInterval = 6
  private static let maxStartRetries = 3
  private static let maxRecoverAttempts = 4
  /// A stream that says it finished this far short of its length stopped early.
  private static let prematureEnd: Double = 1.5

  func handle(_ m: [String: Any]) -> Bool {
    switch m["cmd"] as? String {
    case "tts.play":
      play(m)
    case "tts.stop":
      let k = m["key"] as? String
      if k == nil || k == key { finish("stopped") }
    default:
      return false
    }
    return true
  }

  private func play(_ m: [String: Any]) {
    finish("stopped")
    guard let k = m["key"] as? String else { return }
    let url: URL? = (m["url"] as? String).flatMap(URL.init(string:)) ?? (m["path"] as? String).map { URL(fileURLWithPath: $0) }
    guard let url else {
      PhoneRequests.event("tts", ["key": k, "kind": "failed", "message": "Nothing to play."])
      return
    }
    key = k
    source = url
    started = false
    lastTime = 0
    expected = 0
    startRetries = 0
    recoverAttempts = 0
    Mic.shared.forSpeech { [weak self] ok in
      guard let self, self.key == k else { return }
      guard ok else {
        self.finish("failed", message: "The audio session couldn't start.")
        return
      }
      self.attach(at: 0)
      self.watchdog = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in self?.checkStall() }
    }
  }

  private func attach(at: Double) {
    guard let url = source else { return }
    detachPlayer()
    attachGen += 1
    let gen = attachGen
    progressAt = CACurrentMediaTime()
    let item = AVPlayerItem(url: url)
    item.preferredForwardBufferDuration = 1
    let p = AVPlayer(playerItem: item)
    p.automaticallyWaitsToMinimizeStalling = true
    player = p
    startTimer = Timer.scheduledTimer(withTimeInterval: Self.startTimeout, repeats: false) { [weak self] _ in
      guard let self, self.attachGen == gen, self.lastTime <= at + 0.01 else { return }
      self.retry("didn't start")
    }
    statusObservation = item.observe(\.status, options: [.new]) { [weak self] item, _ in
      DispatchQueue.main.async {
        guard let self, self.attachGen == gen else { return }
        switch item.status {
        case .readyToPlay:
          if at > 0.25 {
            p.seek(to: CMTime(seconds: at, preferredTimescale: 600)) { _ in p.play() }
          }
        case .failed:
          self.retry(item.error?.localizedDescription ?? "failed")
        default:
          break
        }
      }
    }
    let nc = NotificationCenter.default
    itemObservers.append(nc.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
      guard let self, self.attachGen == gen else { return }
      if !self.started || (self.expected > 0 && self.lastTime < self.expected - Self.prematureEnd) {
        self.retry("ended early")
      } else {
        self.finish("ended")
      }
    })
    itemObservers.append(nc.addObserver(forName: AVPlayerItem.failedToPlayToEndTimeNotification, object: item, queue: .main) { [weak self] n in
      guard let self, self.attachGen == gen else { return }
      self.retry((n.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error)?.localizedDescription ?? "stopped")
    })
    timeObserver = p.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 4), queue: .main) { [weak self] time in
      guard let self, self.attachGen == gen else { return }
      let d = item.duration.seconds
      if d.isFinite, d > self.expected { self.expected = d }
      let t = time.seconds
      guard t.isFinite, t > self.lastTime + 0.01 else { return }
      self.lastTime = t
      self.progressAt = CACurrentMediaTime()
      self.startTimer?.invalidate()
      self.startTimer = nil
      if !self.started {
        self.started = true
        AppLog.shared.write("info", "[tts] playing")
        if let k = self.key { PhoneRequests.event("tts", ["key": k, "kind": "playing"]) }
      }
    }
    if at <= 0.25 { p.play() }
  }

  /// A stream that stopped moving for a while (the network dropped under it) is opened again.
  private func checkStall() {
    guard player != nil, started, CACurrentMediaTime() - progressAt > Self.stallTimeout else { return }
    retry("stalled")
  }

  private func retry(_ why: String) {
    guard key != nil else { return }
    if started {
      guard recoverAttempts < Self.maxRecoverAttempts else { return finish("failed", message: why) }
      recoverAttempts += 1
    } else {
      guard startRetries < Self.maxStartRetries else { return finish("failed", message: why) }
      startRetries += 1
    }
    AppLog.shared.write("warn", "[tts] \(why); opening it again at \(String(format: "%.1f", lastTime)) s")
    detachPlayer()
    let at = lastTime
    let k = key
    DispatchQueue.main.asyncAfter(deadline: .now() + (started ? 0.7 : 0.5)) { [weak self] in
      guard let self, self.key == k else { return }
      self.attach(at: at)
    }
  }

  private func detachPlayer() {
    attachGen += 1
    startTimer?.invalidate()
    startTimer = nil
    statusObservation = nil
    for o in itemObservers { NotificationCenter.default.removeObserver(o) }
    itemObservers.removeAll()
    if let p = player {
      if let o = timeObserver { p.removeTimeObserver(o) }
      p.pause()
      p.replaceCurrentItem(with: nil)
    }
    timeObserver = nil
    player = nil
  }

  private func finish(_ kind: String, message: String? = nil) {
    guard let k = key else { return }
    key = nil
    source = nil
    watchdog?.invalidate()
    watchdog = nil
    detachPlayer()
    Mic.shared.speechDone()
    AppLog.shared.write(kind == "failed" ? "warn" : "info", "[tts] \(kind) at \(String(format: "%.1f", lastTime)) s\(message.map { ": \($0)" } ?? "")")
    var ev: [String: Any] = ["key": k, "kind": kind]
    if let message { ev["message"] = message }
    PhoneRequests.event("tts", ev)
  }
}
