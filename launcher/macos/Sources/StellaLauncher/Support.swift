import CryptoKit
import Foundation

struct LauncherError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

struct LauncherPaths {
    let root: URL
    let isolated: Bool
    var server: ServerConfig? = nil

    static func resolve() -> LauncherPaths {
        let raw = ProcessInfo.processInfo.environment["STELLA_LAUNCHER_ROOT"]?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !raw.isEmpty {
            let expanded = (raw as NSString).expandingTildeInPath
            return LauncherPaths(root: URL(fileURLWithPath: expanded).standardizedFileURL, isolated: true)
        }
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return LauncherPaths(root: support.appendingPathComponent("Stella"), isolated: false)
    }

    var serverFile: URL { root.appendingPathComponent("server.json") }
    private var installRoot: URL {
        guard let server else { return root }
        return root.appendingPathComponent("servers").appendingPathComponent(server.serverId)
    }
    var app: URL { installRoot.appendingPathComponent("app") }
    var appStaging: URL { installRoot.appendingPathComponent("app.partial") }
    var runtimes: URL { root.appendingPathComponent("runtimes") }
    var bundles: URL { root.appendingPathComponent("bundles") }
    var logs: URL { root.appendingPathComponent("logs") }
    var launcherLog: URL { logs.appendingPathComponent("launcher.log") }
    var electronLog: URL { logs.appendingPathComponent("electron.log") }
    var installLog: URL { logs.appendingPathComponent("install.log") }
    var signingPub: URL { root.appendingPathComponent("signing.pub") }
    var stateFile: URL { installRoot.appendingPathComponent("launcher-state.json") }
    var lockFile: URL { root.appendingPathComponent("launcher.lock") }
    var isolatedUserData: URL { root.appendingPathComponent("user-data") }
    var isolatedHome: URL { root.appendingPathComponent("stella-home") }
    /// A first install's hydration progress (app-hydration.ts reads it).
    var hydrationFile: URL { root.appendingPathComponent("hydration.json") }
}

struct ServerConfig: Equatable {
    let origin: String
    let serverId: String
    let name: String

    static func normalizeOrigin(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed), let scheme = url.scheme?.lowercased(),
              let host = url.host?.lowercased(), !host.isEmpty,
              url.user == nil, url.password == nil
        else { return nil }
        let local = host == "localhost" || host == "127.0.0.1"
        guard scheme == "https" || (scheme == "http" && local) else { return nil }
        guard url.path.isEmpty || url.path == "/", url.query == nil, url.fragment == nil else { return nil }
        return url.port.map { "\(scheme)://\(host):\($0)" } ?? "\(scheme)://\(host)"
    }

    static func load(_ file: URL) -> ServerConfig? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let origin = (json["origin"] as? String).flatMap(normalizeOrigin),
              let serverId = json["serverId"] as? String,
              serverId.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil
        else {
            log("server: ignoring \(file.path): not a valid server file")
            return nil
        }
        if origin == normalizeOrigin(Pins.defaultBackendURL) { return nil }
        let name = (json["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return ServerConfig(origin: origin, serverId: serverId, name: name.isEmpty ? "Stella" : String(name.prefix(80)))
    }
}

enum Deployment {
    private static func value(_ key: String, _ fallback: String) -> String {
        let configured = (Bundle.main.object(forInfoDictionaryKey: key) as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return configured.isEmpty ? fallback : configured
    }

    static let backendURL = value("StellaBackendURL", "https://stella-v2-cloud-builder-prod.fromyou.workers.dev")
    static let releasesURL = value("StellaReleasesURL", "https://dl.stella.sh")
    static let appleTeamID = value("StellaAppleTeamID", "7UVYHQ763X")
    /// "1" only in a build made to publish (build-launchers.yml with publish): Stella counts
    /// installs on any other build as tests (anonymous-counts.ts).
    static let published = value("StellaLauncherPublished", "0") == "1"
}

enum Pins {
    struct Asset {
        let url: String
        let sha256: String
        let member: String?
    }

    static var platformKey: String {
        #if arch(arm64)
        return "darwin-arm64"
        #else
        return "darwin-x64"
        #endif
    }

