import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

// Render only the primary still to a fresh standard-color image. Reusing the
// source container would also copy auxiliary images and private camera records.
private func renderHEIC(from input: URL, to output: URL) -> Bool {
    guard let source = CGImageSourceCreateWithURL(input as CFURL, nil),
          let sourceType = CGImageSourceGetType(source) as String?,
          let type = UTType(sourceType), type.conforms(to: .heif) || type.conforms(to: .heic),
          CGImageSourceGetCount(source) == 1 else { return false }
    let index = CGImageSourceGetPrimaryImageIndex(source)
    guard let props = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any],
          let original = CGImageSourceCreateImageAtIndex(source, index, nil),
          let space = CGColorSpace(name: CGColorSpace.displayP3),
          let context = CGContext(data: nil, width: original.width, height: original.height,
            bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
          else { return false }
    context.draw(original, in: CGRect(x: 0, y: 0, width: original.width, height: original.height))
    guard let image = context.makeImage(),
          let dest = CGImageDestinationCreateWithURL(output as CFURL, UTType.heic.identifier as CFString, 1, nil)
          else { return false }
    let orientation = props[kCGImagePropertyOrientation] as? Int ?? 1
    guard (1...8).contains(orientation) else { return false }
    let options: [CFString: Any] = [kCGImagePropertyOrientation: orientation, kCGImageDestinationLossyCompressionQuality: 0.97]
    CGImageDestinationAddImage(dest, image, options as CFDictionary)
    guard CGImageDestinationFinalize(dest),
          let check = CGImageSourceCreateWithURL(output as CFURL, nil),
          let verified = CGImageSourceCopyPropertiesAtIndex(check, 0, nil) as? [CFString: Any] else { return false }
    return verified[kCGImagePropertyGPSDictionary] == nil &&
        (verified[kCGImagePropertyOrientation] as? Int ?? 1) == orientation &&
        (verified[kCGImagePropertyPixelWidth] as? Int) == original.width &&
        (verified[kCGImagePropertyPixelHeight] as? Int) == original.height
}

/// Creates a distinct output on the same volume. A previous output or original is never replaced.
func cleanHEIC(from input: URL, to output: URL) -> Bool {
    guard input.isFileURL, output.isFileURL,
          input.standardizedFileURL != output.standardizedFileURL else { return false }
    let temp = output.deletingLastPathComponent().appendingPathComponent(UUID().uuidString + ".heic")
    defer { try? FileManager.default.removeItem(at: temp) }
    guard renderHEIC(from: input, to: temp) else { return false }
    do {
        try FileManager.default.linkItem(at: temp, to: output)
        return true
    } catch { return false }
}
