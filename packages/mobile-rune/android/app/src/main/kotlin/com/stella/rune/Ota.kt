package com.stella.rune

import android.os.Handler
import android.os.Looper
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.concurrent.Executors

/**
 * Over-the-air JS updates, as iOS's Ota.swift (read that for the whole story): a newer `app.js`
 * (and its assets) signed by us, built for this binary's exact native side (`ota-base.json`'s
 * ABI), checked byte for byte and staged atomically, runs from the next launch; every launch of
 * it is on trial until its UI is up and has stayed up, and a throw, a failed start or render
 * (`bundle.failed`), no UI within the watchdog window, or a foreground death before then sets it
 * aside for good and starts the baked bundle at once.
 */
object Ota {
  data class FileEntry(val path: String, val sha256: String, val size: Long)
  /** A bundle to run (null `bundleId`: the baked one). */
  data class Entry(val bundleId: String?, val jsVersion: Long, val files: List<FileEntry>, val commit: String?)
  data class Base(val abi: String, val jsVersion: Long, val channel: String)

  /** Keys manifests may be signed with, by channel (scripts/ota.ts `TRUSTED`); development only in dev builds. */
  private val keys: List<Triple<String, String, String>> = buildList {
    add(Triple("prod-2026-12", "production", "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE2+EfOoC/rqmFpyuBMhobkgDACr1tGIpdjD5/blWuJE/dLqrm8i1bsZOTW2q000wrMFYIpwcovL/fXGhUh+Yzog=="))
    if (BuildConfig.STELLA_DEV) add(Triple("dev-2026-12", "development", "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEMEP76tb7DIUvly/H4sTwT28TN4Rfc423jbt3ZOYt64R7QJCkNO8UvtAtrTx2eeJMYeWIFPuJUKDENTXArzETKA=="))
  }
  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor { Thread(it, "stella-ota").apply { priority = Thread.MIN_PRIORITY } }
  private val lock = Any()
  private lateinit var root: File
  private val stateFile get() = File(root, "state.json")
  private val bundlesDir get() = File(root, "bundles")
  private var base: Base? = null
  private var state: JSONObject? = null
  private var settings: Map<String, Any?> = emptyMap()

  /** The bundle this run started (null: the baked one). */
  @Volatile var running: Entry? = null
    private set
  private var trialOver = false
  private var onScreen = false
  private var watchdog: Runnable? = null
  private var settleTask: Runnable? = null
  /** Starts the baked bundle in place of a failed OTA one (App.reload). */
  var fallBack: ((String) -> Unit)? = null

  private val window get() = ((settings["STELLA_OTA_WATCHDOG_S"] as? String)?.toDoubleOrNull() ?: 10.0)
  private val settle get() = ((settings["STELLA_OTA_SETTLE_S"] as? String)?.toDoubleOrNull() ?: 2.0)
  private val server get() = ((settings["STELLA_OTA_BASE"] as? String) ?: "https://dl.stella.sh").trimEnd('/')
  private val enabled get() = settings["STELLA_OTA"] != "0"

  // ── launch ──────────────────────────────────────────────────────────────────────────────────────