    static let bunVersion = "1.4.4"
    static let bun: [String: Asset] = [
        "darwin-arm64": Asset(
            url: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/bun-darwin-aarch64.zip",
            sha256: "c240d7f0ccb90c263a849fcdb09b7ee62630d921348ed6aafda86b9d577bc510",
            member: "bun-darwin-aarch64/bun"),
        "darwin-x64": Asset(
            url: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/bun-darwin-x64.zip",
            sha256: "50a3491f73abc2fe81673171a85762d3bc2cc1680ccecadd983de99adf77977e",
            member: "bun-darwin-x64/bun"),
    ]

    static let gitVersion = "2.53.0"
    static let git: [String: Asset] = [
        "darwin-arm64": Asset(
            url: "\(Deployment.releasesURL)/git-runtime/objects/40b8edd68fa4f93cd150009a4de58aa94a41c714f848404d6de1b9ee6d3e8107.tar.gz",
            sha256: "40b8edd68fa4f93cd150009a4de58aa94a41c714f848404d6de1b9ee6d3e8107",
            member: nil),
        "darwin-x64": Asset(
            url: "\(Deployment.releasesURL)/git-runtime/objects/62b488592a272a3e5b4435351b085839227b6c6b781d7a883dfa89427a6ffd66.tar.gz",
            sha256: "62b488592a272a3e5b4435351b085839227b6c6b781d7a883dfa89427a6ffd66",
            member: nil),
    ]

    static let defaultBackendURL = Deployment.backendURL
    /// The local name of the published version: `refs/heads/main` and `refs/remotes/stella-upstream/main`,
    /// whichever upstream branch it came from (UpstreamChannel).
    static let upstreamBranch = "main"
    static let upstreamRemoteName = "stella-upstream"
}

/// The published source has two branches (packages/contracts/app-source-channel.ts): main stops at the
/// last release with Electron in it, every release since goes to rune. This launcher follows rune where
/// it starts a version without Electron on Rune (runeHere), else main, whose last version still runs on
/// Electron; and main in a namespace that has no rune branch yet. Both land on the same local names.
enum UpstreamChannel {
    static let legacy = "main"
    static let rune = "rune"
    static let env = "STELLA_LAUNCHER_UPSTREAM_BRANCH"

    /// The remote turned out to have no rune branch (a namespace before its first Rune release): main is
    /// fetched instead. Only for the backend it was found missing on, and only for reprobeSeconds, after
    /// which the next fetch asks for rune again, so a release published meanwhile is found without
    /// restarting the launcher. It never changes what Stella is told it can follow (followable).
    static let reprobeSeconds: TimeInterval = 600
    private static let lock = NSLock()
    private static var noRuneBranch: (backend: String, at: Date)?
    private static var logged: String?
    /// Whether a version without Electron starts here (Launcher.followsRune).
    static var runeHere: () -> Bool = { true }
    /// The backend whose upstream is fetched now (it changes with a self-hosted server).
    static var backend: () -> String = { Pins.defaultBackendURL }

    private static func runeMissing(on backend: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard let missing = noRuneBranch else { return false }
        if missing.backend == backend && Date().timeIntervalSince(missing.at) < reprobeSeconds { return true }
        noRuneBranch = nil
        return false
    }

    /// The branch this computer can follow: rune where a version without Electron starts here, else
    /// main. What Stella is told (STELLA_LAUNCHER_UPSTREAM_BRANCH), whatever the last fetch found: it is
    /// a capability, not the remote's state; Stella falls back to main on its own while rune is missing.
    static var followable: String { runeHere() ? rune : legacy }

    /// The upstream branch fetched now: the followable one, except main while the remote has no rune yet.
    static var followed: String {
        let here = runeHere()
        let missing = runeMissing(on: backend())
        lock.lock(); defer { lock.unlock() }
        let branch = !missing && here ? rune : legacy
        if logged != branch {
            log("upstream: following \(branch)")
            logged = branch
        }
        return branch
    }

    /// Runs `body` with the followed branch, again with main when the remote has no such branch.
    static func withFallback<T>(_ body: (String) throws -> T) throws -> T {
        let branch = followed
        do {
            return try body(branch)
        } catch {
            guard branch != legacy, isMissingBranch(error) else { throw error }
            let on = backend()
            log("upstream: no \(branch) branch yet at \(on); fetching \(legacy) (asks again in \(Int(reprobeSeconds / 60)) min)")
            lock.lock(); noRuneBranch = (on, Date()); lock.unlock()
            return try body(legacy)
        }
    }

