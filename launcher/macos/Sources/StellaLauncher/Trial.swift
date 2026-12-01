import Darwin
import Foundation

/// <root>/launcher-trial.json, the same file and format the Linux and Windows launchers keep:
/// the launcher update waiting to be tried (candidate), how many trials of it began without an
/// answer (attempts: a launcher stopped mid-trial), and the one version that failed its trial
/// here (refused), which isn't staged or tried again until a newer one is published or the
/// launcher is opened with --recovery.
struct TrialRecord {
    var candidate = 0
    var attempts = 0
    var refused = 0

    static func file(_ root: URL) -> URL { root.appendingPathComponent("launcher-trial.json") }

    static func read(_ root: URL) -> TrialRecord {
        var record = TrialRecord()
        guard let data = try? Data(contentsOf: file(root)),
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        else { return record }
        func number(_ key: String) -> Int { max(0, (json[key] as? NSNumber)?.intValue ?? 0) }
        record.candidate = number("candidate")
        record.attempts = number("attempts")
        record.refused = number("refused")
        return record
    }

    /// Written whole and flushed before it replaces the old record, then the folder is flushed:
    /// a refusal survives a power cut right after the trial that earned it.
    func write(_ root: URL) {
        let target = Self.file(root)
        let temp = root.appendingPathComponent("launcher-trial.json.tmp-\(getpid())")
        let text = "{\"candidate\":\(candidate),\"attempts\":\(attempts),\"refused\":\(refused)}\n"
        let fd = open(temp.path, O_CREAT | O_TRUNC | O_WRONLY | O_CLOEXEC, 0o600)
        guard fd >= 0 else {
            log("update: could not write \(temp.path): \(String(cString: strerror(errno)))")
            return
        }
        let bytes = Array(text.utf8)
        let written = bytes.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, $0.count) }
        let synced = fcntl(fd, F_FULLFSYNC) == 0 || fsync(fd) == 0
        close(fd)
        guard written == bytes.count, synced, rename(temp.path, target.path) == 0 else {
            log("update: could not write \(target.path): \(String(cString: strerror(errno)))")
            unlink(temp.path)
            return
        }
        syncFolder(root)
    }

    static func clearRefused(_ root: URL) {
        var record = read(root)
        guard record.refused != 0 else { return }
        log("update: --recovery: launcher \(record.refused) may be tried again")
        record.refused = 0
        record.write(root)
    }
}

func syncFolder(_ folder: URL) {
    let fd = open(folder.path, O_RDONLY | O_CLOEXEC)
    guard fd >= 0 else { return }
    _ = fsync(fd)
    close(fd)
}

/// A launcher update started on trial by the installed launcher (LauncherUpdater.trial). It runs
/// from the candidate bundle beside the installed one, holding the instance lock its parent
/// handed it on fd 3 (STELLA_LAUNCHER_LOCK_FD), with a socket to its parent on fd 4
/// (STELLA_LAUNCHER_TRIAL_FD) and the installed bundle's path (STELLA_LAUNCHER_TRIAL_INSTALLED).
/// At Stella's first "ready" it takes the installed bundle's place and writes "ready" to the
/// parent, which exits; until then the parent forwards "reopen" lines to it. If it stops first,
/// the parent refuses its version and starts Stella itself.
enum LauncherTrial {
    private static let guardLock = NSLock()
    private static var socket: Int32 = -1
    private static var installedBundle: URL?
    /// Opening Stella again while the parent waits, forwarded here.
    static var onReopen: (() -> Void)?

    static let lockVariable = "STELLA_LAUNCHER_LOCK_FD"
    static let socketVariable = "STELLA_LAUNCHER_TRIAL_FD"
    static let installedVariable = "STELLA_LAUNCHER_TRIAL_INSTALLED"

    /// On trial and not yet confirmed.
    static var pending: Bool {
        guardLock.lock()
        defer { guardLock.unlock() }
        return socket >= 0
    }

    /// The installed bundle this launcher takes the place of: set for a launcher started on
    /// trial (Bundle.main is the candidate bundle, which after the swap holds the old launcher).
    static var installed: URL? {
        guardLock.lock()
        defer { guardLock.unlock() }
        return installedBundle
    }

    /// Before the instance lock: takes over the lock and socket a launcher on trial was given,
    /// and keeps them out of Stella's environment.
    static func adopt(lockFile: URL) {
        let env = ProcessInfo.processInfo.environment
        let lockRaw = env[lockVariable], socketRaw = env[socketVariable], installedRaw = env[installedVariable]
        unsetenv(lockVariable)
        unsetenv(socketVariable)
        unsetenv(installedVariable)
        guard let lockRaw, let socketRaw, let installedRaw, !installedRaw.isEmpty else { return }
        guard let lockFd = Int32(lockRaw), let trialFd = Int32(socketRaw), lockFd >= 0, trialFd >= 0 else {
            log("launcher: \(lockVariable)/\(socketVariable) aren't descriptors; not on trial")
            return
        }
        _ = fcntl(lockFd, F_SETFD, FD_CLOEXEC)
        _ = fcntl(trialFd, F_SETFD, FD_CLOEXEC)
        var held = stat(), file = stat()
        guard fstat(lockFd, &held) == 0, stat(lockFile.path, &file) == 0,
              held.st_dev == file.st_dev, held.st_ino == file.st_ino
        else {
            log("launcher: the lock handed over isn't \(lockFile.path); not on trial")
            close(lockFd)
            close(trialFd)
            return
        }
        var nosig: Int32 = 1
        setsockopt(trialFd, SOL_SOCKET, SO_NOSIGPIPE, &nosig, socklen_t(MemoryLayout<Int32>.size))
        InstanceLock.adopt(lockFd)
        guardLock.lock()
        socket = trialFd
        installedBundle = URL(fileURLWithPath: installedRaw)
        guardLock.unlock()
        log("launcher: started on trial (version \(LauncherUpdater.ownVersion)); holding the lock handed over")
        Thread.detachNewThread { readParent(trialFd) }
    }

    private static func readParent(_ fd: Int32) {
        var buffer = [UInt8](repeating: 0, count: 256)
        var pending = Data()
        while true {
            let count = read(fd, &buffer, buffer.count)
            if count < 0, errno == EINTR { continue }
            if count <= 0 { break }
            pending.append(contentsOf: buffer[0..<count])
            while let newline = pending.firstIndex(of: 0x0A) {
                let line = String(decoding: pending[pending.startIndex..<newline], as: UTF8.self)
                pending.removeSubrange(pending.startIndex...newline)
                if line == "reopen" {
                    DispatchQueue.main.async { onReopen?() }
                }
            }
        }
        // The parent exited (after "ready", or it was stopped): nothing more comes.
        close(fd)
    }

    /// Tells the parent Stella is ready under this launcher; it exits.
    static func ready() {
        guardLock.lock()
        let fd = socket
        socket = -1
        guardLock.unlock()
        guard fd >= 0 else { return }
        let line = Array("ready\n".utf8)
        let written = line.withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
        if written != line.count {
            log("launcher: the launcher that started this one is gone (\(String(cString: strerror(errno)))); carrying on")
        }
    }
}
