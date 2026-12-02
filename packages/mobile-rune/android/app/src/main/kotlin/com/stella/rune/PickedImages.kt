package com.stella.rune

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.Paint
import android.graphics.drawable.AnimatedImageDrawable
import androidx.exifinterface.media.ExifInterface
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Photos picked on the phone, made small enough to send before anything uploads them, as
 * ios/StellaRune/PickedImages.swift does: the same limits and steps as the web app's
 * `fitBrowserChatImage` (packages/desktop-ui/src/features/cloud/browser-chat-attachments.ts),
 * whose numbers live in packages/contracts/chat-image-limits.ts. A 48 MP photo becomes a ~2576 px
 * JPEG of about a megabyte instead of 10+ MB; one already within the limits is kept exactly as it
 * is, under its own name.
 *
 * ImageDecoder decodes straight at the size it's asked for and turns the picture upright from its
 * EXIF orientation. Re-encoding writes no metadata, so a photo's location and camera details don't
 * travel with it. A picture with see-through parts stays a PNG when that fits, otherwise it goes to
 * JPEG on white (JPEG has no transparency; Android would make it black). Callers keep this off the
 * main thread.
 */
object PickedImages {
  const val MAX_EDGE = 2576
  const val MAX_BYTES = 1_100_000
  private val passthrough = setOf("image/jpeg", "image/png", "image/webp", "image/gif")

  /** Whether a file of this type is a picture this fits (HEIC, AVIF and the rest included; not SVG). */
  fun isImage(type: String): Boolean = type.startsWith("image/") && !type.startsWith("image/svg")

  /**
   * Fits the picture copied to `src` within the limits, beside it as `base` plus the right
   * extension. Returns the file to send: `src` itself when it is already within them, or a new one
   * (`src` deleted). Null when it isn't a picture Android can read; the caller keeps `src` as it is.
   * `remake`: made again even when within the limits (a camera photo, as iOS re-encodes one).
   */
  fun fit(src: File, base: String, remake: Boolean = false): File? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(src.path, bounds)
    val type = bounds.outMimeType ?: ""
    val bytes = src.length()
    val animated = (type == "image/gif" || type == "image/webp") && isAnimated(src)
    // An animated GIF or WebP would lose its animation: kept as it is, like the web app's passthrough.
    if (animated || (!remake && type in passthrough && bounds.outWidth > 0 && bounds.outHeight > 0 &&
        max(bounds.outWidth, bounds.outHeight) <= MAX_EDGE && bytes <= MAX_BYTES && upright(src, type))) return src

    var longEdge = 0
    val decoded = try {
      ImageDecoder.decodeBitmap(ImageDecoder.createSource(src)) { d, info, _ ->
        d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val (w, h) = info.size.width to info.size.height
        longEdge = max(w, h)
        val k = MAX_EDGE.toDouble() / max(longEdge, 1)
        if (k < 1) d.setTargetSize(max(1, (w * k).roundToInt()), max(1, (h * k).roundToInt()))
      }
    } catch (e: Throwable) {
      AppLog.write("warn", "picked picture not readable (${type.ifEmpty { "unknown type" }}): ${e.message}")
      return null
    }
    if (longEdge <= 0) longEdge = max(decoded.width, decoded.height)

    var scale = 1.0
    var quality = 0.86
    var best: ByteArray? = null
    var bestIsPNG = false
    var triedPNG = false
    val out = ByteArrayOutputStream()
    for (attempt in 0 until 8) {
      val image = if (scale >= 1.0) decoded else Bitmap.createScaledBitmap(
        decoded,
        max(1, (decoded.width * scale).roundToInt()),
        max(1, (decoded.height * scale).roundToInt()),
        true,
      )
      try {
        if (image.hasAlpha() && !triedPNG) {
          triedPNG = true
          out.reset()
          image.compress(Bitmap.CompressFormat.PNG, 100, out)
          if (out.size() <= MAX_BYTES) {
            best = out.toByteArray()
            bestIsPNG = true
            break
          }
        }
        out.reset()
        val opaque = opaque(image)
        opaque.compress(Bitmap.CompressFormat.JPEG, (quality * 100).roundToInt(), out)
        if (opaque !== image) opaque.recycle()
        if (best == null || bestIsPNG || out.size() < best.size) {
          best = out.toByteArray()
          bestIsPNG = false
        }
        if (out.size() <= MAX_BYTES) break
      } finally {
        if (image !== decoded) image.recycle()
      }
      quality = max(0.6, quality - 0.08)
      if (attempt >= 2) scale *= 0.85
    }
    decoded.recycle()
    // Eight tries that still don't fit (a huge, noisy picture) send the smallest one made; the
    // upload says so if even that is too big.
    val data = best ?: return null
    val dest = File(src.parentFile, base + if (bestIsPNG) ".png" else ".jpg")
    val tmp = File(src.parentFile, ".fit-${System.nanoTime()}")
    tmp.writeBytes(data)
    if (!tmp.renameTo(dest)) {
      tmp.delete()
      return null
    }
    if (dest.path != src.path) src.delete()
    return dest
  }

  /**
   * Whether the picture shows the right way up as stored. A photo whose EXIF turns it (a phone
   * held sideways) is made again upright: not every viewer, Stella's own included, or model reads
   * that tag.
   */
  private fun upright(src: File, type: String): Boolean {
    if (type != "image/jpeg" && type != "image/webp" && type != "image/png") return true
    return try {
      val o = ExifInterface(src.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
      o == ExifInterface.ORIENTATION_NORMAL || o == ExifInterface.ORIENTATION_UNDEFINED
    } catch (_: Throwable) {
      true
    }
  }

  private fun isAnimated(src: File): Boolean = try {
    // Decoded small: only whether it moves matters here.
    val d = ImageDecoder.decodeDrawable(ImageDecoder.createSource(src)) { dec, info, _ ->
      dec.setTargetSampleSize(max(1, max(info.size.width, info.size.height) / 64))
    }
    d is AnimatedImageDrawable
  } catch (_: Throwable) {
    false
  }

  /** The picture drawn on white, for JPEG. */
  private fun opaque(image: Bitmap): Bitmap {
    if (!image.hasAlpha()) return image
    val flat = Bitmap.createBitmap(image.width, image.height, Bitmap.Config.ARGB_8888)
    Canvas(flat).apply {
      drawColor(Color.WHITE)
      drawBitmap(image, 0f, 0f, Paint(Paint.FILTER_BITMAP_FLAG))
    }
    return flat
  }
}
