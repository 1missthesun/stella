package com.stella.rune

import android.graphics.Bitmap
import android.graphics.ImageFormat
import android.media.Image
import android.media.ImageReader
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.exoplayer.ExoPlayer
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import java.util.ArrayDeque
import java.util.concurrent.Executors

/**
 * Every `<video>` element on Android plays here: Rune's media engine has no Android player, so the
 * JS drives this one as it drives [Playback] for `<audio>` (js/audio-host.ts: `{cmd:"video", op, n, …}`)
 * and hears the same `phone.media` events back. The picture goes to the engine, which draws it in
 * the element's box like any other (engine/src/mobile/video.rs), so it rides the viewer's paging,
 * swipe-down and springs and sits under the controls the UI paints over it:
 *
 * - each clip is an [ExoPlayer] decoding into an [ImageReader]; every picture is handed to the engine
 *   (`Engine.nativeVideoFrame`, on the frame thread) when it is due, as the display would show it;
 * - until a clip first plays or seeks, no decoder is held: its first frame, read once off the main
 *   thread, stands in (`Engine.nativeVideoStill`), with the clip's length. At most [MAX_PLAYERS]
 *   decoders are open at once; an older idle one is let go and its last picture stays on screen;
 * - sound: audio focus like [Playback]'s, so a call or another app's sound pauses it and unplugged
 *   headphones pause it; one clip plays at a time across sound and video, and a recording or a live
 *   call keeps it from playing. A muted clip never takes audio focus.
 * - leaving the app pauses every video and lets its decoder go (the picture stays).
 *
 * Main thread throughout, but for the frame thread ([frames]) and the first-frame reads ([probes]).
 */
object Videos {
  private class Item(n: Int, val src: String) {
    /** This player, to the engine: a node shows only the pictures of the player that last claimed it. */
    val id = ++lastId
    /** The node the picture goes to; read on the frame thread. */
    @Volatile var node = n
    var target: String? = null
    var player: ExoPlayer? = null
    var reader: ImageReader? = null
    var looping = false
    var muted = false
    var volume = 1f
    /** Where a clip with no decoder is. */
    var positionMs = 0L
    var probedDurationMs: Long? = null
    /** The track as the probe or the decoder found it: coded size, rotation (clockwise) and colour. */
    var width = 0
    var height = 0
    @Volatile var rotation = 0
    @Volatile var bt601 = false
    @Volatile var fullRange = false
    var probed = false
    /** The player has told the track's facts (they win over the probe's). */
    var known = false
    var error: String? = null
    /** Its pictures couldn't be read (the reader refused the decoder's output): it doesn't open a decoder again. */
    var unreadable: String? = null
    /** Frame thread: the reader failed; nothing more is read from it until it is let go. */
    @Volatile var broken = false
    var released = false
    var releaseGen = 0
    var resumeOnAdopt = false
    var lastUsed = SystemClock.uptimeMillis()
    /** Pictures come from the decoder now: a late first-frame still mustn't cover them. Frame thread. */
    var decoded = false
    /** Decoded pictures waiting for their time. Frame thread. */
    val pending = ArrayDeque<Image>()
    val drain = Runnable {
      try {
        drain(this)
      } catch (t: Throwable) {
        refuse(this, null, t)
      }
    }
    val playing get() = player?.let { p ->
      p.playWhenReady && p.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE &&
        p.playbackState != Player.STATE_ENDED && p.playbackState != Player.STATE_IDLE
    } ?: false
  }

  private val items = HashMap<Int, Item>()
  private var lastId = 0L
  private val main = Handler(Looper.getMainLooper())
  private val frames: Handler by lazy { Handler(HandlerThread("stella-video-frames").apply { start() }.looper) }
  private val probes = Executors.newSingleThreadExecutor { r -> Thread(r, "stella-video-probe") }
  private const val RELEASE_GRACE_MS = 1500L
  /** Decoders open at once: the clip on screen and the one just left, say. */
  private const val MAX_PLAYERS = 2
  /** Decoded pictures the reader holds: the decoder hands them over up to ~50 ms early. */
  private const val READER_IMAGES = 6
  /** A reader's default size when the clip's isn't known yet (the decoder sets the real one). */
  private const val DEFAULT_W = 1280
  private const val DEFAULT_H = 720
  /** The longest side of a first-frame still, in pixels. */
  private const val STILL_MAX = 1920
  private val tick = object : Runnable {
    override fun run() {
      var any = false
      for (item in items.values) if (item.player?.isPlaying == true) { any = true; report(item) }
      if (any) main.postDelayed(this, 500)
    }
  }

