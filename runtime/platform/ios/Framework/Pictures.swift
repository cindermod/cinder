import ImageIO
import UIKit

/// The pictures in plugins' elements (Tree.swift).
enum Pictures {
    /// Where they may come from: Discord's own picture servers. A plugin can show whatever is in a message,
    /// and any other server would learn that somebody looked at it, and from where.
    static let hosts: Set<String> = ["cdn.discordapp.com", "media.discordapp.net", "images-ext-1.discordapp.net", "images-ext-2.discordapp.net"]
    static let largest = 8 << 20, side = 960   // bytes, pixels
    private static let seen: NSCache<NSString, UIImage> = { let cache = NSCache<NSString, UIImage>(); cache.countLimit = 60; return cache }()

    static func allows(_ url: URL) -> Bool { Web.allows(url) && url.port == nil && hosts.contains(url.host?.lowercased() ?? "") }

    static func load(_ address: String, web: Web = .shared) async -> UIImage? {
        if let known = seen.object(forKey: address as NSString) { return known }
        guard let url = URL(string: address) else { return nil }
        let data: Data? = await withCheckedContinuation { next in
            web.load(URLRequest(url: url), largest: largest, allows: allows) { answer in
                if case let .success((response, data)) = answer, response.statusCode == 200 { next.resume(returning: data) } else { next.resume(returning: nil) }
            }
        }
        guard let image = data.flatMap(small) else { return nil }
        seen.setObject(image, forKey: address as NSString)
        return image
    }
    static func forget() { seen.removeAllObjects() }

    /// Its first picture, never unpacked in full when that is large.
    static func small(_ file: Data) -> UIImage? {
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceThumbnailMaxPixelSize: side]
        return CGImageSourceCreateWithData(file as CFData, nil).flatMap { CGImageSourceCreateThumbnailAtIndex($0, 0, options as CFDictionary) }.map { UIImage(cgImage: $0) }
    }
}
