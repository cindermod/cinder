import Foundation

/// Opens links outside Discord, with the schemes of core/link_schemes.h. One to Discord itself is refused
/// here: the system could open another Discord app with another account. The client that is running opens
/// those (the feature "navigate").
@objc(CinderSystem_links)
final class LinksFeature: NSObject, CinderFeature {
    private static let schemes: Set<String> = ["https", "http", "spotify", "steam", "com.epicgames.launcher", "tidal", "itunes"]
    private let host: CinderFeatureHost
    init(host: CinderFeatureHost) { self.host = host }

    static func allows(_ text: String) -> URL? {
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased(), schemes.contains(scheme) else { return nil }
        let host = url.host?.lowercased() ?? ""
        let discord = ["discord.com", "discordapp.com", "discord.gg"].contains { host == $0 || host.hasSuffix("." + $0) }
        // Files Discord serves are plain web links.
        return discord && !host.hasPrefix("cdn.") && !host.hasPrefix("media.") ? nil : url
    }

    func receive(_ name: String, args: [Any]) -> Any? {
        guard name == "open", let text = args.first as? String, let url = Self.allows(text),
              let open = (host as? SystemLink)?.openLink else { return false }
        DispatchQueue.main.async { open(url) }
        return true
    }
}
