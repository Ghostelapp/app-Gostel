# ghostel.app

ghostel.app is a mobile/web communication app with a FastAPI backend and an Expo frontend.

## Current product and availability

The beta supports private and group chats, username-based contact invitations,
reactions, photos and file attachments, voice messages, internet voice calls,
profile/privacy settings, blocking, 2FA, password recovery, a local PIN lock,
account-data export and account deletion. Push/call behavior depends on platform
permissions and battery settings. Account export does not back up private keys;
new devices do not automatically receive local history or key material.

Android is distributed as a beta APK; iOS access depends on TestFlight availability.
Browser and desktop clients remain in development. MLS conversations are
available in production for current compatible clients after device fingerprint
verification. MLS is globally required for new messages in production. Android 1.4.58 (67)
and iOS 1.4.58 (79) are available through the existing beta channels; iOS 79
has passed Apple external beta review. Older messages remain a separate read-only
archive; a changed device roster needs a new MLS conversation. View-once and
disappearing modes are not supported in MLS. Do not claim independent
audit/certification. Deployment evidence and rollback are recorded in
`docs/releases/PRODUCTION_MLS_STRICT_2026-12-28_PL.md`.

## Setup

1. Copy `backend/.env.example` to `backend/.env` and fill in real values.
2. Copy `frontend/.env.example` to `frontend/.env` and point it at the backend URL.
3. Keep secrets out of the repository. Firebase service-account credentials should be provided through `FCM_SERVICE_ACCOUNT_JSON` or `FCM_SERVICE_ACCOUNT_PATH`.

## Linux Local Testing

After moving the project from Windows to Linux, first check the machine:

```bash
./scripts/check-test-env.sh
```

Ubuntu packages usually needed for local tests:

```bash
sudo apt update
sudo apt install -y python3 python3-venv python3-pip nodejs npm openjdk-17-jdk docker.io
sudo npm install -g n
sudo n 20
sudo npm install -g yarn@1.22.22
```

Backend:

```bash
sudo docker run -d --name ghostel-mongo -p 27017:27017 mongo:7
./backend/setup-linux.sh
./backend/start-backend-local.sh
```

In another terminal:

```bash
./backend/test-backend-local.sh
```

Frontend:

```bash
./frontend/setup-linux.sh
./frontend/serve-web-local.sh
```

Android builds use the checked-in Gradle wrapper:

```bash
export ANDROID_HOME="$HOME/Android/Sdk"
cd frontend/android
./gradlew assembleDebug
```

## Security Notes

- `ADMIN_PASSWORD` is required. The backend no longer creates a default admin with a public password.
- `JWT_SECRET` must be a long random value, at least 32 bytes. Rotating it invalidates active sessions.
- Do not commit `backend/firebase-service-account.json`.
- User messages, attachments and call signaling SDP/ICE are required to use client-side E2EE. Calls require device E2EE keys before start and use WebRTC DTLS-SRTP for media transport. Operational metadata, account data, push tokens, membership data and call records are still processed by the backend as needed to operate the service. Do not claim SOC 2 certification unless an external SOC 2 audit/report exists.
