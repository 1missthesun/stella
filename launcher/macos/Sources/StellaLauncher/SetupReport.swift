import Foundation

/// Startup wire values mirror launcher/common/setup_report.h and the telemetry contract.
struct SetupStartup {
    static let key = ",\"startup\":{"
    let appRelease: String
    let engineVersion: String
    var termination = "other"
    private(set) var phase = "launching"

    init(appRelease: String?, engineVersion: String?) {
        self.appRelease = Self.revision(appRelease, lengths: [40, 64])
        self.engineVersion = engineVersion.map { Self.revision($0, lengths: [12]) } ?? "electron"
    }

    private static func revision(_ value: String?, lengths: [Int]) -> String {
        guard let value, lengths.contains(value.utf8.count), value.utf8.allSatisfy({
            (48...57).contains($0) || (97...102).contains($0)
        }) else { return "other" }
        return String(value.prefix(12))
    }

    mutating func spawned() { phase = "spawned" }

    mutating func advance(_ phase: String?) {
        if phase == "window-painted" { self.phase = "window-painted" }
        else if phase == "host-connected", self.phase == "spawned" { self.phase = "host-connected" }
    }

    static func exitBucket(code: Int32, signal: Int32) -> String {
        switch signal {
        case SIGABRT: return "signal-abort"
        case SIGSEGV: return "signal-segv"
        case SIGBUS: return "signal-bus"
        case SIGILL: return "signal-ill"
        case SIGKILL: return "signal-kill"
        case SIGTERM: return "signal-term"
        case SIGTRAP: return "signal-trap"
        case 0: break
        default: return "signal-other"
        }
        switch code {
        case 0: return "exit-0"
        case 1: return "exit-1"
        case 126: return "exit-126"
        case 127: return "exit-127"
        case ..<0: return "other"
        default: return "exit-other"
        }
    }

    static func json(_ startup: SetupStartup?) -> String {
        return key + "\"appRelease\":\"\(startup?.appRelease ?? "none")\","
            + "\"engineVersion\":\"\(startup?.engineVersion ?? "none")\","
            + "\"termination\":\"\(startup?.termination ?? "none")\","
            + "\"phase\":\"\(startup?.phase ?? "not-started")\"}"
    }

    // An old counts worker refuses unrecognized keys. Keep the old count and its event ID.
    static func withoutDetails(_ line: String) -> String {
        guard let start = line.range(of: key), let end = line[start.upperBound...].firstIndex(of: "}") else { return line }
        return String(line[..<start.lowerBound]) + line[line.index(after: end)...]
    }
}

/// How a new install's setup ended, counted by the launcher itself in Stella's anonymous counts
/// (`setup_outcome`, packages/contracts/telemetry/anonymous-counts.ts): an install that fails or
/// stops before Stella's first window never runs the app that counts everything else.
/// `install` runs from a first install's start to Stella's ready, `hydrate` is the background
/// setup behind it. Each running stage keeps <root>/setup-<stage>.json (its step and start); a
/// launcher that finds one at start knows the last one stopped mid-stage (killed, logged out,
/// shut down) and counts it abandoned. An install stage is also counted `started` as it begins, so
/// one that never says how it ended still shows; it is sent in a batch of its own. Events wait in <root>/setup-counts.jsonl until the
/// telemetry worker takes them. They go under the install id Stella's own counts use (creating
/// it on a first install), honour its opt-out, count as development for test roots and
/// unpublished launchers as Stella does, and are never sent for a self-hosted server. The Linux
/// and Windows launchers do the same (launcher/common/setup_report.h has the shared names).
final class SetupReport {
    enum Stage: String, CaseIterable {
        case install, hydrate
    }

    private struct Run {
        var step: String
        var startedMs: Int64
    }

    private let root: URL
    private let dataDir: URL
    private let production: Bool
    private let selfHosted: () -> Bool
    private let lock = NSLock()
    private let sendLock = NSLock()
    private var runs: [Stage: Run] = [:]
    private(set) var installFailed = false

