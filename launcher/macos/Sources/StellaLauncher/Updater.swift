import AppKit
import Darwin
import Foundation

enum InstanceLock {
    private static var fd: Int32 = -1

    static func acquire(_ url: URL, wait: TimeInterval) -> Bool {
        if fd < 0 { fd = open(url.path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600) }
        guard fd >= 0 else { return false }
        let deadline = Date().addingTimeInterval(wait)
        while flock(fd, LOCK_EX | LOCK_NB) != 0 {
            if Date() >= deadline { return false }
            usleep(100_000)
        }
        return true
    }

    static func release() {
        if fd >= 0 { flock(fd, LOCK_UN) }
    }
}

final class LauncherUpdater {
    static let defaultBase = "\(Deployment.releasesURL)/launcher/stable"
    static let asset = "Stella-macos.zip"
    static let requirement =
        "anchor apple generic and certificate leaf[subject.OU] = \"\(Deployment.appleTeamID)\" and identifier \"com.stella.launcher\""
    static let interval: TimeInterval = 6 * 60 * 60
    /// After a check that failed.
    static let retryInterval: TimeInterval = 60 * 60

    static var ownVersion: Int {
        (Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String)
            .flatMap { Int($0.trimmingCharacters(in: .whitespaces)) } ?? 0
    }

    private let paths: LauncherPaths
    private let base: String?
    private let selfTest: Bool
    private let checkInterval: TimeInterval
    private let requirement: String
    private let queue = DispatchQueue(label: "launcher-update", qos: .utility)
    private let lock = NSLock()
    private var staged: Int?
    private var stopped = false
    private let firstCheck = DispatchGroup()
    private var firstOutcome: CheckOutcome?
    private var progressHandler: ((String, Double, Double) -> Void)?
    private var lastProgress: (String, Double, Double)?

    enum CheckOutcome {
        case off
        case current
        case staged(Int)
        case failed(String)
        case timedOut
    }

    private var work: URL { paths.root.appendingPathComponent("launcher-update") }
    private var previousDir: URL { paths.root.appendingPathComponent("launcher-previous") }
    var holdFile: URL { paths.root.appendingPathComponent("launcher-handover-hold.json") }

