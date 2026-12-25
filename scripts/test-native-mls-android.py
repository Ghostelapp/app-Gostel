#!/usr/bin/env python3
"""Run the offline JNI test APK, using synthetic data in its own sandbox only.
Does not read or change Ghostel accounts, vaults, permissions or lock settings.
--lock turns the screen off; it never unlocks the phone or changes credentials.
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import time

parser = argparse.ArgumentParser()
parser.add_argument('--serial', default=os.environ.get('GHOSTEL_ANDROID_SERIAL'))
parser.add_argument('--lock', action='store_true')
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent
sdk = Path(os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT') or Path.home() / 'Library/Android/sdk')
adb = str(sdk / 'platform-tools/adb')
output = root / 'frontend/modules/ghostel-mls/android/build/outputs/apk/androidTest/debug'
metadata = json.loads((output / 'output-metadata.json').read_text())
if metadata.get('applicationId') != 'app.ghostel.mls.check':
    raise SystemExit('Refusing to install a non-test application')
elements = metadata['elements']
if len(elements) != 1:
    raise SystemExit('Expected one test APK; build :ghostel-mls:assembleDebugAndroidTest first')
apk = output / elements[0]['outputFile']
inventory = subprocess.check_output([adb, 'devices'], text=True)
devices = re.findall(r'^(\S+)\s+device$', inventory, re.M)
serial = args.serial or (devices[0] if len(devices) == 1 else None)
if not serial or serial not in devices:
    raise SystemExit('Connect one Android, enable USB debugging and approve this Mac; use --serial for multiple devices')

def command(*values):
    return subprocess.check_output([adb, '-s', serial, *values], text=True, stderr=subprocess.STDOUT, timeout=120)

command('install', '-r', str(apk))
print('Installed isolated JNI test APK; running synthetic exchange', flush=True)

def run():
    text = command('shell', 'am', 'instrument', '-w', 'app.ghostel.mls.check/app.ghostel.mls.NativeMLSCheckInstrumentation')
    result = dict(re.findall(r'^INSTRUMENTATION_RESULT: ([^=]+)=(.*)$', text, re.M))
    if result.get('status') != 'PASS' or result.get('engine') != 'native-jni':
        raise RuntimeError('Native JNI check failed: ' + json.dumps(result))
    return result

first = run()
was_awake = 'mWakefulness=Awake' in command('shell', 'dumpsys', 'power')
try:
    if args.lock:
        command('shell', 'input', 'keyevent', 'KEYCODE_SLEEP')
        time.sleep(2)
    second = run()
finally:
    if args.lock and was_awake:
        # Restore the display, leaving the keyguard in place for the user.
        command('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP')
if int(second['persistedRuns']) != int(first['persistedRuns']) + 1 or second['pid'] == first['pid']:
    raise RuntimeError('Expected retained identity/state in a new instrumentation process')
locked = second.get('deviceLockedAtStart') == 'true' and second.get('deviceLockedAtEnd') == 'true'
if args.lock and not locked:
    raise RuntimeError('JNI exchange passed, but the phone did not lock; lock it manually and rerun')
print(json.dumps({'status': 'PASS', 'platform': 'android-device', 'engine': 'native-jni',
                  'bytes': int(second['bytes']), 'persistedRuns': int(second['persistedRuns']),
                  'processRestart': True, 'deviceLocked': locked}))
