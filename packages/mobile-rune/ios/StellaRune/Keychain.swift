import Foundation
import Security

/// The app's secrets in the iOS Keychain (`__native.secureGet/secureSet/secureRemove`), kept on
/// this device only and readable after the first unlock: what the RN app keeps with
/// expo-secure-store's device-only items (the phone's saved-logins keys, its device id). Values
/// never leave the device and are not in backups; a fresh install starts without them.
enum Keychain {
  private static let service = "sh.stella.rune.secure"

  private static func query(_ key: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: key]
  }

  static func get(_ key: String) -> String? {
    var q = query(key)
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }

  @discardableResult
  static func set(_ key: String, _ value: String) -> Bool {
    let data = Data(value.utf8)
    let update: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
    let status = SecItemUpdate(query(key) as CFDictionary, update as CFDictionary)
    if status == errSecSuccess { return true }
    guard status == errSecItemNotFound else { return false }
    var add = query(key)
    add.merge(update) { $1 }
    return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
  }

  static func remove(_ key: String) {
    SecItemDelete(query(key) as CFDictionary)
  }

  /// Keychain items outlive the app; a fresh install starts without the last one's secrets, as
  /// its standard UserDefaults (where the marker lives, apart from the JS storage) start empty.
  static func forgetIfReinstalled(_ defaults: UserDefaults = .standard) {
    let marker = "stella-rune.keychain-installed"
    guard !defaults.bool(forKey: marker) else { return }
    SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service] as CFDictionary)
    defaults.set(true, forKey: marker)
  }
}