  fun handle(m: JSONObject): Boolean {
    if (m.optString("cmd") != "video") return false
    val op = m.optString("op")
    if (op == "reset") {
      for (item in items.values.toList()) stop(item)
      return true
    }
    val n = m.optInt("n", -1)
    if (n < 0) return true
    when (op) {
      "load" -> load(n, m)
      "update" -> items[n]?.let { apply(it, m) }
      "play" -> items[n]?.let { play(it) }
      "pause" -> items[n]?.let { pause(it); report(it) }
      "seek" -> items[n]?.let { seek(it, (m.optDouble("time", 0.0) * 1000).toLong().coerceAtLeast(0)) }
      "release" -> items[n]?.let { release(it) }
    }
    return true
  }

  /** Dictation or a live call is starting (or the app left the screen): every video pauses. */
  fun pauseAll() = pauseWhere { true }

  /** A sound is starting (Playback.kt): every video with sound pauses; a muted one plays on. */
  fun pauseAudible() = pauseWhere { !it.muted }

  private fun pauseWhere(which: (Item) -> Boolean) {
    for (item in items.values) if (item.player?.playWhenReady == true && which(item)) {
      pause(item)
      event("pause", item)
    }
  }

  /** The app left the screen: videos pause and let their decoders go; their pictures stay. */
  fun appLeft() {
    pauseAll()
    for (item in items.values) park(item)
  }

  private fun load(n: Int, m: JSONObject) {
    val src = m.optString("src").ifEmpty { return }
    items[n]?.let { stop(it) }
    // The same clip's element came back (moved into a full-screen layer, a remount): it keeps its
    // player and its place, and plays on if it was playing.
    items.values.firstOrNull { it.released && it.src == src }?.let { kept ->
      items.remove(kept.node)
      val old = kept.node
      Engine.nativeVideoClaim(n, kept.id)
      kept.node = n
      kept.released = false
      kept.releaseGen++
      items[n] = kept
      Engine.nativeVideoClear(old, kept.id)
      apply(kept, m)
      // The new node has no picture yet: a paused clip shows its frame again.
      val p = kept.player
      if (p != null) p.seekTo(p.currentPosition) else probe(kept)
      if (kept.resumeOnAdopt) play(kept)
      kept.resumeOnAdopt = false
      report(kept)
      return
    }
    val item = Item(n, src)
    // The node's surface stays the element's; from now on it takes this player's pictures only (a
    // `src` change on the same node: the old player's late frames and clear go nowhere).
    Engine.nativeVideoClaim(n, item.id)
    items[n] = item
    apply(item, m)
    probe(item)
    if (m.optBoolean("autoplay")) play(item)
    report(item)
  }

  private fun apply(item: Item, m: JSONObject) {
    item.target = if (m.isNull("target")) null else m.optString("target").ifEmpty { null }
    val muted = m.optBoolean("muted")
    val unmuted = item.muted && !muted
    item.muted = muted
    item.volume = m.optDouble("volume", 1.0).toFloat().coerceIn(0f, 1f)
    item.looping = m.optBoolean("loop")
    item.player?.let { p ->
      p.volume = if (item.muted) 0f else item.volume
      p.repeatMode = if (item.looping) Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF
      p.setAudioAttributes(attributes, !item.muted)
      // Sound on while it plays: other sound stops, as when it starts with sound.
      if (unmuted && p.playWhenReady) {
        pauseWhere { it !== item && !it.muted }
        Playback.pauseAudio()
      }
    }
  }

  private val attributes = AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build()

  private fun play(item: Item) {
    item.unreadable?.let {
      item.error = it
      report(item)
      return
    }
    if (Playback.blocked()) {
      pause(item)
      report(item)
      return
    }
    // One clip with sound at a time: a muted one (a decorative loop) neither stops nor is stopped.
    if (!item.muted) {
      pauseWhere { it !== item && !it.muted }
      Playback.pauseAudio()
    }
    val p = player(item) ?: return
    if (p.playbackState == Player.STATE_ENDED) p.seekTo(0)
    if (p.playbackState == Player.STATE_IDLE) p.prepare()
    item.error = null
    p.play()
    report(item)
  }

