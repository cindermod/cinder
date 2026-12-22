import Foundation
import Security

/// Where the settings with `secret: true` are. The settings store decides which those are.
protocol SecretStore: AnyObject, Sendable {
    func value(_ account: String) -> String?
    /// nil deletes it. False when that didn't work.
    func set(_ account: String, _ value: String?) -> Bool
    func removeAll() -> Bool
}

/// The app's keychain: on this device only, so never in iCloud or in a backup for another device, and
/// readable only while the device is unlocked.
final class Keychain: SecretStore {
    private let service: String
    init(service: String = "Cinder.secrets") { self.service = service }

    private func query(_ account: String? = nil) -> [CFString: Any] {
        var query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: service]
        if let account { query[kSecAttrAccount] = account }
        return query
    }

    func value(_ account: String) -> String? {
        var found: CFTypeRef?
        var wanted = query(account)
        wanted[kSecReturnData] = true
        wanted[kSecMatchLimit] = kSecMatchLimitOne
        guard SecItemCopyMatching(wanted as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func set(_ account: String, _ value: String?) -> Bool {
        guard let value else { return Self.gone(SecItemDelete(query(account) as CFDictionary)) }
        let new: [CFString: Any] = [kSecValueData: Data(value.utf8), kSecAttrAccessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        let status = SecItemUpdate(query(account) as CFDictionary, new as CFDictionary)
        if status == errSecItemNotFound { return SecItemAdd(query(account).merging(new) { $1 } as CFDictionary, nil) == errSecSuccess }
        return status == errSecSuccess
    }

    func removeAll() -> Bool { Self.gone(SecItemDelete(query() as CFDictionary)) }

    private static func gone(_ status: OSStatus) -> Bool { status == errSecSuccess || status == errSecItemNotFound }
}
