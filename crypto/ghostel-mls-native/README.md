# Native MLS transport — stage 1 (experimental)

This standalone crate and mobile adapters are intentionally not autolinked into the production app. They reuse the existing Rust OpenMLS engine and JSON boundary, not a second cryptographic implementation. They do not change the protocol, storage format, device identity, existing WASM, server flags or call flow. No fallback to legacy encryption is added. Stage 2 adds an explicit, local-only Expo staging adapter; see [native MLS staging instructions](../../docs/security/NATIVE_MLS_STAGING_PL.md).

## Verify on a development machine
Requires Rust 1.91+ (same as the pinned core; use the version tested by that core). From the repository root:

    cargo test --locked --manifest-path crypto/ghostel-mls-native/Cargo.toml

The tests use only synthetic data and exercise C ABI ownership, rejection, and sealed-state round trips between the existing Rust bridge and the native boundary. They do not test WASM/mobile interoperability yet. The copied lockfile pins the same dependency versions as the existing core; verify it with --locked, never silently resolve a different dependency graph.

### iOS prototype (Mac, Xcode)
From repository root:

    rustup target add aarch64-apple-ios aarch64-apple-ios-sim
    cargo build --locked --release --target aarch64-apple-ios --manifest-path crypto/ghostel-mls-native/Cargo.toml
    cargo build --locked --release --target aarch64-apple-ios-sim --manifest-path crypto/ghostel-mls-native/Cargo.toml
    cd crypto/ghostel-mls-native
    xcodebuild -create-xcframework -library target/aarch64-apple-ios/release/libghostel_mls_native.a -headers include -library target/aarch64-apple-ios-sim/release/libghostel_mls_native.a -headers include -output GhostelMLSNative.xcframework

This produces device and Apple Silicon simulator slices, not an app archive. Add an Intel simulator slice if needed. The Swift adapter is a standalone wrapper example, not yet linked or registered as a React Native module.

### Android prototype
With Android NDK, CMake and cargo-ndk installed, from repository root:

    cd crypto/ghostel-mls-native
    cargo ndk -t arm64-v8a -p 24 build --locked --release
    cmake -S android -B android/build-arm64 -DCMAKE_TOOLCHAIN_FILE="$ANDROID_NDK_HOME/build/cmake/android.toolchain.cmake" -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-24 -DGHOSTEL_MLS_ARCHIVE="$PWD/target/aarch64-linux-android/release/libghostel_mls_native.a"
    cmake --build android/build-arm64

Repeat for the app's supported ABIs and minSdk. The JNI library and Kotlin wrapper are not yet packaged into the app. Preserve JNI class and method names when enabling R8. Validate release linking and 16 KiB page support on relevant devices before integrating.

## Required next stages (release gates)
1. Compile and test all native artifacts; verify Rust lock and notices/license inventory against the exact linked artifacts. Reuse existing OpenMLS notices.
2. Validate the experimental SDK 54 local Expo Modules API wrappers added in stage 2: autolinking, background execution, explicit transport selection and fail-closed behavior on physical devices. Do not retry with another engine after a failed state mutation.
3. Keep the existing SQLite/SecureStore snapshot/outbox transaction and account-binding checks. Do not create a replacement device identity, change storage, or publish output before the durable commit.
4. Validate WASM/native interoperability both ways (same sealed snapshot, key package, welcome, commit, message send/receive, restart, concurrent requests, rejection, retry, downgrade). Validate on physical iOS/Android; include lock screen, app termination, low memory and Unicode/large payloads. Audit FFI allocator ownership and secret copies; this layer does not promise complete memory zeroization.
5. Native calling is a separate workstream: WebRTC/CallKit/PushKit already use native libraries; first validate current root CallEngineProvider on devices, then move call lifecycle ownership and buffering to Swift/Kotlin as needed. Preserve authenticated signaling, session IDs, idempotency, TURN and E2EE; never confuse MLS message encryption with media encryption.
6. Obtain independent security review and user approval before enabling native mode, enabling MLS server-side, merging or releasing.

This is unvalidated scaffold code, not a production-ready migration. No deployment or application build is triggered. Xcode and Android builds are required before integrating.
