import CryptoKit
import DeviceCheck
import Foundation

/// App Attest (DCAppAttestService), what the React Native app 1.0.49 used through
/// `@expo/app-integrity`: the email sign-in link carries a proof that this is the real app on a
/// real iPhone (`x-stella-app-integrity`, workers/cloud-builder/src/auth/integrity.ts). The JS
/// (ui/native/app-integrity.ts) keeps the key id in the Keychain and decides when to attest the key
/// and when to sign with it; this side only talks to Apple. A challenge is hashed here (SHA-256 of
/// its UTF-8 bytes, the client data hash the backend checks); results are standard base64.
///
/// The backend accepts App Attest only for the store app's bundle (`com.stella.mobile`), so
/// `attest.supported` is false under any other bundle id and on the simulator.
final class AppAttest {
  static let shared = AppAttest()
  static let bundleId = "com.stella.mobile"

  private let service = DCAppAttestService.shared

  func handle(_ m: [String: Any]) -> Bool {
    switch m["cmd"] as? String {
    case "attest.supported":
      PhoneRequests.reply(m, ["supported": service.isSupported && Bundle.main.bundleIdentifier == AppAttest.bundleId])
    case "attest.generateKey":
      guard ready(m) else { return true }
      service.generateKey { keyId, error in
        if let keyId { PhoneRequests.reply(m, ["keyId": keyId]) } else { AppAttest.fail(m, error) }
      }
    case "attest.attestKey":
      guard ready(m), let (keyId, hash) = input(m) else { return true }
      service.attestKey(keyId, clientDataHash: hash) { attestation, error in
        if let attestation { PhoneRequests.reply(m, ["attestation": attestation.base64EncodedString()]) } else { AppAttest.fail(m, error) }
      }
    case "attest.assertion":
      guard ready(m), let (keyId, hash) = input(m) else { return true }
      service.generateAssertion(keyId, clientDataHash: hash) { assertion, error in
        if let assertion { PhoneRequests.reply(m, ["assertion": assertion.base64EncodedString()]) } else { AppAttest.fail(m, error) }
      }
    default:
      return false
    }
    return true
  }

  private func ready(_ m: [String: Any]) -> Bool {
    if service.isSupported { return true }
    PhoneRequests.fail(m, "App Attest isn't available on this device.", code: "unsupported")
    return false
  }

  private func input(_ m: [String: Any]) -> (String, Data)? {
    guard let keyId = m["keyId"] as? String, !keyId.isEmpty, let challenge = m["challenge"] as? String, !challenge.isEmpty else {
      PhoneRequests.fail(m, "App Attest needs a key and a challenge.", code: "bad-request")
      return nil
    }
    return (keyId, Data(SHA256.hash(data: Data(challenge.utf8))))
  }

  /// `invalid-key`: Apple no longer knows the key (or it was attested already), so the JS makes a new one.
  private static func fail(_ m: [String: Any], _ error: Error?) {
    let code: String
    if let error = error as? DCError {
      switch error.code {
      case .invalidKey: code = "invalid-key"
      case .invalidInput: code = "invalid-input"
      case .featureUnsupported: code = "unsupported"
      case .serverUnavailable: code = "server-unavailable"
      default: code = "failed"
      }
    } else {
      code = "failed"
    }
    PhoneRequests.fail(m, error?.localizedDescription ?? "App Attest failed.", code: code)
  }
}
