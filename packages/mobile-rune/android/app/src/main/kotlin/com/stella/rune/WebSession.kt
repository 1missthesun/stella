package com.stella.rune

import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.browser.customtabs.CustomTabsIntent
import org.json.JSONObject

/**
 * `auth.webSession` (`ui/native/app.ts` `phoneRequest`), Android's answer to iOS's
 * ASWebAuthenticationSession (ios/StellaRune/SignIn.swift): a web page in a Custom Tab over the
 * app until it opens the app's callback URL, answered `{url}` with that URL. The callback comes
 * back as an intent to MainActivity (singleTask, which closes the tab above it), and only for a
 * scheme and host the manifest routes here (`stella-mobile://turnstile`, the human check's
 * hand-back). Coming back to the app without one is how closing the tab looks on Android, so it
 * answers `code: "canceled"`; `auth.cancel` or a newer session ends a waiting one the same way.
 */
object WebSession {
  private class Pending(val request: JSONObject, val scheme: String, val host: String?) {
    /** The app left the screen for the tab; coming back without the callback means it was closed. */
    var away = false
  }

  /** How long a return to the app waits for the callback intent before counting as closed. */
  private const val RETURN_GRACE_MS = 600L
  private val main = Handler(Looper.getMainLooper())
  private var pending: Pending? = null

  fun handle(m: JSONObject): Boolean {
    when (m.optString("cmd")) {
      "auth.webSession" -> start(m)
      "auth.cancel" -> {
        pending?.let { finish(it, null) }
        reply(m, true, JSONObject.NULL)
      }
      else -> return false
    }
    return true
  }

  private fun start(m: JSONObject) {
    val a = App.activity ?: return reply(m, false, "Sign-in couldn't open.", "failed")
    val url = Uri.parse(m.optString("url"))
    val scheme = m.optString("callbackScheme").lowercase()
    if (url.scheme != "https" || scheme.isEmpty()) return reply(m, false, "auth.webSession needs an https url and a callbackScheme", "failed")
    pending?.let { finish(it, null) }
    val p = Pending(m, scheme, m.optString("callbackHost").lowercase().ifEmpty { null })
    pending = p
    try {
      CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(a, url)
    } catch (e: Throwable) {
      AppLog.write("warn", "web session: no browser opens it (${e.javaClass.simpleName})")
      pending = null
      reply(m, false, "Sign-in couldn't open.", "failed")
    }
  }

  /** A link that opened the app: the waiting session's callback is taken here and never reaches TS as `open-url`. */
  fun callback(u: Uri): Boolean {
    val p = pending ?: return false
    if (u.scheme?.lowercase() != p.scheme || (p.host != null && u.host?.lowercase() != p.host)) return false
    finish(p, u.toString())
    return true
  }

  /** MainActivity.onStop: the tab is over the app. */
  fun appLeft() {
    pending?.away = true
  }

  /** MainActivity.onResume, after any onNewIntent carrying the callback. */
  fun appReturned() {
    val p = pending ?: return
    if (!p.away) return
    main.postDelayed({ if (pending === p) finish(p, null) }, RETURN_GRACE_MS)
  }

  private fun finish(p: Pending, url: String?) {
    if (pending === p) pending = null
    if (url != null) reply(p.request, true, JSONObject().put("url", url))
    else reply(p.request, false, "canceled", "canceled")
  }

  private fun reply(m: JSONObject, ok: Boolean, value: Any, code: String? = null) {
    if (!m.has("id")) return
    val obj = JSONObject().put("t", "phone.reply").put("id", m.get("id")).put("ok", ok).put(if (ok) "value" else "error", value)
    if (code != null) obj.put("code", code)
    App.js?.deliver(obj.toString())
  }
}
