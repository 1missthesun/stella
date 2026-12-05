import Foundation

/// Startup wire values mirror launcher/common/setup_report.h and the telemetry contract.
struct SetupStartup {
    static let key = ",\"startup\":{"
    let appRelease: String
    let engineVersion: String
    var termination = "other"
    private(set) var phase = "launching"
    /// Stella said ready (not sent with setup counts; an update's note says "ready" for it).
    var ready = false
    /// The commit this start ran (HEAD at spawn; empty for a bundle); only matched locally.
    var head = ""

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

    /// launcher/common/setup_report.h RETURNED_FROM_NOTE: how the start the launcher went back from ended, beside
    /// refs/stella/returned-from in the checkout's git dir; the app adds it to its would_not_start update count.
    static let returnedFromNote = "stella-returned-from.json"

    static func note(_ startup: SetupStartup?, commit: String) -> String {
        // Only a start of that very commit says how it ended: any other (the checkout moved on after it, a recovery
        // window chosen later) reads as not-started.
        let run = startup.flatMap { !$0.head.isEmpty && $0.head == commit ? $0 : nil }
        let phase = run.map { $0.ready ? "ready" : $0.phase } ?? "not-started"
        return "{\"commit\":\"\(commit)\",\"termination\":\"\(run?.termination ?? "none")\","
            + "\"phase\":\"\(phase)\",\"engine\":\"\(run?.engineVersion ?? "none")\"}\n"
    }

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
}

/// How a new install's setup ended, counted by the launcher itself in Stella's anonymous counts
/// (`setup_outcome`, packages/contracts/telemetry/anonymous-counts.ts): an install that fails or
/// stops before Stella's first window never runs the app that counts everything else.
/// `install` runs from a first install's start to Stella's ready, `hydrate` is the background
/// setup behind it. Each running stage keeps <root>/setup-<stage>.json (its step and start); a
/// launcher that finds one at start knows the last one stopped mid-stage (killed, logged out,
/// shut down) and counts it abandoned. An install stage is also counted `started` as it begins, so
/// one that never says how it ended still shows; it is sent in a batch of its own. Events wait in <root>/setup-counts.jsonl until the
/// telemetry worker takes them, by the rules in launcher/common/setup_queue.h (the Linux and Windows launchers' shared queue):
/// saved to disk first under a stable eventId, removed only for what the worker lists as stored or rejected (or any 2xx from a
/// worker before those lists), retried with backoff while the launcher runs and again at every launch, and never dropped for a
/// failed send. A stage's ending and its stage file change together under the queue's lock, so however the launcher is stopped a stage
/// is counted once. They go under the install id Stella's own counts use (creating
/// it on a first install), honour its opt-out, count as development for test roots and
/// unpublished launchers as Stella does, and are never sent for a self-hosted server. The Linux
/// and Windows launchers do the same (launcher/common/setup_report.h has the shared names).
final class SetupReport {
    enum Stage: String, CaseIterable {
        case install, hydrate, start
    }

    private struct Run {
        var step: String
        var startedMs: Int64
        var eventId: String // what its ending is counted under
        var gen: String // the counts generation it started in
    }

