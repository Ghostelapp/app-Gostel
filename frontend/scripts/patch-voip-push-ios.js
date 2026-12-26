/** Keep PushKit's registry alive for asynchronous registration and delivery. */
const fs = require('fs');
const path = require('path');

function patchVoipPushIos(source) {
  const marker = '// Ghostel: retain the PushKit registry for the app lifetime.';
  if (source.includes(marker)) return source;
  const state = 'static bool _isVoipRegistered = NO;';
  const allocation = 'PKPushRegistry * voipRegistry = [[PKPushRegistry alloc] initWithQueue: mainQueue];';
  if (!source.includes(state) || !source.includes(allocation)) {
    throw new Error('PushKit registration changed; review the registry lifetime patch');
  }
  return source
    .replace(state, `${marker}\nstatic PKPushRegistry *voipRegistry = nil;\n${state}`)
    .replace(allocation, 'voipRegistry = [[PKPushRegistry alloc] initWithQueue: mainQueue];');
}

if (require.main === module) {
  const target = path.join(__dirname, '../node_modules/react-native-voip-push-notification/ios/RNVoipPushNotification/RNVoipPushNotificationManager.m');
  fs.writeFileSync(target, patchVoipPushIos(fs.readFileSync(target, 'utf8')));
  console.log('[patch-voip-push-ios] PushKit registry lifetime patch applied');
}
module.exports = { patchVoipPushIos };
