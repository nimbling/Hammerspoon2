import AppKit

// Draws KeyCast's popups as real macOS glass. Reads one JSON object per line on stdin:
//   {"x": 1280, "y": 735, "rows": [{"id": 1, "text": "Hello"}, {"id": 2, "text": "⌘-S"}]}
// x and y are the top center of the newest (last) row, in top-left screen coordinates.
// Older rows stack above it. The helper never reads the keyboard, and quits when stdin closes.

let font = NSFont.systemFont(ofSize: 32, weight: .medium)
let padX: CGFloat = 24, padY: CGFloat = 12, gap: CGFloat = 8
let shade = NSColor(white: 0.08, alpha: 0.45) // dark layer inside the glass; raise alpha for darker
let moveTime = 0.12, fadeTime = 0.12

struct Row: Decodable { let id: Int; let text: String }
struct Message: Decodable { let x: CGFloat; let y: CGFloat; let rows: [Row] }

final class Popup {
    let panel: NSPanel
    let label = NSTextField(labelWithString: "")
    private let content = NSView()

    init() {
        panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.ignoresMouseEvents = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.level = .screenSaver
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.appearance = NSAppearance(named: .darkAqua)
        panel.alphaValue = 0

        label.font = font
        label.textColor = .white
        label.alignment = .center
        label.lineBreakMode = .byClipping
        label.translatesAutoresizingMaskIntoConstraints = false
        content.wantsLayer = true
        content.layer?.backgroundColor = shade.cgColor
        content.layer?.cornerRadius = Popup.height / 2
        content.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            label.centerYAnchor.constraint(equalTo: content.centerYAnchor),
        ])
        // The text keeps its own width while the pill catches up with it.
        label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        let radius = Popup.height / 2
        if #available(macOS 26, *) {
            let glass = NSGlassEffectView()
            glass.cornerRadius = radius
            glass.contentView = content
            panel.contentView = glass
        } else {
            let blur = NSVisualEffectView()
            blur.material = .hudWindow
            blur.blendingMode = .behindWindow
            blur.state = .active
            blur.wantsLayer = true
            blur.layer?.cornerRadius = radius
            blur.layer?.masksToBounds = true
            content.frame = blur.bounds
            content.autoresizingMask = [.width, .height]
            blur.addSubview(content)
            panel.contentView = blur
        }
    }

    static let height = ceil(("Ag" as NSString).size(withAttributes: [.font: font]).height) + padY * 2
    static func width(_ text: String) -> CGFloat {
        max(height, ceil((text as NSString).size(withAttributes: [.font: font]).width) + padX * 2)
    }
}

final class Renderer {
    private var popups: [Int: Popup] = [:]

    func apply(_ message: Message) {
        let ids = Set(message.rows.map(\.id))
        for (id, popup) in popups where !ids.contains(id) {
            popups[id] = nil
            NSAnimationContext.runAnimationGroup({ context in
                context.duration = fadeTime
                popup.panel.animator().alphaValue = 0
            }, completionHandler: { popup.panel.orderOut(nil) })
        }
        let screenTop = NSScreen.screens.first?.frame.maxY ?? 0
        var y = screenTop - message.y - Popup.height
        for row in message.rows.reversed() {
            let width = Popup.width(row.text)
            let frame = NSRect(x: (message.x - width / 2).rounded(), y: y.rounded(), width: width, height: Popup.height)
            y += Popup.height + gap
            if let popup = popups[row.id] {
                popup.label.stringValue = row.text
                NSAnimationContext.runAnimationGroup { context in
                    context.duration = moveTime
                    context.timingFunction = CAMediaTimingFunction(name: .easeOut)
                    popup.panel.animator().setFrame(frame, display: true)
                    popup.panel.animator().alphaValue = 1
                }
            } else {
                let popup = Popup()
                popups[row.id] = popup
                popup.label.stringValue = row.text
                popup.panel.setFrame(frame, display: true)
                popup.panel.orderFrontRegardless()
                NSAnimationContext.runAnimationGroup { context in
                    context.duration = fadeTime
                    popup.panel.animator().alphaValue = 1
                }
            }
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let renderer = Renderer()
var input = Data()
FileHandle.standardInput.readabilityHandler = { handle in
    let data = handle.availableData
    DispatchQueue.main.async {
        if data.isEmpty { app.terminate(nil); return }
        input.append(data)
        while let newline = input.firstIndex(of: 10) {
            let line = Data(input[input.startIndex..<newline])
            input.removeSubrange(input.startIndex...newline)
            if let message = try? JSONDecoder().decode(Message.self, from: line) { renderer.apply(message) }
        }
    }
}
app.run()
