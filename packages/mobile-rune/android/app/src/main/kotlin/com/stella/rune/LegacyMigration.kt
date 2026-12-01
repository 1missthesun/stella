package com.stella.rune

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec

/**
 * Takes over what the React Native app (packages/mobile, the same application ID and upload key)
 * left on this phone when this app replaces it in place, once, before the JS starts:
 *
 * - its secure store (expo-secure-store 57: the `SecureStore` preferences file, each item
 *   `key_v1-<name>` → `{ct, iv, tlen, scheme:"aes", usesKeystoreSuffix, keystoreAlias:"key_v1"}`,
 *   AES-GCM under the AndroidKeyStore key `AES/GCM/NoPadding:key_v1:keystoreUnauthenticated`, or
 *   for items from before 2024 the bare `<name>` under `AES/GCM/NoPadding:key_v1`): each server's
 *   session and its cached session data (into this app's KeyStore-backed store), the server
 *   list and the active server, the computer chats run on (`execution-target`) and the phone's
 *   id with the backend;
 * - its direct device link (crate stella-p2p, `noBackupFilesDir/stella-p2p`): this phone's device
 *   key and the computers it paired with, which the same crate reads here from `files/p2p`;
 * - from AsyncStorage (`RKStorage`, SQLite) the computer chats it knew and the computer a
 *   signed-out launch reopened.
 *
 * A value this app already has stays. The React Native app's copies are deleted once everything
 * that could be read has been. What can't be read (a KeyStore key the system invalidated) can't
 * be recovered by anyone: that account signs in again, and `stella-mobile.migration.v1` says so
 * for the sign-in screen. A failure that might pass (the KeyStore busy) leaves everything as it
 * was and is tried again at the next launch, at most three times.
 */
object LegacyMigration {
  private const val DONE_PREFS = "stella-rune-migrations"
  private const val DONE_KEY = "react-native.v1"
  private const val TRIES_KEY = "react-native.v1.tries"
  private const val MAX_TRIES = 3
  /** In the app's storage, beside the server registry (the UI never sees `stella-mobile.` keys). */
  const val RESULT_KEY = "stella-mobile.migration.v1"

  private const val EXPO_PREFS = "SecureStore"
  private const val EXPO_SERVICE = "key_v1"
  private const val EXPO_CIPHER = "AES/GCM/NoPadding"
  private val EXPO_ALIASES = listOf("$EXPO_CIPHER:$EXPO_SERVICE:keystoreUnauthenticated", "$EXPO_CIPHER:$EXPO_SERVICE:keystoreAuthenticated", "$EXPO_CIPHER:$EXPO_SERVICE")

  private const val RN_SESSION_TOKEN = "stella-mobile_session_token"
  private const val RN_SESSION_DATA = "stella-mobile_session_data"
  private const val RN_EXECUTION_TARGET = "stella-mobile.execution-target.v1"
  private const val RN_DEVICE_ID = "stella-mobile_phone-access.mobile-device-id"
  private const val RN_SERVERS = "stella-mobile.servers.v1"
  private const val RN_ACTIVE_SERVER = "stella-mobile.active-server.v1"

  /** desktop-ui's auth-storage keys, which js/servers.ts keeps in the secure store. */
  private const val SESSION_TOKEN = "better-auth_session_token"
  private const val CACHED_SESSION = "stella_auth_cached_session"
  private const val EXECUTION_TARGET = "stella.execution-target.v1"
  /** ui/native/push.ts: the phone's id with the backend (one for every server). */
  private const val DEVICE_ID = "stella-mobile-device-id"
  /** ui/computer/computer-mode.ts: the computer whose chat the phone opens into. */
  private const val PHONE_COMPUTER = "stella-phone-computer"
  private const val P2P_CHATS = "stella-p2p-chats-v1"
  private const val P2P_PAIRED = "stella-p2p-paired-v1"
  private const val P2P_LAST = "stella-p2p-last-computer-v1"

  /** A server's scope as both apps write it: Stella's own at the top level, `srv.<id>.` for a self-hosted one. */
  private val SCOPED = Regex("^(srv\\.s_[A-Za-z0-9_]+\\.)(.+)$")

  private class Retry(message: String) : Exception(message)

