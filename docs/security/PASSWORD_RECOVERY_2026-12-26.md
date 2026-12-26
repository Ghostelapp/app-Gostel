# Password recovery and password changes

Status: deployed to production after the owner explicitly approved the Resend key, API/website rollout and one test email. New signed mobile releases are not part of this deployment.

## Behavior

- `POST /api/auth/request-password-reset` (alias `/forgot-password`) accepts an account email and returns the same 202 response for existing and absent accounts.
- Email links use a random 256-bit token in the URL fragment. Mongo stores only its SHA-256 digest, a 15-minute expiry and the account credential version. The web page removes the fragment from browser history and excludes support/analytics widgets on that route. Opening a link does not change a password; the user must submit the form.
- `POST /api/auth/reset-password` atomically changes the password only while the link's credential version remains current. A successful reset invalidates all links issued for that earlier version. Concurrent submissions have one winner. Enabled authenticator 2FA remains required and is never disabled.
- `POST /api/auth/change-password` requires a valid session, the current password and, if enabled, an authenticator code. New passwords need 8 characters and at most 72 UTF-8 bytes, matching bcrypt's effective input limit.
- Every successful password change increments `users.auth_version` atomically with the password hash. HTTP tokens, persisted WebSocket sessions, website access cookies and website refresh cookies must match that version. Legacy sessions default to version zero until the first change. A cleanup failure cannot restore an older session.
- Old server push registrations are removed. A new login registers the device again. Messages, MLS state, public device keys and locally stored private encryption keys are not deleted or regenerated. A password reset cannot recover keys lost from a device.
- The bootstrap administrator password seeds a new account only; it no longer overwrites a password chosen by the administrator at service startup.

## User interfaces and source

- Mobile: login → Forgot password; profile/security → Change password. New screens have Polish, English and German copy. Reset emails finish at `https://ghostel.app/reset-password` and then the user signs into the app again.
- Website: `/forgot-password`, `/reset-password`, account → `/change-password`. Polish, English, German, French and Spanish copy.
- Mobile/API source: `/Users/patrykslonecki/ghostel-native-mls` (existing native worktree).
- Durable website checkout: `/Users/patrykslonecki/ghostel-website-password-recovery`; the existing working build directory remains `/private/tmp/ghostel-web-deploy`.
- Prepared server/static files and hashes: `artifacts/password-recovery/manifest.json`. No credentials are included.
- Existing public Android build 64 and TestFlight build 76 do not yet contain these new mobile screens. Publishing updated mobile binaries is a separate release step. The website can provide recovery for accounts used by existing app binaries after server deployment.

The website uses the signed-in administrator’s upstream session for admin API actions, rather than reauthenticating with the old bootstrap password. That upstream token is encrypted at rest using Fernet and a domain-separated key from the existing random website signing secret; it is never returned to the browser. Request-local context prevents cross-user delegation. An upstream 401 never falls back to the bootstrap administrator identity. An administrator signs in again after resetting a password.

## Delivery and server configuration

Resend domain `ghostel.app` is Verified. The key **Ghostel password recovery**, permission **Sending access**, domain **ghostel.app**, was created in the prepared form and saved directly to a private 0600 local file, then installed as a systemd credential on the VPS. Existing CryptoSight keys must remain untouched.

API settings:

```
RESEND_API_KEY_PATH=/run/credentials/ghostel-api.service/ghostel-resend.key
RESEND_FROM=Ghostel <noreply@ghostel.app>
PASSWORD_RESET_URL=https://ghostel.app/reset-password
AUTH_STATE_KEY_PATH=/run/credentials/ghostel-api.service/ghostel-auth-state.key
```

Website service settings:

```
AUTH_STATE_KEY_PATH=/run/credentials/ghostel-website.service/ghostel-auth-state.key
GHOSTEL_AUTH_STATE_URL=http://127.0.0.1:8100/api/internal/auth-version
```

Use systemd `LoadCredential` for root-owned 0600 source files. The auth-state credential is a separate random server-only secret, scoped to reading a user's credential-version number. It is not a user JWT or an administrator password. The website receives no access to the core MongoDB database. Before starting the updated API, add `location ^~ /api/internal/ { return 404; }` to the public API nginx vhost; localhost service-to-service requests bypass nginx. The backend still requires this dedicated secret and exposes only `auth_version`.

Resend requests use a fixed HTTPS endpoint, a 15-second timeout, one retry for transient failures and the same idempotency key and payload on retry. Do not enable click tracking on password-reset emails. Tokens, credentials, recipient addresses and provider response bodies must not enter logs. Invalid/unconfigured email service returns a uniform 503 before account lookup; a provider delivery failure is logged without account/token details.

## Reviewed rollout procedure

