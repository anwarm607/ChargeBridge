#!/usr/bin/env bash
# Build the gateway as a minimal, ad-hoc signed .app bundle (CoreBluetooth needs a bundle with a Bluetooth usage string).
set -euo pipefail
cd "$(dirname "$0")"
APP=build/ChargeBridgeGateway.app
rm -rf build && mkdir -p "$APP/Contents/MacOS"
swiftc -O -swift-version 5 Sources/*.swift -o "$APP/Contents/MacOS/ChargeBridgeGateway"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.chargebridge.gateway</string>
  <key>CFBundleName</key><string>ChargeBridgeGateway</string>
  <key>CFBundleExecutable</key><string>ChargeBridgeGateway</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSUIElement</key><true/>
  <key>NSBluetoothAlwaysUsageDescription</key><string>The ChargeBridge gateway advertises the charger over Bluetooth LE.</string>
</dict></plist>
PLIST
codesign --force --sign - "$APP"
echo "built $APP"
