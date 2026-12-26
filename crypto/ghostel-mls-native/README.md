# Native MLS runtime

Mobile uses the existing Rust/OpenMLS engine through the local Expo module
`frontend/modules/ghostel-mls`: Swift/C ABI on iOS, Kotlin/JNI/C ABI on Android.
`RuntimeHost.tsx` installs this transport without creating a WebView or loading
WASM. Browser/desktop web builds retain `RuntimeHost.web.tsx` and their Worker.

The protocol, sealed snapshot, device identity, encrypted SQLite/SecureStore
vault, durable outbox and account binding remain the responsibility of the
existing engine/client. A failed native request is never retried with WASM.
Requests are serialized, bounded to 16 pending jobs and subject to a 30-second
deadline. ABI mismatch, boundary failure, timeout or host disposal closes the
transport; late output is discarded. Rust's structured protocol errors remain
ordinary responses and do not poison the transport. A host timeout cannot
cancel an already-running native computation, which has no disk/network access.

## Build

Run from the repository root with Rust/rustup on PATH. The current verified
toolchain is Rust 1.101.0; dependencies are pinned by `Cargo.lock` and built with
`--locked`. The native lock graph adds only this local wrapper to the core's
locked dependency inventory. Distributed notices reuse
`crypto/ghostel-mls/THIRD_PARTY_NOTICES.md` and the app's existing license screen.

For iOS, install Xcode and these Rust targets, then build:

```sh
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
node scripts/build-native-mls.cjs ios
```

This creates an ignored XCFramework in the local module containing an ARM64
device slice and a universal ARM64/x86_64 simulator slice. Build it **before**
`pod install`. Normal `npm run ios` and `npm run ios:prebuild` build it first.
Native artifacts must be rebuilt whenever Rust sources or lockfiles change.

For Android, install JDK 17, Android SDK, NDK 27.1.12297006 and CMake 3.22.1:

```sh
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
node scripts/build-native-mls.cjs android
# A smaller local device build can target only the required ABIs:
node scripts/build-native-mls.cjs android arm64-v8a
cd frontend/android
bash gradlew :app:assembleInternal -PreactNativeArchitectures=arm64-v8a
```

Set `ANDROID_HOME` (or `ANDROID_SDK_ROOT`), `ANDROID_NDK_HOME` and `CMAKE` for
non-default SDK locations/versions. JNI libraries are generated into ignored
`android/src/main/jniLibs/<abi>` directories. Gradle rejects missing libraries
for requested `reactNativeArchitectures`. The JNI library uses 16 KiB ELF load
alignment. `internal` is a standalone local QA build signed with the local debug
key; release builds continue to require release signing.

`npm run android` builds all native ABIs first. EAS's pre-install hook builds
native artifacts before prebuild/CocoaPods, installing an isolated Rust 1.101.0
toolchain in the build cache. This hook requires the same NDK/CMake installation
on the EAS worker. It does not submit or publish an app.

## Verification

```sh
cargo test --locked --manifest-path crypto/ghostel-mls-native/Cargo.toml
node scripts/build-native-mls.cjs host
node --test tests/mls-native-interop.cjs
node --experimental-strip-types --test frontend/tests/native-mls.test.mjs tests/mls-native-vault.cjs
bash scripts/build-mls-staging-ios.sh
python3 scripts/test-mls-staging-ios.py
```

The simulator diagnostic expects a simulator named `Ghostel MLS Staging`.
For a signed development build on a phone, use
`GHOSTEL_IOS_TEAM=<development-team> bash scripts/build-mls-staging-ios.sh device`.
This uses Xcode's connected developer account to manage the staging development
profile. It builds `app.ghostel.staging` locally without uploading or submitting
the app. Provisioning requires a valid development identity and registered device.

The host interop harness uses the actual C ABI and checked-in WASM, synthetic
identities and no server: identity/sealed-state migration both ways, key package,
welcome, Unicode messages, commit handling and process restart. It is not a
physical-device test. The iOS diagnostic checks native execution and the real
platform vault across app termination/relaunch on the dedicated staging
simulator. It must report `engine: native`.

For an offline Android JNI check on a connected device, build the separate test
APK and run it twice with retained synthetic state:

```sh
cd frontend/android
bash gradlew :ghostel-mls:assembleDebugAndroidTest -PreactNativeArchitectures=arm64-v8a
cd ../..
python3 scripts/test-native-mls-android.py
python3 scripts/test-native-mls-android.py --lock
```

The runner installs only `app.ghostel.mls.check`. It invokes the actual Kotlin/JNI
boundary with a 56 KB Unicode message in each direction and checks retained
identity/state across new instrumentation processes. Its private fixture stores
synthetic test keys only; it does not access Ghostel accounts or validate the
production Android secure vault or Expo/JS layer. `--lock` turns the screen off
and requires Android's keyguard API to confirm that the device stayed locked.
It restores the display when appropriate without unlocking or changing lock
settings. This is a native engine test, not a voice-call or push-delivery test.

Physical iOS/Android, lock-screen operation, low-memory behavior, production
signing and independent security review remain release checks. Managed runtime
strings and temporary copies prevent promising complete memory zeroization;
the Rust response allocation and adapter-owned byte buffers are cleared.
Do not reset a vault to recover from an error. Reverting code requires rebuilding
the previous app with the same application ID, device identity and vault. MLS
server flags and production publication remain separate, approved operations.
