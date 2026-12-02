package com.stella.rune

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Live voice's WebRTC peer, as ios/StellaRune/VoicePeer.swift: a hidden WebView running the voice
 * page (TS `ui/phone/voice/voice-page.ts`), whose RTCPeerConnection carries the microphone and
 * Stella's voice and whose data channel carries the session's events. Chromium does the call's
 * audio processing (echo cancellation, noise suppression); this file puts the phone in call mode
 * on the loudspeaker (or the headset that's connected) for the call. TS drives it:
 *
 * - `voice.open {html}`: asks for the microphone like dictation, loads the page, answers once it's ready.
 * - `voice.call {message}`: hands the page one JSON message (`offer`, `answer`, `send`, `mic`).
 * - `voice.close`: tears the page down.
 *
 * What the page says comes back as `phone.voice` events through the `StellaVoiceHost` bridge. The
 * page loads with an https base URL it never fetches from (a secure origin, for the microphone);
 * TS does every request.
 */
@SuppressLint("StaticFieldLeak")
object VoicePeer {
  private const val BASE_URL = "https://voice.stella.invalid/"
  private val main = Handler(Looper.getMainLooper())
  private var container: FrameLayout? = null
  private var view: WebView? = null
  private var opening: JSONObject? = null
  /** What the phone's audio was before the call took it (restored on close). */
  private var savedMode: Int? = null
  private var savedSpeaker = false

  /** From MainActivity.onCreate: where the page's view lives. */
  fun attach(root: FrameLayout) {
    container = root
  }

  /** The activity is gone: a call can't outlive the window its page is in. */
  fun detach(root: FrameLayout) {
    if (container !== root) return
    if (view != null) event(JSONObject().put("type", "error").put("message", "The voice connection was interrupted."))
    close()
    container = null
  }

  fun handle(m: JSONObject): Boolean {
    when (m.optString("cmd")) {
      "voice.open" -> open(m)
      "voice.call" -> call(m.optString("message"))
      "voice.close" -> {
        close()
        reply(m, null)
      }
      else -> return false
    }
    return true
  }

  private fun open(m: JSONObject) {
    val html = m.optString("html").ifEmpty { return fail(m, "The voice page is missing.", "failed") }
    close()
    opening = m
    Mic.ensurePermission { ok, _ ->
      if (opening !== m) return@ensurePermission
      if (!ok) {
        opening = null
        return@ensurePermission fail(m, "Microphone access is needed for realtime voice.", "denied")
      }
      val root = container
      if (root == null) {
        opening = null
        return@ensurePermission fail(m, "The voice call needs the app on screen.", "failed")
      }
      begin(root, html)
    }
  }

  @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
  private fun begin(root: FrameLayout, html: String) {
    // Dictation lets the microphone go while the call has it.
    Mic.holdForVoice()
    if (BuildConfig.STELLA_DEV) WebView.setWebContentsDebuggingEnabled(true)
    val web = WebView(root.context)
    web.settings.javaScriptEnabled = true
    web.settings.mediaPlaybackRequiresUserGesture = false
    web.settings.allowFileAccess = false
    web.settings.allowContentAccess = false
    web.isFocusable = false
    web.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    web.alpha = 0.01f
    web.addJavascriptInterface(Bridge(), "StellaVoiceHost")
    web.webChromeClient = object : WebChromeClient() {
      // The page's microphone is the app's: the person allowed it for Stella already.
      override fun onPermissionRequest(request: PermissionRequest) {
        main.post {
          val audio = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
          if (audio && Mic.granted(App.appContext)) request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) else request.deny()
        }
      }
    }
    web.webViewClient = object : WebViewClient() {
      override fun onReceivedError(v: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) failOpen(error.description?.toString() ?: "error ${error.errorCode}")
      }

      override fun onRenderProcessGone(v: WebView, detail: RenderProcessGoneDetail): Boolean {
        if (v !== view) return true
        AppLog.write("warn", "voice: the page's renderer ended (crash: ${detail.didCrash()})")
        failOpen("its renderer ended")
        event(JSONObject().put("type", "error").put("message", "The voice connection was interrupted."))
        close()
        return true
      }
    }
    // In the window (Chromium holds back a page that isn't attached), one pixel and all but invisible.
    root.addView(web, 0, FrameLayout.LayoutParams(1, 1))
    view = web
    App.activity?.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    callAudio(root.context, true)
    web.loadDataWithBaseURL(BASE_URL, html, "text/html", "utf-8", null)
  }

  private fun call(message: String) {
    val web = view ?: return
    if (message.isEmpty()) return
    // The message travels as a JSON string literal, so nothing in it is read as script.
    val literal = JSONArray().put(message).toString()
    web.evaluateJavascript("window.__voice && window.__voice.handle($literal[0])", null)
  }

  private fun close() {
    opening?.let { fail(it, "The voice call ended.", "closed") }
    opening = null
    val web = view ?: return
    view = null
    web.evaluateJavascript("window.__voice && window.__voice.handle('{\"op\":\"close\"}')", null)
    web.removeJavascriptInterface("StellaVoiceHost")
    web.stopLoading()
    (web.parent as? ViewGroup)?.removeView(web)
    // Give the page its close (the tracks stop, the microphone goes) before the renderer goes.
    main.postDelayed({ web.destroy() }, 300)
    App.activity?.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    callAudio(App.appContext, false)
  }

  /**
   * Call mode for the call, so the phone's echo canceller runs, on the loudspeaker unless a headset
   * (wired, USB or Bluetooth) is connected, as a speakerphone call; what was there before comes
   * back after.
   */
  @Suppress("DEPRECATION")
  private fun callAudio(ctx: Context, on: Boolean) {
    val am = ctx.getSystemService(AudioManager::class.java) ?: return
    try {
      if (on) {
        if (savedMode == null) {
          savedMode = am.mode
          savedSpeaker = am.isSpeakerphoneOn
        }
        am.mode = AudioManager.MODE_IN_COMMUNICATION
        if (Build.VERSION.SDK_INT >= 31) {
          val devices = am.availableCommunicationDevices
          val headset = devices.firstOrNull { it.type in HEADSETS }
          val target = headset ?: devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
          if (target != null) am.setCommunicationDevice(target)
        } else {
          val outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
          am.isSpeakerphoneOn = outputs.none { it.type in HEADSETS }
        }
      } else {
        val mode = savedMode ?: return
        savedMode = null
        if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice() else am.isSpeakerphoneOn = savedSpeaker
        am.mode = mode
      }
    } catch (t: Throwable) {
      AppLog.write("warn", "voice: call audio ${if (on) "on" else "off"}: ${t.message}")
    }
  }

  private val HEADSETS = setOf(
    AudioDeviceInfo.TYPE_WIRED_HEADSET,
    AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
    AudioDeviceInfo.TYPE_USB_HEADSET,
    AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
    AudioDeviceInfo.TYPE_BLE_HEADSET,
  )

  private fun received(text: String) {
    val obj = try { JSONObject(text) } catch (_: Throwable) { return }
    if (obj.optString("type") == "ready") {
      val o = opening ?: return
      opening = null
      reply(o, null)
      return
    }
    event(obj)
  }

  private fun failOpen(why: String) {
    val o = opening ?: return
    opening = null
    fail(o, "The voice page couldn't load: $why", "failed")
  }

  /** The page's side: `postMessage` for its events and, in dev builds, the recording standing in for the room. */
  private class Bridge {
    @JavascriptInterface
    fun postMessage(text: String) {
      main.post { if (view != null) received(text) }
    }

    /** Dev builds' `STELLA_MIC_FILE` (relative to the app's files) as base64, played once the microphone turns on; "" otherwise. */
    @JavascriptInterface
    fun micFile(): String {
      if (!BuildConfig.STELLA_DEV) return ""
      val path = App.devEnv["STELLA_MIC_FILE"]?.toString()?.ifEmpty { null } ?: return ""
      val f = File(path).let { if (it.isAbsolute) it else File(App.appContext.filesDir, path) }
      return try { Base64.encodeToString(f.readBytes(), Base64.NO_WRAP) } catch (_: Throwable) { "" }
    }
  }

  private fun event(e: JSONObject) {
    App.js?.deliver(e.put("t", "phone.voice").toString())
  }

  private fun reply(m: JSONObject, value: Any?) {
    if (!m.has("id") || m.isNull("id")) return
    App.js?.deliver(JSONObject().put("t", "phone.reply").put("id", m.get("id")).put("ok", true).put("value", value ?: JSONObject.NULL).toString())
  }

  private fun fail(m: JSONObject, message: String, code: String) {
    if (!m.has("id") || m.isNull("id")) return
    App.js?.deliver(JSONObject().put("t", "phone.reply").put("id", m.get("id")).put("ok", false).put("error", message).put("code", code).toString())
  }
}
