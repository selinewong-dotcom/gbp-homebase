#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p ios/.build/modules

if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode.app/Contents/Developer ]]; then
    export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi

plutil -lint ios/Homebase/Info.plist ios/GBPHomebase.xcodeproj/project.pbxproj
xmllint --noout ios/GBPHomebase.xcodeproj/xcshareddata/xcschemes/GBPHomebase.xcscheme
test -s ios/Homebase/desk.html
icon=ios/Homebase/Assets.xcassets/AppIcon.appiconset/AppIcon.png
sips -g pixelWidth -g pixelHeight -g hasAlpha "$icon" | awk '
  /pixelWidth:/ && $2 == 1024 { width = 1 }
  /pixelHeight:/ && $2 == 1024 { height = 1 }
  /hasAlpha:/ && $2 == "no" { opaque = 1 }
  END { exit !(width && height && opaque) }
'
node --test frontend/ios.test.mjs
flags=(-module-cache-path "$PWD/ios/.build/modules" -swift-version 5 -target "$(uname -m)-apple-macosx14.4")
xcrun swiftc -frontend -parse -target arm64-apple-ios17.4 ios/Homebase/*.swift
xcrun swiftc "${flags[@]}" -typecheck ios/Homebase/*.swift
for part in PaperLog MarketTransport; do
    xcrun swiftc "${flags[@]}" -parse-as-library "ios/Homebase/$part.swift" "ios/Tests/${part}Tests.swift" -o "ios/.build/$part-tests"
    "ios/.build/$part-tests"
done

if xcrun --sdk iphoneos --show-sdk-path >/dev/null 2>&1; then
    xcodebuild -project ios/GBPHomebase.xcodeproj -scheme GBPHomebase \
        -configuration Debug -destination 'generic/platform=iOS' \
        -derivedDataPath "$PWD/ios/.build/DerivedData" CODE_SIGNING_ALLOWED=NO build
else
    echo 'iphone sdk unavailable. swift host checks passed, device compilation skipped.' >&2
fi