    static func isMissingBranch(_ error: Error) -> Bool {
        let text = String(describing: error)
        return ["couldn't find remote ref", "not found in upstream", "Could not find remote branch", "no such ref was fetched"]
            .contains { text.contains($0) }
    }
}

final class Logger {
    static var shared: Logger?
    private let lock = NSLock()
    private let handle: FileHandle?
    private let formatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    init(url: URL) {
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        // O_APPEND: a launcher on trial and the one that started it write here at the same time.
        let fd = open(url.path, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0o644)
        handle = fd >= 0 ? FileHandle(fileDescriptor: fd, closeOnDealloc: true) : nil
    }

    func write(_ message: String) {
        let line = "\(formatter.string(from: Date())) \(message)\n"
        let data = Data(line.utf8)
        lock.lock()
        defer { lock.unlock() }
        try? handle?.write(contentsOf: data)
        FileHandle.standardError.write(data)
    }
}

func log(_ message: String) {
    Logger.shared?.write(message)
}

/// The launcher's logs (launcher.log, electron.log, install.log) stay bounded: past `logMaxBytes`
/// a log keeps only its newest `logKeepBytes`, from the first whole line, under a "trimmed" marker.
/// Trimmed in place, so a writer holding it open with O_APPEND (a launcher on trial, the engine's
/// output capture) carries on at its new end.
let logMaxBytes: off_t = 5 << 20
let logKeepBytes = 1 << 20
/// electron.log is checked again after this much more output in one session.
let logCheckEvery = 256 << 10

func trimLog(_ url: URL) {
    let fd = open(url.path, O_RDWR | O_APPEND | O_CLOEXEC)
    guard fd >= 0 else { return }
    defer { close(fd) }
    var info = stat()
    guard fstat(fd, &info) == 0, info.st_size > logMaxBytes else { return }
    var tail = [UInt8](repeating: 0, count: logKeepBytes)
    let got = tail.withUnsafeMutableBytes { pread(fd, $0.baseAddress, logKeepBytes, info.st_size - off_t(logKeepBytes)) }
    guard got > 0 else { return }
    let from = tail[0..<got].firstIndex(of: UInt8(ascii: "\n")).map { $0 + 1 } ?? 0
    let stamp = ISO8601DateFormatter().string(from: Date())
    let marker = Array("===== \(stamp): trimmed to its newest lines (was \(info.st_size) bytes) =====\n".utf8)
    guard ftruncate(fd, 0) == 0 else { return }
    _ = marker.withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
    _ = tail[from..<got].withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
}

struct ShellResult {
    let code: Int32
    let stdout: String
    let stderr: String
    /// stdout as it came, for output that isn't text (file content).
    var stdoutBytes = Data()
}

enum Shell {
    static func run(
        _ executable: String,
        _ args: [String],
        cwd: URL? = nil,
        env: [String: String],
        outputFile: URL? = nil,
        timeout: TimeInterval? = nil
    ) throws -> ShellResult {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = args
        if let cwd { process.currentDirectoryURL = cwd }
        process.environment = env
        // Work run behind the open window (hydration) keeps its children behind it too.
        let qos = Thread.current.qualityOfService
        if qos == .utility || qos == .background { process.qualityOfService = qos }
        process.standardInput = FileHandle.nullDevice

        if let outputFile {
            if !FileManager.default.fileExists(atPath: outputFile.path) {
                FileManager.default.createFile(atPath: outputFile.path, contents: nil)
            }
            let handle = try FileHandle(forWritingTo: outputFile)
            _ = try? handle.seekToEnd()
            let header = "\n$ \(executable) \(args.joined(separator: " "))\n"
            try? handle.write(contentsOf: Data(header.utf8))
            process.standardOutput = handle
            process.standardError = handle
            try process.run()
            let timedOut = killAfter(timeout, process)
            process.waitUntilExit()
            try? handle.close()
            if timedOut.value {
                throw LauncherError("\(URL(fileURLWithPath: executable).lastPathComponent) \(args.first ?? "") timed out after \(Int(timeout ?? 0))s.")
            }
            return ShellResult(code: process.terminationStatus, stdout: "", stderr: tail(of: outputFile, bytes: 4000))
        }

        let outPipe = Pipe()
        let errPipe = Pipe()
        process.standardOutput = outPipe
        process.standardError = errPipe
        var outData = Data()
        var errData = Data()
        let group = DispatchGroup()
        try process.run()
        let timedOut = killAfter(timeout, process)
        group.enter()
        DispatchQueue.global().async {
            outData = outPipe.fileHandleForReading.readDataToEndOfFile()
            group.leave()
        }
        group.enter()
        DispatchQueue.global().async {
            errData = errPipe.fileHandleForReading.readDataToEndOfFile()
            group.leave()
        }
        process.waitUntilExit()
        group.wait()
        if timedOut.value {
            throw LauncherError("\(URL(fileURLWithPath: executable).lastPathComponent) \(args.first ?? "") timed out after \(Int(timeout ?? 0))s.")
        }
        return ShellResult(
            code: process.terminationStatus,
            stdout: String(decoding: outData, as: UTF8.self),
            stderr: String(decoding: errData, as: UTF8.self),
            stdoutBytes: outData)
    }

