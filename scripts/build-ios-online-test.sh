#!/usr/bin/env bash
# Local development-signed client for testing the live API; no store submission.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../frontend"
: "${GHOSTEL_IOS_TEAM:?Set the development signing team}"
export EXPO_NO_DOTENV=1 APP_VARIANT=production EXPO_PUBLIC_APP_VARIANT=production
export EXPO_PUBLIC_MLS_SELF_TEST=0 EXPO_STAGING_NO_PUSH=0 EXPO_SKIP_FIREBASE_IOS=0
export EXPO_REQUIRE_FIREBASE_IOS=1 EXPO_USE_COMMUNITY_AUTOLINKING=1 EXPO_USE_JSC_IOS=1
export EXPO_PUBLIC_BACKEND_URL=https://api.ghostel.app
export EXPO_PUBLIC_APNS_ENVIRONMENT=sandbox
export METRO_CACHE_ROOT="$PWD/.metro-cache/online-test"
if [[ -d ios && ! -d ios/ghostelapp.xcodeproj ]]; then
  echo 'Preserve the other generated iOS variant before building the online client.' >&2
  exit 1
fi
if [[ ! -f modules/ghostel-mls/ios/GhostelMLSNative.xcframework/Info.plist ]]; then
  node ../scripts/build-native-mls.cjs ios
fi
node node_modules/expo/bin/cli prebuild --platform ios --no-install
cd ios
pod install --clean-install
mkdir -p ../../.cache
project_backup="$(mktemp ../../.cache/ios-online-project.XXXXXX)"
cp ghostelapp.xcodeproj/project.pbxproj "$project_backup"
trap 'cp "$project_backup" ghostelapp.xcodeproj/project.pbxproj; rm -f "$project_backup"' EXIT
ruby -rxcodeproj -e '
  project = Xcodeproj::Project.open("ghostelapp.xcodeproj")
  app = project.targets.find { |t| t.name == "ghostelapp" } or abort "Missing app target"
  app.build_configurations.each do |c|
    c.build_settings["DEVELOPMENT_TEAM"] = ENV.fetch("GHOSTEL_IOS_TEAM")
    c.build_settings["CODE_SIGN_STYLE"] = "Automatic"
    c.build_settings["CODE_SIGN_IDENTITY"] = "Apple Development"
    c.build_settings.delete("PROVISIONING_PROFILE_SPECIFIER")
  end
  project.save
'
xcodebuild -jobs "${GHOSTEL_BUILD_JOBS:-8}" -workspace ghostelapp.xcworkspace -scheme ghostelapp \
  -configuration Release -sdk iphoneos -destination 'generic/platform=iOS' \
  -derivedDataPath ../../.cache/ios-online-device -allowProvisioningUpdates build
