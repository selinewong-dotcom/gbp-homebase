// render the three paths from the dashboard wordmark on an opaque app icon.
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let side = 1024
let profile = CGColorSpace(name: CGColorSpace.sRGB)!
let bitmap = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0,
                       space: profile, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
func color(_ rgb: Int) -> CGColor {
    CGColor(colorSpace: profile, components: [CGFloat((rgb >> 16) & 255) / 255,
                                             CGFloat((rgb >> 8) & 255) / 255,
                                             CGFloat(rgb & 255) / 255, 1])!
}
func gradient(_ start: Int, _ end: Int, from: CGPoint, to: CGPoint) {
    let colors = [color(start), color(end)] as CFArray
    let blend = CGGradient(colorsSpace: profile, colors: colors, locations: nil)!
    bitmap.drawLinearGradient(blend, start: from, end: to,
                              options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
}
gradient(0x152a47, 0x050B16, from: CGPoint(x: 130, y: 1150), to: CGPoint(x: 850, y: 0))
bitmap.translateBy(x: 512, y: 512)
bitmap.scaleBy(x: 22, y: -22)
bitmap.translateBy(x: -17, y: -13.5)
func stripe(_ x: Int, _ y: Int, _ bottom: Int, _ topColor: Int, _ lowColor: Int) {
    bitmap.saveGState()
    bitmap.move(to: CGPoint(x: x, y: bottom))
    bitmap.addLine(to: CGPoint(x: x, y: y + 10))
    bitmap.addLine(to: CGPoint(x: x + 10, y: y))
    bitmap.addLine(to: CGPoint(x: x + 10, y: bottom - 10))
    bitmap.closePath()
    bitmap.clip()
    gradient(topColor, lowColor, from: CGPoint(x: x, y: y), to: CGPoint(x: x, y: bottom))
    bitmap.restoreGState()
}
stripe(1, 6, 27, 0x28B1FF, 0x1262E4)
stripe(12, 3, 27, 0x5DD6FF, 0x2787FF)
stripe(23, 0, 23, 0xC2EEFF, 0x58B6FF)
let destination = URL(fileURLWithPath: "ios/Homebase/Assets.xcassets/AppIcon.appiconset/AppIcon.png")
let encoder = CGImageDestinationCreateWithURL(destination as CFURL, UTType.png.identifier as CFString, 1, nil)!
CGImageDestinationAddImage(encoder, bitmap.makeImage()!, nil)
precondition(CGImageDestinationFinalize(encoder))
