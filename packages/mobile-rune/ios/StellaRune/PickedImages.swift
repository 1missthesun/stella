import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

/// Photos picked on the phone, made small enough to send before anything uploads them: the same
/// limits and steps as the web app's `fitBrowserChatImage`
/// (packages/desktop-ui/src/features/cloud/browser-chat-attachments.ts), whose numbers live in
/// packages/contracts/chat-image-limits.ts. A 48 MP photo becomes a ~2576 px JPEG of about a
/// megabyte instead of 10+ MB; one already within the limits is kept exactly as it is.
///
/// Decoding goes through ImageIO's thumbnailer, which reads a smaller copy straight from the file
/// rather than the full image into memory, and turns it upright from its EXIF orientation.
/// Re-encoding writes no metadata, so the photo's location and camera details don't travel with it.
/// Runs on whatever queue calls it; callers keep it off the main thread.
enum PickedImages {
  static let maxEdge = 2576
  static let maxBytes = 1_100_000
  private static let passthrough: Set<String> = [UTType.jpeg.identifier, UTType.png.identifier, UTType.webP.identifier, UTType.gif.identifier]

  /// Whether a file is an image this shrinks (by its extension; HEIC and the rest included).
  static func isImage(_ url: URL) -> Bool {
    guard let t = UTType(filenameExtension: url.pathExtension) else { return false }
    return t.conforms(to: .image) && !t.conforms(to: .svg)
  }

  /// Writes the image at `src` into `dir` as `base` plus the right extension, within the limits.
  /// Returns where it went, or nil when `src` isn't an image ImageIO can read (the caller then
  /// keeps the file as it is).
  static func fit(_ src: URL, into dir: URL, base: String) -> URL? {
    guard let source = CGImageSourceCreateWithURL(src as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
          let type = CGImageSourceGetType(source) as String?,
          let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let w = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
          let h = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue, w > 0, h > 0
    else { return nil }
    let longEdge = max(w, h)
    let bytes = (try? src.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? Int.max
    let ext = src.pathExtension.isEmpty ? UTType(type)?.preferredFilenameExtension ?? "" : src.pathExtension
    // An animated GIF would lose its animation: kept as it is, like the web app's passthrough.
    let animated = type == UTType.gif.identifier && CGImageSourceGetCount(source) > 1
    if animated || (passthrough.contains(type) && bytes <= maxBytes && longEdge <= maxEdge) {
      let dest = dir.appendingPathComponent(base).appendingPathExtension(ext)
      return (try? FileManager.default.copyItem(at: src, to: dest)) != nil ? dest : nil
    }

    var scale = min(1, Double(maxEdge) / Double(longEdge))
    var quality = 0.86
    var best: Data?
    var bestIsPNG = false
    var triedPNG = false
    var cachedEdge = 0
    var cachedImage: CGImage?
    var cachedOpaque: CGImage?
    for attempt in 0..<8 {
      let edge = max(1, Int((Double(longEdge) * scale).rounded()))
      if edge != cachedEdge {
        cachedImage = nil
        cachedOpaque = nil
        cachedEdge = edge
        cachedImage = autoreleasepool {
          let opts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: edge,
            kCGImageSourceShouldCacheImmediately: true,
          ]
          return CGImageSourceCreateThumbnailAtIndex(source, 0, opts as CFDictionary)
        }
      }
      guard let image = cachedImage else { return nil }
      // A picture with see-through parts (a screenshot's or a sticker's) stays a PNG when that fits;
      // otherwise it goes to JPEG on white, as the web app's canvas does.
      if hasAlpha(image) && !triedPNG {
        triedPNG = true
        let png = autoreleasepool { encode(image, as: .png, quality: nil) }
        if let png, png.count <= maxBytes {
          best = png; bestIsPNG = true
          break
        }
      }
      if cachedOpaque == nil {
        cachedOpaque = autoreleasepool { opaque(image) ?? image }
      }
      guard let jpeg = autoreleasepool(invoking: { encode(cachedOpaque ?? image, as: .jpeg, quality: quality) }) else { return nil }
      if best == nil || jpeg.count < best!.count || bestIsPNG { best = jpeg; bestIsPNG = false }
      if jpeg.count <= maxBytes { break }
      quality = max(0.6, quality - 0.08)
      if attempt >= 2 { scale *= 0.85 }
    }
    cachedImage = nil
    cachedOpaque = nil
    // Eight tries that still don't fit (a huge, noisy picture) send the smallest one made; the
    // upload says so if even that is too big.
    guard let best else { return nil }
    let dest = dir.appendingPathComponent(base).appendingPathExtension(bestIsPNG ? "png" : "jpg")
    return (try? best.write(to: dest)) != nil ? dest : nil
  }

  /// Fits an in-memory `UIImage` (a camera capture) directly without writing or decoding a scratch
  /// full-resolution JPEG first: upright (`UIImage.draw` applies `imageOrientation`), at most
  /// `maxEdge` on its long side, and encoded once per quality step within `maxBytes`. Small
  /// captures already within `maxEdge` try quality 0.95 first to preserve full capture quality.
  static func fit(_ image: UIImage, into dir: URL, base: String) -> URL? {
    let pxW = Int((image.size.width * image.scale).rounded())
    let pxH = Int((image.size.height * image.scale).rounded())
    guard pxW > 0, pxH > 0 else { return nil }
    let longEdge = max(pxW, pxH)
    var scale = min(1, Double(maxEdge) / Double(longEdge))
    var quality = 0.86
    var best: Data?
    var cachedEdge = 0
    var cachedCG: CGImage?
    let renderAt = { (edge: Int) -> CGImage? in
      let ratio = Double(edge) / Double(longEdge)
      let target = CGSize(width: max(1, (Double(pxW) * ratio).rounded()), height: max(1, (Double(pxH) * ratio).rounded()))
      return autoreleasepool {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: target, format: format).image { ctx in
          UIColor.white.setFill()
          ctx.fill(CGRect(origin: .zero, size: target))
          image.draw(in: CGRect(origin: .zero, size: target))
        }.cgImage
      }
    }
    if longEdge <= maxEdge {
      cachedEdge = longEdge
      cachedCG = renderAt(longEdge)
      if let cg = cachedCG, let hi = autoreleasepool(invoking: { encode(cg, as: .jpeg, quality: 0.95) }), hi.count <= maxBytes {
        cachedCG = nil
        let dest = dir.appendingPathComponent(base).appendingPathExtension("jpg")
        return (try? hi.write(to: dest)) != nil ? dest : nil
      }
    }
    for attempt in 0..<8 {
      let edge = max(1, Int((Double(longEdge) * scale).rounded()))
      if edge != cachedEdge {
        cachedCG = nil
        cachedEdge = edge
        cachedCG = renderAt(edge)
      }
      guard let cg = cachedCG else { return nil }
      guard let jpeg = autoreleasepool(invoking: { encode(cg, as: .jpeg, quality: quality) }) else { return nil }
      if best == nil || jpeg.count < best!.count { best = jpeg }
      if jpeg.count <= maxBytes { break }
      quality = max(0.6, quality - 0.08)
      if attempt >= 2 { scale *= 0.85 }
    }
    cachedCG = nil
    guard let best else { return nil }
    let dest = dir.appendingPathComponent(base).appendingPathExtension("jpg")
    return (try? best.write(to: dest)) != nil ? dest : nil
  }