    private let root: URL
    private let dataDir: URL
    private let isPublishedLauncher: Bool
    // Our own computers (a `.stella-internal` file in the home folder) and copies started with STELLA_COUNTS_INTERNAL=1 count in the development dataset, as Stella does (anonymous-counts.ts).
    private var production: Bool {
        let home = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".stella-internal").path
        let isInternal = ProcessInfo.processInfo.environment["STELLA_COUNTS_INTERNAL"] == "1" || FileManager.default.fileExists(atPath: home)
        return isPublishedLauncher && !isInternal
    }
    private let selfHosted: () -> Bool
    private let lock = NSLock()
    private let sendLock = NSLock() // one sender at a time; it also guards the sender's state below
    private let queueLock = NSLock() // with a flock on <root>/setup-counts.lock; order: lock, then the queue
    private var senderFailures = 0
    private let senderWake = NSCondition()
    private var senderRunning = false, senderKicked = false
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
        isPublishedLauncher = Deployment.published && LauncherUpdater.ownVersion != 0 && !paths.isolated
        self.selfHosted = selfHosted
    }

    static let steps: Set<String> = [
        "bootstrap", "bundle", "bun", "engine", "git", "source", "sign", "packages", "start", "after_update", "ordinary",
    ]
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

    /// `hold`: counted and written down, sent only once it is on (see countsState).
    private enum CountsState {
        case on, off, unsure, hold
        var noted: Bool { self == .on || self == .hold }
    }

    /// Where optional telemetry needs a yes first (opt-in): the EU and EEA, the UK, South Korea, China and
    /// Québec, read from this Mac's time zone and locale as the app does
    /// (packages/node-shared/preferences/telemetry-opt-in-region.ts; keep the lists the same).
    private static let optInCountries: Set<String> = [
        "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT",
        "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "IS", "LI", "NO", "GB", "GG", "JE", "IM", "GI", "KR", "CN",
    ]
    private static let optInTimeZones: Set<String> = [
        "Europe/Amsterdam", "Europe/Athens", "Europe/Berlin", "Europe/Bratislava", "Europe/Brussels", "Europe/Bucharest",
        "Europe/Budapest", "Europe/Busingen", "Europe/Copenhagen", "Europe/Dublin", "Europe/Helsinki", "Europe/Lisbon",
        "Europe/Ljubljana", "Europe/Luxembourg", "Europe/Madrid", "Europe/Malta", "Europe/Mariehamn", "Europe/Nicosia",
        "Europe/Oslo", "Europe/Paris", "Europe/Prague", "Europe/Riga", "Europe/Rome", "Europe/Sofia", "Europe/Stockholm",
        "Europe/Tallinn", "Europe/Vaduz", "Europe/Vienna", "Europe/Vilnius", "Europe/Warsaw", "Europe/Zagreb",
        "Europe/London", "Europe/Belfast", "Europe/Guernsey", "Europe/Isle_of_Man", "Europe/Jersey", "Europe/Gibraltar",
        "Asia/Nicosia", "Asia/Famagusta", "Atlantic/Azores", "Atlantic/Canary", "Atlantic/Madeira", "Atlantic/Reykjavik",
        "Africa/Ceuta", "Arctic/Longyearbyen", "America/Cayenne", "America/Guadeloupe", "America/Martinique",
        "America/Marigot", "Indian/Reunion", "Indian/Mayotte",
        "Eire", "GB", "GB-Eire", "Iceland", "Poland", "Portugal", "CET", "EET", "MET", "WET",
        "Asia/Seoul", "ROK",
        "Asia/Shanghai", "Asia/Chongqing", "Asia/Chungking", "Asia/Harbin", "Asia/Urumqi", "Asia/Kashgar", "PRC",
        "America/Montreal", "America/Toronto", "America/Blanc-Sablon", "America/Nipigon", "America/Thunder_Bay",
        "Canada/Eastern", "Atlantic/Jan_Mayen",
    ]

    private static var optInRegion: Bool {
        if optInTimeZones.contains(TimeZone.current.identifier) { return true }
        let locale = Locale.current
        let region = (locale.regionCode ?? "").uppercased()
        if optInCountries.contains(region) { return true }
        return locale.languageCode == "fr" && region == "CA"
    }

    /// Off when the user turned Stella's anonymous counts off, for a self-hosted server, and while Stella has
    /// left telemetry/counts-off (ANONYMOUS_COUNTS_OFF_FILE: the opt-in question unanswered, or signed out on
    /// the user's own AI after its first reply). While neither that nor telemetry/counts-allowed is there (a new
    /// install before Stella's first start, or a Stella from before counts-off) counts are on, as nothing is
    /// chosen yet. In a place that asks first without the user's yes on record (preferences.json telemetryOptIn
    /// "granted") they are held: counted and kept, sent once the yes is there, dropped once Stella leaves
    /// counts-off. Unsure while preferences.json is
    /// there but can't be read or parsed (being written, held by another program): nothing is sent or made
    /// then, and what waits is kept.
    private var countsState: CountsState {
        if selfHosted() { return .off }
        var marker = stat()
        if stat(dataDir.appendingPathComponent("telemetry/counts-off").path, &marker) == 0 { return .off }
        if errno != ENOENT && errno != ENOTDIR { return .unsure }
        if stat(dataDir.appendingPathComponent("telemetry/counts-allowed").path, &marker) != 0,
           errno != ENOENT && errno != ENOTDIR { return .unsure }
        let (state, granted) = preferencesCountsState
        // Without the user's yes on record, a place that asks first holds: Stella hasn't decided yet (it hasn't
        // started here, or it is a Stella from before counts-off), or the Mac moved there since it decided.
        return state == .on && !granted && Self.optInRegion ? .hold : state
    }

    /// The preferences' say, and whether the user's yes to the opt-in question is on record.
    private var preferencesCountsState: (CountsState, Bool) {
        var missing = false
        guard let data = Self.readBytes(dataDir.appendingPathComponent("preferences.json").path, missing: &missing) else {
            return (missing ? .on : .unsure, false)
        }
        guard let prefs = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return (.unsure, false) }
        // Waiting for the user's yes where telemetry needs one first (the app asks).
        let optIn = prefs["telemetryOptIn"] as? String
        if let optIn, optIn != "granted" { return (.off, false) }
        let granted = optIn == "granted"
        if let on = prefs["anonymousCountsEnabled"] as? Bool { return (on ? .on : .off, granted) }
        if let on = prefs["telemetryEnabled"] as? Bool { return (on ? .on : .off, granted) }
        return (.on, granted)
    }

    var enabled: Bool { countsState == .on }

    // ---- Counts generations (rules in launcher/common/setup_queue.h) ----

    private static let genTag = "\tgen=", genMax = 64, genUnknown = "?"

    /// The counts generation now: Stella writes a new one to telemetry/anonymous-counts-consent each time the
    /// counts are turned off; no file is the first, "". nil while it can't be read. Only read: Stella writes it
    /// whole, by a rename.
    private var countsGen: String? {
        let path = dataDir.appendingPathComponent("telemetry/anonymous-counts-consent").path
        let fd = open(path, O_RDONLY | O_CLOEXEC)
        if fd < 0 { return errno == ENOENT ? "" : nil }
        close(fd)
        var missing = false
        guard let data = Self.readBytes(path, missing: &missing),
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let gen = json["gen"] as? String, !gen.isEmpty, gen.utf8.count <= Self.genMax,
              gen.utf8.allSatisfy({ $0 > 32 && $0 < 127 && $0 != 34 && $0 != 92 && $0 != 63 }) else { return nil }
        return gen
    }

    /// The generation a stage starts in, read again a few times before it counts as unknown (what it counts
    /// then is never sent: it can't be shown to be from after a turn-off).
    private func stageGen() -> String {
        // Started while counts may not go (off, or not sure): never counted, whatever comes later.
        guard countsState.noted else { return Self.genUnknown }
        for _ in 0..<4 {
            if let gen = countsGen { return gen }
            usleep(50_000)
        }
        return Self.genUnknown
    }

    /// A queued line's event (what is sent) and the generation it was counted in ("" before generations).
    private static func split(_ line: String) -> (body: String, gen: String) {
        guard let r = line.range(of: genTag) else { return (line, "") }
        return (String(line[..<r.lowerBound]), String(line[r.upperBound...]))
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

    /// pending: an install's `started` line, kept in the stage file until it is in the queue.
    private func save(_ stage: Stage, _ run: Run, pending: String? = nil) {
        var body = "{\"step\":\"\(run.step)\",\"startedAtMs\":\(run.startedMs),\"atMs\":\(Self.nowMs()),\"pid\":\(getpid()),"
            + "\"eventId\":\"\(run.eventId)\",\"gen\":\"\(run.gen)\""
        if let pending {
            let quoted = pending.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
            body += ",\"pending\":\"\(quoted)\""
        }
        Self.writeDurable(stageFile(stage).path, body + "}\n")
    }

    func begin(_ stage: Stage, step: String) {
        lock.lock()
        guard runs[stage] == nil else {
            lock.unlock()
            return
        }
        let run = Run(step: Self.stepName(step), startedMs: Self.nowMs(), eventId: UUID().uuidString.lowercased(),
                      gen: stageGen())
        runs[stage] = run
        if stage != .install {
            save(stage, run)
        } else {
            // The install id Stella will count under, from the start, and which start this is.
            let state = countsState
            var attempt: Int?
            if state.noted { attempt = claimAttempt(id: installId()) }
            // Counted as it starts, so an install that never says how it ended still shows: the stage
            // file holds the line until it is queued, all under the queue's lock.
            let line = !state.noted ? nil : countLine(UUID().uuidString.lowercased(), stage.rawValue, "started", step: nil,
                                                       cause: nil, ms: 0, attempt: attempt)
            withQueueLock {
                if let line {
                    save(stage, run, pending: line)
                    addLocked(line, gen: run.gen)
                }
                save(stage, run)
            }
        }
        lock.unlock()
        flushLater()
    }

    /// An install's `started` or a `start` stage's count: older workers refuse both, so they go in batches of their own.
    private static func isStarted(_ line: String) -> Bool {
        line.contains("\"outcome\":\"started\"") || line.contains("\"stage\":\"start\"")
    }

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

    /// failure: the error's message for "failed". The ending goes in the queue under the id the stage file
    /// names, and the stage file goes, under the queue's lock. outcome nil: the stage ends without a count
    /// (a start that reached ready, or ended as meant).
    func end(_ stage: Stage, _ outcome: String?, failure: String? = nil, startup: SetupStartup? = nil) {
        lock.lock()
        guard let run = runs.removeValue(forKey: stage) else {
            lock.unlock()
            return
        }
        if stage == .install && outcome == "failed" { installFailed = true }
        let line = !countsState.noted ? nil : outcome.map { outcome in countLine(run.eventId, stage.rawValue, outcome,
                                                         step: outcome == "done" && stage != .start ? nil : run.step,
                                                         cause: outcome == "failed" ? Self.cause(failure ?? "") : nil,
                                                         ms: Self.nowMs() - run.startedMs, startup: startup) }
        withQueueLock {
            if let line { addLocked(line, gen: run.gen) }
            Self.writeDurable(stageFile(stage).path, "")
        }
        lock.unlock()
        flushLater()
    }

    /// The running stage's file again, with now as its last sign of life.
    func touch(_ stage: Stage) {
        lock.lock()
        defer { lock.unlock() }
        if let run = runs[stage] { save(stage, run) }
    }

    // ---- A start that doesn't reach the window (launcher/common/setup_report.h has the rules) ----

    static let startTouchSeconds: TimeInterval = 5
    /// The version a start runs: its commit (or app bundle's) and its engine.
    static func startVersion(commit: String, engine: String?) -> String {
        "\(commit.prefix(80)) \((engine ?? "electron").prefix(40))"
    }

    /// The start's kind (SETUP_START_KINDS) from readyFile (per install: LauncherPaths.startReadyFile); nil when no
    /// start has reached ready since it was kept.
    private func startKind(_ version: String, _ readyFile: URL) -> String? {
        guard let text = try? String(contentsOf: readyFile, encoding: .utf8) else { return nil }
        let ready = text.trimmingCharacters(in: .newlines)
        if ready.isEmpty { return nil }
        return ready == version ? "ordinary" : "after_update"
    }

    /// Only while counts may be made: off (or not sure), not even its stage file is written.
    func beginStart(version: String, readyFile: URL) {
        guard countsState.noted else { return }
        begin(.start, step: startKind(version, readyFile) ?? "other")
    }

    /// Stella is ready: the start ends (counted only as the first start of a version after an update), and its
    /// version is the one the next start compares with.
    func startReady(version: String, readyFile: URL) {
        lock.lock()
        let afterUpdate = runs[.start]?.step == "after_update"
        lock.unlock()
        // Before its done is counted: a launcher stopped in between never counts a second one.
        if startKind(version, readyFile) != "ordinary" {
            do { try (version + "\n").write(to: readyFile, atomically: true, encoding: .utf8) } catch {
                log("counts: could not save which version reached ready")
            }
        }
        end(.start, afterUpdate ? "done" : nil)
    }

    /// At start: a stage file left by an earlier launcher is a stage it never finished, unless its ending
    /// is already queued (stopped between the two). Counted under the id it named, so this runs any number
    /// of times for one count.
    func noteAbandoned() {
        let state = countsState
        withQueueLock {
            for stage in Stage.allCases {
                let file = stageFile(stage)
                guard let data = try? Data(contentsOf: file) else { continue }
                if state.noted, let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                    let started = (json["startedAtMs"] as? NSNumber)?.int64Value ?? 0
                    let at = (json["atMs"] as? NSNumber)?.int64Value ?? started
                    // The generation it started in (none: a stage file from before them, the first); nothing is
                    // counted for it if the counts were turned off since.
                    var gen = ""
                    if let named = json["gen"] {
                        if let named = named as? String, named.utf8.count <= Self.genMax,
                           !named.contains(where: { $0 == "\t" || $0 == "\n" || $0 == "\r" }) {
                            gen = named
                        } else {
                            gen = Self.genUnknown
                        }
                    }
                    if let now = countsGen, now != gen {
                        log("counts: setup \(stage.rawValue) started before anonymous counts were last turned off; not counted")
                    } else {
                        if let pending = json["pending"] as? String { addLocked(pending, gen: gen) }
                        let named = (json["eventId"] as? String).flatMap { Self.isInstallId($0) ? $0 : nil }
                        let id = named ?? UUID().uuidString.lowercased()
                        let queued = try? String(contentsOf: queueFile, encoding: .utf8)
                        if Self.lines(queued).contains(where: { Self.lineId($0) == id }) {
                            log("counts: setup \(stage.rawValue) had ended before the launcher stopped; its count waits")
                        } else {
                            addLocked(countLine(id, stage.rawValue, "abandoned", step: Self.stepName(json["step"] as? String),
                                                cause: nil, ms: at - started), gen: gen)
                        }
                    }
                }
                Self.writeDurable(file.path, "")
            }
        }
        flushLater()
    }

    // ---- The queue (rules in launcher/common/setup_queue.h) ----

    private static let maxEvents = 20 // ANONYMOUS_COUNTS_MAX_EVENTS
    private static let maxBody = 8192 // ANONYMOUS_COUNTS_MAX_BODY_BYTES
    private static let envelope = 320
    private static let maxAgeMs: Int64 = 30 * 24 * 60 * 60 * 1000
    private static let maxBytes = 2 * 1024 * 1024
    private static let retryMinMs: Int64 = 5000, retryMaxMs: Int64 = 15 * 60 * 1000, retryAfterMaxMs: Int64 = 60 * 60 * 1000

    /// Holds the queue against this launcher's other threads and any other launcher on this root.
    private func withQueueLock<T>(_ body: () -> T) -> T {
        queueLock.lock()
        defer { queueLock.unlock() }
        let fd = open(root.appendingPathComponent("setup-counts.lock").path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        if fd >= 0 { while flock(fd, LOCK_EX) != 0 && errno == EINTR {} }
        defer { if fd >= 0 { close(fd) } }
        return body()
    }

    /// Replaces path with text, or removes it for "", on disk before it returns.
    @discardableResult
    private static func writeDurable(_ path: String, _ text: String) -> Bool {
        let dir = (path as NSString).deletingLastPathComponent
        defer {
            let d = open(dir, O_RDONLY | O_CLOEXEC)
            if d >= 0 {
                fsync(d)
                close(d)
            }
        }
        if text.isEmpty { return unlink(path) == 0 || errno == ENOENT }
        let tmp = "\(path).tmp-\(getpid())-\(UUID().uuidString.lowercased())"
        let bytes = Array(text.utf8)
        let fd = open(tmp, O_CREAT | O_TRUNC | O_WRONLY | O_CLOEXEC, 0o600)
        guard fd >= 0 else { return false }
        var off = 0, ok = true
        while off < bytes.count {
            let w = bytes[off...].withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
            if w <= 0 {
                ok = false
                break
            }
            off += w
        }
        ok = ok && (fcntl(fd, F_FULLFSYNC) == 0 || fsync(fd) == 0)
        close(fd)
        if ok && rename(tmp, path) == 0 { return true }
        unlink(tmp)
        return false
    }

    private static func lines(_ text: String?) -> [String] {
        (text ?? "").split(whereSeparator: { $0 == "\n" || $0 == "\r\n" || $0 == "\r" })
            .map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    private static func joined(_ lines: [String]) -> String { lines.isEmpty ? "" : lines.joined(separator: "\n") + "\n" }

    /// A queued line's eventId, when it has one the worker would take.
    private static func lineId(_ line: String) -> String? {
        guard let r = line.range(of: "\"eventId\":\"") else { return nil }
        let rest = line[r.upperBound...]
        let id = String(rest.prefix(36))
        guard rest.dropFirst(36).first == "\"", isInstallId(id) else { return nil }
        return id
    }

    private static func lineTime(_ line: String) -> Int64 {
        guard let r = line.range(of: "\"occurredAtMs\":") else { return 0 }
        return Int64(line[r.upperBound...].prefix { $0.isASCII && $0.isNumber }) ?? 0
    }

    /// The queue with add appended (once per id) as counted in generation addGen, what the worker would
    /// never take left out (no valid id, older than it keeps), and the oldest dropped past maxBytes; with gen
    /// (the current generation; nil while it can't be read), every line from another one left out too.
    private static func compact(_ text: String?, adding add: String?, addGen: String = "", now: Int64,
                                gen: String?) -> (lines: [String], dropped: Int, stale: Int) {
        var out: [String] = [], seen = Set<String>(), dropped = 0, stale = 0
        for line in lines(text) {
            let at = lineTime(line)
            guard let id = lineId(line), !(at > 0 && at < now - maxAgeMs), seen.insert(id).inserted else {
                dropped += 1
                continue
            }
            if let gen, split(line).gen != gen {
                stale += 1
                continue
            }
            out.append(line)
        }
        if let add = add?.trimmingCharacters(in: .whitespacesAndNewlines), let id = lineId(add), !seen.contains(id) {
            if let gen, addGen != gen {
                stale += 1 // counted before the last turn-off
            } else {
                out.append(addGen.isEmpty ? add : add + genTag + addGen)
            }
        }
        var total = out.reduce(0) { $0 + $1.utf8.count + 1 }
        while total > maxBytes, !out.isEmpty {
            total -= out.removeFirst().utf8.count + 1
            dropped += 1
        }
        return (out, dropped + stale, stale)
    }

    private func logDropped(_ dropped: Int, stale: Int) {
        if stale > 0 { log("counts: left out \(stale) setup event(s) counted before anonymous counts were last turned off") }
        if dropped > stale {
            log("counts: left out \(dropped - stale) queued setup event(s) the worker would not take (too old, unreadable, or past the queue's size)")
        }
    }

    /// Saves line, counted in generation gen, in the queue (once per event id), on disk before it returns;
    /// left out if the counts were turned off since. With the queue locked.
    private func addLocked(_ line: String, gen: String) {
        let text = try? String(contentsOf: queueFile, encoding: .utf8)
        let (kept, dropped, stale) = Self.compact(text, adding: line, addGen: gen, now: Self.nowMs(), gen: countsGen)
        let next = Self.joined(kept)
        if next != (text ?? ""), !Self.writeDurable(queueFile.path, next) { log("counts: could not save a setup event") }
        logDropped(dropped, stale: stale)
    }

    /// A setup_outcome event's queue line under eventId.
    private func countLine(_ eventId: String, _ stage: String, _ outcome: String, step: String?, cause: String?, ms: Int64,
                           startup: SetupStartup? = nil, attempt: Int? = nil) -> String {
        let seconds = min(max((ms + 500) / 1000, 0), 7 * 24 * 3600)
        // A start whose kind isn't known goes without one.
        let step = stage == Stage.start.rawValue && step == "other" ? nil : step
        var event = "{\"type\":\"setup_outcome\",\"stage\":\"\(stage)\",\"outcome\":\"\(outcome)\""
        if let step { event += ",\"step\":\"\(step)\"" }
        if let cause { event += ",\"cause\":\"\(cause)\"" }
        event += ",\"seconds\":\(seconds)"
        if let attempt { event += ",\"attempt\":\(attempt)" }
        if stage == "install", outcome == "failed" { event += SetupStartup.json(startup) }
        if stage == Stage.start.rawValue, outcome != "done", let startup { event += SetupStartup.json(startup) }
        event += "}"
        log("counts: setup \(stage) \(outcome)\(step.map { " at \($0)" } ?? "")\(cause.map { " \($0)" } ?? "") after \(seconds)s\(attempt.map { " (attempt \($0))" } ?? "")")
        return "{\"eventId\":\"\(eventId)\",\"occurredAtMs\":\(Self.nowMs()),\"event\":\(event)}"
    }

    /// Up to maxEvents of the oldest events of generation gen, all `started` or none, within the worker's
    /// body size (only the events: the generation stays here).
    private func pick(_ lines: [String], gen: String) -> (lines: [String], ids: [String]) {
        var out: [String] = [], ids: [String] = [], size = 0, started: Bool?
        for tagged in lines where out.count < Self.maxEvents {
            let (line, lineGen) = Self.split(tagged)
            guard lineGen == gen, let id = Self.lineId(line) else { continue }
            let isStarted = Self.isStarted(line)
            if let started, started != isStarted { continue }
            let n = line.utf8.count + (out.isEmpty ? 0 : 1)
            if size + n > Self.maxBody - Self.envelope {
                if out.isEmpty { continue } // can't go in any batch; the worker would refuse it whole
                break
            }
            out.append(line)
            ids.append(id)
            size += n
            started = isStarted
        }
        return (out, ids)
    }

    private enum Verdict { case answered, untaken }

    /// What the worker's answer means for a batch: for .answered, the ids to remove and how many it deferred.
    private static func answer(_ status: Int, _ body: Data?, ids: [String]) -> (Verdict, removed: [String], deferred: Int) {
        let json = body.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
        if (200..<300).contains(status) {
            // A worker from before the lists: a 2xx took the whole batch.
            guard json?["stored"] is [Any] else { return (.answered, ids, 0) }
            func listed(_ key: String) -> Set<String> {
                Set(((json?[key] as? [Any]) ?? []).compactMap { ($0 as? String) ?? (($0 as? [String: Any])?["eventId"] as? String) })
            }
            let gone = listed("stored").union(listed("rejected")), later = listed("deferred")
            return (.answered, ids.filter { gone.contains($0) }, ids.filter { !gone.contains($0) && later.contains($0) }.count)
        }
        // The worker rejects an event it can't take inside its 2xx answer: a 400 or 413 waits like any failure.
        return (.untaken, [], 0)
    }

    private static func jitter(_ d: Int64) -> Int64 {
        let spread = d / 4
        return spread > 0 ? d - spread + Int64.random(in: 0...(2 * spread)) : d
    }

    /// The wait after a round that sent nothing that was taken.
    private func backoff(_ retryAfterMs: Int64) -> Int64 {
        senderFailures += 1
        var d = Self.retryMinMs
        for _ in 1..<max(senderFailures, 1) where d < Self.retryMaxMs { d *= 2 }
        d = Self.jitter(min(d, Self.retryMaxMs))
        return max(min(retryAfterMs, Self.retryAfterMaxMs), d)
    }

    /// One round of sending: the oldest batch that can go, then what the worker answered removed from the
    /// queue. How long until the next round: 0 at once, nil when nothing waits.
    private func round() -> Int64? {
        sendLock.lock()
        defer { sendLock.unlock() }
        let now = Self.nowMs(), state = countsState
        var batch: [String] = [], ids: [String] = [], waits = false, gen: String?
        withQueueLock {
            let text = try? String(contentsOf: queueFile, encoding: .utf8)
            if state == .off {
                // Turned off: what waits goes too, and nothing is sent.
                if text != nil {
                    Self.writeDurable(queueFile.path, "")
                    log("counts: anonymous counts are off; removed the waiting setup events")
                }
                return
            }
            // What was counted before the last turn-off goes, once the generation can be read.
            gen = countsGen
            let (kept, dropped, stale) = Self.compact(text, adding: nil, now: now, gen: gen)
            if dropped > 0 {
                Self.writeDurable(queueFile.path, Self.joined(kept))
                logDropped(dropped, stale: stale)
            }
            waits = !kept.isEmpty
            if waits && state == .on, let gen { (batch, ids) = pick(kept, gen: gen) }
        }
        guard waits else { return nil }
        guard state == .on, let gen else {
            log("counts: can't read whether anonymous counts are on\(gen == nil ? " (or since when)" : ""); setup events wait")
            return backoff(0)
        }
        guard !batch.isEmpty else { return nil }
        // Looked at again just before anything leaves, with the install id: still on, and not turned off (and
        // maybe on again) since the batch was picked.
        guard let id = installId(), countsState == .on, countsGen == gen else { return backoff(0) }
        let production = self.production
        let prefix = "{\"schemaVersion\":1,\"environment\":\"\(production ? "production" : "development")\","
            + "\"installId\":\"\(id)\",\"release\":\"0.0.0+l\(LauncherUpdater.ownVersion)\",\"platform\":\"darwin\","
        let configured = ProcessInfo.processInfo.environment["STELLA_ANONYMOUS_COUNTS_ENDPOINT"]?
            .trimmingCharacters(in: .whitespaces)
        let endpoint = configured.flatMap { $0.isEmpty ? nil : $0 } ?? (production
            ? "https://stella-v2-telemetry.fromyou.workers.dev/v1/counts"
            : "https://stella-v2-telemetry-dev.fromyou.workers.dev/v1/counts")
        guard let url = URL(string: endpoint) else { return nil }
        func post(_ lines: [String]) -> (status: Int, body: Data?, retryAfterMs: Int64) {
            var request = URLRequest(url: url, timeoutInterval: 10)
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = Data((prefix + "\"events\":[\(lines.joined(separator: ","))]}").utf8)
            var status = 0, answer: Data?, retryAfter: Int64 = 0
            let done = DispatchSemaphore(value: 0)
            URLSession.shared.dataTask(with: request) { data, response, _ in
                if let http = response as? HTTPURLResponse {
                    status = http.statusCode
                    answer = data
                    if let value = http.value(forHTTPHeaderField: "Retry-After"), let seconds = Int64(value.trimmingCharacters(in: .whitespaces)) {
                        retryAfter = seconds * 1000
                    }
                }
                done.signal()
            }.resume()
            guard done.wait(timeout: .now() + 12) == .success else { return (0, nil, 0) }
            return (status, answer, retryAfter)
        }
        let result = post(batch)
        let (verdict, removed, deferred) = Self.answer(result.status, result.body, ids: ids)
        if !removed.isEmpty {
            let gone = Set(removed)
            withQueueLock {
                let text = try? String(contentsOf: queueFile, encoding: .utf8)
                Self.writeDurable(queueFile.path, Self.joined(Self.lines(text).filter { Self.lineId($0).map { !gone.contains($0) } ?? true }))
            }
        }
        var next: Int64
        if verdict == .answered, !removed.isEmpty {
            senderFailures = 0
            // What it deferred (ahead of its clock) or didn't list waits; the rest may go now.
            next = removed.count < ids.count ? backoff(result.retryAfterMs) : 0
        } else {
            next = backoff(result.retryAfterMs)
        }
        log("counts: \(ids.count) setup event(s) to \(endpoint): HTTP \(result.status); "
            + "\(removed.count) done\(deferred > 0 ? ", some deferred" : ""), next try \(next == 0 ? "now" : "in \((next + 500) / 1000)s")")
        return next
    }

    /// Sends what can go now (before an exit or relaunch); stops at the first round that can't.
    func flush() {
        for _ in 0..<8 {
            if round() != 0 { return }
        }
    }

    /// Sends behind whatever comes next, and keeps at it while the launcher runs; woken by every new event.
    func flushLater() {
        senderWake.lock()
        senderKicked = true
        senderWake.signal()
        let start = !senderRunning
        senderRunning = true
        senderWake.unlock()
        guard start else { return }
        Thread.detachNewThread { [self] in
            while true {
                let next = round()
                senderWake.lock()
                if next != 0 {
                    let deadline = next.map { Date(timeIntervalSinceNow: Double($0) / 1000) }
                    while !senderKicked {
                        if let deadline {
                            if !senderWake.wait(until: deadline) { break }
                        } else {
                            senderWake.wait()
                        }
                    }
                }
                senderKicked = false
                senderWake.unlock()
            }
        }
    }
}