  /** The folder of the app.js this launch runs and what the JS hears about it (`env.ota`). */
  fun launchBundle(appDir: File, resources: File, launchSettings: Map<String, Any?>, foreground: Boolean): Pair<File, HashMap<String, Any?>> {
    settings = launchSettings
    root = File(appDir, "stella-ota")
    val b = readBase(resources) ?: run {
      AppLog.write("info", "ota: no ota-base.json in this build; running the baked bundle")
      return resources to HashMap()
    }
    base = b
    val info = hashMapOf<String, Any?>("source" to "baked", "jsVersion" to b.jsVersion.toDouble(), "abi" to b.abi, "channel" to b.channel)
    if (!enabled || b.channel == "none") return resources to info
    synchronized(lock) {
      val s = loadState(b)
      s.optString("inFlight").ifEmpty { null }?.let { f ->
        // The last run of it died on screen before its UI was up for long.
        AppLog.write("error", "ota: bundle ${f.take(12)} didn't survive its last launch; setting it aside")
        addBad(s, f)
        s.remove("inFlight")
        if (entry(s, "current")?.bundleId == f) s.remove("current")
      }
      entry(s, "next")?.let { n ->
        s.remove("next")
        if (n.bundleId == null) s.remove("current") else s.put("current", toJson(n))
      }
      val c = entry(s, "current")
      if (c != null && (c.bundleId == null || isBad(s, c.bundleId) || c.jsVersion <= b.jsVersion)) s.remove("current")
      val cur = entry(s, "current")
      if (cur?.bundleId != null) {
        val dir = File(bundlesDir, cur.bundleId)
        val problem = verify(cur.files, dir)
        if (problem != null) {
          AppLog.write("error", "ota: bundle ${cur.bundleId.take(12)} on disk is damaged ($problem); running the baked bundle")
          dir.deleteRecursively()
          s.remove("current")
        } else {
          running = cur
          onScreen = foreground
          if (foreground) s.put("inFlight", cur.bundleId)
          save(s)
          collectGarbage(s)
          info["source"] = "ota"
          info["jsVersion"] = cur.jsVersion.toDouble()
          info["bundleId"] = cur.bundleId
          AppLog.write("info", "ota: running bundle ${cur.bundleId.take(12)} (jsVersion ${cur.jsVersion}, baked ${b.jsVersion}, abi ${b.abi})")
          return dir to info
        }
      }
      save(s)
      collectGarbage(s)
    }
    AppLog.write("info", "ota: running the baked bundle (jsVersion ${b.jsVersion}, abi ${b.abi}, channel ${b.channel})")
    return resources to info
  }

  /** The JS has started: an OTA bundle's trial begins (main thread). */
  fun started() {
    if (running != null && onScreen) armWatchdog()
  }

  /** The bundle threw while it evaluated (JSRuntime, on the JS thread). */
  fun evaluationThrew(message: String) {
    main.post { failed("it threw while starting: $message") }
  }

  /** js/entry.ts saw the app fail to start or render (`bundle.failed`, main thread). */
  fun bundleFailed(m: JSONObject) {
    failed("${m.optString("reason", "failed")}: ${m.optString("message")}")
  }

  /** A frame showing the UI's first content was drawn (RuneView.onContentDrawn, main thread): once
   *  it stays up for `settle`, this launch is good. Only a drawn frame starts this, never the JS's
   *  word alone, so the watchdog's deadline holds until the UI is really on screen. */
  fun contentVisible() {
    if (running == null || trialOver || settleTask != null || !onScreen || App.contentDrawnMs == 0.0) return
    val t = Runnable {
      settleTask = null
      passed()
    }
    settleTask = t
    main.postDelayed(t, (settle * 1000).toLong())
  }

  /** The app came on screen or left it (App.setVisible, main thread). */
  fun setOnScreen(on: Boolean) {
    if (on && App.firstContentMs > 0 && (running == null || trialOver)) check(false)
    val id = running?.bundleId ?: return
    if (trialOver || on == onScreen) return
    onScreen = on
    if (on) {
      update { it.put("inFlight", id) }
      armWatchdog()
      if (App.contentDrawnMs > 0) contentVisible()
    } else {
      // Off screen before the trial ended: a kill in the background isn't the bundle's doing.
      watchdog?.let { main.removeCallbacks(it) }
      settleTask?.let { main.removeCallbacks(it) }
      settleTask = null
      update { if (it.optString("inFlight") == id) it.remove("inFlight") }
    }
  }

  private fun armWatchdog() {
    watchdog?.let { main.removeCallbacks(it) }
    if (running == null || trialOver) return
    val w = Runnable { if (!trialOver && settleTask == null) failed("its UI wasn't on screen ${window.toInt()} s after it started") }
    watchdog = w
    main.postDelayed(w, (window * 1000).toLong())
  }