1. Recheck the hashes below; abort on drift. Back up changed service files, nginx config, drop-ins and the current static website under `/var/backups/ghostel/`. Existing account collections remain in place; make an authenticated database backup using existing server credentials.
2. With action-time approval, create the scoped Resend key and save it directly to a private 0600 local file; never paste it into chat. Transfer it securely to a root-owned credential file on the VPS. Generate a separate auth-state secret on the VPS.
3. Prepare the two systemd drop-ins and nginx internal-route block, then validate `nginx -t`. Compile Python sources inside the existing service virtualenvs; do not install test dependencies there.
4. Install `api/server.py`, `api/password_recovery.py`, and the three website backend files from the manifest. Reload nginx/systemd and restart the API before the website. Perform local API health and authenticated auth-state checks (including denial without the secret). Restart the website and check health/cookie login. A short service restart may interrupt live calls.
5. Publish the prepared landing build only after both services pass health checks. Keep the existing Android download links and TestFlight invitation.
6. Run a reset/change/relogin test on a dedicated test account; never change the owner's or a real user's password. Send one delivery-test email only to a recipient explicitly approved by the owner. Confirm the provider accepted it and ask the recipient to confirm receipt; provider acceptance alone is not inbox delivery.
7. Release updated mobile binaries only with the owner's approval; do not merge the PR. Keep the current TestFlight review intact unless the owner approves a new submission.

Baseline production SHA-256:

```
/opt/ghostel/api/server.py          f267869720fe4dd3d745afc94c155cdd651f60e9ae865460c7f10e48610d6f6b
/opt/ghostel/website/server.py      3378d4ec287fb6ff4fcbf66530536e94939eff83a1d2ef2b8bdb0108c5aa1f6c
/opt/ghostel/website/auth_utils.py  be4c817c94ced5d9a6431bbb25431ddf3cbadd42e9bd2098f668e522c8af3023
/opt/ghostel/website/ghostel_client.py 7af4009eed5fbfd3398b2f53c7d77322cddb77a47156a2217ba5c7e1468c7241
```

### Rollback constraint

Before any password has changed, service files and static assets may be restored from backup. Once this feature has changed a password, **do not restore code that ignores credential versions**: it could accept old JWTs/cookies again. Keep the new auth guards, disable recovery/change entry points if needed and fix forward. Never restore an older users collection over live account/password changes.

## Validation

- 25 isolated backend/website tests passed on Python 3.12 with in-memory Mongo; no production DB or email calls. Includes hashing-only token storage, expiry, replay, concurrent links, current-password verification, TOTP, per-link attempt limits across client IPs, byte limits, account-enumeration response, Resend retry/idempotency, HTTP/WS revocation, fresh-login race, administrator restart behavior, website access/refresh revocation, reauthentication account binding and server-credential scope, encrypted administrator delegation after password changes, rejection without fallback on upstream 401, and request isolation between concurrent administrators.
- 51 offline Python security/call regression tests passed.
- 34 selected Node security/config/call regression tests passed.
- Mobile TypeScript check passed. iOS JavaScript export (3677 modules) and Android Hermes export (3674 modules) passed; these are not newly signed IPA/APK files. Expo reported a pre-existing missing root `google-services.json` metadata reference; native Firebase configuration is separate.
- Production website build passed. Local browser inspection confirmed both forms, fragment removal and invalid-link behavior; no real password was entered or changed through the browser.

Additional test packages are listed in `backend/requirements-password-tests.txt`; install them into an isolated test virtualenv, alongside the service's regular requirements. Run with Python 3.10+ and `PYTHONPATH=backend:. pytest backend/tests/test_password_recovery.py backend/tests/test_password_sessions.py`. Website tests live in its separate checkout at `backend/tests/test_password_web_sessions.py`.

Provider API references: [Send Email](https://resend.com/docs/api-reference/emails/send-email), [Idempotency Keys](https://resend.com/docs/dashboard/emails/idempotency-keys).

## Production result

- API and website deployed on VPS `31.3.218.251`; nginx and both services active. Source hashes matched the reviewed manifest. Secrets remain root-owned 0600 source files and are loaded with systemd credentials; no temporary Resend-key copy remains in the deployment stage.
- Authenticated logical BSON backups and previous service/static configuration are under `/var/backups/ghostel/password-recovery-20261225T234150Z`. No database was replaced.
- Public `/forgot-password`, `/reset-password`, `/change-password` routes return 200. Browser inspection confirmed the Polish recovery form and the account → Change password option. The localhost-only credential-version route returns 404 through public nginx.
- A newly created disposable production smoke account passed real HTTP registration, web login, reset, replay rejection, old-password rejection, revocation of app/web/refresh sessions, web password change and new login with credential version 2. Unrelated account fields survived. The disposable account and its website mirror/reset records were removed afterward.
- Exactly one approved owner recovery email was requested at `2026-12-25T23:43:26Z`. The server recorded Resend acceptance and the Resend dashboard showed **Delivered**, message ID `01a2af96-828c-76d6-91ee-3c7b61ad237b`. Its reset link expires 15 minutes after issue. The owner's password was not changed by the deployment/test.
- Existing Android download build 64 and TestFlight invitation remain unchanged. No PR was merged and no new native binary was published.
