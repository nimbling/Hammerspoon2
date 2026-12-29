import AppKit
import Foundation
import Darwin

// Persistent drag source. Hammerspoon owns input synthesis and keeps its existing
// Accessibility permission; this helper never posts input or opens a file panel.
func emit(_ event: String, _ fields: [String: Any] = [:]) {
    var value = fields; value["event"] = event
    guard let data = try? JSONSerialization.data(withJSONObject: value),
          let line = String(data: data, encoding: .utf8) else { return }
    print(line); fflush(stdout)
}
final class DragPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}
final class FolderSource: NSView, NSDraggingSource {
    let url: URL
    let id: Int
    var down: NSEvent?
    var dragging = false
    var ended: (() -> Void)?
    init(url: URL, id: Int) { self.url = url; self.id = id; super.init(frame: NSRect(x: 0, y: 0, width: 40, height: 40)) }
    required init?(coder: NSCoder) { fatalError() }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override var acceptsFirstResponder: Bool { false }
    override func mouseDown(with event: NSEvent) { down = event; emit("source-down", ["id": id]) }
    override func mouseDragged(with event: NSEvent) {
        guard !dragging, let down = down else { return }
        dragging = true
        let item = NSDraggingItem(pasteboardWriter: url as NSURL)
        // Invisible source and drag image: only the normal pointer moves briefly.
        item.setDraggingFrame(bounds, contents: NSImage(size: bounds.size))
        let session = beginDraggingSession(with: [item], event: down, source: self)
        session.animatesToStartingPositionsOnCancelOrFail = false
    }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { .copy }
    func ignoreModifierKeys(for session: NSDraggingSession) -> Bool { true }
    func draggingSession(_ session: NSDraggingSession, willBeginAt screenPoint: NSPoint) {
        window?.orderOut(nil)
        emit("began", ["id": id])
    }
    func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
        down = nil; dragging = false
        emit("ended", ["id": id, "operation": operation.rawValue])
        ended?()
    }
}
final class Helper: NSObject, NSApplicationDelegate {
    var panel: DragPanel?
    var input = Data()
    var preparationGeneration = 0
    func applicationDidFinishLaunching(_ note: Notification) {
        FileHandle.standardInput.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            DispatchQueue.main.async {
                guard let self = self else { return }
                if data.isEmpty { NSApp.terminate(nil); return }
                self.input.append(data)
                while let newline = self.input.firstIndex(of: 10) {
                    let line = self.input.prefix(upTo: newline)
                    self.input.removeSubrange(...newline)
                    self.command(Data(line))
                }
            }
        }
        emit("helper-ready", ["pid": ProcessInfo.processInfo.processIdentifier])
    }
    func command(_ data: Data) {
        guard let command = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let action = command["action"] as? String else { return }
        if action == "discard" {
            preparationGeneration += 1
            // The caller has already released any synthetic button before discarding.
            panel?.orderOut(nil)
            if let source = panel?.contentView as? FolderSource, source.dragging { return }
            panel?.close(); panel = nil; return
        }
        if action == "place", let id = command["id"] as? Int,
           let sourcePanel = panel, let view = sourcePanel.contentView as? FolderSource, view.id == id,
           let x = command["x"] as? Double, let y = command["y"] as? Double, x.isFinite, y.isFinite {
            let primary = NSScreen.screens.first(where: { $0.frame.origin == .zero }) ?? NSScreen.screens.first!
            sourcePanel.setFrameOrigin(NSPoint(x: x-20, y: primary.frame.maxY-y-20))
            sourcePanel.orderFrontRegardless(); sourcePanel.displayIfNeeded()
            var checks = 0
            func readyForClick() {
                guard self.panel === sourcePanel, !view.dragging else { return }
                let hit = NSWindow.windowNumber(at: NSPoint(x:x,y:primary.frame.maxY-y), belowWindowWithWindowNumber: 0)
                if hit == sourcePanel.windowNumber {
                    emit("placed", ["id": id, "window": sourcePanel.windowNumber, "hitWindow": hit, "hitChecks": checks+1])
                    return
                }
                checks += 1
                if checks >= 12 {
                    emit("error", ["id": id, "message": "Native source is not ready for mouse input"])
                    return
                }
                // Transparency and asynchronous WindowServer registration both
                // affect hit testing. Verify the real destination of mouse-down.
                if checks == 4 { sourcePanel.backgroundColor = NSColor.black.withAlphaComponent(0.1) }
                sourcePanel.orderFrontRegardless(); sourcePanel.display()
                DispatchQueue.main.asyncAfter(deadline: .now()+0.008) { readyForClick() }
            }
            DispatchQueue.main.asyncAfter(deadline: .now()+0.004) { readyForClick() }
            return
        }
        guard action == "prepare", let id = command["id"] as? Int,
              let path = command["path"] as? String,
              let x = command["x"] as? Double, let y = command["y"] as? Double,
              x.isFinite, y.isFinite else { return }
        if let source = panel?.contentView as? FolderSource, source.dragging {
            emit("error", ["id": id, "message": "Native drag is already active"]); return
        }
        guard path.hasPrefix("/") else { return }
        preparationGeneration += 1
        let generation = preparationGeneration
        emit("checking-access", ["id": id])
        // A real directory open triggers the normal Files & Folders request when
        // needed. It runs off the UI thread and never reads or emits entry names.
        DispatchQueue.global(qos: .userInitiated).async {
            let descriptor = Darwin.open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
            let accessError = descriptor < 0 ? errno : 0
            if descriptor >= 0 { Darwin.close(descriptor) }
            DispatchQueue.main.async {
                guard self.preparationGeneration == generation else { return }
                if accessError != 0 {
                    let message: String
                    if accessError == EACCES || accessError == EPERM {
                        message = "Folder access denied. Allow Hammerspoon 2 in System Settings > Privacy & Security > Files & Folders, then try again."
                    } else {
                        message = "Cannot access folder: " + String(cString: strerror(accessError))
                    }
                    emit("error", ["id": id, "message": message, "accessError": accessError])
                    return
                }
                self.prepareSource(id: id, path: path, x: x, y: y)
            }
        }
    }
    func prepareSource(id: Int, path: String, x: Double, y: Double) {
        panel?.orderOut(nil); panel?.close()
        let primary = NSScreen.screens.first(where: { $0.frame.origin == .zero }) ?? NSScreen.screens.first!
        let rect = NSRect(x: x - 20, y: primary.frame.maxY - y - 20, width: 40, height: 40)
        let sourcePanel = DragPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        sourcePanel.isOpaque = false; sourcePanel.backgroundColor = NSColor.black.withAlphaComponent(0.01); sourcePanel.hasShadow = false
        sourcePanel.hidesOnDeactivate = false; sourcePanel.isFloatingPanel = true
        // After isFloatingPanel, which resets the level to .floating. Stay below the system's
        // dragging level (500): from the screen saver level, drops were never confirmed.
        sourcePanel.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.popUpMenuWindow)))
        sourcePanel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        let view = FolderSource(url: URL(fileURLWithPath: path, isDirectory: true), id: id)
        view.ended = { [weak self, weak sourcePanel] in
            sourcePanel?.orderOut(nil); sourcePanel?.close()
            if self?.panel === sourcePanel { self?.panel = nil }
        }
        sourcePanel.contentView = view
        panel = sourcePanel
        // Preparation is independent of pointer movement. Position/show only when
        // the caller supplies its latest pointer position in the place command.
        emit("prepared", ["id": id])
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let helper = Helper(); app.delegate = helper
app.run()
