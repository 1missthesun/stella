package com.stella.rune

import org.json.JSONObject
import java.io.File
import java.io.OutputStream

/**
 * The JPEGs the phone draws into an account's caches (`media.videoPoster`, `media.thumbnail`) carry
 * that account's files token (desktop-rune's device-files-generation, as `token`), as
 * ios/StellaRune/DeviceFilesGate.swift. Leaving the account (`media.retire {token}`,
 * ui/servers/account-files.ts) retires it: a writer still running then (a poster the JS stopped
 * waiting for after its timeout) commits nothing. The check and the commit share one lock, so once
 * `media.retire` is answered no write under that token is under way or can start, and the JS sweeps
 * its folders knowing nothing more lands there.
 */
object DeviceFilesGate {
  private val lock = Any()
  private val retired = HashSet<String>()

  fun handle(m: JSONObject): Boolean {
    if (m.optString("cmd") != "media.retire") return false
    val token = m.optString("token")
    if (token.isNotEmpty()) synchronized(lock) { retired.add(token) }
    if (m.has("id") && !m.isNull("id")) {
      val s = JSONObject().put("t", "phone.reply").put("id", m.get("id")).put("ok", true).put("value", JSONObject()).toString()
      App.activity?.runOnUiThread { App.js?.deliver(s) } ?: App.js?.deliver(s)
    }
    return true
  }

  /** Writes `dest` through a temporary sibling (`write` fills it), unless `token` has been retired. */
  fun write(dest: File, token: String?, write: (OutputStream) -> Unit) {
    synchronized(lock) {
      if (!token.isNullOrEmpty() && token in retired) throw IllegalStateException("the account these files were for has gone")
      dest.parentFile?.mkdirs()
      val tmp = File(dest.parentFile, ".${dest.name}.tmp")
      tmp.outputStream().use(write)
      if (!tmp.renameTo(dest)) {
        tmp.delete()
        throw IllegalStateException("rename failed")
      }
    }
  }
}