  /// A smaller copy of the image at `src` for a view (`media.imagePreview`, a picked file's
  /// `dataUrl`): upright, at most `longEdge` on its long side, a PNG when it has see-through parts
  /// and stays small, a JPEG at `quality` otherwise. Returns the bytes, their type, the preview's
  /// size and the full image's, or nil when ImageIO can't read it.
  static func preview(_ src: URL, longEdge: Int, quality: Double) -> (data: Data, type: String, width: Int, height: Int, fullWidth: Int, fullHeight: Int)? {
    autoreleasepool {
      guard let source = CGImageSourceCreateWithURL(src as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
            let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
            let w = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
            let h = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue, w > 0, h > 0
      else { return nil }
      // EXIF orientations 5–8 turn the picture a quarter: its upright size swaps.
      let turned = ((props[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1) >= 5
      let (fullWidth, fullHeight) = turned ? (h, w) : (w, h)
      let opts: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: max(1, min(longEdge, max(w, h))),
        kCGImageSourceShouldCacheImmediately: true,
      ]
      guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, opts as CFDictionary) else { return nil }
      if hasAlpha(image), let png = encode(image, as: .png, quality: nil), png.count <= 480 * 1024 {
        return (png, "image/png", image.width, image.height, fullWidth, fullHeight)
      }
      guard let jpeg = encode(opaque(image) ?? image, as: .jpeg, quality: quality) else { return nil }
      return (jpeg, "image/jpeg", image.width, image.height, fullWidth, fullHeight)
    }
  }

  private static func hasAlpha(_ image: CGImage) -> Bool {
    switch image.alphaInfo {
    case .none, .noneSkipFirst, .noneSkipLast: return false
    default: return true
    }
  }

  /// The picture drawn on white, for JPEG (which has no transparency; ImageIO would make it black).
  private static func opaque(_ image: CGImage) -> CGImage? {
    guard hasAlpha(image) else { return image }
    let space = CGColorSpace(name: CGColorSpace.sRGB)!
    guard let ctx = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
                              space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
    let rect = CGRect(x: 0, y: 0, width: image.width, height: image.height)
    ctx.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
    ctx.fill(rect)
    ctx.interpolationQuality = .high
    ctx.draw(image, in: rect)
    return ctx.makeImage()
  }

  private static func encode(_ image: CGImage, as type: UTType, quality: Double?) -> Data? {
    let data = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil) else { return nil }
    var opts: [CFString: Any] = [:]
    if let quality { opts[kCGImageDestinationLossyCompressionQuality] = quality }
    CGImageDestinationAddImage(dest, image, opts as CFDictionary)
    return CGImageDestinationFinalize(dest) ? data as Data : nil
  }
}
