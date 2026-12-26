// Runs before dependency installation/prebuild: CocoaPods needs the XCFramework
// already present when it discovers the local Expo module.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
if (process.env.EAS_BUILD === 'true') {
  const platform = process.env.EAS_BUILD_PLATFORM;
  if (!['ios', 'android'].includes(platform)) throw Error('Unknown EAS native MLS platform');
  const root = path.resolve(__dirname, '..');
  const cache = path.join(root, '.cache/eas-native-mls');
  const env = {
    ...process.env,
    CARGO_HOME: path.join(cache, 'cargo'),
    RUSTUP_HOME: path.join(cache, 'rustup'),
    CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || '4',
  };
  env.PATH = path.join(env.CARGO_HOME, 'bin') + path.delimiter + env.PATH;
  const run = (bin, args) => execFileSync(bin, args, { cwd: root, env, stdio: 'inherit' });
  fs.mkdirSync(cache, { recursive: true });
  const installer = path.join(cache, 'rustup-init.sh');
  run('curl', ['--proto', '=https', '--tlsv1.2', '-fsS', 'https://sh.rustup.rs', '-o', installer]);
  run('sh', [installer, '-y', '--profile', 'minimal', '--no-modify-path', '--default-toolchain', '1.101.0']);
  const targets = platform === 'ios'
    ? ['aarch64-apple-ios', 'aarch64-apple-ios-sim', 'x86_64-apple-ios']
    : ['aarch64-linux-android', 'armv7-linux-androideabi', 'i686-linux-android', 'x86_64-linux-android'];
  run('rustup', ['target', 'add', ...targets]);
  run(process.execPath, [path.join(root, 'scripts/build-native-mls.cjs'), platform]);
}
