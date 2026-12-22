# InstaOne (Android app + web UI)

**InstaOne** is a local-first analytics dashboard for Instagram direct message Reel shares. It reads multi-part threads and export ZIP archives on your device, ranks every chat, and shows the numbers people actually want to see.

[![APK downloads](https://img.shields.io/github/downloads/prashanth-karanam/reel-wrapped/total?label=APK%20downloads&color=5865F2)](https://github.com/prashanth-karanam/reel-wrapped/releases/latest)
[![Direct APK](https://img.shields.io/badge/Download-Latest%20APK-e11d48)](https://github.com/prashanth-karanam/reel-wrapped/releases/latest/download/instaone.apk)
[![Static site](https://img.shields.io/badge/static%20site-GitHub%20Pages-e11d48)](https://prashanth-karanam.github.io/instaone-web/)
[![Discord](https://img.shields.io/badge/community-Discord-5865F2)](https://discord.gg/ZtuZnmYm)

## Your data does not leave your phone

- All parsing and storage happen on your device (IndexedDB). Chats, likes and reactions are never uploaded or shared.
- **No encryption is needed for local data**: there is no server copy to protect because nothing leaves the device.
- **Login exists only in this app.** When you choose Sign in with Instagram, the login page opens inside the app on your device. You can also skip login and import your official export ZIP.
- The only outside services are **GitHub** (update check and APK releases) and **Instagram** when you choose to sign in. There is no other third-party server. Fonts are system fonts, not a font CDN.
- The static site at [prashanth-karanam.github.io/instaone-web](https://prashanth-karanam.github.io/instaone-web/) is the no-login version. It reads export ZIPs only and is fully static.

## Features

- **Leaderboard** of every chat: Reels sent vs received, streaks, night-owl score, median reply speed.
- **Top highlights**: fastest emoji reaction to one of your Reels, fastest reply to a Reel, busiest reel hour, busiest reel day, your top reel-sending hour, top reacted emoji with counts for all other emojis.
- **Animated numbers and rows**: counts climb smoothly and leaderboard rows slide when ranks change during a live scan. Reduced-motion settings are respected.
- **HTML and JSON exports**: reads modern `message_*.html` chat pages and older `message_*.json` files.
- **Robust ZIP reader**: skips photos and videos before unpacking, accepts a picked ZIP even when the phone hides the `.zip` extension, and tells you clearly when a file is not a ZIP.
- **Instagram sign-in (app only)**: live deep scan that keeps updating totals as each chat is read. Wait 1–2 minutes for the scan to finish for the most accurate result.
- **Ghost Radar & 9:16 Spectator**: inspect individual shared reels, search captions and open original Instagram links.
- **1080×1920 Story card exporter** with 6 themes.
- **Check for updates**: Vaults → Check for updates. The app also checks the update file at launch, every 5 minutes, and when it returns to the front.

## Get InstaOne

| Version | Where | Login |
| --- | --- | --- |
| Android APK | [Download latest instaone.apk](https://github.com/prashanth-karanam/reel-wrapped/releases/latest/download/instaone.apk) ([all releases](https://github.com/prashanth-karanam/reel-wrapped/releases)) | Yes, inside the app only |
| Static site | [prashanth-karanam.github.io/instaone-web](https://prashanth-karanam.github.io/instaone-web/) | No |
| CLI (Python) | [prashanth-karanam/instagram-reel-counter](https://github.com/prashanth-karanam/instagram-reel-counter) | No |
| Run locally | Steps below | No |

## Run locally (web UI)

Requires Node.js 22 or higher.

```bash
npm install
npm run dev       # local dev server
npm run build     # production build in dist/
npm start         # serve the production build (server.js)
```

Checks:

```bash
npm run lint
npm test
```

## Build the Android APK

Requires JDK 17 and the Android SDK (compile SDK 35). The build copies `dist/` into the WebView assets before packaging.

```bash
npm run build
cd android
./gradlew assembleDebug
```

The APK is written under `android/app/build/outputs/apk/debug/`. Rename it to `reel-wrapped.apk` when uploading a release. v2.8 is on the [Releases page](https://github.com/LoKL360/reel-wrapped/releases); it uses the same debug signing key as v2.7, so it installs over the old app without uninstalling.

## Check for updates

- App: **Vaults → Check for updates**, or the **Check for updates** button in the sidebar.
- Static site: **Vaults → Check for updates**.
- Both read one small file: `https://raw.githubusercontent.com/LoKL360/app-updates/main/reel-wrapped.json` → [LoKL360/app-updates](https://github.com/LoKL360/app-updates/blob/main/reel-wrapped.json). Raise `versionCode` and `versionName` there and point `apkUrl` at the new GitHub release to send an update popup. The check sends no user data.

## Support

- Discord: **[discord.gg/ZtuZnmYm](https://discord.gg/ZtuZnmYm)** — say hi, report a bug, or ask for a feature.
- GitHub: **[prashanth-karanam](https://github.com/prashanth-karanam)** — issues and pull requests are welcome.
- Downloads: the live badge at the top counts APK downloads from GitHub Releases.

## Privacy in one line

Your export and chats stay on your device. Nothing is uploaded. No encryption is needed because nothing is shared.
