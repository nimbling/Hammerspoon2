// Puts "Copy Dropbox Link" in Finder's right-click menu, for items inside the Dropbox folder.
// It only tells Nimble Sync which items were chosen. Nimble Sync makes the link.
import Cocoa
import FinderSync

@objc(FinderMenu)
final class FinderMenu: FIFinderSync {
    override init() {
        super.init()
        // In the sandbox NSHomeDirectory() is the extension's own folder, so ask for the real one
        let home = getpwuid(getuid()).map { String(cString: $0.pointee.pw_dir) } ?? NSHomeDirectory()
        FIFinderSyncController.default().directoryURLs = [URL(fileURLWithPath: home + "/Dropbox", isDirectory: true)]
    }

    override func menu(for menuKind: FIMenuKind) -> NSMenu? {
        guard menuKind == .contextualMenuForItems else { return nil }
        let menu = NSMenu(title: "")
        let item = NSMenuItem(title: "Copy Dropbox Link", action: #selector(copyLink(_:)), keyEquivalent: "")
        item.image = cube
        menu.addItem(item)
        return menu
    }

    @objc func copyLink(_ sender: Any?) {
        let paths = (FIFinderSyncController.default().selectedItemURLs() ?? []).map(\.path)
        guard !paths.isEmpty, let data = try? JSONSerialization.data(withJSONObject: paths) else { return }
        // The sandbox only lets a plain text through
        DistributedNotificationCenter.default().postNotificationName(.init("com.nimbling.nimble-sync.copy-link"),
            object: String(decoding: data, as: UTF8.self), userInfo: nil, deliverImmediately: true)
    }
}

// A small blue cube, drawn at three times the size so it stays sharp
private let cube: NSImage = {
    let side = 16.0, scale = 3.0
    let image = NSImage(size: NSSize(width: side, height: side))
    guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(side * scale), pixelsHigh: Int(side * scale), bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return image }
    bitmap.size = image.size
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
    let top = NSPoint(x: 8, y: 15), bottom = NSPoint(x: 8, y: 1), middle = NSPoint(x: 8, y: 8)
    let upLeft = NSPoint(x: 1.94, y: 11.5), upRight = NSPoint(x: 14.06, y: 11.5), lowLeft = NSPoint(x: 1.94, y: 4.5), lowRight = NSPoint(x: 14.06, y: 4.5)
    func face(_ points: [NSPoint], _ r: Double, _ g: Double, _ b: Double) {
        let path = NSBezierPath()
        path.move(to: points[0])
        points.dropFirst().forEach { path.line(to: $0) }
        path.close()
        path.lineJoinStyle = .round
        path.lineWidth = 0.5 // closes the hairline between the faces
        let color = NSColor(deviceRed: r, green: g, blue: b, alpha: 1)
        color.setFill(); color.setStroke()
        path.fill(); path.stroke()
    }
    face([upLeft, middle, bottom, lowLeft], 0.16, 0.48, 1.0)
    face([middle, upRight, lowRight, bottom], 0.03, 0.32, 0.82)
    face([top, upRight, middle, upLeft], 0.47, 0.73, 1.0)
    NSGraphicsContext.restoreGraphicsState()
    image.addRepresentation(bitmap)
    return image
}()
