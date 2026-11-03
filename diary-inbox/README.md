# Diary Inbox · 留一句

English | [简体中文](./README.zh-CN.md)

An offline diary for Android and a computer's local browser. Each device keeps its own SQLite copy and exchanges entries manually, without cloud accounts or hosted databases.

## Start

Use Node.js 22.13 or newer. Install this app's dependencies independently of the repository root:

```sh
npm ci
npm run build:web
npm run desktop
```

Open `http://127.0.0.1:47831`. The browser is the interface to a local Node.js process; SQLite stores the diary in the operating system's local application-data directory under `diary-inbox`. Override it with `DIARY_DATA_DIR`, outside tracked repository content.

For Android development, install Java and the Android SDK, connect a device or start an emulator, then run `npm run android`. `npm start` runs Metro for the installed development client. Build a standalone APK from the generated Android project when installing without Metro. Native projects, APKs, and signing files stay untracked.

For a Windows 10/11 x64 portable ZIP, run `npm run build:windows`. The package under `artifacts/windows/` includes the verified official Node.js runtime and only the compiled application, public browser assets, and required libraries. Extract it and double-click `Start-Diary.cmd` or `Start-Phone-Sync.cmd`; Node.js installation is unnecessary. See [Windows instructions](./desktop/WINDOWS.md). The build script needs `zip` and `unzip` on macOS/Linux, or PowerShell on Windows, and runs a synthetic smoke test of the packaged backend on its host OS. Windows-native execution still requires testing on Windows.

## App lock and storage

Diary content, dates, and version history are stored as **plaintext** in SQLite and `.diary` backups. The app lock only controls access through the interface; it does not protect files against someone who can read local storage. Any non-empty password is accepted, including one character. Opening compares a single salted SHA-256 verifier, without repeated key derivation. The actual password is not stored.

The app-lock verifier stays on its device and is excluded from backups and LAN sync. After importing a backup or receiving a diary on a blank device, set that device's own app-lock password. The app does not provide a password-reset UI. Android saves and locks when backgrounded; the computer locks after five minutes without pointer or keyboard activity. No biometric or screenshot protection is provided.

## Connect devices

1. Create the diary on **one device**. Export a `.diary` backup and import it on the other blank device. Independently created diaries cannot be merged.
2. Alternatively, run `npm run desktop:lan`, open and unlock the computer's local UI, then generate a five-minute pairing code under **Devices and backups**.
3. Connect both devices to the same Wi-Fi. Scan the code on Android to receive or synchronize the diary. Select the computer address on the phone's subnet and allow port 47831 on a trusted private network.
4. After syncing, click **Refresh diaries received by computer**. Subsequent computer edits require another phone sync. There is no automatic discovery or background sync.

The default service listens only on loopback. LAN mode exposes only the paired sync endpoint; UI, SQLite APIs, session initialization, and pairing controls require local access with Host and Origin checks. Pairing keys expire after five minutes and can be closed manually. LAN requests and responses remain AES-GCM encrypted with separate directions, request binding, and replay checks, even though diary files are plaintext. Do not publicly deploy or port-forward this local service. Protect the QR code as a temporary key.

## Daily use and backups

- Type a date as `YYYY-MM-DD`, or open the calendar beside it to select a day, change months, or choose today. Both methods use the same autosave flow.
- Typing pauses trigger autosave after 900 ms. Save and check the status before closing; unsaved drafts can be lost on forced termination or power loss.
- Multiple entries can share a date. Edits keep immutable revisions. Sync merges full histories by identifier and retains concurrent edits for manual resolution. Deletion uses a retained tombstone and can conflict with an offline edit.
- Sync is not backup: deletions also sync. Keep independent backup copies. `.diary` files include plaintext history but no app-lock credentials. Markdown exports also contain plaintext for manual eDiary import; verify dates in the target eDiary version. EDF, attachments, and reverse sync are unsupported.
- Limits are 20,000 revisions and 16 MB serialized diary size per device. Full history is transferred; history compaction, secure erasure, and large mobile histories are not yet validated.

The core uses Noble Ciphers and Noble Hashes for app-lock verification and paired transport. Android uses Expo SQLite; the computer uses Node.js SQLite. Only synthetic data belongs in tests. Never commit local diaries, exports, backups, screenshots, databases, native output, or signing material.

## Checks

```sh
npm run typecheck
npm test
npm run build:web
npm run build:android
```

Tests cover app-lock checks, one-character passwords, independent device locks, credential exclusion from exports and sync, plaintext persistence, version conflicts, SQLite, and local API authorization. Native bundling does not replace APK or physical-device testing. See [validation](./VALIDATION.md).
