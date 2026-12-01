import StoreKit

/// The App Store storefront (StoreKit 2), as the RN app's `stella-storefront` module reads it:
/// paid plans are offered through Stripe checkout only where the App Store allows that (the US
/// storefront). TS asks `storefront.country` when the plans open, when the app comes back to the
/// foreground and at every checkout or portal action, and `phone.storefront` events follow the
/// person switching App Store accounts or regions while the app runs.
final class Store {
  static let shared = Store()
  private var updates: Task<Void, Never>?

  func start() {
    guard updates == nil else { return }
    updates = Task {
      AppLog.shared.write("info", "[store] App Store storefront: \(await self.country() ?? "none")")
      for await s in Storefront.updates {
        AppLog.shared.write("info", "[store] App Store storefront changed: \(s.countryCode)")
        #if STELLA_DEV
        if self.standIn != nil { continue }
        #endif
        PhoneRequests.event("storefront", ["countryCode": s.countryCode])
      }
    }
  }

  func handle(_ m: [String: Any]) -> Bool {
    guard m["cmd"] as? String == "storefront.country" else { return false }
    Task {
      let code = await country()
      PhoneRequests.reply(m, ["countryCode": code.map { $0 as Any } ?? NSNull()])
    }
    return true
  }

  private func country() async -> String? {
    #if STELLA_DEV
    if let standIn { return standIn == "none" ? nil : standIn }
    #endif
    return await Storefront.current?.countryCode
  }

  #if STELLA_DEV
  /// Dev builds only: a storefront to stand in for StoreKit's (a simulator rarely has an App Store
  /// account), from `STELLA_STOREFRONT` at launch or the driver's `storefront?c=` (`none` = no
  /// storefront, empty = StoreKit's own again), raised as a change like `Storefront.updates`.
  private var standIn: String? = ProcessInfo.processInfo.environment["STELLA_STOREFRONT"].flatMap { $0.isEmpty ? nil : $0.uppercased() }

  func debugStandIn(_ code: String) {
    standIn = code.isEmpty ? nil : code.uppercased()
    Task {
      let now = await country()
      AppLog.shared.write("info", "[store] dev storefront: \(now ?? "none")")
      PhoneRequests.event("storefront", ["countryCode": now.map { $0 as Any } ?? NSNull()])
    }
  }
  #endif
}
