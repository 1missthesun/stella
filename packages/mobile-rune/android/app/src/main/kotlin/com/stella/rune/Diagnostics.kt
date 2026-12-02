package com.stella.rune

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Executors

/**
 * Android's half of Share diagnostics (Account), as ios/StellaRune/Diagnostics.swift is iOS's:
 * short reports of what went wrong, kept in `Documents/diagnostics/<owner>/`, which
 * js/diagnostics.ts moves to that same account's own Drive (`Diagnostics/Stella Rune/reports/`)
 * only once that account has turned sharing on, then deletes here.
 *
 * Unlike iOS, a report never carries the app's log: only facts the system and this process state
 * about themselves. The reports:
 *   - `<stamp>-exit-<reason>.txt`: how an earlier run ended, from Android's own record of it
 *     (`ApplicationExitInfo`): a crash, a native crash (its signal), not responding (the main
 *     thread's frames from the system's ANR trace), a start that failed, or the system ending it
 *     while on screen (low memory, excessive resource use, a signal). With the run's build, its
 *     bundle, whether its UI had appeared, and its memory at the end. A Java crash adds the
 *     exception's class names and code frames (never its message, which can hold data).
 *   - `<stamp>-no-content.txt` / `-ui-error.txt` / `-boot-failed.txt`: this run's UI never
 *     appeared, or failed (`diag.snapshot`): the timings, the bundle, and the JS error's frames.
 *
 * Every report belongs to whoever was signed in when its run made it (`diag.owner`, a hash of the
 * server and account, from js/diagnostics.ts); a run that had two accounts (an account switch) is
 * `mixed` and is never sent. An earlier run's owner travels with Android's own record of its exit
 * (`setProcessStateSummary`), so a report can't land under the account signed in now. What isn't
 * sent within 7 days is deleted; at most 20 reports wait per owner.
 */
object Diagnostics {
  private const val SIGNED_OUT = "signed-out"
  private const val MIXED = "mixed"
  private const val KEEP_MS = 7L * 24 * 60 * 60 * 1000
  private const val MAX_PER_OWNER = 20
  private const val OWNER_KEY = "owner"
  private const val EXIT_SEEN_KEY = "exitSeen"
  private const val SUMMARY_VERSION = "d1"