  fun run(context: Context) {
    val done = context.getSharedPreferences(DONE_PREFS, Context.MODE_PRIVATE)
    if (done.getBoolean(DONE_KEY, false)) return
    val expo = context.getSharedPreferences(EXPO_PREFS, Context.MODE_PRIVATE)
    val p2pFrom = File(context.noBackupFilesDir, "stella-p2p")
    val rkStorage = context.getDatabasePath("RKStorage")
    if (expo.all.isEmpty() && !p2pFrom.isDirectory && !rkStorage.isFile) {
      done.edit().putBoolean(DONE_KEY, true).commit()
      return
    }
    val tries = done.getInt(TRIES_KEY, 0) + 1
    done.edit().putInt(TRIES_KEY, tries).commit()
    try {
      val result = migrate(context, expo, p2pFrom, rkStorage)
      context.getSharedPreferences(JSRuntime.STORAGE_PREFS, Context.MODE_PRIVATE).edit().putString(RESULT_KEY, result.toString()).commit()
      cleanUp(context, p2pFrom)
      done.edit().putBoolean(DONE_KEY, true).commit()
      AppLog.write("info", "took over the earlier app's data: $result")
    } catch (e: Retry) {
      AppLog.write("warn", "the earlier app's data wasn't taken over (try $tries of $MAX_TRIES): ${e.message}")
      if (tries >= MAX_TRIES) {
        context.getSharedPreferences(JSRuntime.STORAGE_PREFS, Context.MODE_PRIVATE).edit()
          .putString(RESULT_KEY, JSONObject().put("version", 1).put("from", "react-native").put("at", System.currentTimeMillis()).put("signInAgain", true).toString()).commit()
        done.edit().putBoolean(DONE_KEY, true).commit()
      }
    } catch (e: Throwable) {
      AppLog.write("error", "taking over the earlier app's data failed: ${e.javaClass.simpleName} ${e.message}")
      if (tries >= MAX_TRIES) done.edit().putBoolean(DONE_KEY, true).commit()
    }
  }

  private fun migrate(context: Context, expo: android.content.SharedPreferences, p2pFrom: File, rkStorage: File): JSONObject {
    val plain = context.getSharedPreferences(JSRuntime.STORAGE_PREFS, Context.MODE_PRIVATE)
    val values = readExpo(expo)
    val edit = plain.edit()
    fun putPlain(key: String, value: String) {
      if (!plain.contains(key)) edit.putString(key, value)
    }
    fun putSecure(key: String, value: String) {
      if (SecureValues.has(key) || plain.contains(key)) return
      if (!SecureValues.set(key, value)) throw Retry("the secure store refused a write")
    }

    var sessions = 0
    var hostedSession = false
    values.readable[RN_SERVERS]?.let { putPlain(RN_SERVERS, it) }
    values.readable[RN_ACTIVE_SERVER]?.let { putPlain(RN_ACTIVE_SERVER, it) }
    for ((name, value) in values.readable) {
      val m = SCOPED.matchEntire(name)
      val scope = m?.groupValues?.get(1) ?: ""
      when (m?.groupValues?.get(2) ?: name) {
        RN_SESSION_TOKEN -> if (value.isNotBlank()) {
          putSecure("$scope$SESSION_TOKEN", value.trim())
          sessions += 1
          if (scope.isEmpty()) hostedSession = true
        }
        RN_SESSION_DATA -> if (value != "null" && value.isNotBlank()) putSecure("$scope$CACHED_SESSION", value)
        RN_EXECUTION_TARGET -> executionTarget(value)?.let { putPlain("$scope$EXECUTION_TARGET", it) }
        RN_DEVICE_ID -> if (scope.isEmpty() && value.isNotBlank()) putPlain(DEVICE_ID, value.trim())
      }
    }
    // A session that existed but can't be read: that server's account signs in again.
    val lostSessions = values.unreadable.count { (SCOPED.matchEntire(it)?.groupValues?.get(2) ?: it) == RN_SESSION_TOKEN }

    val computers = copyDeviceLink(p2pFrom, File(context.filesDir, "p2p"))
    val async = readAsyncStorage(rkStorage)
    async[P2P_CHATS]?.let { putPlain(P2P_CHATS, it) }
    val last = async[P2P_LAST]?.trim().orEmpty()
    // The earlier app reopened that computer's chat only when it launched signed out; an account
    // whose session couldn't be read was signed in, and signs in again instead.
    val hadHostedSession = hostedSession || values.unreadable.contains(RN_SESSION_TOKEN)
    if (async[P2P_PAIRED] == "1" && last.isNotEmpty() && !hadHostedSession && computers) putPlain(PHONE_COMPUTER, last)
    if (!edit.commit()) throw Retry("the app's storage refused a write")

    return JSONObject()
      .put("version", 1)
      .put("from", "react-native")
      .put("at", System.currentTimeMillis())
      .put("sessions", sessions)
      .put("signInAgain", lostSessions > 0)
      .put("deviceLink", computers)
      .put("unreadable", JSONArray(values.unreadable.map { SCOPED.matchEntire(it)?.groupValues?.get(2) ?: it }.distinct()))
  }

  /** The React Native app's `{mode, deviceId, setAt}` as the shared execution-target store keeps it. */
  private fun executionTarget(raw: String): String? = try {
    val o = JSONObject(raw)
    when (o.optString("mode")) {
      "cloud" -> JSONObject().put("mode", "cloud").toString()
      "device" -> o.optString("deviceId").trim().ifEmpty { null }?.let { JSONObject().put("mode", "device").put("deviceId", it).toString() }
      else -> null
    }
  } catch (_: Throwable) {
    null
  }