    final class Flag { var value = false }

    private static func killAfter(_ timeout: TimeInterval?, _ process: Process) -> Flag {
        let flag = Flag()
        guard let timeout else { return flag }
        DispatchQueue.global().asyncAfter(deadline: .now() + timeout) {
            guard process.isRunning else { return }
            flag.value = true
            log("shell: \(process.executableURL?.lastPathComponent ?? "?") exceeded \(Int(timeout))s; killing its process tree")
            killTree(process.processIdentifier)
        }
        return flag
    }

    static func killTree(_ pid: pid_t) {
        if let children = try? run("/usr/bin/pgrep", ["-P", String(pid)], env: [:]) {
            for line in children.stdout.split(separator: "\n") {
                if let child = pid_t(line.trimmingCharacters(in: .whitespaces)) { killTree(child) }
            }
        }
        kill(pid, SIGKILL)
    }

    static func tail(of url: URL, bytes: Int) -> String {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return "" }
        defer { try? handle.close() }
        let size = (try? handle.seekToEnd()) ?? 0
        let start = size > UInt64(bytes) ? size - UInt64(bytes) : 0
        try? handle.seek(toOffset: start)
        let data = (try? handle.readToEnd()) ?? Data()
        return String(decoding: data, as: UTF8.self)
    }
}

