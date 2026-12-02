package com.stella.rune

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.pdf.PdfRenderer
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.ParcelFileDescriptor
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.ByteOrder
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Thumbnails for the Files tab and the file viewer's strip (`ui/phone/pages/files/thumbnails.ts`),
 * as ios/StellaRune/FileThumbs.swift draws them with Quick Look:
 * - `media.thumbnail {path, width, height, out}`: a PDF's first page (on white, as a page shows),
 *   or a picture the engine can't decode itself (HEIC, AVIF, TIFF), at most `width`×`height` dp at
 *   the screen's density, written as a JPEG to `out`. Replies `{path, width, height}` (pixels);
 *   fails with code "none" when Android has no picture for the file (an Office document).
 * - `media.audioPeaks {path, count}`: a recording's loudness in `count` bars (0…1, the loudest bar
 *   1), as RN's audio-studio `extractPreviewBars` gives its waveform tiles. Replies
 *   `{peaks, durationMs}`.
 * (`media.imagePreview` is Pickers'.) Each runs off the main thread, a few at a time.
 */
object FileThumbs {
  private val work = Executors.newFixedThreadPool(2)

  fun handle(m: JSONObject): Boolean {
    when (m.optString("cmd")) {
      "media.thumbnail" -> work.execute { thumbnail(m) }
      "media.audioPeaks" -> work.execute { peaks(m) }
      else -> return false
    }
    return true
  }

  private fun thumbnail(m: JSONObject) {
    val path = m.optString("path")
    val out = m.optString("out")
    val src = File(path)
    if (path.isEmpty() || out.isEmpty() || !src.isFile) return fail(m, "No file to show.")
    val density = App.activity?.resources?.displayMetrics?.density ?: 3f
    val maxW = max(16, (m.optDouble("width", 180.0) * density).roundToInt())
    val maxH = max(16, (m.optDouble("height", 240.0) * density).roundToInt())
    val picture = try {
      if (isPdf(src)) pdfPage(src, maxW, maxH) else picture(src, maxW, maxH)
    } catch (e: Throwable) {
      AppLog.write("debug", "no thumbnail for ${src.name}: ${e.message}")
      null
    } ?: return fail(m, "This file has no picture to show.", "none")
    try {
      val dest = File(out)
      dest.parentFile?.mkdirs()
      val tmp = File(dest.parentFile, ".${dest.name}.tmp")
      tmp.outputStream().use { picture.compress(Bitmap.CompressFormat.JPEG, 85, it) }
      if (!tmp.renameTo(dest)) throw IllegalStateException("rename failed")
      reply(m, JSONObject().put("path", out).put("width", picture.width).put("height", picture.height))
    } catch (e: Throwable) {
      fail(m, "The picture couldn't be saved.")
    } finally {
      picture.recycle()
    }
  }

  /** By its first bytes: the downloads it gets are named by the cache, not as the file was. */
  private fun isPdf(f: File): Boolean = try {
    f.inputStream().use { s ->
      val head = ByteArray(5)
      s.read(head) == 5 && String(head, Charsets.ISO_8859_1) == "%PDF-"
    }
  } catch (_: Throwable) {
    false
  }

  /** The first page, fitted in `maxW`×`maxH`, drawn on white: a transparent page must not go black. */
  private fun pdfPage(src: File, maxW: Int, maxH: Int): Bitmap? {
    ParcelFileDescriptor.open(src, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
      PdfRenderer(fd).use { r ->
        if (r.pageCount < 1) return null
        r.openPage(0).use { page ->
          val k = min(maxW.toDouble() / page.width, maxH.toDouble() / page.height)
          val w = max(1, (page.width * k).roundToInt())
          val h = max(1, (page.height * k).roundToInt())
          val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
          bitmap.eraseColor(Color.WHITE)
          val matrix = Matrix().apply { setScale(w.toFloat() / page.width, h.toFloat() / page.height) }
          page.render(bitmap, null, matrix, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
          return bitmap
        }
      }
    }
  }

  /** A picture Android decodes (HEIC, AVIF and the rest), upright, fitted, flattened on white. */
  private fun picture(src: File, maxW: Int, maxH: Int): Bitmap? {
    val decoded = ImageDecoder.decodeBitmap(ImageDecoder.createSource(src)) { d, info, _ ->
      d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
      val (w, h) = info.size.width to info.size.height
      val k = min(maxW.toDouble() / max(w, 1), maxH.toDouble() / max(h, 1))
      if (k < 1) d.setTargetSize(max(1, (w * k).roundToInt()), max(1, (h * k).roundToInt()))
    }
    if (!decoded.hasAlpha()) return decoded
    val flat = Bitmap.createBitmap(decoded.width, decoded.height, Bitmap.Config.ARGB_8888)
    Canvas(flat).apply {
      drawColor(Color.WHITE)
      drawBitmap(decoded, 0f, 0f, Paint(Paint.FILTER_BITMAP_FLAG))
    }
    decoded.recycle()
    return flat
  }

  private fun peaks(m: JSONObject) {
    val path = m.optString("path")
    if (path.isEmpty() || !File(path).isFile) return fail(m, "No recording to read.")
    val count = m.optInt("count", 48).coerceIn(1, 256)
    val extractor = MediaExtractor()
    var codec: MediaCodec? = null
    try {
      extractor.setDataSource(path)
      val track = (0 until extractor.trackCount).firstOrNull {
        extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME).orEmpty().startsWith("audio/")
      } ?: throw IllegalStateException("no audio track")
      val format = extractor.getTrackFormat(track)
      extractor.selectTrack(track)
      val durationUs = if (format.containsKey(MediaFormat.KEY_DURATION)) format.getLong(MediaFormat.KEY_DURATION) else 0L
      if (durationUs <= 0) throw IllegalStateException("no duration")
      val c = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)
      codec = c
      c.configure(format, null, null, 0)
      c.start()
      val bars = FloatArray(count)
      val info = MediaCodec.BufferInfo()
      var inputDone = false
      var outputDone = false
      var channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT).coerceAtLeast(1)
      var float = false
      var idle = 0
      while (!outputDone && idle < 200) {
        if (!inputDone) {
          val i = c.dequeueInputBuffer(10_000)
          if (i >= 0) {
            val buf = c.getInputBuffer(i)!!
            val n = extractor.readSampleData(buf, 0)
            if (n < 0) {
              c.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              c.queueInputBuffer(i, 0, n, extractor.sampleTime, 0)
              extractor.advance()
            }
          }
        }
        val o = c.dequeueOutputBuffer(info, 10_000)
        when {
          o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
            val f = c.outputFormat
            channels = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT).coerceAtLeast(1)
            float = f.containsKey(MediaFormat.KEY_PCM_ENCODING) && f.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT
          }
          o >= 0 -> {
            idle = 0
            val buf = c.getOutputBuffer(o)
            if (buf != null && info.size > 0) {
              buf.position(info.offset)
              buf.limit(info.offset + info.size)
              buf.order(ByteOrder.nativeOrder())
              // Each buffer's samples fall in the bar its time is in (spread across the next ones
              // when it is long): the buffer's start and length place them.
              val frames = info.size / (channels * if (float) 4 else 2)
              val frameUs = if (frames > 0) 1_000_000.0 / max(1, c.outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)) else 0.0
              if (float) {
                val fb = buf.asFloatBuffer()
                for (fr in 0 until frames) {
                  var v = 0f
                  for (ch in 0 until channels) v = max(v, abs(fb.get(fr * channels + ch)))
                  val bar = ((info.presentationTimeUs + fr * frameUs) * count / durationUs).toInt().coerceIn(0, count - 1)
                  if (v > bars[bar]) bars[bar] = v
                }
              } else {
                val sb = buf.asShortBuffer()
                for (fr in 0 until frames) {
                  var v = 0f
                  for (ch in 0 until channels) v = max(v, abs(sb.get(fr * channels + ch).toFloat()) / 32768f)
                  val bar = ((info.presentationTimeUs + fr * frameUs) * count / durationUs).toInt().coerceIn(0, count - 1)
                  if (v > bars[bar]) bars[bar] = v
                }
              }
            }
            c.releaseOutputBuffer(o, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
          }
          else -> if (inputDone) idle++
        }
      }
      val loudest = max(bars.maxOrNull() ?: 0f, 0.0001f)
      val peaks = JSONArray()
      for (b in bars) peaks.put((b / loudest).toDouble())
      reply(m, JSONObject().put("peaks", peaks).put("durationMs", (durationUs / 1000.0).roundToInt()))
    } catch (e: Throwable) {
      fail(m, "This recording can't be read.", "none")
    } finally {
      try { codec?.stop() } catch (_: Throwable) {}
      codec?.release()
      extractor.release()
    }
  }

  private fun reply(m: JSONObject, value: Any) {
    if (!m.has("id") || m.isNull("id")) return
    deliver(JSONObject().put("t", "phone.reply").put("id", m.get("id")).put("ok", true).put("value", value))
  }

  private fun fail(m: JSONObject, message: String, code: String? = null) {
    if (!m.has("id") || m.isNull("id")) return
    deliver(JSONObject().put("t", "phone.reply").put("id", m.get("id")).put("ok", false).put("error", message).put("code", code ?: JSONObject.NULL))
  }

  private fun deliver(obj: JSONObject) {
    val s = obj.toString()
    App.activity?.runOnUiThread { App.js?.deliver(s) } ?: App.js?.deliver(s)
  }
}
