import AVFoundation
import MediaPlayer
import UIKit

/// Every `<audio>` element on the phone plays here, driven straight from the JS
/// (js/audio-host.ts: `{cmd:"playback", op, n, …}`), so Music, the media tab, chat's voice tiles and
/// a View's audio all behave alike, and keep working while the engine draws nothing:
///
/// - they keep playing with the app in the background or the phone locked (UIBackgroundModes
///   audio, and the session in `.playback` without mixing, which also makes Stella the app the
///   lock screen's controls belong to);
/// - the lock screen, Control Center, headphones and the car show the clip (`nowPlaying` prop:
///   title, artist, album, artwork; else the file's name) and play, pause, seek and skip it —
///   ±15 s, or next/previous when the UI wired them (`playback.actions` from
///   desktop-rune/ui/shell/media-session.ts, phone version in js/replace);
/// - a call or another app's sound pauses it, and it resumes when iOS says it should unless it was
///   paused or its headphones went meanwhile; unplugged headphones pause it; dictation, a reply read
///   aloud and live voice pause it, and it won't play over a recording or a call.
///
/// One clip plays at a time. The JS hears `phone.media` events: `state` (the player's state, when
/// it changes and every half second while it plays), `ended`, `next`, `previous`, and `play` /
/// `pause` when something outside the app (the lock screen, a call) changed it. Main thread.
final class Playback {
  static let shared = Playback()

  private final class Item {
    var n: Int
    var target: String?
    let src: String
    let player: AVPlayer
    var looping = false
    var now: [String: Any]?
    var observers: [NSKeyValueObservation] = []
    var tokens: [NSObjectProtocol] = []
    var timeObserver: Any?
    /// Counts releases, so a release's delayed stop doesn't act on a later one (or on an adoption).
    var releaseGen = 0
    var released = false
    var error: String?
    /// Playing as far as the person is concerned: set by play, cleared by any pause.
    var wants = false
    /// It has played: it holds the audio session (and the lock screen) from then on.
    var acquired = false
    init(n: Int, target: String?, src: String, player: AVPlayer) {
      self.n = n
      self.target = target
      self.src = src
      self.player = player
    }
    var advancing: Bool { player.timeControlStatus == .playing }
  }

  private var items: [Int: Item] = [:]
  /// The clip the system's controls show and act on: the one that last started.
  private weak var currentRef: Item?
  private var current: Item? { currentRef }
  /// What the UI lets the system's controls do per element (`playback.actions`).
  private var actions: [String: (next: Bool, previous: Bool)] = [:]
  /// Clips a call or another app's sound paused, to resume when iOS says to.
  private var interrupted: Set<ObjectIdentifier> = []
  private var commandsReady = false
  private var artworkKey: String?
  /// Keeps the app running a little after a clip ends in the background, so the UI can start the
  /// next one (Music) before iOS suspends it.
  private var gap: UIBackgroundTaskIdentifier = .invalid
  private static let releaseGrace: TimeInterval = 1.5
  private static let gapSeconds: TimeInterval = 25
  private static let skip: Double = 15

