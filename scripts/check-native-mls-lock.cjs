// Native and shipped WASM must use the same locked third-party dependency graph.
const fs = require('node:fs');
const path = require('node:path');
function packages(file) {
  return fs.readFileSync(file, 'utf8').split('[[package]]').slice(1).map(block => {
    const field = name => block.match(new RegExp(`^${name} = "([^"]+)"`, 'm'))?.[1] || '';
    return [field('name'), field('version'), field('source'), field('checksum')];
  });
}
function check(root = path.resolve(__dirname, '..')) {
  const core = packages(path.join(root, 'crypto/ghostel-mls/Cargo.lock'));
  const native = packages(path.join(root, 'crypto/ghostel-mls-native/Cargo.lock'));
  const wrappers = native.filter(p => p[0] === 'ghostel-mls-native');
  const canonical = entries => JSON.stringify(entries.map(p => JSON.stringify(p)).sort());
  if (wrappers.length !== 1 || wrappers[0][2] || canonical(core) !== canonical(native.filter(p => p[0] !== 'ghostel-mls-native'))) {
    throw Error('Native MLS lock differs from the WASM core. Review dependencies, notices and compatibility before updating both lockfiles.');
  }
}
if (require.main === module) { check(); console.log('Native/WASM locked dependency versions and checksums match'); }
module.exports = { check };
