// Finder extensions need an app to live in. This one only says what it's for.
import Cocoa

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
app.activate()
let alert = NSAlert()
alert.messageText = "Nimble Sync for Finder"
alert.informativeText = "Adds Copy Dropbox Link to Finder's right-click menu. You can turn it on or off in System Settings, under Login Items & Extensions."
alert.runModal()
