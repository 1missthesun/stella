import Foundation
import MetricKit
import UIKit

/// What goes wrong on a real phone, kept so it reaches us without anyone plugging the phone in or
/// tapping TestFlight's Share (on in every build). Reports land in `Documents/diagnostics/`, and
/// js/diagnostics.ts moves each to the signed-in user's own Drive (`Diagnostics/Stella Rune/reports/`)
/// and deletes it here:
///   - `<stamp>-crash.txt`: a signal or an uncaught exception, with the stack of the thread it hit;
///   - `<stamp>-ended-<state>.log`: the log of a run that ended while still launching or on screen
///     (a crash, a hang the user gave up on, iOS killing it), from the previous launch's log;
///   - `<stamp>-no-content.log` / `-ui-error.log` / `-boot-failed.log`: the log of this run when its
///     UI never appeared or failed;
///   - `<stamp>-metrickit-diagnostics.json` / `-metrickit-metrics.json`: Apple's own crash, hang and
///     CPU reports and daily metrics (hitch rates, CPU and GPU time) for the app, from MetricKit.
/// The process's stderr (the engine's reports and the app log) goes to `Documents/engine.log` in every
/// build; the previous launch's stays as `engine.prev.log`.
final class Diagnostics: NSObject, MXMetricManagerSubscriber {
  static let shared = Diagnostics()

  private let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
  lazy var dir: URL = docs.appendingPathComponent("diagnostics", isDirectory: true)
  private lazy var runURL = docs.appendingPathComponent("run.json")
  private lazy var crashURL = docs.appendingPathComponent("crash-latest.txt")
  lazy var logURL = docs.appendingPathComponent("engine.log")
  private var run: [String: Any] = [:]
  private let queue = DispatchQueue(label: "stella-diagnostics")
  private var started = false

  static let build: String = {
    let info = Bundle.main.infoDictionary ?? [:]
    return "\(info["CFBundleShortVersionString"] as? String ?? "?") (\(info["CFBundleVersion"] as? String ?? "?"))"
  }()

  private static func stamp() -> String {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = TimeZone(identifier: "UTC")
    f.dateFormat = "yyyyMMdd-HHmmss"
    return f.string(from: Date())
  }

  private static func iso() -> String { ISO8601DateFormatter().string(from: Date()) }

  /// First thing at launch, before anything logs.
  func start() {
    guard !started else { return }
    started = true
    let fm = FileManager.default
    try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
    let prevLog = docs.appendingPathComponent("engine.prev.log")
    try? fm.removeItem(at: prevLog)
    try? fm.moveItem(at: logURL, to: prevLog)

    // The previous run: how it ended.
    if let data = try? Data(contentsOf: runURL), let prev = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
      let state = prev["state"] as? String ?? "unknown"
      if state == "launching" || state == "foreground" {
        let header = "Stella Rune \(prev["build"] as? String ?? "?"), launched \(prev["launchedAt"] as? String ?? "?"), ended while \(state == "launching" ? "launching (its UI never appeared)" : "on screen (a crash, a hang or iOS ending it)")\(prev["contentAt"].map { ", first content at \($0)" } ?? "").\n\n"
        stage(log: prevLog, header: header, name: "ended-\(state)")
      }
    }
    if let size = (try? fm.attributesOfItem(atPath: crashURL.path))?[.size] as? Int, size > 0 {
      try? fm.moveItem(at: crashURL, to: dir.appendingPathComponent("\(Self.stamp())-crash.txt"))
    }