  private fun passed() {
    val id = running?.bundleId ?: return
    if (trialOver) return
    trialOver = true
    watchdog?.let { main.removeCallbacks(it) }
    update { if (it.optString("inFlight") == id) it.remove("inFlight") }
    AppLog.write("info", "ota: bundle ${id.take(12)} is up and running")
    main.postDelayed({ check(true) }, 2000)
  }

  private fun failed(why: String) {
    val id = running?.bundleId
    if (id == null || trialOver) {
      AppLog.write("warn", "ota: the running bundle reported a failure (${why.take(200)}); it is the baked one, so it stays")
      return
    }
    trialOver = true
    watchdog?.let { main.removeCallbacks(it) }
    settleTask?.let { main.removeCallbacks(it) }
    AppLog.write("error", "ota: bundle ${id.take(12)} failed (${why.take(300)}); setting it aside for good and starting the baked bundle")
    update { s ->
      addBad(s, id)
      s.remove("inFlight")
      if (entry(s, "current")?.bundleId == id) s.remove("current")
      if (entry(s, "next")?.bundleId == id) s.remove("next")
    }
    running = null
    fallBack?.invoke(why)
  }

  // ── checking for a newer bundle ─────────────────────────────────────────────────────────────────

  /** Reads the channel's pointer for this ABI and stages what it names; at most every 30 min unless `force`. */
  fun check(force: Boolean) {
    worker.execute {
      try { checkNow(force) } catch (e: Throwable) { AppLog.write("warn", "ota: check failed: ${e.message}") }
    }
  }

  private fun checkNow(force: Boolean) {
    val b = base ?: return
    if (!enabled || b.channel == "none") return
    val last = synchronized(lock) { state?.optDouble("lastCheck", 0.0) ?: 0.0 }
    val every = if (BuildConfig.STELLA_DEV) 0.0 else 30 * 60.0
    if (!force && System.currentTimeMillis() / 1000.0 - last < every) return
    update { it.put("lastCheck", System.currentTimeMillis() / 1000.0) }
    // A key per minute: the CDN keeps a pointer (and a 404 from before the first publish) a while.
    val minute = System.currentTimeMillis() / 60000
    val data = fetch("$server/mobile-ota/${b.channel}/android/${b.abi}.json?m=$minute") ?: return
    val m = accept(data, b) ?: return
    val bundleId = if (m.isNull("bundleId")) null else m.getString("bundleId")
    val jsVersion = m.getLong("jsVersion")
    val (floor, bad) = synchronized(lock) { (state?.optLong("floor") ?: 0L) to (bundleId != null && state?.let { isBad(it, bundleId) } == true) }
    if (bad) {
      AppLog.write("info", "ota: the newest bundle ${bundleId?.take(12)} was set aside before; staying on what runs")
      return
    }
    if (jsVersion <= floor || (bundleId != null && jsVersion <= b.jsVersion)) {
      AppLog.write("info", "ota: up to date (newest jsVersion $jsVersion)")
      return
    }
    val files = parseFiles(m.getJSONArray("files"))
    val commit = m.optString("commit").ifEmpty { null }
    if (bundleId == null) {
      AppLog.write("info", "ota: rollback to the baked bundle from the next launch (manifest $jsVersion)")
      update { it.put("next", toJson(Entry(null, jsVersion, emptyList(), commit))).put("floor", jsVersion) }
      return
    }
    if (jsVersion <= b.jsVersion) return
    if (stage(files, bundleId)) {
      update { it.put("next", toJson(Entry(bundleId, jsVersion, files, commit))).put("floor", jsVersion) }
      AppLog.write("info", "ota: bundle ${bundleId.take(12)} (jsVersion $jsVersion) is staged for the next launch")
      synchronized(lock) { state?.let { collectGarbage(it) } }
    }
  }

