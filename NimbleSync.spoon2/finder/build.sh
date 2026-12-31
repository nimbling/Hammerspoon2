#!/bin/bash
# Builds "Nimble Sync Finder.app", puts it in ~/Applications and turns the extension on.
# build.sh [Dropbox folder]    default: ~/Dropbox
# Needs Apple's Command Line Tools, not Xcode. Signed for this Mac only.
set -euo pipefail
cd "$(dirname "$0")"
FOLDER=${1:-$HOME/Dropbox}
ID=com.nimbling.nimble-sync.finder VERSION=1.0
APP="$HOME/Applications/Nimble Sync Finder.app"
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
OUT="$WORK/app/Contents" EXT="$WORK/app/Contents/PlugIns/FinderMenu.appex/Contents"
mkdir -p "$OUT/MacOS" "$EXT/MacOS"

plist() { # file, name, bundle id, package type
    /usr/bin/plutil -create xml1 "$1"
    for pair in "CFBundleName=$2" "CFBundleDisplayName=$2" "CFBundleExecutable=$2" "CFBundleIdentifier=$3" "CFBundlePackageType=$4" \
        "CFBundleShortVersionString=$VERSION" "CFBundleVersion=$VERSION" "CFBundleInfoDictionaryVersion=6.0" "LSMinimumSystemVersion=26.0"; do
        /usr/bin/plutil -insert "${pair%%=*}" -string "${pair#*=}" "$1"
    done
    /usr/bin/plutil -insert LSUIElement -bool true "$1"
}
plist "$OUT/Info.plist" "Nimble Sync Finder" "$ID" APPL
plist "$EXT/Info.plist" "Nimble Sync" "$ID.menu" "XPC!"
/usr/bin/plutil -insert NSExtension -json '{"NSExtensionAttributes":{},"NSExtensionPointIdentifier":"com.apple.FinderSync","NSExtensionPrincipalClass":"FinderMenu"}' "$EXT/Info.plist"
/usr/bin/plutil -insert NimbleFolder -string "$FOLDER" "$EXT/Info.plist"

TARGET="$(uname -m)-apple-macosx26.0"
swiftc -O -swift-version 5 -target "$TARGET" App.swift -o "$OUT/MacOS/Nimble Sync Finder"
swiftc -O -swift-version 5 -target "$TARGET" -parse-as-library -application-extension -module-name FinderMenu FinderMenu.swift \
    -framework FinderSync -Xlinker -e -Xlinker _NSExtensionMain -o "$EXT/MacOS/Nimble Sync"

# Finder only loads sandboxed extensions
/usr/bin/plutil -create xml1 "$WORK/sandbox.plist"
/usr/bin/plutil -insert 'com\.apple\.security\.app-sandbox' -bool true "$WORK/sandbox.plist"
/usr/bin/codesign --force --sign - --options runtime --entitlements "$WORK/sandbox.plist" "$WORK/app/Contents/PlugIns/FinderMenu.appex"
/usr/bin/codesign --force --sign - --options runtime "$WORK/app"
/usr/bin/codesign --verify --deep --strict "$WORK/app"

mkdir -p "$HOME/Applications"
rm -rf "$APP"
/usr/bin/ditto "$WORK/app" "$APP"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP"
/usr/bin/pluginkit -a "$APP/Contents/PlugIns/FinderMenu.appex"
# macOS registers it a moment later. Turning it on before that has no effect
for _ in {1..20}; do
    /usr/bin/pluginkit -e use -i "$ID.menu" || true
    case "$(/usr/bin/pluginkit -m -i "$ID.menu")" in +*) break ;; esac
    sleep 0.5
done
echo "Installed: $APP"
