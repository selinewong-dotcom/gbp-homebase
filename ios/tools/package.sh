#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .build
stage="$(mktemp -d "$PWD/.build/package.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
app="$stage/GBPHomebase"
mkdir -p "$app/GBPHomebase.xcodeproj/xcshareddata/xcschemes" "$app/Homebase"
cp README.md Signing.xcconfig "$app/"
cp GBPHomebase.xcodeproj/project.pbxproj "$app/GBPHomebase.xcodeproj/"
cp GBPHomebase.xcodeproj/xcshareddata/xcschemes/GBPHomebase.xcscheme "$app/GBPHomebase.xcodeproj/xcshareddata/xcschemes/"
cp Homebase/*.swift Homebase/Info.plist Homebase/desk.html "$app/Homebase/"
cp -R Homebase/Assets.xcassets "$app/Homebase/"
(cd "$stage" && zip -q -X -r project.zip GBPHomebase -x '*.DS_Store')
unzip -tq "$stage/project.zip"
mv "$stage/project.zip" GBPHomebase-iPhone.zip
echo 'ios/GBPHomebase-iPhone.zip contains the xcode project and the bundled desk.'
