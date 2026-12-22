import Foundation

/// Opens links outside Discord, with the schemes of core/link_schemes.h. The system never gets one to
/// Discord itself: it could open another Discord app with another account. The client that is running opens
/// those, and what it can't open is shown as a web page inside this app.
@objc(CinderSystem_links)
final class LinksFeature: NSObject, CinderFeature {
    private static let schemes: Set<String> = ["https", "http", "spotify", "steam", "com.epicgames.launcher", "tidal", "itunes"]
    private let host: CinderFeatureHost
    init(host: CinderFeatureHost) { self.host = host }

    static func allows(_ text: String) -> URL? {
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased(), schemes.contains(scheme) else { return nil }
        let host = url.host?.lowercased() ?? ""
        let discord = ["discord.com", "discordapp.com", "discord.gg", "discord.gift", "discord.new"].contains { host == $0 || host.hasSuffix("." + $0) }
        // Files Discord serves are plain web links.
        return discord && !host.hasPrefix("cdn.") && !host.hasPrefix("media.") ? nil : url
    }

    /// A page of Discord's website, for the browser inside the app.
    static func allowsInside(_ text: String) -> URL? {
        guard allows(text) == nil, let url = URL(string: text), ["https", "http"].contains(url.scheme?.lowercased()), url.host != nil else { return nil }
        return url
    }

    func receive(_ name: String, args: [Any]) -> Any? {
        if name == "openInside" {
            guard let text = args.first as? String, let url = Self.allowsInside(text), let open = (host as? SystemLink)?.openPage else { return false }
            DispatchQueue.main.async { open(url) }
            return true
        }
        guard name == "open", let text = args.first as? String, let url = Self.allows(text),
              let open = (host as? SystemLink)?.openLink else { return false }
        DispatchQueue.main.async { open(url) }
        return true
    }
}
