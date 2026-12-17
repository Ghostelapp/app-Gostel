const fs = require('node:fs');
const path = require('node:path');
function nativeMLSConfig(config, env = process.env, moduleDir = path.resolve(__dirname, '../modules/ghostel-mls-experimental')) {
  const requested = env.EXPO_PUBLIC_GHOSTEL_NATIVE_MLS === '1';
  const staged = fs.existsSync(moduleDir);
  if (!requested && !staged) {
    // Clear stale opt-in metadata; ordinary releases use the existing WASM.
    if (config.extra?.nativeMLS) return { ...config, extra: { ...config.extra, nativeMLS: false, nativeMLSPlatform: undefined } };
    return config;
  }
  if (!requested || env.APP_VARIANT !== 'staging' || env.EXPO_PUBLIC_APP_VARIANT !== 'staging' ||
      config.extra?.appVariant !== 'staging' || config.ios?.bundleIdentifier !== 'app.ghostel.staging' ||
      config.android?.package !== 'app.ghostel.staging') {
    throw new Error('Native MLS is staging-only; remove the generated module in a clean production checkout.');
  }
  const platform = fs.readFileSync(path.join(moduleDir, '.native-mls-platform'), 'utf8').trim();
  if (!['ios', 'android'].includes(platform)) throw new Error('Invalid staged native MLS module.');
  const moduleConfig = JSON.parse(fs.readFileSync(path.join(moduleDir, 'expo-module.config.json'), 'utf8'));
  if (!Array.isArray(moduleConfig.platforms) || moduleConfig.platforms.length !== 1 ||
      moduleConfig.platforms[0] !== (platform === 'ios' ? 'apple' : 'android')) {
    throw new Error('Invalid native MLS module platform.');
  }
  return { ...config, extra: { ...config.extra, nativeMLS: true, nativeMLSPlatform: platform } };
}
module.exports = { nativeMLSConfig };
