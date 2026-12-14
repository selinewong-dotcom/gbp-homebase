#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode.app/Contents/Developer ]]; then
    export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi
if ! xcrun --sdk iphoneos --show-sdk-path >/dev/null 2>&1; then
    echo 'install full xcode with the iphone sdk and finish first launch before archiving.' >&2
    exit 1
fi
config=ios/Signing.local.xcconfig
if [[ ! -f "$config" ]] || ! grep -Eq '^DEVELOPMENT_TEAM[[:space:]]*=[[:space:]]*[A-Z0-9]{10}[[:space:]]*$' "$config" ||
   ! grep -Eq '^PRODUCT_BUNDLE_IDENTIFIER[[:space:]]*=[[:space:]]*[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+[[:space:]]*$' "$config" ||
   grep -Eq 'ABCDE12345|com\.(yourdomain|example)\.' "$config"; then
    echo 'set your team and registered app identifier in ios/Signing.local.xcconfig as described in ios/Signing.xcconfig.' >&2
    exit 1
fi
build="${BUILD_NUMBER:-1}"
if [[ ! "$build" =~ ^[1-9][0-9]*$ ]]; then
    echo 'BUILD_NUMBER must be a positive integer.' >&2
    exit 1
fi
archive="$PWD/ios/.build/GBPHomebase-$build-$(date -u +%Y%m%dT%H%M%SZ).xcarchive"
xcodebuild -project ios/GBPHomebase.xcodeproj -scheme GBPHomebase \
    -configuration Release -destination 'generic/platform=iOS' \
    -derivedDataPath "$PWD/ios/.build/DerivedData" -archivePath "$archive" \
    -allowProvisioningUpdates CURRENT_PROJECT_VERSION="$build" archive
test -s "$archive/Products/Applications/GBP Homebase.app/desk.html"
printf 'archive ready at %s\nopen it in xcode organizer to distribute via testflight internal only. nothing has been uploaded.\n' "$archive"
