import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// The phone's answers to the engine's `dialog.openFile` (the composer's add button, a view's
/// `stella.pickFile`) and `clipboard.readText`: an action sheet offering the camera, the photo
/// library or Files, each pick copied into its own folder under Application Support/Picked (kept
/// until the send that carries it is accepted, as iOS may empty tmp while it waits), and their paths
/// sent back to TS as the command's reply, in the order picked.
final class Pickers: NSObject, PHPickerViewControllerDelegate, UIDocumentPickerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
  static let shared = Pickers()
  private var pending: UInt64?
  private static let fitLimit = DispatchSemaphore(value: 2)

  static func reply(_ rid: UInt64?, ok: Bool = true, _ value: Any?) {
    guard let rid else { return }
    var obj: [String: Any] = ["t": "reply", "rid": rid, "ok": ok]
    obj[ok ? "value" : "error"] = value ?? NSNull()
    if let d = try? JSONSerialization.data(withJSONObject: obj), let line = String(data: d, encoding: .utf8) {
      App.shared.js.deliver(line: line)
    }
  }

  func handle(_ m: [String: Any]) -> Bool {
    let rid = (m["rid"] as? NSNumber)?.uint64Value
    switch m["cmd"] as? String {
    case "clipboard.readText":
      Pickers.reply(rid, UIPasteboard.general.string ?? "")
      return true
    case "clipboard.read":
      // The bridge's `clipboard.read`/`readText`/`readHTML` shape (desktop-rune/host/bridge.ts ClipboardRead).
      let pb = UIPasteboard.general
      let text = pb.string ?? ""
      let html = (pb.data(forPasteboardType: UTType.html.identifier)).flatMap { String(data: $0, encoding: .utf8) }
      var formats: [String] = []
      if !text.isEmpty { formats.append("text/plain") }
      if html != nil { formats.append("text/html") }
      if pb.hasImages { formats.append("image/png") }
      Pickers.reply(rid, ["text": text, "html": html ?? NSNull(), "files": [String](), "image": NSNull(), "formats": formats] as [String: Any])
      return true
    case "dialog.openFile":
      openFile(rid: rid, multi: (m["multi"] as? Bool) ?? false, source: m["source"] as? String, types: Pickers.types(m["filters"]))
      return true
    default:
      return false
    }
  }

  private var root: UIViewController? {
    var top = App.shared.window?.rootViewController
    while let p = top?.presentedViewController { top = p }
    return top
  }

  private func takePending() -> UInt64? {
    let rid = pending
    pending = nil
    return rid
  }

  private func finish(_ urls: [URL], failed: Int = 0, rid: UInt64? = nil) {
    let target = rid ?? takePending()
    if let rid, pending == rid { pending = nil }
    Pickers.reply(target, urls.isEmpty ? NSNull() : urls.map(\.path))
    if failed > 0 { reportUnreadable(failed) }
  }

  func reportUnreadable(_ count: Int, pasted: Bool = false) {
    let verb = pasted ? "pasted" : "picked"
    let message = count == 1 ? "One of the files you \(verb) couldn't be read, so it wasn't added." : "\(count) of the files you \(verb) couldn't be read, so they weren't added."
    let alert = UIAlertController(title: "Not added", message: message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "OK", style: .default))
    root?.present(alert, animated: true)
  }

  /// The content types a dialog's `filters` (`[{name, extensions}]`, desktop-style) stand for; nil
  /// for any file.
  private static func types(_ raw: Any?) -> [UTType]? {
    guard let filters = raw as? [[String: Any]] else { return nil }
    let exts = filters.flatMap { ($0["extensions"] as? [String]) ?? [] }.filter { $0 != "*" }
    let found = exts.compactMap { UTType(filenameExtension: $0) }
    return found.isEmpty ? nil : found
  }

  /// `source` opens one picker at once (the composer's add panel picks its row first): `camera`,
  /// `photos` or `files`. Without one, a sheet asks which, offering the camera and the photo
  /// library only when `types` (a view's `accept`) lets pictures through.
  private func openFile(rid: UInt64?, multi: Bool, source: String? = nil, types: [UTType]? = nil) {
    if pending != nil { finish([]) }
    pending = rid
    let images = types?.contains { $0.conforms(to: .image) } ?? true
    let movies = types?.contains { $0.conforms(to: .movie) } ?? true
    switch source {
    case "camera": return camera()
    case "photos": return photos(multi: multi, movies: movies)
    case "files": return files(multi: multi, types: types)
    default: break
    }
    if !images && !movies { return files(multi: multi, types: types) }
    var choices: [(String, () -> Void)] = []
    if images && UIImagePickerController.isSourceTypeAvailable(.camera) {
      choices.append(("Take Photo", { [weak self] in self?.camera() }))
    }
    choices.append(("Photo Library", { [weak self] in self?.photos(multi: multi, movies: movies) }))
    choices.append(("Choose Files", { [weak self] in self?.files(multi: multi, types: types) }))
    let sheet = UIAlertController(title: nil, message: nil, preferredStyle: .actionSheet)
    for (title, run) in choices {
      sheet.addAction(UIAlertAction(title: title, style: .default) { [weak self] _ in
        self?.sourceSheet = nil
        run()
      })
    }
    sheet.addAction(UIAlertAction(title: "Cancel", style: .cancel) { [weak self] _ in
      self?.sourceSheet = nil
      self?.finish([])
    })
    sheet.popoverPresentationController?.sourceView = root?.view
    sourceSheet = (sheet, choices.map(\.1))
    root?.present(sheet, animated: true)
  }

  /// The source sheet while it's up, with what each row does (the dev driver's `menu?pick=n`).
  private var sourceSheet: (alert: UIAlertController, choices: [() -> Void])?

  #if STELLA_DEV
  /// The dev driver's `menu?pick=n` on the source sheet: its nth row (past the last: Cancel), as
  /// tapping it would. False when no source sheet is up.
  func debugChoose(_ n: Int) -> Bool {
    guard let shown = sourceSheet, shown.alert.presentingViewController != nil else { return false }
    sourceSheet = nil
    shown.alert.dismiss(animated: true) { [weak self] in
      if n >= 0 && n < shown.choices.count { shown.choices[n]() } else { self?.finish([]) }
    }
    return true
  }
  #endif

  private func photos(multi: Bool, movies: Bool = true) {
    var config = PHPickerConfiguration()
    config.selectionLimit = multi ? 10 : 1
    config.filter = movies ? .any(of: [.images, .videos]) : .images
    let picker = PHPickerViewController(configuration: config)
    picker.delegate = self
    root?.present(picker, animated: true)
  }

  /// A photo taken with the camera (none on a simulator: nothing is picked).
  private func camera() {
    guard UIImagePickerController.isSourceTypeAvailable(.camera) else { return finish([]) }
    let picker = UIImagePickerController()
    picker.sourceType = .camera
    picker.delegate = self
    root?.present(picker, animated: true)
  }

  func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
    let rid = takePending()
    picker.dismiss(animated: true)
    guard let image = info[.originalImage] as? UIImage else { return finish([], rid: rid) }
    // Fit directly from the in-memory camera UIImage off the main thread (no scratch full.jpg encode/decode).
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let dir = Pickers.inbox()
      var out: [URL] = []
      if let fitted = PickedImages.fit(image, into: dir, base: "Photo") {
        out = [fitted]
      } else {
        let full = dir.appendingPathComponent("Photo.jpg")
        if let jpeg = autoreleasepool(invoking: { image.jpegData(compressionQuality: 0.95) }), (try? jpeg.write(to: full)) != nil {
          out = [full]
        }
      }
      DispatchQueue.main.async { self?.finish(out, rid: rid) }
    }
  }

  func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
    picker.dismiss(animated: true)
    finish([])
  }

  private func files(multi: Bool, types: [UTType]? = nil) {
    let picker = UIDocumentPickerViewController(forOpeningContentTypes: types ?? [.item], asCopy: true)
    picker.allowsMultipleSelection = multi
    picker.delegate = self
    root?.present(picker, animated: true)
  }

  static let stagingRoot: URL = {
    let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    var root = support.appendingPathComponent("Picked", isDirectory: true)
    try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? root.setResourceValues(values)
    pruneStaging(root)
    return root
  }()

  /// Picks nobody sent or removed (an abandoned draft) leave after two weeks.
  private static func pruneStaging(_ root: URL) {
    let cutoff = Date().addingTimeInterval(-14 * 24 * 3600)
    let fm = FileManager.default
    guard let entries = try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: [.contentModificationDateKey]) else { return }
    for entry in entries {
      let modified = (try? entry.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
      if modified < cutoff { try? fm.removeItem(at: entry) }
    }
  }

  /// A folder of its own for one picked item, so two picks with the same name never meet.
  private static func inbox() -> URL {
    let dir = stagingRoot.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    let rid = takePending()
    picker.dismiss(animated: true)
    guard !results.isEmpty else { return finish([], rid: rid) }
    Pickers.stage(results.map(\.itemProvider)) { [weak self] picked, failed in self?.finish(picked, failed: failed, rid: rid) }
  }

  /// Copies each item (a picked photo, a pasted picture or file) into a staging folder of its own,
  /// as the add button's picks are kept: videos and files as they are, photos made small enough to
  /// send (`PickedImages`), which also turns HEIC (which not every model reads) into JPEG. `done`
  /// gets the paths in the items' order, and how many couldn't be read, on the main thread. Items
  /// without a name of their own (a pasted picture) are named `fallbackName` and what they are.
  static func stage(_ providers: [NSItemProvider], fallbackName: String? = nil, done: @escaping ([URL], Int) -> Void) {
    let group = DispatchGroup()
    var out = [URL?](repeating: nil, count: providers.count)
    let lock = NSLock()
    for (index, provider) in providers.enumerated() {
      let movie = provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier)
      let image = !movie && provider.hasItemConformingToTypeIdentifier(UTType.image.identifier)
      let type: String
      if movie { type = UTType.movie.identifier }
      else if image { type = provider.hasItemConformingToTypeIdentifier(UTType.jpeg.identifier) ? UTType.jpeg.identifier : UTType.image.identifier }
      else if let first = provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .data) == true }) { type = first }
      else { group.enter(); group.leave(); continue }
      let base = provider.suggestedName ?? fallbackName.map { "\($0) \(movie ? "video" : image ? "image" : "file")" } ?? UUID().uuidString
      // Each in its own folder: two picks often share a name ("image", a screenshot's), and keep it.
      let dir = inbox()
      group.enter()
      // The file is only there until this returns, so it's read here, on the provider's own queue.
      provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
        defer { group.leave() }
        guard let url else { return }
        var dest: URL?
        if image {
          Pickers.fitLimit.wait()
          dest = autoreleasepool { PickedImages.fit(url, into: dir, base: base) }
          Pickers.fitLimit.signal()
        }
        if dest == nil {
          var copy = dir.appendingPathComponent(base)
          if copy.pathExtension.isEmpty { copy.appendPathExtension(url.pathExtension.isEmpty ? UTType(type)?.preferredFilenameExtension ?? "" : url.pathExtension) }
          if (try? FileManager.default.copyItem(at: url, to: copy)) != nil { dest = copy }
        }
        guard let dest else { return }
        lock.lock(); out[index] = dest; lock.unlock()
      }
    }
    group.notify(queue: .main) {
      let staged = out.compactMap { $0 }
      done(staged, out.count - staged.count)
    }
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    let rid = takePending()
    // Picked as copies, so they're ours to move; images are made small enough to send
    // (`PickedImages`), off the main thread.
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      var out: [URL] = []
      var failed = 0
      for url in urls {
        autoreleasepool {
          let dir = Pickers.inbox()
          if PickedImages.isImage(url),
             let fitted = PickedImages.fit(url, into: dir, base: url.deletingPathExtension().lastPathComponent) {
            out.append(fitted)
            return
          }
          let dest = dir.appendingPathComponent(url.lastPathComponent)
          if (try? FileManager.default.moveItem(at: url, to: dest)) != nil || (try? FileManager.default.copyItem(at: url, to: dest)) != nil {
            out.append(dest)
          } else {
            try? FileManager.default.removeItem(at: dir)
            failed += 1
          }
        }
      }
      DispatchQueue.main.async { self?.finish(out, failed: failed, rid: rid) }
    }
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finish([]) }
}
