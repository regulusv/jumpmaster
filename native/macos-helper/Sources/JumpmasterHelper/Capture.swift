import AppKit
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// Screen capture with ScreenCaptureKit. Blocklisted apps and our own overlay windows are
/// excluded by the capture filter itself, so they never reach a model.
final class Capture {
    var blockedApps: Set<String> = []

    struct Shot {
        let data: Data
        let mime: String
        let width: Int
        let height: Int
        let region: CGRect
    }

    func mainDisplay() -> (id: CGDirectDisplayID, bounds: CGRect, scale: Double) {
        let id = CGMainDisplayID()
        let bounds = CGDisplayBounds(id)
        let scale = NSScreen.main?.backingScaleFactor ?? 2
        return (id, bounds, Double(scale))
    }

    private func filter() async throws -> SCContentFilter {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let displayID = CGMainDisplayID()
        guard let display = content.displays.first(where: { $0.displayID == displayID }) ?? content.displays.first else {
            throw DeviceError(code: "permission_denied", message: "no display available (Screen Recording permission?)")
        }
        let me = ProcessInfo.processInfo.processIdentifier
        let excluded = content.applications.filter { app in
            app.processID == me || Safety.matches(app.applicationName, app.bundleIdentifier, in: blockedApps)
        }
        return SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
    }

    /// Capture `region` (screen points; whole display if nil), scaled to fit within maxLongEdge and maxPixels.
    func capture(region: CGRect?, maxLongEdge: Int, maxPixels: Int?, jpeg: Bool) async throws -> Shot {
        guard CGPreflightScreenCaptureAccess() else {
            throw DeviceError(code: "permission_denied", message: "Screen Recording permission is not granted")
        }
        let display = mainDisplay()
        let src = region ?? CGRect(origin: .zero, size: display.bounds.size)
        // Pixels per point: fit the long edge, never beyond the display's own resolution.
        let scale = min(display.scale, Double(maxLongEdge) / Double(max(src.width, src.height)))
        var w = max(1, Int((Double(src.width) * scale).rounded()))
        var h = max(1, Int((Double(src.height) * scale).rounded()))
        if let mp = maxPixels, w * h > mp {
            let k = (Double(mp) / Double(w * h)).squareRoot()
            w = max(1, Int(Double(w) * k))
            h = max(1, Int(Double(h) * k))
        }
        let cfg = SCStreamConfiguration()
        cfg.sourceRect = src
        cfg.width = w
        cfg.height = h
        cfg.showsCursor = true
        cfg.scalesToFit = true
        let image = try await SCScreenshotManager.captureImage(contentFilter: try await filter(), configuration: cfg)
        let type = (jpeg ? UTType.jpeg : UTType.png).identifier as CFString
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out as CFMutableData, type, 1, nil) else {
            throw DeviceError(code: "internal", message: "could not encode image")
        }
        let props: [CFString: Any] = jpeg ? [kCGImageDestinationLossyCompressionQuality: 0.8] : [:]
        CGImageDestinationAddImage(dest, image, props as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { throw DeviceError(code: "internal", message: "could not encode image") }
        return Shot(data: out as Data, mime: jpeg ? "image/jpeg" : "image/png", width: image.width, height: image.height, region: src)
    }

    /// A tiny grayscale fingerprint for change detection (waitForStable, observation.changed).
    func fingerprint() async -> [UInt8]? {
        guard let shot = try? await capture(region: nil, maxLongEdge: 48, maxPixels: nil, jpeg: false),
              let src = CGImageSourceCreateWithData(shot.data as CFData, nil),
              let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return nil }
        let w = img.width, h = img.height
        var px = [UInt8](repeating: 0, count: w * h)
        let ok = px.withUnsafeMutableBytes { buf -> Bool in
            guard let ctx = CGContext(data: buf.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0) else { return false }
            ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        return ok ? px : nil
    }
}
