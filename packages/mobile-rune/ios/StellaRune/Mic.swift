import AVFoundation
import QuartzCore
import UIKit

/// Dictation's microphone: AVAudioEngine's input, converted to the 16 kHz mono s16le frames
/// desktop dictation records (the desktop's `mic` events, per generation). `mic.start` answers
/// once the engine runs (after the permission prompt the first time) or with why it can't;
/// audio then arrives as `phone.mic {gen, kind:"audio", pcm}` (base64), and `mic.stop` ends
/// the generation with `kind:"ended"`.
///
/// As packages/mobile's prewarmed recorder: while the app is active and the microphone allowed,
/// the session is set up and the engine prepared ahead of the tap, so a tap only starts it.
/// Every AVAudioSession / AVAudioEngine call runs on `queue`, never the main thread the app
/// draws on. A recording keeps going in the background (UIBackgroundModes audio) until it's
/// stopped, as the React Native app's does.
final class Mic {
  static let shared = Mic()
  /// Created lazily on `queue` inside `prepare()`, never on the main thread during launch.
  private var engineStorage: AVAudioEngine?
  private var engine: AVAudioEngine {
    if let e = engineStorage { return e }
    let e = AVAudioEngine()
    engineStorage = e
    return e
  }
  private let queue = DispatchQueue(label: "stella.mic", qos: .userInteractive)
  private let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
  // packages/mobile's PREWARMED_RECORDING_OPTIONS: A2DP keeps Bluetooth headphones on their
  // full-quality output (HFP would switch the route, slowly, and drop it to call quality).
  private let options: AVAudioSession.CategoryOptions = [.mixWithOthers, .defaultToSpeaker, .allowBluetoothA2DP]
  // Main thread.
  private var gen = 0
  private var running = false
  /// True while the microphone is actively recording dictation (main thread).
  var isRecording: Bool { running }
  private var live = false
  private var observers: [NSObjectProtocol] = []
  /// A live voice call (VoicePeer) owns the microphone and the session meanwhile.
  private var heldForVoice = false
  /// Defer automatic `didBecomeActive` prewarm until after the first launch has settled (App.swift
  /// calls `prewarm()` 1.5 s after the first frame), so CoreAudio setup never contends with cold launch.
  private var launchSettled = false
  // `queue`.
  private var prepared = false
  private var converter: AVAudioConverter?
  // The generation tap frames belong to (0 drops them); the audio thread reads it.
  private let lock = NSLock()
  private var tapGen = 0
  /// Host time of a `mic.stop` still waiting for the tap to deliver what was said before it (0: none).
  private var stopAt: UInt64 = 0
  #if STELLA_DEV
  /// Dev builds can stand a recording in for the room (`STELLA_MIC_FILE`): the engine still
  /// captures, and its frames are swapped for the file's at the same pace.
  private var stand: (samples: [Int16], at: Int)?
  #endif

