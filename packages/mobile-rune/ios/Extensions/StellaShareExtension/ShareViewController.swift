import UIKit
import UniformTypeIdentifiers

/// Stella in the share sheet (as the React Native app 1.0.49's expo-share-intent): text, one web
/// page and up to 5 images go into the App Group as a share (ios/Shared/ShareHandoff.swift), then
/// the app is brought forward and puts them in its composer (ios/StellaRune/ShareInbox.swift).
/// Files are copied as they are: the app makes images small enough to send, as it does the photos
/// picked in it. When the app can't be brought forward, it takes the share the next time it's opened.
final class ShareViewController: UIViewController {
  private static let maxImages = 5
  /// A shared text file read as text, at most this big.
  private static let maxTextFileBytes = 512 * 1024

  private var written: Bool?
  private var appeared = false
  /// Ended: handed over, or cancelled. A cancelled share is never handed over.
  private var finished = false
  /// The share being copied, until it's handed over.
  private var part: URL?

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    let spinner = UIActivityIndicatorView(style: .medium)
    spinner.translatesAutoresizingMaskIntoConstraints = false
    spinner.startAnimating()
    view.addSubview(spinner)
    let cancel = UIButton(type: .system)
    cancel.setTitle(NSLocalizedString("Cancel", comment: ""), for: .normal)
    cancel.titleLabel?.font = .preferredFont(forTextStyle: .body)
    cancel.translatesAutoresizingMaskIntoConstraints = false
    cancel.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
    view.addSubview(cancel)
    NSLayoutConstraint.activate([
      spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor),
      cancel.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
      cancel.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8),
    ])
    collect()
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    appeared = true
    finishIfReady()
  }

  @objc private func cancelTapped() {
    guard !finished else { return }
    finished = true
    // What was copied so far goes; copies still on their way find no folder to land in, and
    // `collect` hands nothing over once cancelled.
    if let part { try? FileManager.default.removeItem(at: part) }
    part = nil
    extensionContext?.cancelRequest(withError: NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError))
  }

  // MARK: reading what was shared

  private enum Piece {
    case text(String)
    case url(URL)
    case image(name: String)
  }

  private func collect() {
    guard let inbox = ShareHandoff.inbox else {
      // A build without an App Group has no way to hand anything over (it ships without this extension).
      written = false
      return
    }
    let id = "\(Int(Date().timeIntervalSince1970 * 1000))-\(UUID().uuidString.prefix(8))"
    let part = inbox.appendingPathComponent(ShareHandoff.partPrefix + id, isDirectory: true)
    let fm = FileManager.default
    try? fm.createDirectory(at: part, withIntermediateDirectories: true)
    self.part = part
    Self.pruneParts(in: inbox)

    let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
    var pieces = [Piece?](repeating: nil, count: providers.count)
    let lock = NSLock()
    let group = DispatchGroup()
    var images = 0
    for (index, provider) in providers.enumerated() {
      let put: (Piece?) -> Void = { piece in
        lock.lock(); pieces[index] = piece; lock.unlock()
        group.leave()
      }
      group.enter()
      if let type = Self.imageType(provider) {
        guard images < Self.maxImages else { put(nil); continue }
        images += 1
        let base = Self.safeName(provider.suggestedName) ?? "Image \(images)"
        Self.loadImage(provider, type: type, into: part, base: "\(index)-\(base)") { name in put(name.map { .image(name: $0) }) }
      } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
        _ = provider.loadObject(ofClass: URL.self) { url, _ in put(url.map { .url($0) }) }
      } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) || provider.hasItemConformingToTypeIdentifier(UTType.text.identifier) {
        let type = provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) ? UTType.plainText : UTType.text
        provider.loadItem(forTypeIdentifier: type.identifier) { item, _ in put(Self.text(from: item).map { .text($0) }) }
      } else {
        put(nil)
      }
    }
    group.notify(queue: .main) { [weak self] in
      // Cancelled (or the sheet already gone) while copying: nothing is handed over.
      guard let self, !self.finished else {
        try? FileManager.default.removeItem(at: part)
        return
      }
      self.part = nil
      self.written = Self.write(pieces.compactMap { $0 }, part: part, inbox: inbox, id: id)
      self.finishIfReady()
    }
  }

  /// The image type to read a provider as: its own (HEIC, JPEG, PNG…) so nothing is re-encoded here.
  private static func imageType(_ provider: NSItemProvider) -> String? {
    guard provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) else { return nil }
    return provider.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .image) == true } ?? UTType.image.identifier
  }

  /// Copies the image as a file; an app that offers it only in memory (an image or its bytes) has it written out.
  private static func loadImage(_ provider: NSItemProvider, type: String, into dir: URL, base: String, done: @escaping (String?) -> Void) {
    provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
      if let url {
        var ext = url.pathExtension
        if ext.isEmpty { ext = UTType(type)?.preferredFilenameExtension ?? "jpg" }
        let dest = dir.appendingPathComponent(base).appendingPathExtension(ext)
        if (try? FileManager.default.copyItem(at: url, to: dest)) != nil { return done(dest.lastPathComponent) }
      }
      provider.loadItem(forTypeIdentifier: UTType.image.identifier) { item, _ in
        var data: Data?
        var ext = "png"
        if let url = item as? URL { data = try? Data(contentsOf: url); ext = url.pathExtension.isEmpty ? "jpg" : url.pathExtension }
        else if let bytes = item as? Data { data = bytes; ext = UTType(type)?.preferredFilenameExtension ?? "jpg" }
        else if let image = item as? UIImage { data = image.pngData() }
        guard let data else { return done(nil) }
        let dest = dir.appendingPathComponent(base).appendingPathExtension(ext)
        done((try? data.write(to: dest)) != nil ? dest.lastPathComponent : nil)
      }
    }
  }

  private static func text(from item: NSSecureCoding?) -> String? {
    var text: String?
    if let s = item as? String { text = s }
    else if let a = item as? NSAttributedString { text = a.string }
    else if let d = item as? Data { text = String(data: d, encoding: .utf8) }
    else if let url = item as? URL {
      if url.isFileURL {
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? Int.max
        if size <= maxTextFileBytes { text = try? String(contentsOf: url, encoding: .utf8) }
      } else {
        text = url.absoluteString
      }
    }
    let trimmed = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return trimmed.isEmpty ? nil : trimmed
  }

  /// A suggested name without path separators or its extension, or nil when it has nothing left.
  private static func safeName(_ name: String?) -> String? {
    guard let name else { return nil }
    let stem = (name as NSString).deletingPathExtension
      .replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return stem.isEmpty || stem.hasPrefix(".") ? nil : String(stem.prefix(80))
  }

  // MARK: handing it over

  /// Writes the manifest and moves the share into place; false when there's nothing to hand over.
  private static func write(_ pieces: [Piece], part: URL, inbox: URL, id: String) -> Bool {
    let fm = FileManager.default
    var texts: [String] = []
    var files: [ShareHandoff.Manifest.File] = []
    for piece in pieces {
      switch piece {
      case .text(let s): texts.append(s)
      case .url(let u): texts.append(u.absoluteString)
      case .image(let name): files.append(.init(name: name, image: true))
      }
    }
    // A page shared with its address in its text (an app's "Look at this https://…") keeps one copy.
    var unique: [String] = []
    for t in texts where !unique.contains(where: { $0.contains(t) }) {
      unique.removeAll { t.contains($0) }
      unique.append(t)
    }
    let text = unique.joined(separator: "\n")
    guard !text.isEmpty || !files.isEmpty else {
      try? fm.removeItem(at: part)
      return false
    }
    let manifest = ShareHandoff.Manifest(createdAt: Date().timeIntervalSince1970 * 1000, text: text.isEmpty ? nil : text, files: files)
    guard let data = try? JSONEncoder().encode(manifest),
          (try? data.write(to: part.appendingPathComponent(ShareHandoff.manifestName), options: .atomic)) != nil,
          (try? fm.moveItem(at: part, to: inbox.appendingPathComponent(id, isDirectory: true))) != nil
    else {
      try? fm.removeItem(at: part)
      return false
    }
    return true
  }

  /// Folders a share extension that was ended mid-copy left behind.
  private static func pruneParts(in inbox: URL) {
    let fm = FileManager.default
    let cutoff = Date().addingTimeInterval(-3600)
    for entry in (try? fm.contentsOfDirectory(at: inbox, includingPropertiesForKeys: [.creationDateKey])) ?? []
    where entry.lastPathComponent.hasPrefix(ShareHandoff.partPrefix) {
      let created = (try? entry.resourceValues(forKeys: [.creationDateKey]))?.creationDate ?? .distantPast
      if created < cutoff { try? fm.removeItem(at: entry) }
    }
  }

  private func finishIfReady() {
    guard appeared, let written, !finished else { return }
    finished = true
    guard written else {
      extensionContext?.cancelRequest(withError: NSError(domain: NSCocoaErrorDomain, code: NSFileWriteUnknownError))
      return
    }
    let appId = (Bundle.main.bundleIdentifier ?? "").components(separatedBy: ".").dropLast().joined(separator: ".")
    openApp(ShareHandoff.openURL(appBundleId: appId))
    extensionContext?.completeRequest(returningItems: nil)
  }

  /// Brings the app forward. A share extension has no API for it: the UIApplication at the end of
  /// this controller's responder chain opens the address (as expo-share-intent does), through the
  /// runtime since its `open(_:options:)` is unavailable to extensions at compile time.
  @discardableResult
  private func openApp(_ url: URL) -> Bool {
    let selector = NSSelectorFromString("openURL:options:completionHandler:")
    var responder: UIResponder? = self
    while let current = responder {
      if current is UIApplication, current.responds(to: selector), let imp = current.method(for: selector) {
        typealias Open = @convention(c) (AnyObject, Selector, NSURL, NSDictionary, AnyObject?) -> Void
        unsafeBitCast(imp, to: Open.self)(current, selector, url as NSURL, NSDictionary(), nil)
        return true
      }
      responder = current.next
    }
    return false
  }
}
