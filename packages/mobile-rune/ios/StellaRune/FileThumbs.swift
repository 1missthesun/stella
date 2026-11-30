import AVFoundation
import QuickLookThumbnailing
import UIKit

/// Thumbnails for the Files tab and the file viewer's strip (`ui/phone/pages/files/thumbnails.ts`),
/// as the RN app draws them:
/// - `media.thumbnail {path, width, height, out}`: the system's own Quick Look picture of a file on
///   disk (a PDF's or Office document's first page, a slide, a HEIC photo), at most `width`×`height`
///   points at the screen's scale, written as a JPEG to `out`. Replies `{path, width, height}`
///   (pixels); fails when Quick Look has no picture for the file.
/// - `media.imagePreview {path, longEdge, quality}`: a view's picture of a picked image
///   (`PickedImages.preview`). Replies `{base64, type, width, height, fullWidth, fullHeight}`; fails
///   when the file isn't an image ImageIO reads.
/// - `media.audioPeaks {path, count}`: a recording's loudness in `count` bars (0…1, the loudest
///   bar 1), as RN's audio-studio `extractPreviewBars` gives its waveform tiles. Replies
///   `{peaks, durationMs}`.
final class FileThumbs {
  static let shared = FileThumbs()

  func handle(_ m: [String: Any]) -> Bool {
    switch m["cmd"] as? String {
    case "media.thumbnail":
      thumbnail(m)
      return true
    case "media.audioPeaks":
      peaks(m)
      return true
    case "media.imagePreview":
      imagePreview(m)
      return true
    default:
      return false
    }
  }

  private func thumbnail(_ m: [String: Any]) {
    guard let path = m["path"] as? String, let out = m["out"] as? String, FileManager.default.fileExists(atPath: path) else {
      PhoneRequests.fail(m, "No file to show.")
      return
    }
    let size = CGSize(width: m["width"] as? Double ?? 180, height: m["height"] as? Double ?? 240)
    let request = QLThumbnailGenerator.Request(fileAt: URL(fileURLWithPath: path), size: size, scale: UIScreen.main.scale, representationTypes: .thumbnail)
    QLThumbnailGenerator.shared.generateBestRepresentation(for: request) { rep, error in
      guard let rep, error == nil else {
        DispatchQueue.main.async { PhoneRequests.fail(m, "This file has no picture to show.", code: "none") }
        return
      }
      let image = rep.uiImage
      // On white, as the RN app's sheet shows a page: a transparent PDF page must not go black.
      let format = UIGraphicsImageRendererFormat()
      format.scale = image.scale
      format.opaque = true
      let flat = UIGraphicsImageRenderer(size: image.size, format: format).image { ctx in
        UIColor.white.setFill()
        ctx.fill(CGRect(origin: .zero, size: image.size))
        image.draw(at: .zero)
      }
      guard let jpeg = flat.jpegData(compressionQuality: 0.85) else {
        DispatchQueue.main.async { PhoneRequests.fail(m, "This file has no picture to show.", code: "none") }
        return
      }
      do {
        let url = URL(fileURLWithPath: out)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try jpeg.write(to: url, options: .atomic)
        let px = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
        DispatchQueue.main.async { PhoneRequests.reply(m, ["path": out, "width": px.width, "height": px.height]) }
      } catch {
        DispatchQueue.main.async { PhoneRequests.fail(m, "The picture couldn't be saved.") }
      }
    }
  }

  private func imagePreview(_ m: [String: Any]) {
    guard let path = m["path"] as? String else {
      PhoneRequests.fail(m, "No picture to read.")
      return
    }
    let longEdge = max(16, min(4096, (m["longEdge"] as? NSNumber)?.intValue ?? 1024))
    let quality = max(0.3, min(1, (m["quality"] as? NSNumber)?.doubleValue ?? 0.82))
    DispatchQueue.global(qos: .userInitiated).async {
      guard let p = PickedImages.preview(URL(fileURLWithPath: path), longEdge: longEdge, quality: quality) else {
        DispatchQueue.main.async { PhoneRequests.fail(m, "This picture couldn't be read.", code: "none") }
        return
      }
      let reply: [String: Any] = ["base64": p.data.base64EncodedString(), "type": p.type, "width": p.width, "height": p.height, "fullWidth": p.fullWidth, "fullHeight": p.fullHeight]
      DispatchQueue.main.async { PhoneRequests.reply(m, reply) }
    }
  }

  private func peaks(_ m: [String: Any]) {
    guard let path = m["path"] as? String else {
      PhoneRequests.fail(m, "No recording to read.")
      return
    }
    let count = max(1, min(256, m["count"] as? Int ?? 48))
    DispatchQueue.global(qos: .utility).async {
      do {
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: path))
        let format = file.processingFormat
        let frames = AVAudioFrameCount(file.length)
        guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: min(frames, 1 << 16)) else { throw CocoaError(.fileReadCorruptFile) }
        let perBar = max(1, Int(frames) / count)
        var bars = [Float](repeating: 0, count: count)
        var at = 0
        while file.framePosition < file.length {
          try file.read(into: buffer)
          let n = Int(buffer.frameLength)
          if n == 0 { break }
          guard let channels = buffer.floatChannelData else { break }
          for i in 0..<n {
            var v: Float = 0
            for c in 0..<Int(format.channelCount) { v = max(v, abs(channels[c][i])) }
            let bar = min(count - 1, (at + i) / perBar)
            if v > bars[bar] { bars[bar] = v }
          }
          at += n
        }
        let loudest = max(bars.max() ?? 0, 0.0001)
        let peaks = bars.map { Double($0 / loudest) }
        let ms = Int((Double(file.length) / format.sampleRate * 1000).rounded())
        DispatchQueue.main.async { PhoneRequests.reply(m, ["peaks": peaks, "durationMs": ms]) }
      } catch {
        DispatchQueue.main.async { PhoneRequests.fail(m, "This recording can't be read.", code: "none") }
      }
    }
  }
}
