# Public mobile beta — 2026-12-25

The owner authorized publishing Android downloads and an iOS public TestFlight beta. No PR was merged. Production changes in this release are limited to push compatibility and the download site; no user database migration or reset is involved.

## Push compatibility and audio

- VoIP registrations now carry `apns_environment` (`sandbox` or `production`). The backend persists the value and selects the corresponding APNs endpoint and credential. Registrations without that field keep the existing Sandbox configuration.
- Production APNs key `9KWQ46QF4Z` and Sandbox key `W2P78K4VT8` are restricted to `app.ghostel`. Both were configured in Firebase after the owner's explicit approval. The production key was also installed on the VPS through a systemd credential; private material is excluded from Git and build uploads.
- Backend backup: `/var/backups/ghostel/apns-production-20261225T180722Z`. Only `apns.py`, `fcm.py`, `server.py` and the additional production credential drop-in were deployed. Both configurations were checked as available; the legacy endpoint remains Sandbox. Public HTTPS API health returned 200 after restart.
- Removed unsupported critical-alert sound requests from FCM's iOS alert payloads. Normal alerts name the bundled `.wav` file. Incoming native iOS calls use the system CallKit ringtone.
- The shared and generated iOS WAV files contained UTF-8 replacement bytes in binary audio data. Restored them from the valid existing Android resources. `scripts/verify-mobile-sounds.py` now verifies PCM headers, non-silent samples, duration below 30 seconds, and identical native copies.
- Audio durations: message 0.57 s; notification 0.40 s; ringtone 4.80 s. Ringback MP3 decoded successfully (15.05 s). The Samsung's existing message, notification, call and full-screen call channels point to the matching sound resources; the active-call service channel is silent.

## Validation

23 focused backend unit tests passed in an isolated temporary directory on the VPS using its existing Python environment. No live database fixtures were used. Tests cover legacy and production endpoint/key selection, fail-closed missing credentials, alternating credential caching, registration persistence/forwarding, push privacy, and FCM payloads/sending. Frontend TypeScript validation and `git diff --check` passed. After configuring the Firebase APNs keys, FCM validation-only requests for both registered physical-device test accounts returned HTTP 200; this is not evidence of audible physical delivery.

The local website was built and its Android download targets were verified in the browser. The iOS section explains Apple's availability requirement and links to the Ghostel beta, rather than presenting a generic TestFlight installer as the Ghostel app.

## Release status

- Android: version 1.4.56, build 64, published on https://ghostel.app/#download. Direct APK: https://api.ghostel.app/downloads/Ghostel-Android-1.4.56-beta.64.apk (163,706,543 bytes). SHA-256: `8d36ff4b2b0767713bccdd72854a183c642a0da755827f39a1c532d0f48d47f9`.
- APK validation passed: production signing identity matches the existing EAS keystore, `debuggable=false`, all four ABIs contain native MLS, 16 KiB ZIP alignment passes, notification resources survive resource shrinking, and all six packaged WAV copies decode correctly. HTTPS download was independently hashed and matched. Public landing links were verified in the live browser. Site/Nginx backup: `/var/backups/ghostel/public-beta-64-20261225T212222Z`.
- Samsung smoke test passed using identical application content re-signed with the existing device test identity. Installed with `adb install -r`; account data retained, process survived startup, no fatal Java/JNI/native startup errors. This verifies release code/resources/R8 behavior, not an update from the device's test signing identity to the public production identity. Existing debug-signed test installs cannot directly update with the production-signed APK; do not uninstall them without a safe data/key migration plan.
- iOS: version 1.4.56, build 76; archive succeeded and its signature, production entitlement and audio resources were verified. The exact Metro input carries `apns_environment: 'production'`; recompiling it with the same Hermes compiler/options reproduced the archived bytecode byte-for-byte.
- Store IPA export succeeded after restoring an isolated local keychain from the existing distribution certificate. The signing certificate and team were unchanged. The final IPA was checked again: App Store profile, production APNs, build 76, matching audio resources. Temporary signing keychains were locked and removed from the user's keychain search list after export.
- Build 76 was successfully uploaded to App Store Connect through the existing EAS Submit API key. Submission ID: `e77a3f61-c842-44b0-8da3-fcf9cf2b6927`. EAS reported successful delivery. Apple finished processing build 1.4.56 (76), which reached `Ready to Submit`. It was then added to the external `Ghostel Testers` group and submitted for Beta App Review. The confirmation UI shows `Remove from Review` and the external group in the build’s three assigned groups. Automatically notify testers was enabled. Public availability remains subject to Apple approval.
- EAS's optional changelog argument was rejected as Enterprise-only. The ordinary submission succeeded without it; beta test notes were saved directly in App Store Connect, including the remaining intermittent audio setup issue. No plan upgrade or paid build was requested.

- TestFlight group: Ghostel Testers; invitation: https://testflight.apple.com/join/EWqn7svt. Build 76 is assigned to this group and has been submitted for review. The invitation does not by itself establish that Apple has approved the build.
- Dedicated, ordinary review accounts were created with mutual contact links; their credentials were submitted to Apple after explicit permission. They are separate from the owner's and physical-device test accounts. Private credential backups are outside the repository.

Physical call results and the remaining intermittent audio negotiation issue are recorded in [the physical test report](PHYSICAL_PUSH_CALLS_2026-12-25.md). A previous test had no media despite signaling; a retry passed. Do not describe this beta as fully stable or treat a compiled package as proof of physical audio delivery.