  private lateinit var ctx: Context
  private lateinit var prefs: SharedPreferences
  private lateinit var dir: File
  private lateinit var pending: File
  private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "stella-diagnostics").apply { isDaemon = true } }
  private val lock = Any()
  private var started = false
  private var owner: String? = null
  /** Every owner this process has had, in order: its reports are the one owner's, else `mixed`. */
  private val owners = ArrayList<String>()
  private val launchedAt = System.currentTimeMillis()
  private var bundle = "?"

  private val build: String by lazy {
    try {
      val p = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
      "${p.versionName} (${p.longVersionCode})${if (BuildConfig.STELLA_DEV) " dev" else ""}"
    } catch (_: Throwable) { "?" }
  }

  /** First thing at boot, before the engine and the JS. */
  fun start(context: Context) {
    synchronized(lock) {
      if (started) return
      started = true
      ctx = context.applicationContext
      prefs = ctx.getSharedPreferences("stella-diagnostics", Context.MODE_PRIVATE)
      dir = File(File(ctx.filesDir, "Documents"), "diagnostics")
      pending = File(ctx.noBackupFilesDir, "diagnostics-pending")
      owner = prefs.getString(OWNER_KEY, null)?.takeIf(::validOwner)
      owners.add(owner ?: SIGNED_OUT)
    }
    installCrashHandler()
    io.execute {
      try {
        expire()
        summarize()
        earlierExits()
      } catch (t: Throwable) {
        AppLog.write("warn", "[diagnostics] earlier runs not read: ${t.javaClass.simpleName}")
      }
    }
    // A UI that hasn't appeared 12 s after launch, while on screen: keep a report now (the JS may never send one).
    Handler(Looper.getMainLooper()).postDelayed({
      if (App.contentDrawnMs == 0.0 && App.onScreen) {
        AppLog.write("error", "the app's UI hasn't appeared 12 s after launch")
        snapshot("no-content", null)
      }
    }, 12_000)
  }

  /** The bundle this run starts (Ota.launchBundle's `ota`: its source and jsVersion). */
  fun bundle(ota: Map<String, Any?>?) {
    if (!started) return
    bundle = ota?.let { "${it["source"] ?: "?"} ${(it["jsVersion"] as? Number)?.toLong() ?: "?"}" } ?: "?"
    io.execute { summarize() }
  }

  /** The account the JS is signed in to (`diag.owner`): 32 hex digits of its server and user, or null. */
  fun setOwner(tag: String?) {
    val valid = tag?.takeIf(::validOwner)
    synchronized(lock) {
      if (!started || valid == owner) return
      owner = valid
      val now = valid ?: SIGNED_OUT
      if (!owners.contains(now)) owners.add(now)
    }
    io.execute {
      prefs.edit().apply { if (valid == null) remove(OWNER_KEY) else putString(OWNER_KEY, valid) }.apply()
      summarize()
    }
  }

  /** The UI drew its first content: an exit after this one didn't happen while launching. */
  fun contentShown() {
    if (started) io.execute { summarize() }
  }

  /** This run's UI failed or never appeared (`diag.snapshot`): a report of it, for this run's owner. */
  fun snapshot(reason: String, frames: List<String>?) {
    if (!started) return
    val kind = reason.filter { it.isLetterOrDigit() || it == '-' }.take(40).ifEmpty { "snapshot" }
    val folder = runFolder()
    val text = StringBuilder()
      .append(header())
      .append("This run (launched ${iso(launchedAt)}): ").append(kind).append(" at ").append(iso(System.currentTimeMillis())).append(".\n")
      .append(timings())
    if (!frames.isNullOrEmpty()) {
      text.append("\nThe JS error's frames (code locations only; its message is left out):\n")
      for (f in frames.take(40)) text.append("  ").append(f.take(300)).append('\n')
    }
    io.execute { write(folder, kind, text.toString()) }
  }

  private fun validOwner(s: String) = s.length == 32 && s.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }

  /**
   * Whose this run's reports are: its one account, else `mixed` (never sent). Time signed out
   * doesn't count against an account (a run that signed in, or signed out, still has just one):
   * these reports hold no log and nothing of a signed-out session, only the run's own facts.
   */
  private fun runFolder(): String = synchronized(lock) {
    val accounts = owners.filter { it != SIGNED_OUT }
    when (accounts.size) {
      0 -> SIGNED_OUT
      1 -> accounts[0]
      else -> MIXED
    }
  }

  /**
   * What Android keeps with this process's exit record (at most 128 bytes), read back at the next
   * launch: whose run it is, when it started, when its UI appeared (or `-`), and its bundle.
   */
  private fun summarize() {
    val drawn = App.contentDrawnMs
    val summary = listOf(
      SUMMARY_VERSION,
      runFolder(),
      (launchedAt / 1000).toString(),
      if (drawn > 0) drawn.toLong().toString() else "-",
      bundle.replace(' ', ':').take(30),
    ).joinToString(" ")
    try {
      ctx.getSystemService(ActivityManager::class.java)?.setProcessStateSummary(summary.toByteArray(Charsets.UTF_8))
    } catch (t: Throwable) {
      AppLog.write("warn", "[diagnostics] process summary not set: ${t.javaClass.simpleName}")
    }
  }

  /** Earlier runs that ended badly, each once, filed under the owner their own summary names. */
  private fun earlierExits() {
    val am = ctx.getSystemService(ActivityManager::class.java) ?: return
    val exits = am.getHistoricalProcessExitReasons(null, 0, 16)
    val seen = prefs.getLong(EXIT_SEEN_KEY, 0L)
    var newest = seen
    val crashes = pending.listFiles().orEmpty()
    for (e in exits) {
      if (e.timestamp <= seen || e.pid == Process.myPid()) continue
      newest = maxOf(newest, e.timestamp)
      if (e.processName != ctx.packageName) continue
      val parts = e.processStateSummary?.toString(Charsets.UTF_8)?.split(' ') ?: continue
      if (parts.size < 5 || parts[0] != SUMMARY_VERSION) continue
      val folder = parts[1].takeIf { it == SIGNED_OUT || it == MIXED || validOwner(it) } ?: continue
      val launchedS = parts[2].toLongOrNull()
      val contentMs = parts[3].toLongOrNull()
      val onScreen = e.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
      val kind = when (e.reason) {
        ApplicationExitInfo.REASON_CRASH -> "crash"
        ApplicationExitInfo.REASON_CRASH_NATIVE -> "native-crash"
        ApplicationExitInfo.REASON_ANR -> "not-responding"
        ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "start-failed"
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "excessive-resource-use"
        ApplicationExitInfo.REASON_LOW_MEMORY -> if (onScreen) "low-memory" else null
        ApplicationExitInfo.REASON_SIGNALED -> if (onScreen) "signaled" else null
        ApplicationExitInfo.REASON_UNKNOWN, ApplicationExitInfo.REASON_OTHER -> if (onScreen) "ended" else null
        else -> null
      } ?: continue
      val text = StringBuilder()
        .append(header())
        .append("An earlier run")
        .append(launchedS?.let { " (launched ${iso(it * 1000)})" } ?: "")
        .append(" ended at ").append(iso(e.timestamp)).append(": ").append(describe(e)).append(".\n")
        .append("It was ").append(importance(e.importance)).append("; its UI ")
        .append(if (contentMs != null) "had appeared ${contentMs} ms after it started" else "had not appeared yet (it was still launching)")
        .append(".\nIts bundle: ").append(parts[4].replace(':', ' '))
        .append(".\n")
      if (e.pss > 0 || e.rss > 0) text.append("Memory at the end: PSS ${e.pss / 1024} MB, RSS ${e.rss / 1024} MB.\n")
      // The system's own words, where it says more than "crash".
      if (e.reason != ApplicationExitInfo.REASON_CRASH && e.reason != ApplicationExitInfo.REASON_CRASH_NATIVE) {
        e.description?.takeIf { it.isNotBlank() }?.let { text.append("Android's note: ").append(note(it)).append('\n') }
      }
      if (e.reason == ApplicationExitInfo.REASON_ANR) anrMainThread(e)?.let { text.append("\nThe main thread when Android gave up on it:\n").append(it) }
      if (e.reason == ApplicationExitInfo.REASON_CRASH) {
        crashes.firstOrNull { it.name == "crash-${e.pid}.txt" }?.let { f ->
          try { text.append("\n").append(f.readText().take(32 * 1024)) } catch (_: Throwable) {}
        }
      }
      write(folder, "exit-$kind", text.toString(), e.timestamp)
    }
    // Stacks this process's handler kept are read once, with the exit they belong to.
    for (f in crashes) f.delete()
    if (newest != seen) prefs.edit().putLong(EXIT_SEEN_KEY, newest).apply()
  }

  private fun describe(e: ApplicationExitInfo): String = when (e.reason) {
    ApplicationExitInfo.REASON_CRASH -> "a crash (an uncaught Java or Kotlin exception)"
    ApplicationExitInfo.REASON_CRASH_NATIVE -> "a native crash (signal ${e.status})"
    ApplicationExitInfo.REASON_ANR -> "Android ended it for not responding (ANR)"
    ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "it failed to start"
    ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "Android ended it for excessive resource use"
    ApplicationExitInfo.REASON_LOW_MEMORY -> "Android ended it to free memory"
    ApplicationExitInfo.REASON_SIGNALED -> "it was killed (signal ${e.status})"
    else -> "it ended for a reason Android doesn't name (${e.reason})"
  }

  /** The system's description, up to the input event it names: the event's fields (where a tap landed, which key) stay out. */
  private fun note(d: String): String {
    val event = Regex("""(\w+Event)\(""").find(d)
    return (if (event != null) d.substring(0, event.range.first) + event.groupValues[1] else d).take(300)
  }

  private fun importance(i: Int): String = when {
    i <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND -> "on screen"
    i <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE -> "visible"
    i <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_SERVICE -> "running in the background"
    else -> "in the background, cached"
  }

  /** The `"main"` thread's block of the system's ANR trace: thread state and code frames only. */
  private fun anrMainThread(e: ApplicationExitInfo): String? = try {
    e.traceInputStream?.bufferedReader()?.use { r ->
      val out = StringBuilder()
      var inMain = false
      var lines = 0
      for (line in r.lineSequence()) {
        if (!inMain) {
          if (line.startsWith("\"main\"")) inMain = true else continue
        } else if (line.isBlank()) break
        val keep = line.startsWith("\"main\"") || line.startsWith("  | state=") || line.startsWith("  at ") ||
          line.startsWith("  native: ") || line.startsWith("  - waiting") || line.startsWith("  - locked") || line.startsWith("  - sleeping")
        if (keep) {
          out.append("  ").append(line.trim().take(300)).append('\n')
          if (++lines >= 80) break
        }
      }
      out.toString().ifEmpty { null }
    }
  } catch (_: Throwable) { null }

  private fun header(): String =
    "Stella Rune $build, Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT}), ${Build.MANUFACTURER} ${Build.MODEL}.\n"

  private fun timings(): String {
    val sinceStart = SystemClock.uptimeMillis() - App.processStartMs
    val f = { ms: Double -> if (ms > 0) "${ms.toLong()} ms" else "not yet" }
    return "Since the process started: ${sinceStart.toLong()} ms. First frame: ${f(App.firstFrameMs)}; first content sent: ${f(App.firstContentMs)}; first content drawn: ${f(App.contentDrawnMs)}. On screen: ${App.onScreen}.\nIts bundle: $bundle.\n"
  }

  private fun write(folder: String, kind: String, text: String, at: Long = System.currentTimeMillis()) {
    try {
      val target = File(dir, folder).also { it.mkdirs() }
      File(target, "${stamp(at)}-$kind.txt").writeText(text)
      trim(target)
      AppLog.write("info", "[diagnostics] kept a $kind report (${text.length} bytes)")
    } catch (t: Throwable) {
      AppLog.write("warn", "[diagnostics] report not kept: ${t.javaClass.simpleName}")
    }
  }

  private fun trim(target: File) {
    val names = target.list()?.sorted() ?: return
    if (names.size <= MAX_PER_OWNER) return
    for (n in names.dropLast(MAX_PER_OWNER)) File(target, n).delete()
  }

  /** Reports not sent within a week go, and so do loose files and empty folders. */
  private fun expire() {
    val cutoff = System.currentTimeMillis() - KEEP_MS
    for (f in dir.listFiles().orEmpty()) {
      if (!f.isDirectory) { f.delete(); continue }
      for (r in f.listFiles().orEmpty()) if (r.lastModified() < cutoff) r.delete()
      if (f.list().isNullOrEmpty()) f.delete()
    }
    for (f in pending.listFiles().orEmpty()) if (f.lastModified() < cutoff) f.delete()
  }

  private fun stamp(ms: Long): String =
    SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(ms))

  private fun iso(ms: Long): String =
    SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(ms))

  /** A thread's name when it is a plain one (`main`, `stella-js`); a name that could carry data (a URL) isn't kept. */
  private fun threadName(t: Thread): String {
    if (t === Looper.getMainLooper().thread) return "main"
    val n = t.name.replace(Regex("[0-9]+"), "#").take(40)
    return if (Regex("[A-Za-z#][A-Za-z# _.-]*").matches(n)) n else "a background thread"
  }

  /**
   * An uncaught exception's class names and frames (no messages), kept for the next launch to add
   * to Android's record of this crash. Android's own handling runs next, as before.
   */
  private fun installCrashHandler() {
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, error ->
      try {
        val out = StringBuilder("An uncaught exception on thread \"")
          .append(threadName(thread))
          .append("\" (class names and code frames only; messages are left out):\n")
        var e: Throwable? = error
        var depth = 0
        while (e != null && depth < 5) {
          out.append(if (depth == 0) "" else "Caused by: ").append(e.javaClass.name).append('\n')
          for (f in e.stackTrace.take(40)) out.append("  at ").append(f.toString()).append('\n')
          e = e.cause?.takeIf { it !== e }
          depth++
        }
        pending.mkdirs()
        File(pending, "crash-${Process.myPid()}.txt").writeText(out.toString())
      } catch (_: Throwable) {}
      previous?.uncaughtException(thread, error)
    }
  }
}
