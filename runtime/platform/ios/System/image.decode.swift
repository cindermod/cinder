import Accelerate
import ImageIO

/// The pixels of a picture for plugins that draw (host/features/image.decode.js): the first one of the file,
/// upright, 8 bits of red, green, blue and alpha, not multiplied. nil when it is no picture or too large.
@objc(CinderSystem_image_decode)
final class ImageDecodeFeature: NSObject, CinderFeature {
    static let largest = 16_000_000   // pixels, 64 MB
    init(host: CinderFeatureHost) {}

    static func decode(_ file: Data) -> (width: Int, height: Int, pixels: Data)? {
        guard let source = CGImageSourceCreateWithData(file as CFData, nil), CGImageSourceGetCount(source) > 0,
              let about = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = about[kCGImagePropertyPixelWidth] as? Int, let h = about[kCGImagePropertyPixelHeight] as? Int,
              w > 0, h > 0, w <= largest, h <= largest, w * h <= largest else { return nil }   // before anything is unpacked
        let turned = (about[kCGImagePropertyOrientation] as? Int ?? 1) != 1
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceThumbnailMaxPixelSize: max(w, h)]
        guard let image = turned ? CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) : CGImageSourceCreateImageAtIndex(source, 0, nil),
              image.width > 0, image.height > 0, image.width * image.height <= largest else { return nil }
        let row = image.width * 4
        var pixels = Data(count: row * image.height)
        let drawn = pixels.withUnsafeMutableBytes { bytes -> Bool in
            guard let context = CGContext(data: bytes.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: row,
                                          space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.setBlendMode(.copy)
            context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
            var buffer = vImage_Buffer(data: bytes.baseAddress, height: vImagePixelCount(image.height), width: vImagePixelCount(image.width), rowBytes: row)
            return vImageUnpremultiplyData_RGBA8888(&buffer, &buffer, vImage_Flags(kvImageNoFlags)) == kvImageNoError
        }
        return drawn ? (image.width, image.height, pixels) : nil
    }

    func receive(_ name: String, args: [Any]) -> Any? {
        guard name == "decode", let text = args.first as? String, let file = Data(base64Encoded: text), let image = Self.decode(file) else { return nil }
        return ["width": image.width, "height": image.height, "data": image.pixels.base64EncodedString()]
    }
}