    init(paths: LauncherPaths, selfTest: Bool) {
        self.paths = paths
        self.selfTest = selfTest
        checkInterval = max(5, Options.seconds("STELLA_LAUNCHER_UPDATE_INTERVAL_SECONDS", Self.interval))
        let env = ProcessInfo.processInfo.environment
        let override = (env["STELLA_LAUNCHER_UPDATE_URL"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !override.isEmpty {
            base = override.hasSuffix("/") ? String(override.dropLast()) : override
            let testRequirement = (env["STELLA_LAUNCHER_UPDATE_REQUIREMENT"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            requirement = testRequirement.isEmpty ? Self.requirement : testRequirement
        } else {
            base = Self.ownVersion == 0 || selfTest || paths.isolated ? nil : Self.defaultBase
            requirement = Self.requirement
        }
    }

    var stagedVersion: Int? {
        lock.lock()
        defer { lock.unlock() }
        return staged
    }

    var updatesOn: Bool { base != nil && !stopped }

    /// The launcher now in this bundle's place when it is newer than this one, whoever put it
    /// there (this launcher's updater, an earlier one, the user dragging in a new copy): the
    /// bundle's Info.plist read from disk, not the one this process started with.
    var stagedOnDisk: Int? {
        guard Self.ownVersion > 0, !selfTest else { return nil }
        lock.lock()
        let mine = staged
        lock.unlock()
        let plist = Bundle.main.bundleURL.appendingPathComponent("Contents/Info.plist")
        let onDisk = (NSDictionary(contentsOf: plist)?["CFBundleVersion"] as? String)
            .flatMap { Int($0.trimmingCharacters(in: .whitespaces)) } ?? 0
        let newest = max(mine ?? 0, onDisk)
        return newest > Self.ownVersion ? newest : nil
    }

    /// Checks now (on the update queue, after any check already running) and waits for it.
    func checkNow(timeout: TimeInterval, progress: @escaping (String, Double, Double) -> Void) -> CheckOutcome {
        guard base != nil else { return .off }
        lock.lock()
        progressHandler = progress
        lock.unlock()
        let done = DispatchSemaphore(value: 0)
        var outcome: CheckOutcome = .timedOut
        queue.async { [self] in
            let result = check()
            lock.lock()
            outcome = result
            lastProgress = nil
            lock.unlock()
            done.signal()
        }
        let finished = done.wait(timeout: .now() + timeout) == .success
        lock.lock()
        progressHandler = nil
        let result = finished ? outcome : .timedOut
        lock.unlock()
        return result
    }

    func start() {
        guard let base else {
            log("update: off (version \(Self.ownVersion))")
            return
        }
        let delay = Options.seconds("STELLA_LAUNCHER_UPDATE_DELAY_SECONDS", 0)
        log("update: version \(Self.ownVersion); checking \(base) in \(Int(delay))s, then every \(Int(checkInterval))s")
        firstCheck.enter()
        schedule(after: delay)
    }

    func waitForFirstCheck(timeout: TimeInterval, progress: @escaping (String, Double, Double) -> Void) -> CheckOutcome {
        guard base != nil else { return .off }
        lock.lock()
        let replay = lastProgress
        progressHandler = progress
        lock.unlock()
        if let replay { progress(replay.0, replay.1, replay.2) }
        let finished = firstCheck.wait(timeout: .now() + timeout) == .success
        lock.lock()
        progressHandler = nil
        let outcome = firstOutcome
        lock.unlock()
        guard finished, let outcome else { return .timedOut }
        if case .current = outcome, let staged = stagedVersion { return .staged(staged) }
        return outcome
    }

    private func report(_ status: String, _ from: Double, _ to: Double) {
        lock.lock()
        lastProgress = (status, from, to)
        let handler = progressHandler
        lock.unlock()
        handler?(status, from, to)
    }

    func startedSuccessfully() {
        queue.async { [self] in
            guard stagedVersion == nil else { return }
            // An update staging stopped part way leaves a hidden bundle beside the installed one
            // (stage): the installed launcher is whole either way, so the leftover goes.
            let bundle = Bundle.main.bundleURL
            let prefix = ".\(bundle.deletingPathExtension().lastPathComponent)-update-"
            let folder = bundle.deletingLastPathComponent()
            for name in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
            where name.hasPrefix(prefix) && name.hasSuffix(".app") {
                if (try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))) != nil {
                    log("update: removed \(name), left by an update that stopped part way")
                }
            }
            guard FileManager.default.fileExists(atPath: previousDir.path) else { return }
            do {
                try FileManager.default.removeItem(at: previousDir)
                log("update: removed the previous launcher")
            } catch {
                log("update: could not remove the previous launcher: \(error)")
            }
        }
    }

    private func schedule(after delay: TimeInterval) {
        queue.asyncAfter(wallDeadline: .now() + delay) { [self] in
            let outcome = check()
            lock.lock()
            let first = firstOutcome == nil
            if first { firstOutcome = outcome }
            lastProgress = nil
            lock.unlock()
            if first { firstCheck.leave() }
            // Wall-clock time: a Mac that sleeps still checks when it's awake.
            if case .failed = outcome {
                if !stopped { schedule(after: min(checkInterval, Self.retryInterval)) }
            } else if !stopped {
                schedule(after: checkInterval)
            }
        }
    }

    private func check() -> CheckOutcome {
        guard let base else { return .off }
        let fm = FileManager.default
        let bundle = Bundle.main.bundleURL
        guard bundle.pathExtension == "app" else {
            log("update: not running from an app bundle (\(bundle.path)); not updating")
            stopped = true
            return .off
        }
        guard fm.isWritableFile(atPath: bundle.path),
              fm.isWritableFile(atPath: bundle.deletingLastPathComponent().path)
        else {
            log("update: \(bundle.path) is not writable; not updating this run")
            stopped = true
            return .off
        }

        log("update: checking")
        do {
            let latest = try fetchVersion(base)
            let current = max(Self.ownVersion, stagedVersion ?? 0, stagedOnDisk ?? 0)
            guard latest > current else {
                log("update: up to date (latest \(latest), have \(current))")
                return .current
            }
            log("update: \(latest) available")
            report("Downloading update…", 0.05, 0.6)
            try? fm.removeItem(at: work)
            try fm.createDirectory(at: work, withIntermediateDirectories: true)
            defer { try? fm.removeItem(at: work) }

            let sha = try expectedSHA(base)
            guard let zipURL = URL(string: "\(base)/\(Self.asset)") else { throw LauncherError("bad update URL") }
            let zip = work.appendingPathComponent(Self.asset)
            try Net.download(zipURL, to: zip, sha256: sha)
            log("update: downloaded \(latest) (sha256 \(sha.prefix(12)))")
            report("Setting things up…", 0.6, 0.85)
            let unpacked = work.appendingPathComponent("unpacked")
            let unzip = try Shell.run("/usr/bin/ditto", ["-x", "-k", zip.path, unpacked.path], env: Self.toolEnv, timeout: 300)
            guard unzip.code == 0 else { throw LauncherError("could not unpack \(Self.asset): \(Self.trim(unzip.stderr))") }
            let app = unpacked.appendingPathComponent("Stella.app")
            guard fm.fileExists(atPath: app.path) else { throw LauncherError("\(Self.asset) has no Stella.app") }

            try verify(app, version: latest)
            log("update: verified \(latest)")
            report("Finishing up…", 0.85, 0.95)
            try stage(app, version: latest, at: bundle)
            log("update: staged \(latest) at \(bundle.path); the previous launcher is in \(previousDir.path)")
            return .staged(latest)
        } catch let error as StageRefused {
            log("update: \(error.description); not updating this run")
            stopped = true
            return .failed(error.description)
        } catch {
            log("update: failed: \(error)")
            return .failed("\(error)")
        }
    }

    private func fetchVersion(_ base: String) throws -> Int {
        let text = try fetchText("\(base)/VERSION")
        guard let version = Int(text.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            throw LauncherError("VERSION is not a number: \(text.prefix(40))")
        }
        return version
    }

    private func expectedSHA(_ base: String) throws -> String {
        let sums = try fetchText("\(base)/SHA256SUMS")
        for line in sums.split(whereSeparator: \.isNewline) {
            let fields = line.split(maxSplits: 1, whereSeparator: \.isWhitespace)
            guard fields.count == 2 else { continue }
            var name = fields[1].trimmingCharacters(in: .whitespaces)
            if name.hasPrefix("*") { name.removeFirst() }
            let hash = fields[0].lowercased()
            if name == Self.asset, hash.count == 64, hash.allSatisfy(\.isHexDigit) { return hash }
        }
        throw LauncherError("SHA256SUMS has no \(Self.asset)")
    }

    private func fetchText(_ address: String) throws -> String {
        guard let url = URL(string: address) else { throw LauncherError("bad URL \(address)") }
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let (data, response) = try Net.fetch(request)
        guard response.statusCode == 200 else { throw LauncherError("HTTP \(response.statusCode) for \(url.lastPathComponent)") }
        return String(decoding: data, as: UTF8.self)
    }

    private func verify(_ app: URL, version: Int) throws {
        let sign = try Shell.run(
            "/usr/bin/codesign", ["--verify", "--deep", "--strict", "-R=\(requirement)", app.path],
            env: Self.toolEnv, timeout: 120)
        guard sign.code == 0 else { throw LauncherError("signature check failed: \(Self.trim(sign.stderr))") }
        let executable = app.appendingPathComponent("Contents/MacOS/StellaLauncher")
        let probe = try Shell.run(executable.path, ["--version"], env: Self.toolEnv, timeout: 30)
        let reported = probe.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
        guard probe.code == 0, reported == String(version) else {
            throw LauncherError("the new launcher's --version said \"\(reported.prefix(40))\" (exit \(probe.code)), expected \(version)")
        }
    }

    private struct StageRefused: Error, CustomStringConvertible {
        let description: String
    }

    /// Puts the verified update at the installed bundle's path without that path ever being empty:
    /// the update is first moved next to the bundle (same folder, so same volume), then one
    /// renamex_np(RENAME_SWAP) exchanges the two, and only then is the old bundle (now at the staging
    /// name) moved away. A launcher stopped at any point leaves a whole launcher at the installed
    /// path, old or new. Where the volume can't swap, the installed bundle is left alone and the
    /// update isn't staged: no remove-then-move.
    private func stage(_ app: URL, version: Int, at bundle: URL) throws {
        let fm = FileManager.default
        lock.lock()
        defer { lock.unlock() }
        let beside = bundle.deletingLastPathComponent()
            .appendingPathComponent(".\(bundle.deletingPathExtension().lastPathComponent)-update-\(version).app")
        try? fm.removeItem(at: beside)
        do {
            try fm.moveItem(at: app, to: beside)
        } catch {
            throw StageRefused(description: "could not put the update beside \(bundle.path): \(error.localizedDescription)")
        }
        let swapped = beside.withUnsafeFileSystemRepresentation { from in
            bundle.withUnsafeFileSystemRepresentation { to in
                guard let from, let to else { return Int32(-1) }
                return renamex_np(from, to, UInt32(RENAME_SWAP))
            }
        }
        if swapped != 0 {
            let reason = String(cString: strerror(errno))
            try? fm.removeItem(at: beside)
            throw StageRefused(description: "could not swap the update into \(bundle.path) (\(reason)); the installed launcher stays")
        }
        // `beside` now holds the launcher that was installed: kept as the previous one (the first
        // stage of this run) or dropped (a later one replaced an update this run staged).
        if staged == nil {
            try? fm.removeItem(at: previousDir)
            let aside = previousDir.appendingPathComponent("Stella.app")
            if (try? fm.createDirectory(at: previousDir, withIntermediateDirectories: true)) == nil ||
                (try? fm.moveItem(at: beside, to: aside)) == nil {
                log("update: could not keep the previous launcher in \(previousDir.path); removing it")
                try? fm.removeItem(at: beside)
            }
        } else {
            try? fm.removeItem(at: beside)
        }
        staged = version
    }

    func handOver(to version: Int, hold: [String: Any]?, showWindow: Bool = false) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        log("update: handing over to \(version)")
        let bundle = Bundle.main.bundleURL
        var args = showWindow ? ["--start", "--show"] : ["--start"]
        if let hold, JSONSerialization.isValidJSONObject(hold),
           let data = try? JSONSerialization.data(withJSONObject: hold),
           (try? data.write(to: holdFile, options: .atomic)) != nil {
            args += ["--hold-window", holdFile.path]
        }
        let config = NSWorkspace.OpenConfiguration()
        config.createsNewApplicationInstance = true
        config.activates = false
        config.addsToRecentItems = false
        config.arguments = args
        config.environment = ProcessInfo.processInfo.environment.filter { Self.handoverEnvironment.contains($0.key) }

        InstanceLock.release()
        let opened = DispatchSemaphore(value: 0)
        var failure: Error?
        DispatchQueue.main.async {
            NSWorkspace.shared.openApplication(at: bundle, configuration: config) { app, error in
                if let error {
                    failure = error
                } else if let app {
                    log("update: launcher \(version) started as pid \(app.processIdentifier)")
                }
                opened.signal()
            }
        }
        if opened.wait(timeout: .now() + 20) == .timedOut {
            failure = LauncherError("no answer from Launch Services within 20s")
        }
        if let failure {
            log("update: handover to \(version) failed: \(failure)")
            guard InstanceLock.acquire(paths.lockFile, wait: 0) else {
                log("update: the new launcher took the lock anyway; leaving Stella to it")
                return true
            }
            try? FileManager.default.removeItem(at: holdFile)
            return false
        }
        Thread.sleep(forTimeInterval: 2)
        return true
    }

    /// What a handover gives the next launcher, which Launch Services starts with a fresh
    /// environment: the launcher's own settings, then what it hands Stella on purpose (the releases
    /// override, a data folder, a test root's harness and browser bridge). Nothing else named
    /// STELLA_* goes along: what a launcher sets for Stella is set again by the next one, and
    /// whatever started this launcher (Stella, an agent's shell) may have left its own behind.
    /// packages/desktop/electron/launcher-handover.ts keeps the same list
    /// (scripts/invariants/native-launcher-handover-env.mjs).
    static let handoverEnvironment: Set<String> = [
        "STELLA_LAUNCHER_ROOT", "STELLA_LAUNCHER_KEY_FILE", "STELLA_LAUNCHER_BACKEND_URL",
        "STELLA_LAUNCHER_ENGINE", "STELLA_LAUNCHER_ENGINE_BIN", "STELLA_LAUNCHER_BUNDLE_MANIFEST",
        "STELLA_LAUNCHER_MIRROR_URL", "STELLA_LAUNCHER_UPDATE_URL", "STELLA_LAUNCHER_UPDATE_REQUIREMENT",
        "STELLA_LAUNCHER_UPDATE_INTERVAL_SECONDS", "STELLA_LAUNCHER_UPDATE_DELAY_SECONDS",
        "STELLA_LAUNCHER_READY_TIMEOUT_SECONDS", "STELLA_LAUNCHER_STABLE_SECONDS",
        "STELLA_LAUNCHER_PREPARE_TIMEOUT_SECONDS", "STELLA_LAUNCHER_IDENTITY_RETRY_SECONDS",
        "STELLA_LAUNCHER_REPAIR_SECONDS", "STELLA_LAUNCHER_ELECTRON_IDENTITY_URL",
        "STELLA_LAUNCHER_UNSIGNED_ELECTRON",
        "STELLA_RELEASES_URL", "STELLA_DATA_DIR", "STELLA_DEV_HARNESS", "STELLA_DEV_HARNESS_STORAGE_KEY",
        "STELLA_DEV_HARNESS_STORAGE_KEY_FILE", "STELLA_DEV_HARNESS_SESSION_TOKEN",
        "STELLA_V2_DEV_USER_DATA_DIR", "STELLA_REMOTE_DEBUG_PORT", "STELLA_BROWSER_BRIDGE",
        "STELLA_BROWSER_SOCKET_DIR", "STELLA_BROWSER_EXT_PORT",
    ]

    private static let toolEnv = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin"]

    private static func trim(_ text: String) -> String {
        String(text.trimmingCharacters(in: .whitespacesAndNewlines).suffix(400))
    }
}