  private fun pause(item: Item) {
    item.player?.let { it.pause(); item.positionMs = it.currentPosition }
  }

  private fun seek(item: Item, ms: Long) {
    item.positionMs = ms
    // A decoder shows the picture there, also while paused (scrubbing a clip that never played).
    player(item)?.seekTo(ms)
    report(item)
  }

  private fun release(item: Item) {
    if (item.released) return
    item.released = true
    item.resumeOnAdopt = item.player?.playWhenReady == true
    pause(item)
    val gen = ++item.releaseGen
    main.postDelayed({ if (item.released && item.releaseGen == gen) stop(item) }, RELEASE_GRACE_MS)
  }

  private fun stop(item: Item) {
    item.released = true
    // A pending release timer (or an adoption) no longer applies to it.
    item.releaseGen++
    if (items[item.node] === item) items.remove(item.node)
    park(item)
    val node = item.node
    val id = item.id
    frames.post { Engine.nativeVideoClear(node, id) }
  }

  /**
   * The clip's decoder, opened at its place. Never more than [MAX_PLAYERS]: the oldest idle one is let
   * go first; with every one playing (muted loops in a View, say), the one started longest ago pauses
   * and is let go, its last picture staying.
   */
  private fun player(item: Item): ExoPlayer? {
    item.lastUsed = SystemClock.uptimeMillis()
    item.player?.let { return it }
    if (item.unreadable != null) return null
    while (true) {
      val open = items.values.filter { it.player != null && it !== item }
      if (open.size < MAX_PLAYERS) break
      val victim = open.filter { it.player?.playWhenReady != true }.minByOrNull { it.lastUsed } ?: open.minBy { it.lastUsed }
      if (victim.player?.playWhenReady == true) {
        pause(victim)
        event("pause", victim)
      }
      park(victim)
      report(victim)
    }
    val p = ExoPlayer.Builder(App.appContext)
      .setAudioAttributes(attributes, !item.muted)
      .setHandleAudioBecomingNoisy(true)
      .setWakeMode(C.WAKE_MODE_NETWORK)
      .build()
    item.player = p
    p.volume = if (item.muted) 0f else item.volume
    p.repeatMode = if (item.looping) Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF
    p.addListener(object : Player.Listener {
      override fun onIsPlayingChanged(isPlaying: Boolean) {
        report(item)
        if (isPlaying) {
          main.removeCallbacks(tick)
          main.post(tick)
        }
      }
      override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        report(item)
        // Paused or resumed by something outside the app (a call, headphones unplugged): the UI follows.
        if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS || reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY) {
          event(if (playWhenReady) "play" else "pause", item)
        }
      }
      override fun onPlaybackSuppressionReasonChanged(playbackSuppressionReason: Int) {
        report(item)
        if (p.playWhenReady) event(if (playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE) "play" else "pause", item)
      }
      override fun onPlaybackStateChanged(state: Int) {
        if (state == Player.STATE_ENDED && p.repeatMode == Player.REPEAT_MODE_OFF) {
          report(item, ended = true)
          event("ended", item)
          return
        }
        report(item)
      }
      override fun onTracksChanged(tracks: Tracks) {
        // The track as the player chose it, before its first picture: its rotation and colour, when
        // the probe is late or can't read the clip (the decoder's own facts follow with its size).
        if (p.videoFormat != null) return
        val group = tracks.groups.firstOrNull { it.type == C.TRACK_TYPE_VIDEO && it.isSelected } ?: return
        val f = (0 until group.length).firstOrNull { group.isTrackSelected(it) }?.let { group.getTrackFormat(it) } ?: return
        track(item, f.width, f.height, f.rotationDegrees, f.colorInfo?.colorSpace, f.colorInfo?.colorRange)
        item.known = true
      }
      override fun onVideoSizeChanged(videoSize: VideoSize) {
        val f = p.videoFormat ?: return
        track(item, f.width, f.height, f.rotationDegrees, f.colorInfo?.colorSpace, f.colorInfo?.colorRange)
        item.known = true
      }
      override fun onPlayerError(error: PlaybackException) {
        item.error = "This video can't be played (${error.errorCodeName})."
        report(item)
      }
    })
    // The decoder's output surface exists before it is set up, always: one set up without a surface
    // (a play before the probe knew the size) and handed one later can write pictures the reader
    // misreads, and Media3 reports no size until it has a surface to draw to.
    attachReader(item, p)
    p.setMediaItem(MediaItem.fromUri(uriOf(item.src)), item.positionMs)
    p.prepare()
    return p
  }

  /**
   * The decoder's output: an image reader whose pictures go to the engine when they are due. Its size
   * is only the default: the decoder sets its pictures' own (so an unprobed clip gets a placeholder).
   */
  private fun attachReader(item: Item, p: ExoPlayer) {
    val (w, h) = if (item.width > 0 && item.height > 0) item.width to item.height else DEFAULT_W to DEFAULT_H
    val reader = ImageReader.newInstance(w, h, ImageFormat.YUV_420_888, READER_IMAGES)
    reader.setOnImageAvailableListener({ r ->
      if (item.broken) return@setOnImageAvailableListener
      // Anything thrown here would end the frame thread and the app with it: the reader may refuse
      // the decoder's output (an UnsupportedOperationException on Android 15 for a crop not at the
      // origin or a format it can't map), and then the clip stops for good, saying so.
      try {
        val image = try { r.acquireNextImage() } catch (_: IllegalStateException) { null } ?: return@setOnImageAvailableListener
        item.pending.addLast(image)
        // A full reader stalls the decoder: the oldest waiting picture gives way.
        while (item.pending.size > READER_IMAGES - 2) item.pending.removeFirst().close()
        drain(item)
      } catch (t: Throwable) {
        refuse(item, r, t)
      }
    }, frames)
    item.reader = reader
    p.setVideoSurface(reader.surface)
  }

  /**
   * Frame thread: the clip's pictures can't be read. The reader stops being read at once (not once
   * per frame) and, on main, the clip pauses, lets its decoder go and reports why; it won't open one again.
   */
  private fun refuse(item: Item, reader: ImageReader?, t: Throwable) {
    if (item.broken) return
    item.broken = true
    AppLog.write("warn", "[video] unreadable pictures: ${t.javaClass.simpleName}: ${t.message}")
    try { reader?.setOnImageAvailableListener(null, null) } catch (_: Throwable) {}
    frames.removeCallbacks(item.drain)
    while (item.pending.isNotEmpty()) try { item.pending.removeFirst().close() } catch (_: Throwable) {}
    main.post {
      if (item.unreadable != null) return@post
      item.unreadable = "This video can't be played (its picture format isn't supported on this phone)."
      item.error = item.unreadable
      if (item.player?.playWhenReady == true) event("pause", item)
      pause(item)
      park(item)
      report(item)
    }
  }

  /** Frame thread: shows the newest waiting picture that is due and waits for the next one's time. */
  private fun drain(item: Item) {
    if (item.broken) return
    frames.removeCallbacks(item.drain)
    val now = System.nanoTime()
    var show: Image? = null
    while (true) {
      val next = item.pending.peekFirst() ?: break
      // A picture's timestamp is when the decoder wants it shown (System.nanoTime), except one
      // rendered at once (the first after a seek), which carries its media time instead.
      val due = next.timestamp
      if (due > now + 4_000_000L && due < now + 500_000_000L) break
      show?.close()
      show = item.pending.removeFirst()
    }
    show?.let { image ->
      try {
        push(item, image)
      } catch (t: Throwable) {
        AppLog.write("warn", "[video] frame: ${t.message}")
      }
      image.close()
    }
    item.pending.peekFirst()?.let { frames.postDelayed(item.drain, ((it.timestamp - now) / 1_000_000L - 4).coerceIn(1, 500)) }
  }

  private fun push(item: Item, image: Image) {
    val planes = image.planes
    if (planes.size < 3) return
    val crop = image.cropRect
    item.decoded = true
    Engine.nativeVideoFrame(
      item.node, item.id,
      planes[0].buffer, planes[0].rowStride,
      planes[1].buffer, planes[1].rowStride, planes[1].pixelStride,
      planes[2].buffer, planes[2].rowStride, planes[2].pixelStride,
      crop.left, crop.top, crop.width(), crop.height(),
      item.rotation, item.bt601, item.fullRange,
    )
  }

  /** The track's facts, from the probe or the decoder. */
  private fun track(item: Item, w: Int, h: Int, rotation: Int, space: Int?, range: Int?) {
    if (w > 0 && h > 0) {
      item.width = w
      item.height = h
    }
    item.rotation = rotation
    item.bt601 = when (space) {
      C.COLOR_SPACE_BT601 -> true
      C.COLOR_SPACE_BT709, C.COLOR_SPACE_BT2020 -> false
      // Untagged: what Android's decoders assume (SD as BT.601, larger as BT.709).
      else -> item.width in 1..720 && item.height in 1..576
    }
    item.fullRange = range == C.COLOR_RANGE_FULL
  }

  /** Lets the clip's decoder go, keeping its place; its last picture stays on screen. */
  private fun park(item: Item) {
    val p = item.player ?: return
    item.positionMs = p.currentPosition
    item.player = null
    p.release()
    val reader = item.reader ?: return
    item.reader = null
    frames.post {
      frames.removeCallbacks(item.drain)
      while (item.pending.isNotEmpty()) item.pending.removeFirst().close()
      reader.close()
      item.decoded = false
      item.broken = false
    }
  }

  /** Off the main thread: the clip's length, size and rotation, and its first frame as a still. */
  private fun probe(item: Item) {
    val gen = item.releaseGen
    probes.execute {
      val retriever = MediaMetadataRetriever()
      var still: Bitmap? = null
      try {
        val uri = uriOf(item.src)
        when (uri.scheme) {
          "http", "https" -> retriever.setDataSource(item.src, HashMap())
          "content" -> retriever.setDataSource(App.appContext, uri)
          else -> retriever.setDataSource(uri.path ?: item.src)
        }
        val meta = { key: Int -> retriever.extractMetadata(key) }
        val ms = meta(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()?.takeIf { it > 0 }
        val w = meta(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
        val h = meta(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
        val rotation = meta(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
        if (meta(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) == "yes") {
          still = retriever.getScaledFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, STILL_MAX, STILL_MAX)
        }
        main.post {
          if (item.releaseGen != gen && item.released) return@post
          item.probedDurationMs = ms
          item.probed = true
          // The player's facts (its chosen track's, its decoder's) win over the probe's.
          if (!item.known) {
            track(item, w, h, rotation, null, null)
          } else if (item.width <= 0 && w > 0 && h > 0) {
            item.width = w
            item.height = h
          }
          report(item)
        }
      } catch (e: Exception) {
        main.post {
          item.probed = true
          report(item)
        }
      } finally {
        retriever.release()
      }
      val frame = still?.takeIf { it.config == Bitmap.Config.ARGB_8888 } ?: still?.copy(Bitmap.Config.ARGB_8888, false)
      if (frame != null) {
        val bytes = ByteBuffer.allocateDirect(frame.rowBytes * frame.height)
        frame.copyPixelsToBuffer(bytes)
        // The still arrives on the frame thread, after any picture the decoder already gave.
        frames.post {
          if (!item.decoded && !item.released) Engine.nativeVideoStill(item.node, item.id, bytes, frame.width, frame.height, frame.rowBytes)
        }
      }
    }
  }

  private fun report(item: Item, ended: Boolean = false) {
    val p = item.player
    val dur = (p?.duration?.takeIf { it != C.TIME_UNSET && it > 0 } ?: item.probedDurationMs)?.let { it / 1000.0 }
    val time = if (ended && dur != null) dur else (p?.currentPosition ?: item.positionMs) / 1000.0
    val error = item.error ?: p?.playerError?.let { "This video can't be played (${it.errorCodeName})." }
    val m = JSONObject()
      .put("t", "phone.media")
      .put("kind", "state")
      .put("n", item.node)
      .put("target", item.target ?: JSONObject.NULL)
      .put("time", time)
      .put("duration", dur ?: JSONObject.NULL)
      .put("playing", !ended && item.playing)
      .put("advancing", !ended && p?.isPlaying == true)
      .put("buffered", JSONArray().put(JSONArray().put(0).put((p?.bufferedPosition ?: 0L) / 1000.0)))
      .put("error", error ?: JSONObject.NULL)
    App.js?.deliver(m.toString())
  }

  /** `ended`, or `play` / `pause` that came from outside the app. */
  private fun event(kind: String, item: Item) {
    App.js?.deliver(JSONObject().put("t", "phone.media").put("kind", kind).put("n", item.node).put("target", item.target ?: JSONObject.NULL).toString())
  }

  private fun uriOf(src: String): Uri =
    if (src.startsWith("http://") || src.startsWith("https://") || src.startsWith("file://") || src.startsWith("content://")) Uri.parse(src) else Uri.fromFile(File(src))
}