enum Net {
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 60
        config.timeoutIntervalForResource = 30 * 60
        return URLSession(configuration: config)
    }()

    static func fetch(_ request: URLRequest) throws -> (Data, HTTPURLResponse) {
        let semaphore = DispatchSemaphore(value: 0)
        var result: Result<(Data, HTTPURLResponse), Error> = .failure(LauncherError("No response."))
        session.dataTask(with: request) { data, response, error in
            if let error {
                result = .failure(error)
            } else if let http = response as? HTTPURLResponse {
                result = .success((data ?? Data(), http))
            }
            semaphore.signal()
        }.resume()
        semaphore.wait()
        return try result.get()
    }

    /// GitHub release downloads answer 502/504 or time out for minutes at a
    /// time, so a GitHub asset is fetched from Stella's mirror of it first.
    /// STELLA_LAUNCHER_MIRROR_URL points the mirror elsewhere (a test server), or turns it
    /// off with "off"; by default it is the releases bucket.
    static var mirrorBase: String? {
        let raw = ProcessInfo.processInfo.environment["STELLA_LAUNCHER_MIRROR_URL"]?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if raw == "off" { return nil }
        let base = raw.isEmpty ? Deployment.releasesURL : raw
        return base.hasSuffix("/") ? String(base.dropLast()) : base
    }

    static func download(_ url: URL, to destination: URL, sha256 expected: String) throws {
        let github = "https://github.com/"
        var sources = [url]
        if url.absoluteString.hasPrefix(github), let base = mirrorBase,
           let mirror = URL(string: "\(base)/runtimes/github/" + url.absoluteString.dropFirst(github.count)) {
            sources.insert(mirror, at: 0)
        }
        var lastError: Error = LauncherError("Download of \(url.absoluteString) failed.")
        for pause in [0, 5, 15, 30] as [UInt32] {
            if pause > 0 {
                log("install: download failed (\(lastError)); trying again in \(pause)s")
                sleep(pause)
            }
            for source in sources {
                do {
                    let started = Date()
                    try downloadOnce(source, to: destination, sha256: expected)
                    let size = ((try? FileManager.default.attributesOfItem(atPath: destination.path)[.size]) as? NSNumber)?.intValue ?? 0
                    log("install: \(destination.lastPathComponent) from \(source.host ?? "?") (\(size / 1_000_000) MB, sha256 checked) in \(String(format: "%.1f", Date().timeIntervalSince(started)))s")
                    return
                } catch {
                    lastError = error
                    log("install: \(source.absoluteString): \(error)")
                }
            }
        }
        throw lastError
    }

    private static func downloadOnce(_ url: URL, to destination: URL, sha256 expected: String) throws {
        let semaphore = DispatchSemaphore(value: 0)
        let staging = destination.appendingPathExtension("download")
        try? FileManager.default.removeItem(at: staging)
        var failure: Error?
        session.downloadTask(with: url) { location, response, error in
            defer { semaphore.signal() }
            if let error { failure = error; return }
            guard let http = response as? HTTPURLResponse, http.statusCode == 200, let location else {
                failure = LauncherError("Download of \(url.absoluteString) failed (HTTP \((response as? HTTPURLResponse)?.statusCode ?? 0)).")
                return
            }
            do { try FileManager.default.moveItem(at: location, to: staging) } catch { failure = error }
        }.resume()
        semaphore.wait()
        if let failure { throw failure }
        let actual = try sha256File(staging)
        guard actual == expected.lowercased() else {
            try? FileManager.default.removeItem(at: staging)
            throw LauncherError("Checksum mismatch for \(url.lastPathComponent): expected \(expected), got \(actual).")
        }
        try? FileManager.default.removeItem(at: destination)
        try FileManager.default.moveItem(at: staging, to: destination)
    }
}

func sha256File(_ url: URL) throws -> String {
    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() }
    var hasher = SHA256()
    while let chunk = try handle.read(upToCount: 1 << 20), !chunk.isEmpty {
        hasher.update(data: chunk)
    }
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
}

struct LauncherState: Codable {
    var bunLockHash: String?
    var preparedHead: String?
    var installedAt: String?
    /// Set while the app folder is a first install's app bundle (no git, no packages): the commit
    /// it was built from, which hydration checks out.
    var bundleCommit: String?
    /// The manifest's `history` for that commit (a git pack on the CDN), if it has one.
    var bundleHistory: String?
    var bundleHistorySha256: String?

    static func load(_ paths: LauncherPaths) -> LauncherState {
        guard let data = try? Data(contentsOf: paths.stateFile),
              let state = try? JSONDecoder().decode(LauncherState.self, from: data)
        else { return LauncherState() }
        return state
    }

    func save(_ paths: LauncherPaths) {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let data = try? encoder.encode(self) else { return }
        try? data.write(to: paths.stateFile, options: .atomic)
    }
}

/// The launcher's state, which hydration (on its own thread) records while the supervisor may too.
final class StateStore {
    private let lock = NSLock()
    private var state: LauncherState

    init(_ state: LauncherState) { self.state = state }

    var current: LauncherState {
        lock.lock()
        defer { lock.unlock() }
        return state
    }

    func replace(_ next: LauncherState) {
        lock.lock()
        state = next
        lock.unlock()
    }

    /// Changes the state and saves it.
    func update(_ paths: LauncherPaths, _ change: (inout LauncherState) -> Void) {
        lock.lock()
        defer { lock.unlock() }
        change(&state)
        state.save(paths)
    }

    /// The cache says which bun.lock node_modules was installed for. It goes,
    /// durably, before anything changes node_modules or when the lock moves.
    func forgetDeps(_ paths: LauncherPaths) {
        update(paths) {
            $0.bunLockHash = nil
            $0.preparedHead = nil
        }
    }

    func forgetDepsIfLockMoved(_ paths: LauncherPaths) {
        guard let known = current.bunLockHash else { return }
        if (try? sha256File(paths.app.appendingPathComponent("bun.lock"))) == known { return }
        log("prepare: bun.lock moved, so the installed dependencies no longer count")
        forgetDeps(paths)
    }
}
