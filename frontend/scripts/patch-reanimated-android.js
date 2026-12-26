const fs = require('fs');
const path = require('path');

const packagePath = require.resolve('react-native-reanimated/package.json');
const version = JSON.parse(fs.readFileSync(packagePath, 'utf8')).version;
if (version !== '4.1.7') {
  console.log(`[patch-reanimated-android] Version ${version}: patch not applicable`);
  process.exit(0);
}
const target = path.join(path.dirname(packagePath), 'android', 'CMakeLists.txt');
const original = fs.readFileSync(target, 'utf8');
const replacement = 'find_package(react-native-worklets REQUIRED CONFIG)\n\nadd_library(worklets ALIAS react-native-worklets::worklets)';
if (original.includes(replacement)) {
  console.log('[patch-reanimated-android] Prefab Worklets target already configured');
  process.exit(0);
}
const legacy = /add_library\(worklets SHARED IMPORTED\)\r?\n\r?\nset_target_properties\(\r?\n  worklets\r?\n  PROPERTIES\r?\n    IMPORTED_LOCATION\r?\n    "\$\{REACT_NATIVE_WORKLETS_DIR\}\/android\/build\/intermediates\/cmake\/\$\{BUILD_TYPE\}\/obj\/\$\{ANDROID_ABI\}\/libworklets\.so"\r?\n\)/;
if (!legacy.test(original)) {
  throw new Error('Unrecognized Reanimated 4.1.7 CMake configuration; refusing to alter it');
}
fs.writeFileSync(target, original.replace(legacy, replacement));
console.log('[patch-reanimated-android] Linked Worklets through its exported Prefab target');