  private class ExpoValues(val readable: Map<String, String>, val unreadable: List<String>)

  private fun readExpo(prefs: android.content.SharedPreferences): ExpoValues {
    val entries = prefs.all
    if (entries.isEmpty()) return ExpoValues(emptyMap(), emptyList())
    val store = try {
      KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    } catch (e: Throwable) {
      throw Retry("the KeyStore didn't open: ${e.javaClass.simpleName}")
    }
    val readable = HashMap<String, String>()
    val unreadable = ArrayList<String>()
    // Items written since expo-secure-store 13 first; a bare name is only read when no current one has it.
    val names = entries.keys.sortedBy { if (it.startsWith("$EXPO_SERVICE-")) 0 else 1 }
    for (stored in names) {
      val raw = entries[stored] as? String ?: continue
      val item = try { JSONObject(raw) } catch (_: Throwable) { continue }
      val current = stored.startsWith("$EXPO_SERVICE-") && item.optBoolean("usesKeystoreSuffix", false)
      val name = if (current) stored.removePrefix("$EXPO_SERVICE-") else stored
      if (readable.containsKey(name)) continue
      if (item.optString("scheme") != "aes" || item.optBoolean("requireAuthentication", false)) {
        unreadable.add(name)
        continue
      }
      val alias = if (current) "$EXPO_CIPHER:${item.optString("keystoreAlias", EXPO_SERVICE)}:keystoreUnauthenticated" else "$EXPO_CIPHER:$EXPO_SERVICE"
      val key = try {
        (store.getEntry(alias, null) as? KeyStore.SecretKeyEntry)?.secretKey
      } catch (e: Throwable) {
        throw Retry("the KeyStore didn't give its key: ${e.javaClass.simpleName}")
      }
      if (key == null) {
        unreadable.add(name)
        continue
      }
      try {
        val cipher = Cipher.getInstance(EXPO_CIPHER)
        val tlen = item.getInt("tlen")
        if (tlen < 96) throw AEADBadTagException("short tag")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(tlen, Base64.decode(item.getString("iv"), Base64.DEFAULT)))
        readable[name] = String(cipher.doFinal(Base64.decode(item.getString("ct"), Base64.DEFAULT)), Charsets.UTF_8)
      } catch (e: javax.crypto.BadPaddingException) {
        unreadable.add(name)
      } catch (e: android.security.keystore.KeyPermanentlyInvalidatedException) {
        unreadable.add(name)
      } catch (e: org.json.JSONException) {
        unreadable.add(name)
      } catch (e: Throwable) {
        throw Retry("an item didn't decrypt: ${e.javaClass.simpleName}")
      }
    }
    return ExpoValues(readable, unreadable.filter { !readable.containsKey(it) })
  }

  /** The device link's folder, file by file; true when this phone has one here afterwards. */
  private fun copyDeviceLink(from: File, to: File): Boolean {
    if (!from.isDirectory || from.listFiles().isNullOrEmpty()) return to.isDirectory
    if (to.isDirectory && !to.listFiles().isNullOrEmpty()) return true
    val part = File(to.parentFile, "${to.name}.migrating")
    part.deleteRecursively()
    try {
      if (!from.copyRecursively(part, overwrite = true)) throw Retry("the device link didn't copy")
    } catch (e: Retry) {
      throw e
    } catch (e: Throwable) {
      part.deleteRecursively()
      throw Retry("the device link didn't copy: ${e.javaClass.simpleName}")
    }
    to.deleteRecursively()
    if (!part.renameTo(to)) {
      part.deleteRecursively()
      throw Retry("the device link didn't move into place")
    }
    return true
  }

  private fun readAsyncStorage(db: File): Map<String, String> {
    if (!db.isFile) return emptyMap()
    val out = HashMap<String, String>()
    try {
      SQLiteDatabase.openDatabase(db.path, null, SQLiteDatabase.OPEN_READONLY).use { d ->
        d.rawQuery("SELECT key, value FROM catalystLocalStorage WHERE key IN (?, ?, ?)", arrayOf(P2P_CHATS, P2P_PAIRED, P2P_LAST)).use { c ->
          while (c.moveToNext()) c.getString(1)?.let { out[c.getString(0)] = it }
        }
      }
    } catch (e: Throwable) {
      AppLog.write("warn", "the earlier app's AsyncStorage wasn't read: ${e.javaClass.simpleName}")
    }
    return out
  }

  /** The React Native app's secrets and device link go once this app holds what it needs of them. */
  private fun cleanUp(context: Context, p2pFrom: File) {
    context.deleteSharedPreferences(EXPO_PREFS)
    try {
      val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      for (alias in EXPO_ALIASES) if (store.containsAlias(alias)) store.deleteEntry(alias)
    } catch (e: Throwable) {
      AppLog.write("warn", "the earlier app's KeyStore keys stay: ${e.javaClass.simpleName}")
    }
    context.deleteDatabase("RKStorage")
    p2pFrom.deleteRecursively()
  }
}