  private init() {
    let nc = NotificationCenter.default
    nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
      guard let self, self.launchSettled else { return }
      self.prewarm()
    }
    nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
      guard let self, !self.running else { return }
      self.queue.async { self.release() }
    }
    // Another part of iOS reset or reconfigured the session: prepare again before the next tap.
    nc.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
      guard let self else { return }
      self.queue.async { self.prepared = false }
    }
  }

  /// Called at launch so the app-active observer exists before the first `didBecomeActive`.
  /// Media (`<audio>`, `<video>`) plays through the ringer switch from the start, as the React
  /// Native app's (expo-audio `playsInSilentMode`); dictation's playAndRecord does too.
  func setUp() {
    queue.async {
      let session = AVAudioSession.sharedInstance()
      if session.category != .playAndRecord { try? session.setCategory(.playback, mode: .default) }
    }
  }

  func handle(_ m: [String: Any]) -> Bool {
    switch m["cmd"] as? String {
    case "mic.start":
      start(m, gen: (m["gen"] as? NSNumber)?.intValue ?? 0)
    case "mic.stop":
      stop(gen: (m["gen"] as? NSNumber)?.intValue ?? 0)
      PhoneRequests.reply(m, nil)
    case "mic.permission":
      PhoneRequests.reply(m, ["status": Mic.permission()])
    case "mic.prewarm":
      prewarm()
    default:
      return false
    }
    return true
  }

  static func permission() -> String {
    switch AVAudioApplication.shared.recordPermission {
    case .granted: return "granted"
    case .denied: return "denied"
    default: return "undetermined"
    }
  }

  /// Sets the session up and prepares the engine while nothing records (never asks for the
  /// microphone: that waits for the first tap).
  func prewarm() {
    launchSettled = true
    guard !running, !heldForVoice, UIApplication.shared.applicationState == .active, AVAudioApplication.shared.recordPermission == .granted else { return }
    queue.async { try? self.prepare() }
  }

  #if STELLA_DEV
  /// The prepared session and engine let go while nothing records (the driver's `mic?warm=0`).
  func letGo() {
    guard !running else { return }
    queue.async { self.release() }
  }
  #endif

  /// Live voice takes the microphone (`true`): dictation stops and hands the session back, and
  /// warms up again once the call is over (`false`).
  func holdForVoice(_ held: Bool) {
    guard held != heldForVoice else { return }
    heldForVoice = held
    if held {
      if running { finish(reason: "ended") }
      queue.async { self.release() }
    } else {
      prewarm()
    }
  }

  private func start(_ m: [String: Any], gen: Int) {
    if running { finish(reason: "ended") }
    self.gen = gen
    let begin = {
      self.queue.async {
        do {
          let t0 = CACurrentMediaTime()
          let wasPrepared = self.prepared
          try self.prepare()
          #if STELLA_DEV
          self.stand?.at = 0
          #endif
          self.setTapGen(gen)
          try self.engine.start()
          Mic.log("started in \(Mic.ms(since: t0)) ms (\(wasPrepared ? "prewarmed" : "cold"))")
          DispatchQueue.main.async {
            // A newer start owns the running engine now.
            guard self.gen == gen else { return PhoneRequests.fail(m, "Another dictation started.", code: "superseded") }
            self.began()
            PhoneRequests.reply(m, ["sampleRate": 16_000])
          }
        } catch {
          self.setTapGen(0)
          self.release()
          DispatchQueue.main.async {
            PhoneRequests.fail(m, "The microphone could not be opened: \(error.localizedDescription)", code: self.gen == gen ? "failed" : "superseded")
          }
        }
      }
    }
    if AVAudioApplication.shared.recordPermission == .granted { return begin() }
    AVAudioApplication.requestRecordPermission { granted in
      DispatchQueue.main.async {
        guard self.gen == gen else { return PhoneRequests.fail(m, "Another dictation started.", code: "superseded") }
        guard granted else {
          return PhoneRequests.fail(m, "Stella can't use the microphone. Turn it on in Settings › Stella.", code: "denied")
        }
        begin()
      }
    }
  }

  /// `queue`: the session in the dictation category and active, the input tapped and the engine
  /// prepared. Runs once until something undoes it.
  private func prepare() throws {
    let session = AVAudioSession.sharedInstance()
    if prepared, session.category == .playAndRecord { return }
    let t0 = CACurrentMediaTime()
    defer { Mic.log("prepared in \(Mic.ms(since: t0)) ms") }
    if prepared { release() }
    try session.setCategory(.playAndRecord, mode: .default, options: options)
    try session.setActive(true)
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else {
      throw NSError(domain: "StellaMic", code: 1, userInfo: [NSLocalizedDescriptionKey: "There's no microphone."])
    }
    converter = AVAudioConverter(from: format, to: target)
    input.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buffer, when in
      self?.frame(buffer, when: when)
    }
    #if STELLA_DEV
    stand = nil
    if let path = ProcessInfo.processInfo.environment["STELLA_MIC_FILE"], let samples = Mic.readFile(path) {
      stand = (samples, 0)
    }
    #endif
    engine.prepare()
    prepared = true
  }

  /// `queue`: the engine stopped, still prepared for the next tap.
  private func idle() {
    setTapGen(0)
    guard prepared else { return }
    engine.stop()
    engine.prepare()
  }

  /// `queue`: everything undone and the session handed back to other apps.
  private func release() {
    setTapGen(0)
    if prepared {
      engine.inputNode.removeTap(onBus: 0)
      engine.stop()
      engine.reset()
    }
    prepared = false
    converter = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  private static func ms(since t0: CFTimeInterval) -> Int { Int(((CACurrentMediaTime() - t0) * 1000).rounded()) }

  private static func log(_ line: String) {
    DispatchQueue.main.async { AppLog.shared.write("info", "[mic] \(line)") }
  }

  private func setTapGen(_ g: Int) {
    lock.lock()
    tapGen = g
    stopAt = 0
    lock.unlock()
  }

  /// Main thread: the engine runs for `gen`.
  private func began() {
    running = true
    live = false
    // packages/mobile keeps the screen awake while it records (`keepAwake`).
    UIApplication.shared.isIdleTimerDisabled = true
    observers.append(NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] n in
      guard let self, self.running, (n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.began.rawValue else { return }
      self.finish(reason: "failed", message: "The microphone was interrupted.")
    })
  }

  /// One tap buffer → 16 kHz mono s16le → TS. Runs on the audio thread.
  private func frame(_ buffer: AVAudioPCMBuffer, when: AVAudioTime) {
    lock.lock()
    let g = tapGen
    let stopping = stopAt
    lock.unlock()
    // Once a buffer reaches the stop, everything said before it is in hand: end after sending it.
    let lastFrameAt = when.isHostTimeValid
      ? when.hostTime + AVAudioTime.hostTime(forSeconds: Double(buffer.frameLength) / buffer.format.sampleRate)
      : mach_absolute_time()
    let covers = stopping != 0 && lastFrameAt >= stopping
    defer {
      if covers {
        DispatchQueue.main.async {
          guard self.running, g == self.gen else { return }
          self.finish(reason: "ended")
        }
      }
    }
    guard g != 0, let converter else { return }
    let ratio = target.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio + 32)
    guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
    var fed = false
    var error: NSError?
    converter.convert(to: out, error: &error) { _, status in
      if fed { status.pointee = .noDataNow; return nil }
      fed = true
      status.pointee = .haveData
      return buffer
    }
    guard error == nil, out.frameLength > 0, let ch = out.int16ChannelData else { return }
    var data = Data(bytes: ch[0], count: Int(out.frameLength) * 2)
    #if STELLA_DEV
    if var s = stand {
      let n = Int(out.frameLength)
      var chunk = [Int16](repeating: 0, count: n)
      for i in 0..<n where s.at + i < s.samples.count { chunk[i] = s.samples[s.at + i] }
      s.at += n
      stand = s
      data = chunk.withUnsafeBufferPointer { Data(buffer: $0) }
    }
    #endif
    let pcm = data.base64EncodedString()
    DispatchQueue.main.async {
      guard self.running, g == self.gen else { return }
      if !self.live {
        self.live = true
        PhoneRequests.event("mic", ["gen": g, "kind": "live"])
      }
      PhoneRequests.event("mic", ["gen": g, "kind": "audio", "pcm": pcm])
    }
  }

  /// The tap still holds what was said just before the stop (it hands buffers over ~40–100 ms at a
  /// time), so the capture ends with the first buffer that reaches the stop, or after 250 ms.
  private func stop(gen g: Int) {
    guard running, g == gen else { return }
    lock.lock()
    let tapping = tapGen == g
    if tapping, stopAt == 0 { stopAt = mach_absolute_time() }
    lock.unlock()
    guard tapping, live else { return finish(reason: "ended") }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
      guard self.running, g == self.gen else { return }
      self.finish(reason: "ended")
    }
  }

  private func finish(reason: String, message: String? = nil) {
    let g = gen
    for o in observers { NotificationCenter.default.removeObserver(o) }
    observers = []
    let wasRunning = running
    running = false
    UIApplication.shared.isIdleTimerDisabled = false
    // Ready for the next tap while the app is in front; handed back to other apps otherwise.
    let inFront = UIApplication.shared.applicationState == .active
    queue.async {
      if wasRunning, inFront { self.idle() } else { self.release() }
    }
    if wasRunning { Mic.log("\(reason)") }
    var ev: [String: Any] = ["gen": g, "kind": reason]
    if let message { ev["message"] = message }
    PhoneRequests.event("mic", ev)
  }

  #if STELLA_DEV
  /// A WAV or other audio file as 16 kHz mono s16le.
  private static func readFile(_ path: String) -> [Int16]? {
    guard let file = try? AVAudioFile(forReading: URL(fileURLWithPath: path)),
          let src = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
          (try? file.read(into: src)) != nil else { return nil }
    let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
    guard let conv = AVAudioConverter(from: file.processingFormat, to: target),
          let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: AVAudioFrameCount(Double(src.frameLength) * 16_000 / file.processingFormat.sampleRate + 64)) else { return nil }
    var fed = false
    var error: NSError?
    conv.convert(to: out, error: &error) { _, status in
      if fed { status.pointee = .endOfStream; return nil }
      fed = true
      status.pointee = .haveData
      return src
    }
    guard error == nil, let ch = out.int16ChannelData else { return nil }
    return Array(UnsafeBufferPointer(start: ch[0], count: Int(out.frameLength)))
  }
  #endif
}