  private init() {
    let nc = NotificationCenter.default
    nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] n in
      self?.interruption(n)
    }
    nc.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] n in
      guard let self, (n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt) == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue else { return }
      // Headphones or a car went away: stop rather than play out loud, now or after a call.
      for item in self.items.values where item.wants || item.advancing || self.interrupted.contains(ObjectIdentifier(item)) {
        self.pause(item)
        self.event("pause", item)
      }
      self.interrupted.removeAll()
    }
  }

  /// A clip has played and is still loaded: the session stays Stella's, so the lock screen can
  /// resume it, and the idle microphone doesn't take the session over or hand it back.
  var holdsSession: Bool { items.values.contains { $0.acquired && !$0.released } }

  /// Dictation, a reply read aloud or a live call is starting.
  func pauseAll() {
    for item in items.values where item.wants || item.advancing || interrupted.contains(ObjectIdentifier(item)) {
      pause(item)
      event("pause", item)
    }
    interrupted.removeAll()
  }

  func handle(_ m: [String: Any]) -> Bool {
    switch m["cmd"] as? String {
    case "playback.actions":
      if let target = m["target"] as? String {
        let next = m["next"] as? Bool ?? false
        let previous = m["previous"] as? Bool ?? false
        if next || previous { actions[target] = (next, previous) } else { actions.removeValue(forKey: target) }
        if let c = current, c.target == target { refreshCommands() }
      }
      return true
    case "playback":
      command(m)
      return true
    default:
      return false
    }
  }

  private func command(_ m: [String: Any]) {
    let op = m["op"] as? String ?? ""
    if op == "reset" {
      for item in Array(items.values) { stop(item) }
      return
    }
    guard let n = (m["n"] as? NSNumber)?.intValue else { return }
    switch op {
    case "load": load(n, m)
    case "update":
      guard let item = items[n] else { return }
      apply(item, m)
    case "play": items[n].map(play)
    case "pause":
      guard let item = items[n] else { return }
      pause(item)
      report(item)
    case "seek":
      guard let item = items[n] else { return }
      seek(item, to: (m["time"] as? NSNumber)?.doubleValue ?? 0)
    case "release":
      guard let item = items[n], !item.released else { return }
      item.released = true
      item.releaseGen += 1
      let gen = item.releaseGen
      DispatchQueue.main.asyncAfter(deadline: .now() + Self.releaseGrace) { [weak self, weak item] in
        guard let self, let item, item.released, item.releaseGen == gen else { return }
        self.stop(item)
      }
    default: break
    }
  }

  private func load(_ n: Int, _ m: [String: Any]) {
    guard let src = m["src"] as? String, let url = Self.url(src) else { return }
    if let old = items[n] { stop(old) }
    // The same clip's element came back (a remount): it keeps its player, and keeps playing.
    if let kept = items.values.first(where: { $0.released && $0.src == src }) {
      items.removeValue(forKey: kept.n)
      kept.n = n
      kept.released = false
      kept.releaseGen += 1
      items[n] = kept
      apply(kept, m)
      report(kept)
      return
    }
    let player = AVPlayer(playerItem: AVPlayerItem(url: url))
    player.automaticallyWaitsToMinimizeStalling = true
    let item = Item(n: n, target: nil, src: src, player: player)
    items[n] = item
    apply(item, m)
    observe(item)
    if m["autoplay"] as? Bool == true { play(item) }
    report(item)
  }

  private func apply(_ item: Item, _ m: [String: Any]) {
    let target = m["target"] as? String
    let retarget = target != item.target
    item.target = target
    item.player.isMuted = m["muted"] as? Bool ?? false
    item.player.volume = (m["volume"] as? NSNumber)?.floatValue ?? 1
    item.looping = m["loop"] as? Bool ?? false
    let now = m["now"] as? [String: Any]
    let changed = (now as NSDictionary?) != (item.now as NSDictionary?)
    item.now = now
    if item === current {
      if changed { nowPlaying(item) }
      if retarget { refreshCommands() }
    }
  }

  private func observe(_ item: Item) {
    item.observers.append(item.player.observe(\.timeControlStatus, options: [.new]) { [weak self, weak item] _, _ in
      DispatchQueue.main.async {
        guard let self, let item else { return }
        self.report(item)
        if item === self.current { self.nowPlaying(item) }
      }
    })
    if let playerItem = item.player.currentItem {
      item.observers.append(playerItem.observe(\.status, options: [.new]) { [weak self, weak item] p, _ in
        DispatchQueue.main.async {
          guard let self, let item else { return }
          if p.status == .failed { item.error = p.error?.localizedDescription ?? "This audio can't be played." }
          self.report(item)
          if item === self.current { self.nowPlaying(item) }
        }
      })
      item.observers.append(playerItem.observe(\.duration, options: [.new]) { [weak self, weak item] _, _ in
        DispatchQueue.main.async {
          guard let self, let item else { return }
          self.report(item)
          if item === self.current { self.nowPlaying(item) }
        }
      })
      let nc = NotificationCenter.default
      item.tokens.append(nc.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: playerItem, queue: .main) { [weak self, weak item] _ in
        guard let self, let item else { return }
        if item.looping {
          item.player.seek(to: .zero)
          item.player.play()
          return
        }
        item.wants = false
        self.holdGap()
        self.report(item, ended: true)
        if item === self.current { self.nowPlaying(item) }
        self.event("ended", item)
      })
      item.tokens.append(nc.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: playerItem, queue: .main) { [weak self, weak item] n in
        guard let self, let item else { return }
        item.error = (n.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error)?.localizedDescription ?? "The audio stopped."
        item.wants = false
        self.report(item)
      })
    }
    // Every half second of the clip while it plays; the JS moves its clock on between reports.
    item.timeObserver = item.player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.5, preferredTimescale: 600), queue: .main) { [weak self, weak item] _ in
      guard let self, let item, item.advancing else { return }
      self.report(item)
    }
  }

  private func play(_ item: Item) {
    // A recording or a live call owns the session: a clip never plays over it.
    if Mic.shared.isRecording || Mic.shared.isHeldForVoice {
      item.wants = false
      report(item)
      return
    }
    if Mic.shared.isSpeaking { _ = Speech.shared.handle(["cmd": "tts.stop"]) }
    for other in items.values where other !== item && (other.wants || other.advancing) {
      pause(other)
      event("pause", other)
    }
    interrupted.removeAll()
    item.wants = true
    item.acquired = true
    item.error = nil
    currentRef = item
    endGap()
    setUpCommands()
    refreshCommands()
    Mic.shared.forMedia { [weak self, weak item] ok in
      guard let self, let item, self.items[item.n] === item, item.wants else { return }
      guard ok else {
        item.wants = false
        self.report(item)
        return
      }
      if let d = Self.seconds(item.player.currentItem?.duration), item.player.currentTime().seconds >= d - 0.05 {
        item.player.seek(to: .zero)
      }
      item.player.play()
      self.nowPlaying(item)
      self.report(item)
    }
  }

  private func pause(_ item: Item) {
    item.wants = false
    interrupted.remove(ObjectIdentifier(item))
    item.player.pause()
  }

  private func seek(_ item: Item, to time: Double) {
    item.player.seek(to: CMTime(seconds: max(0, time), preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self, weak item] _ in
      DispatchQueue.main.async {
        guard let self, let item else { return }
        self.report(item)
        if item === self.current { self.nowPlaying(item) }
      }
    }
  }

  private func stop(_ item: Item) {
    pause(item)
    item.released = true
    item.observers.forEach { $0.invalidate() }
    item.observers.removeAll()
    item.tokens.forEach { NotificationCenter.default.removeObserver($0) }
    item.tokens.removeAll()
    if let t = item.timeObserver { item.player.removeTimeObserver(t) }
    item.timeObserver = nil
    item.player.replaceCurrentItem(with: nil)
    if items[item.n] === item { items.removeValue(forKey: item.n) }
    if item === current {
      currentRef = nil
      MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
      artworkKey = nil
      refreshCommands()
    }
    if !holdsSession { Mic.shared.mediaDone() }
  }

  private func holdGap() {
    guard gap == .invalid, UIApplication.shared.applicationState != .active else { return }
    gap = UIApplication.shared.beginBackgroundTask(withName: "stella.playback.next") { [weak self] in self?.endGap() }
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.gapSeconds) { [weak self] in self?.endGap() }
  }

  private func endGap() {
    guard gap != .invalid else { return }
    UIApplication.shared.endBackgroundTask(gap)
    gap = .invalid
  }

  // MARK: Reports

  private func report(_ item: Item, ended: Bool = false) {
    let duration = Self.seconds(item.player.currentItem?.duration)
    var time = item.player.currentTime().seconds
    if !time.isFinite { time = 0 }
    if ended, let d = duration { time = d }
    let ranges: [[Double]] = (item.player.currentItem?.loadedTimeRanges ?? []).compactMap {
      let r = $0.timeRangeValue
      let a = r.start.seconds, b = (r.start + r.duration).seconds
      return a.isFinite && b.isFinite ? [a, b] : nil
    }
    let playing = !ended && (item.wants || item.advancing)
    let m: [String: Any] = [
      "t": "phone.media", "kind": "state", "n": item.n, "target": item.target ?? NSNull(),
      "time": time, "duration": duration ?? NSNull(), "playing": playing, "advancing": !ended && item.advancing,
      "buffered": ranges, "error": item.error ?? NSNull(),
    ]
    deliver(m)
  }

  /// `ended`, `next`, `previous`, or `play` / `pause` that came from outside the app.
  private func event(_ kind: String, _ item: Item) {
    deliver(["t": "phone.media", "kind": kind, "n": item.n, "target": item.target ?? NSNull()])
    if kind == "play" || kind == "pause" { report(item) }
  }

  private func deliver(_ m: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: m), let line = String(data: data, encoding: .utf8) else { return }
    App.shared.js.deliver(line: line)
  }

  // MARK: The system's controls

  private func nowPlaying(_ item: Item) {
    let now = item.now ?? [:]
    let title = (now["title"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? Self.name(of: item.src)
    let elapsed = item.player.currentTime().seconds
    var info: [String: Any] = [
      MPMediaItemPropertyTitle: title,
      MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
      MPNowPlayingInfoPropertyElapsedPlaybackTime: elapsed.isFinite ? max(0, elapsed) : 0,
      MPNowPlayingInfoPropertyPlaybackRate: item.advancing ? 1.0 : 0.0,
      MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
    ]
    info[MPMediaItemPropertyArtist] = (now["artist"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "Stella"
    if let a = now["album"] as? String, !a.isEmpty { info[MPMediaItemPropertyAlbumTitle] = a }
    if let d = Self.seconds(item.player.currentItem?.duration) { info[MPMediaItemPropertyPlaybackDuration] = d }
    let center = MPNowPlayingInfoCenter.default()
    let art = now["artwork"] as? String
    if let art, art == artworkKey, let kept = center.nowPlayingInfo?[MPMediaItemPropertyArtwork] { info[MPMediaItemPropertyArtwork] = kept }
    center.nowPlayingInfo = info
    if let art, art != artworkKey {
      artworkKey = art
      loadArtwork(art) { [weak self, weak item] image in
        guard let self, let item, item === self.current, self.artworkKey == art, let image else { return }
        var info = center.nowPlayingInfo ?? [:]
        info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
        center.nowPlayingInfo = info
      }
    } else if art == nil {
      artworkKey = nil
    }
  }

  private func loadArtwork(_ src: String, done: @escaping (UIImage?) -> Void) {
    guard let url = Self.url(src) else { return done(nil) }
    if url.isFileURL { return done(UIImage(contentsOfFile: url.path)) }
    URLSession.shared.dataTask(with: url) { data, _, _ in
      let image = data.flatMap(UIImage.init(data:))
      DispatchQueue.main.async { done(image) }
    }.resume()
  }

  private func setUpCommands() {
    guard !commandsReady else { return }
    commandsReady = true
    let c = MPRemoteCommandCenter.shared()
    c.playCommand.addTarget { [weak self] _ in
      guard let self, let item = self.current else { return .noActionableNowPlayingItem }
      self.play(item)
      self.event("play", item)
      return .success
    }
    c.pauseCommand.addTarget { [weak self] _ in
      guard let self, let item = self.current else { return .noActionableNowPlayingItem }
      self.pause(item)
      self.event("pause", item)
      return .success
    }
    c.togglePlayPauseCommand.addTarget { [weak self] _ in
      guard let self, let item = self.current else { return .noActionableNowPlayingItem }
      if item.wants || item.advancing {
        self.pause(item)
        self.event("pause", item)
      } else {
        self.play(item)
        self.event("play", item)
      }
      return .success
    }
    c.changePlaybackPositionCommand.addTarget { [weak self] e in
      guard let self, let item = self.current, let e = e as? MPChangePlaybackPositionCommandEvent else { return .noActionableNowPlayingItem }
      self.seek(item, to: e.positionTime)
      return .success
    }
    c.skipForwardCommand.preferredIntervals = [NSNumber(value: Self.skip)]
    c.skipBackwardCommand.preferredIntervals = [NSNumber(value: Self.skip)]
    c.skipForwardCommand.addTarget { [weak self] _ in
      guard let self, let item = self.current else { return .noActionableNowPlayingItem }
      self.seek(item, to: item.player.currentTime().seconds + Self.skip)
      return .success
    }
    c.skipBackwardCommand.addTarget { [weak self] _ in
      guard let self, let item = self.current else { return .noActionableNowPlayingItem }
      self.seek(item, to: item.player.currentTime().seconds - Self.skip)
      return .success
    }
    c.nextTrackCommand.addTarget { [weak self] _ in
      guard let self, let item = self.current else { return .noActionableNowPlayingItem }
      self.event("next", item)
      return .success
    }
    c.previousTrackCommand.addTarget { [weak self] _ in
      guard let self, let item = self.current else { return .noActionableNowPlayingItem }
      self.event("previous", item)
      return .success
    }
  }

  /// Next/previous when the UI wired them, else ±15 s (an hour-long talk wants those).
  private func refreshCommands() {
    guard commandsReady else { return }
    let c = MPRemoteCommandCenter.shared()
    let has = current != nil
    let a = current?.target.flatMap { actions[$0] }
    let tracks = a != nil
    c.playCommand.isEnabled = has
    c.pauseCommand.isEnabled = has
    c.togglePlayPauseCommand.isEnabled = has
    c.changePlaybackPositionCommand.isEnabled = has
    c.nextTrackCommand.isEnabled = has && a?.next == true
    c.previousTrackCommand.isEnabled = has && a?.previous == true
    c.skipForwardCommand.isEnabled = has && !tracks
    c.skipBackwardCommand.isEnabled = has && !tracks
  }

  // MARK: Interruptions

  private func interruption(_ n: Notification) {
    guard let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt, let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
    switch type {
    case .began:
      // A late notice of an interruption from while the app was suspended isn't a new one.
      if (n.userInfo?[AVAudioSessionInterruptionReasonKey] as? UInt) == AVAudioSession.InterruptionReason.appWasSuspended.rawValue { return }
      // iOS pauses the players itself; what they were meant to be doing is what may come back.
      let playing = items.values.filter { $0.wants }
      guard !playing.isEmpty else { return }
      for item in playing {
        pause(item)
        event("pause", item)
      }
      interrupted = Set(playing.map { ObjectIdentifier($0) })
    case .ended:
      let resume = items.values.filter { interrupted.contains(ObjectIdentifier($0)) && !$0.released }
      interrupted.removeAll()
      let options = AVAudioSession.InterruptionOptions(rawValue: n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
      guard options.contains(.shouldResume) else { return }
      for item in resume {
        play(item)
        event("play", item)
      }
    @unknown default:
      break
    }
  }

  // MARK: Helpers

  private static func url(_ src: String) -> URL? {
    if src.hasPrefix("http://") || src.hasPrefix("https://") || src.hasPrefix("file://") { return URL(string: src) }
    return URL(fileURLWithPath: src)
  }

  private static func seconds(_ t: CMTime?) -> Double? {
    guard let t, t.isNumeric else { return nil }
    let s = t.seconds
    return s.isFinite && s > 0 ? s : nil
  }

  /// A clip's name from its path or link: the file name without its extension.
  private static func name(of src: String) -> String {
    let u = url(src)
    let last = (u?.lastPathComponent ?? src).removingPercentEncoding ?? src
    let base = (last as NSString).deletingPathExtension
    return base.isEmpty ? "Audio" : base
  }
}