    // This run.
    run = ["build": Self.build, "launchedAt": Self.iso(), "state": "launching", "device": UIDevice.current.model, "os": UIDevice.current.systemVersion]
    save()
    freopen(logURL.path, "w", stderr)
    setvbuf(stderr, nil, _IOLBF, 0)
    installCrashHandlers()
    MXMetricManager.shared.add(self)
    let nc = NotificationCenter.default
    nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in self?.set(state: "background") }
    nc.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in self?.set(state: "inactive") }
    nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
      guard let self else { return }
      self.set(state: self.run["contentAt"] == nil ? "launching" : "foreground")
    }
    nc.addObserver(forName: UIApplication.willTerminateNotification, object: nil, queue: .main) { [weak self] _ in self?.set(state: "background") }
    // A UI that hasn't appeared 12 s after launch: keep this run's log now (the JS may never send it).
    DispatchQueue.main.asyncAfter(deadline: .now() + 12) { [weak self] in
      guard let self, self.run["contentAt"] == nil else { return }
      AppLog.shared.write("error", "the app's UI hasn't appeared 12 s after launch")
      self.snapshot(reason: "no-content")
    }
  }

  /// The UI drew its first content (App `firstContent`).
  func contentShown() {
    guard run["contentAt"] == nil else { return }
    run["contentAt"] = Self.iso()
    set(state: UIApplication.shared.applicationState == .active ? "foreground" : "inactive")
  }

  /// This run's log as a report now (the JS saw its UI fail: `diag.snapshot`).
  func snapshot(reason: String) {
    fflush(stderr)
    let header = "Stella Rune \(Self.build), launched \(run["launchedAt"] as? String ?? "?"): \(reason) at \(Self.iso()).\n\n"
    stage(log: logURL, header: header, name: reason)
  }

  private func set(state: String) {
    guard run["state"] as? String != state else { return }
    run["state"] = state
    save()
  }

  private func save() {
    guard let data = try? JSONSerialization.data(withJSONObject: run) else { return }
    try? data.write(to: runURL, options: .atomic)
  }

  /// A copy of a log (its last 512 KB) as a report.
  private func stage(log: URL, header: String, name: String) {
    queue.async { [dir] in
      guard let data = try? Data(contentsOf: log) else { return }
      var out = Data(header.utf8)
      out.append(data.suffix(512 * 1024))
      try? out.write(to: dir.appendingPathComponent("\(Self.stamp())-\(name).log"))
      Self.trim(dir)
    }
  }

  /// At most 20 reports wait on the phone (a phone that stays signed out keeps only the newest).
  private static func trim(_ dir: URL) {
    let fm = FileManager.default
    guard let names = try? fm.contentsOfDirectory(atPath: dir.path), names.count > 20 else { return }
    for name in names.sorted().dropLast(20) { try? fm.removeItem(at: dir.appendingPathComponent(name)) }
  }

  // MARK: MetricKit

  func didReceive(_ payloads: [MXDiagnosticPayload]) {
    for p in payloads { write(p.jsonRepresentation(), kind: "metrickit-diagnostics") }
  }

  func didReceive(_ payloads: [MXMetricPayload]) {
    for p in payloads { write(p.jsonRepresentation(), kind: "metrickit-metrics") }
  }

  private func write(_ data: Data, kind: String) {
    queue.async { [dir] in
      try? data.write(to: dir.appendingPathComponent("\(Self.stamp())-\(UUID().uuidString.prefix(4))-\(kind).json"))
      Self.trim(dir)
    }
    AppLog.shared.write("info", "[diagnostics] MetricKit \(kind) (\(data.count) bytes)")
  }

  // MARK: crashes

  private func installCrashHandlers() {
    crashFd = open(crashURL.path, O_WRONLY | O_CREAT | O_TRUNC, 0o644)
    NSSetUncaughtExceptionHandler { e in
      let text = "Stella Rune \(Diagnostics.build): uncaught exception \(e.name.rawValue): \(e.reason ?? "")\n\n" + e.callStackSymbols.joined(separator: "\n") + "\n"
      text.withCString { p in _ = Darwin.write(crashFd, p, strlen(p)) }
    }
    crashHeader = strdup("Stella Rune \(Diagnostics.build): signal ")
    for sig in [SIGABRT, SIGSEGV, SIGBUS, SIGILL, SIGTRAP, SIGFPE] {
      signal(sig, crashSignal)
    }
  }
}

// What the signal handler uses: set up before any signal, then only async-signal-safe calls.
private var crashFd: Int32 = -1
private var crashHeader: UnsafeMutablePointer<CChar>?

private func crashSignal(_ sig: Int32) {
  if crashFd >= 0 {
    if let h = crashHeader { _ = write(crashFd, h, strlen(h)) }
    var digits: [CChar] = Array(repeating: 0, count: 8)
    var n = sig
    var i = 6
    repeat {
      digits[i] = CChar(48 + n % 10)
      n /= 10
      i -= 1
    } while n > 0 && i >= 0
    digits[7] = 10
    digits.withUnsafeBufferPointer { b in _ = write(crashFd, b.baseAddress! + i + 1, 7 - i) }
    var frames = [UnsafeMutableRawPointer?](repeating: nil, count: 128)
    let count = backtrace(&frames, 128)
    backtrace_symbols_fd(&frames, count, crashFd)
  }
  // The system's own handling next (its crash report, MetricKit's).
  signal(sig, SIG_DFL)
  raise(sig)
}
