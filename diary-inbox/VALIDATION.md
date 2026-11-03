# Validation record

English | [简体中文](./VALIDATION.zh-CN.md)

2026-11-03, Node.js 22.23.4. Only synthetic data was used.

| Check | Result |
| --- | --- |
| `npm run typecheck` | Passed |
| `npm test` | 9 passed |
| `npm run build:web` | Passed |
| Date selection | Synthetic browser check at 360 px: calendar selection of February 29, manual date edits, and saved date in history passed; unit tests cover leap years and year boundaries |
| Standalone Android release APK | Built locally with test signing |
| Windows x64 portable ZIP | Built with official Node.js 22.23.4; runtime SHA-256 and PE x64 header verified; ZIP integrity and compiled-backend HTML/assets, API authorization, and synthetic SQLite writes passed on macOS |
| Physical Android app-lock flow | One-character lock, save, SQLite reload, lock/unlock, wrong-password rejection, plaintext backup, and independent device locks checked in an isolated validation package |
| Physical-device app-lock timing | Creation 116 ms; unlock 54 ms in the isolated synthetic test |
| Local API and LAN transport | Loopback HTTP tests check unauthenticated access denial, Host/Origin restrictions, encrypted pairing, replay rejection, and exclusion of device lock settings from sync |
| Public content | Source, documentation, synthetic fixtures, and output-ignore rules reviewed; databases, APKs, keys, screenshots, and diagnostic logs remain untracked |

Diaries are plaintext at rest and in backups. The password is a device-local app lock, not an encryption password. Tests cover locking, independent device passwords, conflict resolution, and deletion history. LAN transport remains encrypted.

HTTP tests require temporary loopback-listener permission. Android builds require normal SDK, Gradle cache, and temporary-file access. Native test data is isolated from the installed diary application. No real diary database or password was inspected, exported, or reset.

## Still to verify

- Native Windows 10/11 launch, default-browser opening, console shutdown, Unicode installation paths, and Windows Firewall behavior. This build host is macOS; the packaged Windows executable has not been run here.
- Flight-mode use, background locking, camera-permission denial, file-picker and sharing behavior across devices.
- Phone-to-computer Wi-Fi synchronization with firewall restrictions and interrupted connections; protocol tests currently use loopback HTTP.
- Production APK signing and distribution; the locally installed package uses test signing.
- Markdown date recognition in the target eDiary version.
- Large mobile histories, history compaction, and secure erasure. No independent security audit has been performed.
