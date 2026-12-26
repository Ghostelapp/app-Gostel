#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../frontend"
target="${1:-simulator}"
if [[ "$target" != simulator && "$target" != device ]]; then
  echo 'Usage: build-mls-staging-ios.sh [simulator|device]' >&2; exit 1
fi
if [[ "$target" == device ]]; then
  : "${GHOSTEL_IOS_TEAM:?Set the development team for the staging app}"
fi
export EXPO_NO_DOTENV=1 APP_VARIANT=staging EXPO_PUBLIC_APP_VARIANT=staging EXPO_STAGING_NO_PUSH=1
export EXPO_PUBLIC_MLS_SELF_TEST=1 EXPO_PUBLIC_MLS_REQUIRE_FOR_MESSAGES=1
export METRO_CACHE_ROOT="$PWD/.metro-cache/staging"
export EXPO_USE_COMMUNITY_AUTOLINKING=1 EXPO_USE_JSC_IOS=1
export EXPO_PUBLIC_BACKEND_URL="${EXPO_PUBLIC_BACKEND_URL:-http://127.0.0.1:18794}"
node ../scripts/build-native-mls.cjs ios
# Do not overwrite an existing native project from another app variant.
if [[ -d ios && ! -d ios/GhostelStaging.xcodeproj ]]; then
  echo 'Move the existing generated frontend/ios project aside before building staging.' >&2
  exit 1
fi
node node_modules/expo/bin/cli prebuild --platform ios --no-install
cd ios
pod install --clean-install
if [[ "$target" == device ]]; then
  # Configure only the isolated app target; Pods retain their own signing settings.
  mkdir -p ../../.cache
  project_backup="$(mktemp ../../.cache/mls-staging-project.XXXXXX)"
  cp GhostelStaging.xcodeproj/project.pbxproj "$project_backup"
  trap 'cp "$project_backup" GhostelStaging.xcodeproj/project.pbxproj; rm -f "$project_backup"' EXIT
  ruby -rxcodeproj -e '
    project = Xcodeproj::Project.open("GhostelStaging.xcodeproj")
    app = project.targets.find { |t| t.name == "GhostelStaging" } or abort "Missing staging app target"
    app.build_configurations.each do |c|
      c.build_settings["DEVELOPMENT_TEAM"] = ENV.fetch("GHOSTEL_IOS_TEAM")
      c.build_settings["CODE_SIGN_STYLE"] = "Automatic"
      c.build_settings["CODE_SIGN_IDENTITY"] = "Apple Development"
      c.build_settings.delete("PROVISIONING_PROFILE_SPECIFIER")
    end
    project.save
  '
  xcodebuild -jobs "${GHOSTEL_BUILD_JOBS:-4}" -workspace GhostelStaging.xcworkspace -scheme GhostelStaging \
    -configuration Release -sdk iphoneos -destination 'generic/platform=iOS' \
    -derivedDataPath ../../.cache/mls-staging-ios-device -allowProvisioningUpdates build
  exit
fi
xcodebuild -jobs "${GHOSTEL_BUILD_JOBS:-4}" -workspace GhostelStaging.xcworkspace -scheme GhostelStaging \
  -configuration Release -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath ../../.cache/mls-staging-ios CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- ONLY_ACTIVE_ARCH=YES ARCHS="$(uname -m)" build
