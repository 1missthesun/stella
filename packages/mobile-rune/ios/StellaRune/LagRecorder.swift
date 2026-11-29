import QuartzCore
import UIKit

/// Always on, in every build: notices when the app stops keeping up with the display and writes
/// down why, so a lag that comes and goes on someone's phone names its own cause.
///
/// Every display-link tick costs a few additions here. Ticks are summed into one-second buckets;
/// when buckets go bad (frames arriving late, or the display running below the rate the app asks
/// for) an episode opens, and when it ends one JSON line goes to `Documents/lag-log.jsonl` with:
///
/// - `verdict`: the cause in words, picked by the rules in `verdict(…)`;
/// - `state`: Low Power Mode, thermal state, battery, memory, CPU share, keyboard;
/// - `during` and `before`: the same numbers for the episode and the 30 s before it (frames,
///   late frames, the display's period, where a tick's time went: `update` layout and React
///   commits, `drain` bridge ops, `submit` the GPU and present, `startLate` the main thread
///   busy before the tick ran);
/// - `js`: the JS thread over the episode (longest stall, busy time, nodes, timers);
/// - `worst`: the slowest ticks, phase by phase.
///
/// A `baseline` line every 15 minutes of use records what normal looks like, and a `state` line
/// marks each change of Low Power Mode or thermal state. Numbers only: nothing from the chat.
/// The JS side (`js/lag-report.ts`) uploads the file to the user's own Drive when it changes.
final class LagRecorder {
  static let shared = LagRecorder()

  private struct Bucket {
    var second = 0
    var ticks = 0, drew = 0, lateTicks = 0, lateInside = 0, missed = 0, ops = 0
    var periodMs = 0.0, gapMs = 0.0, startLateMs = 0.0, tickMs = 0.0, tickMaxMs = 0.0
    var acquireMs = 0.0, updateMs = 0.0, drainMs = 0.0, viewMs = 0.0, encodeMs = 0.0, submitMs = 0.0, syncMs = 0.0, submitMaxMs = 0.0, updateMaxMs = 0.0
    var effects = 0, instances = 0, nodes = 0
    var touching = false, keyboard = false, fxMoving = false
  }

  private struct Worst {
    var gapMs, startLateMs, tickMs: Double
    var t: SmeTick
    var touching, keyboard: Bool
  }

  private let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("lag-log.jsonl")
  private let io = DispatchQueue(label: "stella.lag-log", qos: .utility)
  private let launched = CACurrentMediaTime()
  private var foregrounded = CACurrentMediaTime()
  private var bucket = Bucket()
  private var history: [Bucket] = []  // the last two minutes of active seconds
  private var lastTimestamp = 0.0
  private var lastContinued = false
  private var lastTickMs = 0.0
  private var jsStall: (start: Double, count: Int)?
  private var lastJsStallEnd = -1e9
  private var episode: (start: Double, buckets: [Bucket], before: [Bucket], worst: [Worst], cpu: Double, capped: Bool, good: Int)?
  private var lastEpisodeEnd = -1e9
  private var lastBaseline = -1e9
  private var js: [(at: Double, v: [String: Any])] = []
  private var memoryWarnings = 0
  private static let revisionKey = "stella.lag.revision"
  /// Lines written since install; the JS side uploads the file when this moves. Any thread:
  /// it waits for a write in flight, so the file read next holds every line counted.
  var revision: Int { io.sync { UserDefaults.standard.integer(forKey: Self.revisionKey) } }
  /// A display held below the app's range is written once per cause, not every two minutes.
  private var cappedLogged = false