  /** The manifest of a pointer `{manifest, signature, keyId}`, if a trusted key signed exactly its text and it is for this binary. */
  private fun accept(data: ByteArray, b: Base): JSONObject? {
    val p = try { JSONObject(String(data, Charsets.UTF_8)) } catch (_: Throwable) { null }
    val text = p?.optString("manifest")?.ifEmpty { null }
    val sig = p?.optString("signature")?.ifEmpty { null }
    val keyId = p?.optString("keyId")
    if (text == null || sig == null) { AppLog.write("warn", "ota: the pointer isn't one"); return null }
    val key = keys.firstOrNull { it.first == keyId && it.second == b.channel }
    val ok = key != null && try {
      val pub = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(Base64.decode(key.third, Base64.DEFAULT)))
      Signature.getInstance("SHA256withECDSA").run {
        initVerify(pub)
        update(text.toByteArray(Charsets.UTF_8))
        verify(Base64.decode(sig, Base64.DEFAULT))
      }
    } catch (_: Throwable) { false }
    if (!ok) { AppLog.write("error", "ota: the manifest's signature doesn't verify with a key this build trusts ($keyId); ignoring it"); return null }
    val m = try { JSONObject(text) } catch (_: Throwable) { null } ?: return null
    if (m.optInt("format") != 1 || m.optString("platform") != "android" || m.optString("channel") != b.channel || m.optString("abi") != b.abi) {
      AppLog.write("error", "ota: the signed manifest is for ${m.optString("platform")}/${m.optString("channel")}/${m.optString("abi")}, not this binary")
      return null
    }
    if (!m.isNull("bundleId")) {
      val files = try { parseFiles(m.getJSONArray("files")) } catch (_: Throwable) { return null }
      val id = hex(sha256(files.joinToString("") { "${it.path}\u0000${it.sha256}\n" }.toByteArray(Charsets.UTF_8)))
      if (id != m.optString("bundleId") || files.none { it.path == "app.js" } || !files.all { safe(it.path) && it.sha256.length == 64 && it.size >= 0 }) {
        AppLog.write("error", "ota: the signed manifest's file list is malformed")
        return null
      }
    }
    return m
  }

  /** Downloads the files into a staging folder, checks each, then renames the folder into place. */
  private fun stage(files: List<FileEntry>, id: String): Boolean {
    val dest = File(bundlesDir, id)
    if (verify(files, dest) == null) return true
    val staging = File(root, "staging-$id")
    staging.deleteRecursively()
    try {
      staging.mkdirs()
      for (f in files) {
        val data = fetch("$server/mobile-ota/files/${f.sha256}") ?: return false
        if (data.size.toLong() != f.size || hex(sha256(data)) != f.sha256) {
          AppLog.write("error", "ota: ${f.path} doesn't match its manifest (size or SHA-256); not staging ${id.take(12)}")
          return false
        }
        val to = File(staging, f.path)
        to.parentFile?.mkdirs()
        val tmp = File(to.path + ".part")
        tmp.outputStream().use { it.write(data); it.fd.sync() }
        if (!tmp.renameTo(to)) return false
      }
      verify(files, staging)?.let { AppLog.write("error", "ota: the staged files don't read back ($it)"); return false }
      bundlesDir.mkdirs()
      dest.deleteRecursively()
      return staging.renameTo(dest)
    } catch (e: Throwable) {
      AppLog.write("error", "ota: staging ${id.take(12)} failed: ${e.message}")
      return false
    } finally {
      staging.deleteRecursively()
    }
  }

  private fun fetch(url: String): ByteArray? = try {
    val c = URL(url).openConnection() as HttpURLConnection
    c.connectTimeout = 15000
    c.readTimeout = 30000
    c.useCaches = false
    c.setRequestProperty("User-Agent", App.userAgent)
    try {
      when (c.responseCode) {
        200 -> c.inputStream.use { it.readBytes() }
        404 -> null
        else -> { AppLog.write("warn", "ota: ${url.substringAfterLast('/')} → ${c.responseCode}"); null }
      }
    } finally { c.disconnect() }
  } catch (e: Throwable) {
    AppLog.write("warn", "ota: ${url.substringAfterLast('/')}: ${e.message}")
    null
  }

  // ── state ───────────────────────────────────────────────────────────────────────────────────────

  private fun readBase(resources: File): Base? = try {
    val j = JSONObject(File(resources, "ota-base.json").readText())
    Base(j.getString("abi"), j.getLong("jsVersion"), j.getString("channel"))
  } catch (_: Throwable) { null }

  /** The saved state, or a fresh one when this binary's native side differs (no old bundle may run on it). */
  private fun loadState(b: Base): JSONObject {
    val saved = try { JSONObject(stateFile.readText()) } catch (_: Throwable) { null }
    val s = if (saved != null && saved.optString("abi") == b.abi) {
      if (saved.optLong("bakedVersion") != b.jsVersion) {
        saved.put("bakedVersion", b.jsVersion)
        saved.put("floor", maxOf(saved.optLong("floor"), b.jsVersion))
      }
      saved
    } else {
      root.deleteRecursively()
      JSONObject().put("abi", b.abi).put("bakedVersion", b.jsVersion).put("floor", b.jsVersion).put("bad", JSONArray()).put("lastCheck", 0.0)
    }
    state = s
    return s
  }

  /** Written whole to a new file, then renamed over the old one. */
  private fun save(s: JSONObject) {
    state = s
    root.mkdirs()
    val tmp = File(root, "state.json.part")
    tmp.outputStream().use { it.write(s.toString().toByteArray(Charsets.UTF_8)); it.fd.sync() }
    tmp.renameTo(stateFile)
  }

  private fun update(change: (JSONObject) -> Unit) = synchronized(lock) {
    val s = state ?: return@synchronized
    change(s)
    save(s)
  }

  private fun isBad(s: JSONObject, id: String): Boolean {
    val a = s.optJSONArray("bad") ?: return false
    return (0 until a.length()).any { a.optString(it) == id }
  }

  private fun addBad(s: JSONObject, id: String) {
    if (isBad(s, id)) return
    (s.optJSONArray("bad") ?: JSONArray().also { s.put("bad", it) }).put(id)
  }

  private fun entry(s: JSONObject, key: String): Entry? {
    val j = s.optJSONObject(key) ?: return null
    return Entry(if (j.isNull("bundleId")) null else j.optString("bundleId"), j.optLong("jsVersion"), parseFiles(j.optJSONArray("files") ?: JSONArray()), j.optString("commit").ifEmpty { null })
  }

  private fun toJson(e: Entry) = JSONObject()
    .put("bundleId", e.bundleId ?: JSONObject.NULL)
    .put("jsVersion", e.jsVersion)
    .put("files", JSONArray().apply { for (f in e.files) put(JSONObject().put("path", f.path).put("sha256", f.sha256).put("size", f.size)) })
    .put("commit", e.commit ?: JSONObject.NULL)

  private fun parseFiles(a: JSONArray) = (0 until a.length()).map {
    val f = a.getJSONObject(it)
    FileEntry(f.getString("path"), f.getString("sha256"), f.getLong("size"))
  }

  /** Bundle folders nothing names any more, and staging a stopped run left (only when none is under way). */
  private fun collectGarbage(s: JSONObject) {
    val keep = setOfNotNull(entry(s, "current")?.bundleId, entry(s, "next")?.bundleId, running?.bundleId)
    bundlesDir.listFiles()?.forEach { if (it.name !in keep) it.deleteRecursively() }
    root.listFiles()?.forEach { if (it.name.startsWith("staging-")) it.deleteRecursively() }
  }

  /** null when every file is there with its size and SHA-256, else what isn't. */
  private fun verify(files: List<FileEntry>, dir: File): String? {
    if (files.isEmpty()) return "no files"
    for (f in files) {
      val file = File(dir, f.path)
      if (!safe(f.path) || !file.isFile) return "${f.path} is missing"
      if (file.length() != f.size || hex(sha256(file.readBytes())) != f.sha256) return "${f.path} differs"
    }
    return null
  }

  /** `app.js` or a file under `assets/`, never outside the bundle's folder. */
  private fun safe(path: String): Boolean {
    if (path == "app.js") return true
    if (!path.startsWith("assets/") || path.contains("..") || path.contains("//")) return false
    return path.all { it.isLetterOrDigit() && it.code < 128 || it in "._-/" }
  }

  private fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)
  private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }
}