    init(paths: LauncherPaths, selfHosted: @escaping () -> Bool) {
        root = paths.root
        let env = ProcessInfo.processInfo.environment
        if paths.isolated {
            dataDir = paths.isolatedHome
        } else if let dir = env["STELLA_DATA_DIR"], !dir.isEmpty {
            dataDir = URL(fileURLWithPath: dir)
        } else {
            dataDir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".stella")
        }
        production = Deployment.published && LauncherUpdater.ownVersion != 0 && !paths.isolated
        self.selfHosted = selfHosted
    }

    static let steps: Set<String> = ["bootstrap", "bundle", "bun", "engine", "git", "source", "sign", "packages", "start"]
    static func stepName(_ step: String?) -> String { step.flatMap { steps.contains($0) ? $0 : nil } ?? "other" }

    /// A class for a failure's message: SETUP_FAILURE_CAUSES, as setup_failure_cause in C.
    static func cause(_ message: String) -> String {
        let m = message.lowercased()
        func any(_ needles: [String]) -> Bool { needles.contains { m.contains($0) } }
        if m.contains("checksum") { return "checksum" }
        if any(["no space", "not enough space", "disk full", "disk is full", "enospc", "error 112)", "quota"]) { return "disk" }
        if any(["permission denied", "access is denied", "access denied", "operation not permitted", "eacces", "eperm",
                "error 5)", "error 32)", "being used by another process", "read-only file system"]) { return "access" }
        if any(["timed out", "timeout", "within ", "took too long"]) { return "timeout" }
        if any(["http", "could not resolve", "couldn't resolve", "could not connect", "couldn't connect", "connection",
                "network", "reach", "ssl", "tls", "certificate", "download", "offline", "internet", "curl",
                "winhttp", "error 120", "error 121"]) { return "network" }
        if any(["crash", "stopped before", "signal", "quit before"]) { return "crash" }
        if any(["git", "bun", "tar", "exit", "failed"]) { return "tool" }
        return "other"
    }

    private static func nowMs() -> Int64 { Int64((Date().timeIntervalSince1970 * 1000).rounded()) }
    private func stageFile(_ stage: Stage) -> URL { root.appendingPathComponent("setup-\(stage.rawValue).json") }
    private var queueFile: URL { root.appendingPathComponent("setup-counts.jsonl") }

    /// Off when the user turned Stella's anonymous counts off, or for a self-hosted server.
    var enabled: Bool {
        if selfHosted() { return false }
        guard let data = try? Data(contentsOf: dataDir.appendingPathComponent("preferences.json")),
              let prefs = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return true }
        if let on = prefs["anonymousCountsEnabled"] as? Bool { return on }
        if let on = prefs["telemetryEnabled"] as? Bool { return on }
        return true
    }

    // ---- The install id and setup attempts (rules in launcher/common/setup_report.h) ----

    private enum IdRead {
        case found(String), missing, unknown, damaged
    }

    private static let settleMs: Int64 = 30_000
    private static let attemptsMax = 99

    /// A lowercase v4 UUID, as the telemetry worker takes.
    static func isInstallId(_ id: String) -> Bool {
        let bytes = Array(id.utf8)
        guard bytes.count == 36 else { return false }
        let hex: (UInt8) -> Bool = { (48...57).contains($0) || (97...102).contains($0) }
        for (i, c) in bytes.enumerated() {
            switch i {
            case 8, 13, 18, 23: if c != 45 { return false }
            case 14: if c != 52 { return false }
            case 19: if !(c == 56 || c == 57 || c == 97 || c == 98) { return false }
            default: if !hex(c) { return false }
            }
        }
        return true
    }

    /// A file's bytes; nil with missing set when it is not there (other failures leave it false).
    private static func readBytes(_ path: String, missing: inout Bool) -> Data? {
        missing = false
        let fd = open(path, O_RDONLY | O_CLOEXEC)
        if fd < 0 {
            missing = errno == ENOENT || errno == ENOTDIR
            return nil
        }
        defer { close(fd) }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 65536)
        while true {
            let n = read(fd, &buffer, buffer.count)
            if n < 0 { return nil }
            if n == 0 { return data }
            data.append(buffer, count: n)
        }
    }

    /// A file that holds no id: damaged once it has stayed that way a while, else maybe being written.
    private static func settled(_ path: String) -> IdRead {
        var info = stat()
        guard stat(path, &info) == 0 else { return .unknown }
        let writtenMs = Int64(info.st_mtimespec.tv_sec) * 1000 + Int64(info.st_mtimespec.tv_nsec) / 1_000_000
        return nowMs() - writtenMs >= settleMs ? .damaged : .unknown
    }

    private static func readInstallId(_ path: String) -> IdRead {
        var missing = false
        guard let data = readBytes(path, missing: &missing) else { return missing ? .missing : .unknown }
        let id = String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        return isInstallId(id) ? .found(id) : settled(path)
    }

    /// anonymous-counts.json's id, from installs before install-id.
    private static func readLegacyId(_ path: String) -> IdRead {
        var missing = false
        guard let data = readBytes(path, missing: &missing) else { return missing ? .missing : .unknown }
        guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return settled(path) }
        if let id = json["installId"] as? String, isInstallId(id) { return .found(id) }
        return .missing
    }

    /// Puts body at path only if nothing is there: 1 if this call did, 0 if something was, -1 on failure.
    private static func publish(_ path: String, _ body: String) -> Int {
        let tmp = "\(path).\(getpid()).\(UUID().uuidString.lowercased()).tmp"
        let bytes = Array(body.utf8)
        let fd = open(tmp, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0o600)
        guard fd >= 0 else { return -1 }
        let written = bytes.withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
        let ok = written == bytes.count && fsync(fd) == 0
        close(fd)
        defer { unlink(tmp) }
        guard ok else { return -1 }
        // A hard link never replaces what is there.
        if link(tmp, path) == 0 { return 1 }
        if errno == EEXIST { return 0 }
        guard [EPERM, ENOTSUP, EXDEV, ENOSYS, EOPNOTSUPP].contains(errno) else { return -1 }
        // No hard links on this volume: create it exclusively instead.
        let direct = open(path, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0o600)
        if direct < 0 { return errno == EEXIST ? 0 : -1 }
        let done = bytes.withUnsafeBytes { write(direct, $0.baseAddress, $0.count) } == bytes.count
        fsync(direct)
        close(direct)
        return done ? 1 : -1
    }

    /// This install's id (<data>/telemetry/install-id), made on first use; nil when it can't be read
    /// or made right now (the counts then wait).
    private func installId() -> String? {
        let folder = dataDir.appendingPathComponent("telemetry").path
        let path = folder + "/install-id", legacyPath = folder + "/anonymous-counts.json"
        var out: String?
        let found = Self.readInstallId(path)
        switch found {
        case .found(let id): out = id
        case .unknown: break
        case .missing, .damaged:
            let legacy = Self.readLegacyId(legacyPath)
            // A damaged anonymous-counts.json has no id to give; one that can't be read yet may.
            if case .unknown = legacy { break }
            var clear = true
            if case .damaged = found {
                // Kept beside it for a look later; looked at once more first, in case another process just replaced it.
                let again = Self.readInstallId(path)
                if case .found(let id) = again { out = id }
                if case .damaged = again {
                    clear = rename(path, "\(path).damaged-\(Self.nowMs())") == 0
                    if clear { log("counts: install id file held no id; moved aside") }
                } else {
                    clear = false
                }
            }
            guard clear else { break }
            try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true,
                                                     attributes: [.posixPermissions: 0o700])
            var adopted = false
            var id = UUID().uuidString.lowercased()
            if case .found(let older) = legacy {
                id = older
                adopted = true
            }
            let made = Self.publish(path, id + "\n")
            if made == 1 {
                out = id
                if case .damaged = found, !adopted { log("counts: install id replaced") }
                else { log("counts: install id \(adopted ? "carried over" : "made")") }
            } else if made == 0, case .found(let theirs) = Self.readInstallId(path) {
                out = theirs // another process made it first
            }
        }
        // Apps and launchers from before install-id read it from anonymous-counts.json.
        var missing = false
        if let out, Self.readBytes(legacyPath, missing: &missing) == nil, missing {
            _ = Self.publish(legacyPath, "{\"installId\":\"\(out)\",\"recorded\":{},\"lastActiveDay\":null,\"queue\":[]}")
        }
        return out
    }

    /// The next attempt number of this install's setup (one folder per id), or nil when there is no
    /// id or the folder can't be written.
    private func claimAttempt(id: String?) -> Int? {
        guard let id, Self.isInstallId(id) else { return nil }
        let folder = dataDir.appendingPathComponent("telemetry/setup-attempts/\(id)").path
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        for n in 1...Self.attemptsMax {
            let fd = open("\(folder)/\(n)", O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0o600)
            if fd >= 0 {
                close(fd)
                return n
            }
            if errno != EEXIST { return nil }
        }
        return Self.attemptsMax
    }

    /// Drops the attempt number (digits only) for a legacy worker's 400.
    static func withoutAttempt(_ line: String) -> String {
        guard let start = line.range(of: ",\"attempt\":") else { return line }
        let end = line[start.upperBound...].firstIndex { !$0.isNumber } ?? line.endIndex
        return String(line[..<start.lowerBound]) + line[end...]
    }

    private func save(_ stage: Stage, _ run: Run) {
        let body = "{\"step\":\"\(run.step)\",\"startedAtMs\":\(run.startedMs),\"atMs\":\(Self.nowMs()),\"pid\":\(getpid())}\n"
        try? Data(body.utf8).write(to: stageFile(stage), options: .atomic)
    }

    func begin(_ stage: Stage, step: String) {
        lock.lock()
        guard runs[stage] == nil else {
            lock.unlock()
            return
        }
        let run = Run(step: Self.stepName(step), startedMs: Self.nowMs())
        runs[stage] = run
        save(stage, run)
        // The install id Stella will count under, from the start, and which start this is.
        var attempt: Int?
        if stage == .install && enabled {
            attempt = claimAttempt(id: installId())
        }
        lock.unlock()
        // Counted as it starts, so an install that never says how it ended still shows.
        guard stage == .install else { return }
        count(stage.rawValue, "started", step: nil, cause: nil, ms: 0, attempt: attempt)
        flushLater()
    }

    private static func isStarted(_ line: String) -> Bool { line.contains("\"outcome\":\"started\"") }

    /// The step the running stage is on: hydration's own steps run in the install stage for an
    /// Electron first install, which hydrates before the window.
    func step(_ step: String) {
        lock.lock()
        defer { lock.unlock() }
        guard let stage: Stage = runs[.hydrate] != nil ? .hydrate : runs[.install] != nil ? .install : nil,
              var run = runs[stage], run.step != Self.stepName(step) else { return }
        run.step = Self.stepName(step)
        runs[stage] = run
        save(stage, run)
    }

    func active(_ stage: Stage) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return runs[stage] != nil
    }

    /// failure: the error's message for "failed".
    func end(_ stage: Stage, _ outcome: String, failure: String? = nil, startup: SetupStartup? = nil) {
        lock.lock()
        guard let run = runs.removeValue(forKey: stage) else {
            lock.unlock()
            return
        }
        try? FileManager.default.removeItem(at: stageFile(stage))
        if stage == .install && outcome == "failed" { installFailed = true }
        lock.unlock()
        count(stage.rawValue, outcome, step: outcome == "done" ? nil : run.step,
              cause: outcome == "failed" ? Self.cause(failure ?? "") : nil, ms: Self.nowMs() - run.startedMs, startup: startup)
    }

    /// At start: a stage file left by an earlier launcher is a stage it never finished.
    func noteAbandoned() {
        for stage in Stage.allCases {
            let file = stageFile(stage)
            guard let data = try? Data(contentsOf: file) else { continue }
            if let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                let started = (json["startedAtMs"] as? NSNumber)?.int64Value ?? 0
                let at = (json["atMs"] as? NSNumber)?.int64Value ?? started
                count(stage.rawValue, "abandoned", step: Self.stepName(json["step"] as? String), cause: nil, ms: at - started)
            }
            try? FileManager.default.removeItem(at: file)
        }
        flushLater()
    }

    private func queuedLines() -> [String] {
        guard let text = try? String(contentsOf: queueFile, encoding: .utf8) else { return [] }
        return text.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    private func writeQueue(_ lines: [String]) {
        if lines.isEmpty {
            try? FileManager.default.removeItem(at: queueFile)
        } else {
            try? Data((lines.joined(separator: "\n") + "\n").utf8).write(to: queueFile, options: .atomic)
        }
    }

    private func count(_ stage: String, _ outcome: String, step: String?, cause: String?, ms: Int64, startup: SetupStartup? = nil,
                       attempt: Int? = nil) {
        guard enabled else { return }
        let seconds = min(max((ms + 500) / 1000, 0), 7 * 24 * 3600)
        var event = "{\"type\":\"setup_outcome\",\"stage\":\"\(stage)\",\"outcome\":\"\(outcome)\""
        if let step { event += ",\"step\":\"\(step)\"" }
        if let cause { event += ",\"cause\":\"\(cause)\"" }
        event += ",\"seconds\":\(seconds)"
        if let attempt { event += ",\"attempt\":\(attempt)" }
        if stage == "install", outcome == "failed" { event += SetupStartup.json(startup) }
        event += "}"
        let line = "{\"eventId\":\"\(UUID().uuidString.lowercased())\",\"occurredAtMs\":\(Self.nowMs()),\"event\":\(event)}"
        log("counts: setup \(stage) \(outcome)\(step.map { " at \($0)" } ?? "")\(cause.map { " \($0)" } ?? "") after \(seconds)s\(attempt.map { " (attempt \($0))" } ?? "")")
        sendLock.lock()
        // A computer that is never online keeps at most a few.
        writeQueue(Array((queuedLines() + [line]).suffix(20)))
        sendLock.unlock()
    }

    /// Sends what waits in the queue, a few batches at most.
    func flush() {
        for _ in 0..<4 {
            if !flushBatch() { return }
        }
    }

    /// Sends one batch of what waits in the queue; keeps it when the worker can't be reached.
    /// True when the batch was taken and more wait.
    private func flushBatch() -> Bool {
        sendLock.lock()
        defer { sendLock.unlock() }
        // An install's `started` goes in a batch of its own: an older worker refuses it, and a
        // refused batch isn't sent again.
        let queued = Array(queuedLines().prefix(20))
        guard let first = queued.first else { return false }
        let lines = Array(queued.prefix { Self.isStarted($0) == Self.isStarted(first) })
        guard enabled else {
            writeQueue([])
            return false
        }
        guard let id = installId() else { return false }
        let prefix = "{\"schemaVersion\":1,\"environment\":\"\(production ? "production" : "development")\","
            + "\"installId\":\"\(id)\",\"release\":\"0.0.0+l\(LauncherUpdater.ownVersion)\",\"platform\":\"darwin\","
        let configured = ProcessInfo.processInfo.environment["STELLA_ANONYMOUS_COUNTS_ENDPOINT"]?
            .trimmingCharacters(in: .whitespaces)
        let endpoint = configured.flatMap { $0.isEmpty ? nil : $0 } ?? (production
            ? "https://stella-v2-telemetry.fromyou.workers.dev/v1/counts"
            : "https://stella-v2-telemetry-dev.fromyou.workers.dev/v1/counts")
        guard let url = URL(string: endpoint) else { return false }
        func post(_ lines: [String]) -> Int {
            var request = URLRequest(url: url, timeoutInterval: 10)
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = Data((prefix + "\"events\":[\(lines.joined(separator: ","))]}").utf8)
            var status = 0
            let done = DispatchSemaphore(value: 0)
            URLSession.shared.dataTask(with: request) { _, response, _ in
                status = (response as? HTTPURLResponse)?.statusCode ?? 0
                done.signal()
            }.resume()
            guard done.wait(timeout: .now() + 12) == .success else { return 0 }
            return status
        }
        var status = post(lines)
        if status == 400, lines.contains(where: { $0.contains(SetupStartup.key) || $0.contains(",\"attempt\":") }) {
            status = post(lines.map { Self.withoutAttempt(SetupStartup.withoutDetails($0)) })
        }
        log("counts: \(lines.count) setup event(s) to \(endpoint): HTTP \(status)")
        // Sent, or refused for good (an older worker): either way not again.
        guard (200..<300).contains(status) || ((400..<500).contains(status) && status != 429) else { return false }
        let rest = Array(queuedLines().dropFirst(lines.count))
        writeQueue(rest)
        return !rest.isEmpty
    }

    /// Flushes behind whatever comes next.
    func flushLater() {
        DispatchQueue.global(qos: .utility).async { [self] in flush() }
    }
}