  private init() {
    UIDevice.current.isBatteryMonitoringEnabled = true
    let nc = NotificationCenter.default
    nc.addObserver(forName: .NSProcessInfoPowerStateDidChange, object: nil, queue: .main) { [weak self] _ in self?.stateChanged("lowPower") }
    nc.addObserver(forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: .main) { [weak self] _ in self?.stateChanged("thermal") }
    nc.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main) { [weak self] _ in self?.memoryWarnings += 1 }
    nc.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
      self?.foregrounded = CACurrentMediaTime()
      self?.cappedLogged = false
      self?.lastContinued = false
    }
    nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
      self?.close(now: CACurrentMediaTime())
      self?.closeJsStall(now: CACurrentMediaTime())
    }
  }

  // MARK: - per tick

  /// One display-link tick: `began` when its callback started, `continues` whether it left the
  /// link running (so the next tick is due one period on).
  func tick(_ l: CADisplayLink, began: Double, frame f: SmeFrame, touching: Bool, keyboard: Bool, continues: Bool) {
    let now = CACurrentMediaTime()
    let period = l.targetTimestamp - l.timestamp
    let second = Int(now)
    if second != bucket.second {
      if bucket.ticks > 0 { closed(bucket, now: now) }
      bucket = Bucket()
      bucket.second = second
    }
    var gapMs = 0.0
    var missed = 0
    if lastContinued, lastTimestamp > 0, period > 0 {
      let gap = l.timestamp - lastTimestamp
      gapMs = gap * 1000
      missed = max(0, Int((gap / period).rounded()) - 1)
    }
    lastTimestamp = l.timestamp
    lastContinued = continues
    let startLateMs = max(0, began - l.timestamp) * 1000
    let tickMs = (now - began) * 1000
    var t = SmeTick()
    if f.drew { sme_last_tick(&t) }
    let ms = { (us: UInt32) in Double(us) / 1000 }
    bucket.ticks += 1
    bucket.drew += f.drew ? 1 : 0
    bucket.missed += missed
    bucket.lateTicks += missed > 0 ? 1 : 0
    // A late frame after a tick that overran is the engine's own work; after one that finished
    // in time, something else held the main thread.
    bucket.lateInside += missed > 0 && lastTickMs > period * 1000 ? 1 : 0
    lastTickMs = tickMs
    bucket.periodMs = max(bucket.periodMs, period * 1000)
    bucket.gapMs = max(bucket.gapMs, gapMs)
    bucket.startLateMs = max(bucket.startLateMs, startLateMs)
    bucket.tickMs += tickMs
    bucket.tickMaxMs = max(bucket.tickMaxMs, tickMs)
    bucket.touching = bucket.touching || touching
    bucket.keyboard = bucket.keyboard || keyboard
    if f.drew {
      bucket.ops += Int(t.ops)
      bucket.acquireMs += ms(t.acquire_us)
      bucket.updateMs += ms(t.update_us)
      bucket.drainMs += ms(t.drain_us)
      bucket.viewMs += ms(t.view_us)
      bucket.encodeMs += ms(t.encode_us) + ms(t.prepare_us)
      bucket.submitMs += ms(t.submit_us)
      bucket.syncMs += ms(t.sync_us)
      bucket.submitMaxMs = max(bucket.submitMaxMs, ms(t.submit_us))
      bucket.updateMaxMs = max(bucket.updateMaxMs, ms(t.update_us))
      bucket.effects = max(bucket.effects, Int(t.effects))
      bucket.instances = max(bucket.instances, Int(t.instances))
      bucket.nodes = Int(t.nodes)
      bucket.fxMoving = bucket.fxMoving || (t.flags & 4) != 0
    }
    if episode != nil, missed > 0 || tickMs > period * 1000 {
      var worst = episode!.worst
      worst.append(Worst(gapMs: gapMs, startLateMs: startLateMs, tickMs: tickMs, t: t, touching: touching, keyboard: keyboard))
      if worst.count > 24 {
        worst.sort { max($0.gapMs, $0.tickMs) > max($1.gapMs, $1.tickMs) }
        worst.removeLast(worst.count - 12)
      }
      episode!.worst = worst
    }
  }

  /// What the JS thread reports about itself every two seconds (`js/lag-report.ts`).
  func jsReport(_ json: String) {
    guard let d = json.data(using: .utf8), let v = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return }
    let now = CACurrentMediaTime()
    js.append((now, v))
    if js.count > 90 { js.removeFirst(js.count - 90) }
    // Frames can stay on time while this thread holds up typing and taps, so its stalls get
    // their own line: 30 s from the first one, then quiet for two minutes. Launch is left out
    // (the first render is long by nature).
    let n = { (k: String) in (v[k] as? NSNumber)?.doubleValue ?? 0 }
    if max(n("stallMs"), n("longestMs")) >= Self.jsStallMs, now - launched > 15 {
      if jsStall == nil, now - lastJsStallEnd > 120 { jsStall = (now, 0) }
      jsStall?.count += 1
    }
    if let s = jsStall, now - s.start >= 30 { closeJsStall(now: now) }
  }

  private static let jsStallMs = 50.0

  private func closeJsStall(now: Double) {
    guard let s = jsStall else { return }
    jsStall = nil
    lastJsStallEnd = now
    let jsv = jsOver(since: s.start - 2.5)
    let frames = stats(history.filter { Double($0.second) >= s.start - 3 })
    let late = (frames["latePct"] as? Double) ?? 0
    write([
      "kind": "jsStall", "stalls": s.count, "seconds": Int(now - s.start), "state": state(cpuSince: nil), "js": jsv, "during": frames,
      "verdict": "The JS thread stalled \(s.count) time\(s.count == 1 ? "" : "s") in \(Int(now - s.start)) s, up to \(Int(max((jsv["stallMaxMs"] as? Double) ?? 0, (jsv["longestMs"] as? Double) ?? 0))) ms (\(jsv["longest"] ?? "?")): typing, taps and anything React draws wait that long. Frames \(late >= 8 ? "were also late (\(Int(late))%)" : "stayed on time").",
    ])
  }

  // MARK: - episodes

  /// The display is running below the 80 Hz floor the app asks for (the link's range is 80–120).
  private static let cappedPeriodMs = 13.0
  private let fast = UIScreen.main.maximumFramesPerSecond >= 100

  private func bad(_ b: Bucket) -> (late: Bool, capped: Bool) {
    guard b.ticks >= 20 else { return (false, false) }
    // A 60 Hz display (older phones, the simulator) is at its own rate, not held below one.
    return (Double(b.lateTicks) / Double(b.ticks) >= 0.08, fast && b.periodMs >= Self.cappedPeriodMs)
  }

  private func closed(_ b: Bucket, now: Double) {
    history.append(b)
    if history.count > 120 { history.removeFirst(history.count - 120) }
    let (late, capped) = bad(b)
    if var e = episode {
      e.buckets.append(b)
      e.good = late || capped ? 0 : e.good + 1
      episode = e
      // Over after five good seconds; a capped display never recovers by itself, so 30 s is enough of it.
      if e.good >= 5 || e.buckets.count >= (e.capped && !late ? 30 : 60) { close(now: now) }
    } else if late || (capped && !cappedLogged), now - lastEpisodeEnd > 120, let prev = history.dropLast().last, b.second - prev.second <= 5, bad(prev).late || bad(prev).capped {
      if capped { cappedLogged = true }
      episode = (now, [prev, b], Array(history.dropLast(2).suffix(30)), [], Memory.cpuMs(), capped, 0)
    } else if now - lastBaseline > 900, history.count >= 20 {
      lastBaseline = now
      write(["kind": "baseline", "over": stats(Array(history.suffix(60))), "state": state(cpuSince: nil), "js": jsOver(since: now - 60)])
    }
  }

  private func close(now: Double) {
    guard let e = episode else { return }
    episode = nil
    lastEpisodeEnd = now
    let buckets = Array(e.buckets.dropLast(min(e.good, e.buckets.count - 1)))
    let during = stats(buckets)
    let before = stats(e.before)
    let wall = max(0.001, now - e.start)
    var st = state(cpuSince: (e.cpu, wall))
    st["keyboard"] = buckets.contains { $0.keyboard }
    st["touching"] = buckets.contains { $0.touching }
    let jsv = jsOver(since: e.start - 2)
    let worst = e.worst.sorted { max($0.gapMs, $0.tickMs) > max($1.gapMs, $1.tickMs) }.prefix(10).map { w -> [String: Any] in
      let ms = { (us: UInt32) in (Double(us) / 100).rounded() / 10 }
      return [
        "gap": r(w.gapMs), "startLate": r(w.startLateMs), "tick": r(w.tickMs), "acquire": ms(w.t.acquire_us), "update": ms(w.t.update_us), "drain": ms(w.t.drain_us), "view": ms(w.t.view_us),
        "encode": ms(w.t.encode_us + w.t.prepare_us), "submit": ms(w.t.submit_us), "sync": ms(w.t.sync_us), "ops": Int(w.t.ops), "effects": Int(w.t.effects),
        "instances": Int(w.t.instances), "nodes": Int(w.t.nodes), "touching": w.touching, "keyboard": w.keyboard,
      ]
    }
    write([
      "kind": "episode", "seconds": buckets.count, "verdict": verdict(during: during, before: before, state: st, js: jsv),
      "state": st, "during": during, "before": before, "js": jsv, "worst": Array(worst),
    ])
  }

  /// The cause in words, most certain first. `during`/`before` are `stats(…)`.
  private func verdict(during d: [String: Any], before b: [String: Any], state s: [String: Any], js: [String: Any]) -> String {
    let n = { (m: [String: Any], k: String) in (m[k] as? Double) ?? Double((m[k] as? Int) ?? 0) }
    if s["lowPower"] as? Bool == true, n(d, "periodMs") >= Self.cappedPeriodMs {
      return "Low Power Mode is on: iOS holds the display at 60 Hz and slows the processor."
    }
    if let thermal = s["thermal"] as? String, thermal == "serious" || thermal == "critical" {
      return "The phone is hot (thermal state \(thermal)): iOS is throttling the processor, graphics and display."
    }
    if n(d, "periodMs") >= Self.cappedPeriodMs, n(d, "latePct") < 8 {
      return "The display ran at \(Int((1000 / max(1, n(d, "periodMs"))).rounded())) Hz, below the 80–120 Hz the app asks for, with frames otherwise on time: a system limit (thermal state \(s["thermal"] ?? "?"))."
    }
    var out = "Frames arrived late (\(Int(n(d, "latePct")))% of them, \(Int(n(d, "missed"))) missed). "
    if n(d, "lateInsidePct") < 50 {
      // The ticks before the late frames finished in time: the engine was not the one holding the thread.
      out += "The frames before them finished in time (\(r(n(d, "tickMs"))) ms a tick), so the main thread was held outside the engine's frame work, up to \(Int(n(d, "gapMaxMs"))) ms at once: UIKit, the keyboard, the app's native code, or the system taking the processor."
    } else {
      let parts: [(Double, String)] = [
        (n(d, "submitMs") + n(d, "acquireMs"), "the GPU: frames waited on drawing and present (\(r(n(d, "submitMs"))) ms submit, \(r(n(d, "acquireMs"))) ms waiting for a drawable; effects \(Int(n(d, "effects"))), instances \(Int(n(d, "instances"))))"),
        (n(d, "updateMs") + n(d, "drainMs") + n(d, "viewMs"), "layout and React commits on the main thread (\(r(n(d, "updateMs"))) ms update, \(Int(n(d, "opsPerS"))) bridge ops a second, \(Int(n(d, "nodes"))) elements)"),
        (n(d, "encodeMs"), "building the draw list (\(r(n(d, "encodeMs"))) ms, \(Int(n(d, "instances"))) instances)"),
      ]
      out += "The engine's own ticks overran (\(r(n(d, "tickMs"))) ms on average, \(r(n(d, "tickMaxMs"))) ms at worst), most of it in \(parts.max { $0.0 < $1.0 }!.1)."
    }
    if max(n(js, "stallMaxMs"), n(js, "longestMs")) >= Self.jsStallMs { out += " The JS thread also stalled for up to \(Int(max(n(js, "stallMaxMs"), n(js, "longestMs")))) ms (\(js["longest"] ?? "?"))." }
    if n(d, "submitMs") > 2 * max(0.5, n(b, "submitMs")) { out += " GPU time per frame was \(r(n(d, "submitMs") / max(0.1, n(b, "submitMs"))))× the 30 s before." }
    return out
  }

  // MARK: - numbers

  private func r(_ v: Double) -> Double { (v * 10).rounded() / 10 }

  private func stats(_ bs: [Bucket]) -> [String: Any] {
    let ticks = bs.reduce(0) { $0 + $1.ticks }
    let drew = max(1, bs.reduce(0) { $0 + $1.drew })
    guard ticks > 0 else { return ["seconds": 0] }
    let sum = { (k: KeyPath<Bucket, Double>) in bs.reduce(0.0) { $0 + $1[keyPath: k] } }
    let top = { (k: KeyPath<Bucket, Double>) in bs.reduce(0.0) { max($0, $1[keyPath: k]) } }
    let periods = bs.map(\.periodMs).sorted()
    return [
      "seconds": bs.count, "ticks": ticks, "drew": drew,
      "latePct": r(100 * Double(bs.reduce(0) { $0 + $1.lateTicks }) / Double(ticks)),
      "lateInsidePct": r(100 * Double(bs.reduce(0) { $0 + $1.lateInside }) / Double(max(1, bs.reduce(0) { $0 + $1.lateTicks }))),
      "missed": bs.reduce(0) { $0 + $1.missed },
      "periodMs": r(periods[periods.count / 2]), "periodMaxMs": r(periods.last ?? 0),
      "gapMaxMs": r(top(\.gapMs)), "startLateMaxMs": r(top(\.startLateMs)),
      "tickMs": r(sum(\.tickMs) / Double(ticks)), "tickMaxMs": r(top(\.tickMaxMs)),
      "acquireMs": r(sum(\.acquireMs) / Double(drew)), "updateMs": r(sum(\.updateMs) / Double(drew)), "updateMaxMs": r(top(\.updateMaxMs)), "drainMs": r(sum(\.drainMs) / Double(drew)),
      "viewMs": r(sum(\.viewMs) / Double(drew)), "encodeMs": r(sum(\.encodeMs) / Double(drew)),
      "submitMs": r(sum(\.submitMs) / Double(drew)), "submitMaxMs": r(top(\.submitMaxMs)), "syncMs": r(sum(\.syncMs) / Double(drew)),
      "opsPerS": bs.reduce(0) { $0 + $1.ops } / max(1, bs.count),
      "effects": bs.map(\.effects).max() ?? 0, "instances": bs.map(\.instances).max() ?? 0, "nodes": bs.last?.nodes ?? 0,
      "touchingS": bs.filter(\.touching).count, "keyboardS": bs.filter(\.keyboard).count, "fxMovingS": bs.filter(\.fxMoving).count,
    ]
  }

  private func jsOver(since: Double) -> [String: Any] {
    let rows = js.filter { $0.at >= since }.map(\.v)
    guard !rows.isEmpty else { return ["reports": 0] }
    let n = { (v: [String: Any], k: String) in (v[k] as? NSNumber)?.doubleValue ?? 0 }
    let longest = rows.max { n($0, "longestMs") < n($1, "longestMs") }!
    let last = rows.last!
    return [
      "reports": rows.count,
      "stallMaxMs": r(rows.map { n($0, "stallMs") }.max() ?? 0),
      "busyPct": r(rows.map { n($0, "busyMs") }.reduce(0, +) / (Double(rows.count) * 20)),
      "longestMs": r(n(longest, "longestMs")), "longest": longest["longest"] ?? "",
      "rendersPerS": r(rows.map { n($0, "renders") }.reduce(0, +) / (Double(rows.count) * 2)),
      "bridgeKbPerS": r(rows.map { n($0, "bytes") }.reduce(0, +) / (Double(rows.count) * 2048)),
      "nodes": Int(n(last, "nodes")), "timers": Int(n(last, "timers")), "repeatingTimers": Int(n(last, "repeating")),
      "socketFramesPerS": r(rows.map { n($0, "ws") }.reduce(0, +) / (Double(rows.count) * 2)),
    ]
  }

  private func state(cpuSince: (cpu: Double, wall: Double)?) -> [String: Any] {
    let p = ProcessInfo.processInfo
    let thermal: String
    switch p.thermalState {
    case .nominal: thermal = "nominal"
    case .fair: thermal = "fair"
    case .serious: thermal = "serious"
    case .critical: thermal = "critical"
    @unknown default: thermal = "unknown"
    }
    var s: [String: Any] = [
      "lowPower": p.isLowPowerModeEnabled, "thermal": thermal,
      "battery": Int((UIDevice.current.batteryLevel * 100).rounded()), "charging": UIDevice.current.batteryState == .charging || UIDevice.current.batteryState == .full,
      "memoryMB": Int(Memory.residentMB()), "memoryWarnings": memoryWarnings,
      "maxHz": UIScreen.main.maximumFramesPerSecond, "reduceMotion": UIAccessibility.isReduceMotionEnabled,
      "sinceLaunchS": Int(CACurrentMediaTime() - launched), "sinceForegroundS": Int(CACurrentMediaTime() - foregrounded),
    ]
    if let c = cpuSince { s["cpuPct"] = Int((Memory.cpuMs() - c.cpu) / (c.wall * 10)) }
    return s
  }

  private func stateChanged(_ what: String) {
    cappedLogged = false
    write(["kind": "state", "changed": what, "state": state(cpuSince: nil)])
  }

  // MARK: - the file

  private static let stamp: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime]
    return f
  }()

  private static let build: String = {
    let i = Bundle.main.infoDictionary
    return "\(i?["CFBundleShortVersionString"] as? String ?? "?") (\(i?["CFBundleVersion"] as? String ?? "?"))"
  }()

  private static let model: String = {
    var size = 0
    sysctlbyname("hw.machine", nil, &size, nil, 0)
    var chars = [CChar](repeating: 0, count: size)
    sysctlbyname("hw.machine", &chars, &size, nil, 0)
    return String(cString: chars)
  }()

  private func write(_ fields: [String: Any]) {
    var line = fields
    line["at"] = Self.stamp.string(from: Date())
    line["build"] = Self.build
    line["device"] = "\(Self.model) iOS \(UIDevice.current.systemVersion)"
    guard let data = try? JSONSerialization.data(withJSONObject: line, options: [.sortedKeys]) else { return }
    AppLog.shared.write("lag", "\(fields["kind"] ?? "?"): \(fields["verdict"] ?? fields["changed"] ?? "")")
    io.async { [url] in
      var text = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
      text += String(decoding: data, as: UTF8.self) + "\n"
      // Bounded: the newest 300 lines.
      var lines = text.split(separator: "\n", omittingEmptySubsequences: true)
      if lines.count > 300 { lines.removeFirst(lines.count - 300) }
      try? (lines.joined(separator: "\n") + "\n").data(using: .utf8)?.write(to: url, options: .atomic)
      UserDefaults.standard.set(UserDefaults.standard.integer(forKey: Self.revisionKey) + 1, forKey: Self.revisionKey)
    }
  }
}
