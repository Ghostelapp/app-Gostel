#!/usr/bin/env node
// Build the same locked Rust engine used by WASM, then package the mobile ABI.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const crate = path.join(root, 'crypto/ghostel-mls-native');
const moduleDir = path.join(root, 'frontend/modules/ghostel-mls');
const work = path.join(moduleDir, '.build');
const targetDir = path.join(crate, 'target');
const env = { ...process.env, CARGO_TARGET_DIR: targetDir };
// WASM's getrandom backend flag must never leak into a native build.
delete env.RUSTFLAGS;
delete env.CARGO_ENCODED_RUSTFLAGS;
function run(bin, args, extra = {}) {
  execFileSync(bin, args, { cwd: root, env: { ...env, ...extra }, stdio: 'inherit' });
}
function build(target, extra = {}) {
  run('cargo', ['build', '--locked', '--release', '--manifest-path', path.join(crate, 'Cargo.toml'), '--target', target], extra);
  return path.join(targetDir, target, 'release/libghostel_mls_native.a');
}
const abis = {
  'arm64-v8a': ['aarch64-linux-android', 'aarch64-linux-android'],
  'armeabi-v7a': ['armv7-linux-androideabi', 'armv7a-linux-androideabi'],
  x86: ['i686-linux-android', 'i686-linux-android'],
  x86_64: ['x86_64-linux-android', 'x86_64-linux-android'],
};
function android(requested) {
  const selected = requested ? requested.split(',') : Object.keys(abis);
  for (const abi of selected) if (!abis[abi]) throw Error(`Unsupported Android ABI: ${abi}`);
  const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT || path.join(os.homedir(), 'Library/Android/sdk');
  const ndk = env.ANDROID_NDK_HOME || path.join(sdk, 'ndk/27.1.12297006');
  const host = process.platform === 'darwin' ? 'darwin-x86_64' : 'linux-x86_64';
  const bin = path.join(ndk, 'toolchains/llvm/prebuilt', host, 'bin');
  const cmake = env.CMAKE || path.join(sdk, 'cmake/3.22.1/bin/cmake');
  for (const abi of selected) {
    const [target, clang] = abis[abi];
    const cc = path.join(bin, `${clang}24-clang`);
    if (!fs.existsSync(cc)) throw Error(`Install Android NDK 27.1.12297006 or set ANDROID_NDK_HOME; missing ${cc}`);
    const extra = {
      [`CARGO_TARGET_${target.replaceAll('-', '_').toUpperCase()}_LINKER`]: cc,
      [`CC_${target.replaceAll('-', '_')}`]: cc,
      [`AR_${target.replaceAll('-', '_')}`]: path.join(bin, 'llvm-ar'),
    };
    const archive = build(target, extra);
    const dest = path.join(work, 'android', abi);
    run(cmake, ['-S', path.join(crate, 'android'), '-B', dest,
      `-DCMAKE_TOOLCHAIN_FILE=${ndk}/build/cmake/android.toolchain.cmake`,
      `-DCMAKE_MAKE_PROGRAM=${path.dirname(cmake)}/ninja`, '-G', 'Ninja',
      `-DANDROID_ABI=${abi}`, '-DANDROID_PLATFORM=android-24',
      '-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON', '-DCMAKE_BUILD_TYPE=Release',
      `-DGHOSTEL_MLS_ARCHIVE=${archive}`]);
    run(cmake, ['--build', dest, '--parallel', '4']);
    const packaged = path.join(moduleDir, 'android/src/main/jniLibs', abi);
    fs.mkdirSync(packaged, { recursive: true });
    fs.copyFileSync(path.join(dest, 'libghostel_mls_jni.so'), path.join(packaged, 'libghostel_mls_jni.so.tmp'));
    fs.renameSync(path.join(packaged, 'libghostel_mls_jni.so.tmp'), path.join(packaged, 'libghostel_mls_jni.so'));
    console.log(`Packaged GhostelMLS for Android ${abi}`);
  }
}
function ios() {
  if (process.platform !== 'darwin') throw Error('iOS libraries require macOS and Xcode');
  const device = build('aarch64-apple-ios', { IPHONEOS_DEPLOYMENT_TARGET: '15.1' });
  const armSim = build('aarch64-apple-ios-sim', { IPHONEOS_DEPLOYMENT_TARGET: '15.1' });
  const intelSim = build('x86_64-apple-ios', { IPHONEOS_DEPLOYMENT_TARGET: '15.1' });
  const simulator = path.join(work, 'ios-simulator/libghostel_mls_native.a');
  fs.mkdirSync(path.dirname(simulator), { recursive: true });
  run('xcrun', ['lipo', '-create', armSim, intelSim, '-output', simulator]);
  const output = path.join(work, 'GhostelMLSNative.xcframework');
  fs.rmSync(output, { recursive: true, force: true });
  run('xcodebuild', ['-create-xcframework', '-library', device, '-headers', path.join(crate, 'include'),
    '-library', simulator, '-headers', path.join(crate, 'include'), '-output', output]);
  const dest = path.join(moduleDir, 'ios/GhostelMLSNative.xcframework');
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(output, dest, { recursive: true });
  console.log('Packaged GhostelMLS for iOS devices and Intel/Apple Silicon simulators');
}
try {
  require('./check-native-mls-lock.cjs').check(root);
  fs.mkdirSync(work, { recursive: true });
  const platform = process.argv[2];
  if (platform === 'android') android(process.argv[3]);
  else if (platform === 'ios') ios();
  else if (platform === 'host') run('cargo', ['build', '--locked', '--release', '--manifest-path', path.join(crate, 'Cargo.toml'), '--example', 'interop']);
  else throw Error('Usage: node scripts/build-native-mls.cjs <ios|android [arm64-v8a,x86_64,...]|host>');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
