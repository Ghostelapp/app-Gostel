// Local-only, opt-in adapter assembly. Never downloads binaries or modifies
// tracked native projects. Use a disposable staging checkout.
const fs = require('node:fs');
const path = require('node:path');
const repo = path.resolve(__dirname, '..');
const source = path.join(repo, 'crypto/ghostel-mls-native');
const destination = path.join(repo, 'frontend/modules/ghostel-mls-experimental');

function stageModule(platform, artifact, dest = destination) {
  if (!['ios', 'android'].includes(platform)) throw new Error('Platform must be ios or android');
  if (fs.existsSync(dest)) throw new Error('Destination exists; use a fresh staging checkout');
  const input = path.resolve(artifact);
  const supportedABIs = ['arm64-v8a', 'armeabi-v7a', 'x86_64', 'x86'];
  let abis = [];
  if (platform === 'ios') {
    if (!fs.statSync(input).isDirectory() || !fs.existsSync(path.join(input, 'Info.plist'))) {
      throw new Error('Pass the built GhostelMLSNative.xcframework directory');
    }
  } else {
    abis = supportedABIs.filter(abi => {
      const file = path.join(input, abi, 'libghostel_mls_jni.so');
      return fs.existsSync(file) && fs.statSync(file).isFile();
    });
    if (!abis.length) throw new Error('Pass the jniLibs directory containing ABI subdirectories and libghostel_mls_jni.so');
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const temp = fs.mkdtempSync(path.join(path.dirname(dest), '.ghostel-mls-stage-'));
  try {
    const copy = (from, to) => {
      const target = path.join(temp, to);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.cpSync(from, target, { recursive: true });
    };
    const json = (file, value) => fs.writeFileSync(path.join(temp, file), JSON.stringify(value, null, 2) + '\n');
    json('package.json', { name: 'ghostel-mls-experimental', version: '0.1.0', private: true });
    if (platform === 'ios') {
      copy(path.join(source, 'expo-module/ios'), 'ios');
      copy(path.join(source, 'ios/GhostelMLSBridge.swift'), 'ios/GhostelMLSBridge.swift');
      copy(input, 'ios/GhostelMLSNative.xcframework');
      json('expo-module.config.json', { platforms: ['apple'], apple: { modules: ['GhostelMlsExperimentalModule'] } });
    } else {
      const src = path.join(source, 'expo-module/android');
      for (const file of ['build.gradle', 'consumer-rules.pro']) copy(path.join(src, file), 'android/' + file);
      copy(path.join(src, 'AndroidManifest.xml'), 'android/src/main/AndroidManifest.xml');
      for (const [from, file] of [[src, 'GhostelMlsExperimentalModule.kt'], [path.join(source, 'android'), 'NativeMls.kt']]) {
        copy(path.join(from, file), 'android/src/main/java/app/ghostel/mls/' + file);
      }
      for (const abi of abis) copy(path.join(input, abi, 'libghostel_mls_jni.so'), 'android/src/main/jniLibs/' + abi + '/libghostel_mls_jni.so');
      json('expo-module.config.json', { platforms: ['android'], android: { modules: ['app.ghostel.mls.GhostelMlsExperimentalModule'] } });
    }
    fs.writeFileSync(path.join(temp, '.native-mls-platform'), platform + '\n');
    if (fs.existsSync(dest)) throw new Error('Destination was created concurrently');
    fs.renameSync(temp, dest);
    return { platform, abis };
  } finally {
    if (fs.existsSync(temp)) fs.rmSync(temp, { recursive: true, force: true });
  }
}
if (require.main === module) {
  const [, , platform, artifact] = process.argv;
  if (!artifact || process.argv.length !== 4) {
    console.error('Usage: node scripts/stage-native-mls-module.cjs <ios|android> <artifact-directory>');
    process.exitCode = 1;
  } else {
    try { console.log('Staged experimental native MLS:', stageModule(platform, artifact)); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
module.exports = { stageModule };
