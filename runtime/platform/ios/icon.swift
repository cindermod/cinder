// Render the project's existing pixel art into the square iPhone icon at build time.
import AppKit
let source = try Data(contentsOf: URL(fileURLWithPath: "../../../website/static/spark.svg"))
guard let spark = NSImage(data: source) else { fatalError("Missing Cinder spark") }
let icon = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: icon)
NSColor(srgbRed: 0.05, green: 0.07, blue: 0.17, alpha: 1).setFill()
NSRect(x: 0, y: 0, width: 1024, height: 1024).fill()
spark.draw(in: NSRect(x: 152, y: 152, width: 720, height: 720))
NSGraphicsContext.restoreGraphicsState()
try icon.representation(using: .png, properties: [:])!.write(to:
    URL(fileURLWithPath:"Generated/Assets.xcassets/AppIcon.appiconset/Icon.png"))
