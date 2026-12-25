<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg">
  <img alt="Prisme Concord Logo" src="./docs/assets/logo-light.svg" width="96" height="96">
</picture>

# Prisme Concord

**An ultra-low-memory open-source Android proxy & VPN client (`~21–32 MB` pure-Rust `:vpn` process) featuring a real-time WebGL2 Liquid Glass UI, a full-page 2D Live Companion with zero-key offline diagnostics, and full Clash / Mihomo YAML, VLESS REALITY, Hysteria2, TUIC, AnyTLS, WireGuard, and Tailscale support.**

**English** · [简体中文](./README.zh-CN.md) · [日本語](./README.ja.md)

[![Android CI](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml/badge.svg)](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml)
[![Release](https://img.shields.io/github/v/release/Prot0Type0/prisme-concord?style=flat-square&color=C8A97E&label=Release)](https://github.com/Prot0Type0/prisme-concord/releases/latest)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0--or--later-7EB4E8?style=flat-square)](./LICENSE)
[![Core: Concord Rust](https://img.shields.io/badge/Core-Concord%20(Rust)-D6AE78?style=flat-square)](https://github.com/concord-net/concord)
[![Android API 26+](https://img.shields.io/badge/Android-8.0%2B%20%7C%20arm64%20%7C%2016%20KB-52B788?style=flat-square)](./docs/ARCHITECTURE.md)
[![i18n](https://img.shields.io/badge/Languages-EN%20%C2%B7%20%E7%AE%80%E4%B8%AD%20%C2%B7%20%E6%97%A5%E6%9C%AC%E8%AA%9E-9B8AFB?style=flat-square)](./web/src/lib/i18n.tsx)

<br />

[![Download Latest APK (v0.7.0)](https://img.shields.io/badge/Download%20APK-v0.7.0%20arm64--v8a%20(Signed)-1F8F63?style=for-the-badge&logo=android&logoColor=white)](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.7.0/prisme-concord-v0.7.0-arm64-release.apk)
[![All Releases](https://img.shields.io/badge/GitHub%20Releases-Changelog%20%26%20SHA256-3A3129?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Prot0Type0/prisme-concord/releases/latest)

</div>

---

## Quick Download & Install

| File | Target | Direct Link | Notes |
| :--- | :--- | :--- | :--- |
| **Signed Release APK (`v0.7.0`)** | Android 8.0+ (`arm64-v8a`, Android 15/16 16 KB page-aligned) | [prisme-concord-v0.7.0-arm64-release.apk](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.7.0/prisme-concord-v0.7.0-arm64-release.apk) | Permanent release keystore (`v0.3.0+` upgrades cleanly in-place); offline GeoIP / GeoSite / ASN GeoDB bundled |
| **SHA-256 Checksums** | Integrity verification | [SHA256SUMS.txt](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.7.0/SHA256SUMS.txt) | Run `sha256sum -c SHA256SUMS.txt` before sideloading |
| **Latest Release Page** | Release notes & older builds | [GitHub Releases (Latest)](https://github.com/Prot0Type0/prisme-concord/releases/latest) | Also supports in-app update checks in **Settings → About** |

1. Download **`prisme-concord-v0.7.0-arm64-release.apk`** above and install directly on Android 8.0+ (`arm64-v8a`).
   - Upgrading from `v0.3.0+` works in-place without uninstalling or losing profiles.
   - On Samsung Dual Messenger or multi-user devices via ADB, pass `--user 0` to avoid duplicate secondary-profile icons:
     ```bash
     adb install -r --user 0 prisme-concord-v0.7.0-arm64-release.apk
     ```
2. Open **Profiles** (or tap a `clash://` / `prisme://install-config` deep link), import a Clash / Mihomo / Concord YAML subscription URL or local config file, grant Android VPN permission once, and tap **Connect VPN**.

---

## Supported Protocols & Compatibility

| Category | Supported Standards & Features |
| :--- | :--- |
| **Proxy Protocols** | Clash / Mihomo YAML, **VLESS / REALITY**, **Hysteria2**, **TUIC v5**, **AnyTLS**, **NaiveProxy**, **Trojan**, **Shadowsocks**, **WireGuard / AmneziaWG**, declarative `config.compose` |
| **Routing & Split Tunneling** | Rule / Global / Direct modes, Fake-IP & DNS routing, offline bundled **GeoIP (`geoip.metadb`) / GeoSite (`GeoSite.dat`) / ASN (`ASN.mmdb`)**, Per-App Split Tunneling (Blacklist / Whitelist with bulk Select / Invert / Copy / Paste) |
| **Mesh & Diagnostics** | On-demand **Tailscale / Headscale** mesh (`dlopen`, 0 B when off), **13-service streaming & AI unlock probe**, Outbound IP check, **Concord Lab** (Active Flows, Rules, Logs & DNS, Surge `.sgmodule` / Loon / QX / Stash modules, HTTPS MITM + Root CA export, QuickJS scripting) |
| **Devices & UI** | Phones (`360px+`), Foldables (Galaxy Z Fold cover & unfolded adaptive layouts), Tablets, Android 15/16 16 KB ELF alignment, EN / 简体中文 / 日本語 |

---

## Why Prisme Concord?

Most Android Clash/proxy clients keep their entire UI runtime resident in the background or wrap garbage-collected cores with unpredictable memory spikes. **Prisme Concord** isolates networking inside a lean pure-Rust `:vpn` process, aggressively releases GPU and WebGL2 resources the moment you leave the app, and pairs a real-time WebGL2 Liquid Glass UI with a full-page 2D Live Companion engineered for everyday phones and foldables.

### Memory & Performance Engineering (`v0.7.0`)

| What Matters | Prisme Concord (`v0.7.0`) | Why It Helps |
| :--- | :--- | :--- |
| **Isolated Pure-Rust `:vpn` Process** | **`20.6–31.5 MB` steady PSS** verified on Galaxy Z Fold 7 & S25 Ultra (`0 KB` Graphics · `0` WebViews) | Swiping away or backgrounding the UI releases WebView overhead while your tunnel keeps running lean. |
| **Deep Background GPU & RAM Parking** | **`-60.5%` UI Total PSS** (`380.3 → 150.3 MB`) & **`-83.4%` Graphics** (`195.2 → 32.3 MB`) on Galaxy Z Fold 7 with an 18-layer 2D Live rig + wallpaper loaded | On `onStop()` / OS trim, Prisme unmounts the Live2D WebGL2 stage (`bgParked`), calls `WEBGL_lose_context` on Liquid Glass, synchronously revokes wallpaper Blob URLs, unmounts per-app icons, evicts LRU caches, and pauses the renderer & IPC socket — waking cleanly with zero black flash. |
| **Zero-Overhead Opt-In Lab & Tailscale** | **Concord Lab** stays unmounted at the bottom of Settings until enabled (`0` UI RAM/WebGL when off); Tailscale (`libconcord_tsnet.so`) dynamically `dlopen()`s only when enabled (**`0 B`** when off) | Full power-user diagnostics and Tailscale/Headscale mesh without paying memory overhead during daily use. |
| **Lean App Listing & Icon Budget** | `getInstalledApplications(0)` (skips multi-MB `<meta-data>` Bundles), deferred loading until Profiles opens, off-tab icon bitmap release, `512 KiB` `72×72` WebP icon LRU, `LruCache(256)` UID lookup cache | Smooth scrolling through 600+ installed apps with minimal RAM spikes. |
| **Zero-WebGL Lite Mode** | **`0` `[data-glass-host]` and `0` `<canvas>` across all 5 tabs** when Lite Performance Mode is enabled | Maximum battery life and minimal memory footprint on older devices. |
| **120Hz Silky Motion & `0ms` Dock** | **`0ms`** `pointerdown` dock response, Keep-Alive tab cache (`9.8–15.2ms` revisits), dual-layer crossfade/slide transitions, **`5.41%` jank / `9ms` median** 5-tab tour on Fold 7 | Instant tactile feedback without abrupt cuts or layout jump. |
| **Android 15/16 16 KB Ready** | All 3 native `.so` libraries CI-verified for 16 KB ELF `PT_LOAD` + `zipalign -P 16` | Ready for modern Android 15/16 `arm64-v8a` devices out of the box. |

---

## Core Feature Pillars

### 1. Full-Page 2D Live Companion System & Zero-Key Offline Network Copilot
- **Built-In 17-Layer Full-Body Preset (`Hime · Prisme v1.2.0`)**: Works immediately with zero downloads — full-body `soft-mesh-v1` articulation (kimono sleeves, pleated hakama, `sidelock-left/right`, `obi-ribbon`, Daylight & Obsidian variants), C1 scalp-locked hair kinematics (zero double-crown split on head tilt), 100%-opaque mutually exclusive facial cels (zero eye/mouth ghosting), 8 telemetry-driven emotion moods, 4-zone touch reactions (`headPat`, `cheekTouch`, `armTap`, `poke`), Pure Stage toggle, and slide-up History Sheet.
- **Zero-Key Offline Copilot + Optional Local / BYOK LLM**: Ready in the center navigation slot with **zero API key** and **zero network requests**. Run 15 built-in slash commands (`/diag` 7-point health scorecard, `/fastest` node ranking, `/mode`, `/vpn`, `/test`, `/probe`, `/memory`, `/tailscale`, `/traffic`, `/dns`, `/geodb`, `/tips`, `/pack`, `/help`) or natural trilingual prompts — and switch in one tap to loopback Ollama / `llama.cpp` or **OpenAI-compatible / DeepSeek / Google Gemini** (including reasoning/thinking models).
- **Strict Privacy & Confirmation Guardrails**: Local turns never leave the device; API keys live in `0600` write-only `noBackupFilesDir`; cloud requests route Fail-Closed through Concord's local loopback proxy when VPN is active; state-changing actions require manual approval on a full-JSON confirmation card.
- **Open Companion Pack Spec (`v1.2`)**: Import external `.zip` multi-aspect wallpapers & full-body 2D Live packs ([`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md)) validated by the zero-dependency Python 3 CLI (`Zip-Slip` & symlink sandboxed). Zero personal artwork ships in the repo.

### 2. Real-Time WebGL2 Liquid Glass UI & 120Hz Silky Motion
- **Authentic Multi-Surface WebGL2 Refraction**: Floating `<GlassLens>` dock & foldable side rail, `<GlassDropdownMenu>` header language & hero profile switchers, tactile WebGL2 **`<Switch>`** (Show System Apps, viewport-windowed Per-App Bypass, Tailscale, Concord Lab), **`<RangeSlider>`** with rolling `<GlassCounter>` (Timeout & Concurrency), **`<GlassSelect>`** (Connections Transport & DNS Record Type), and a 3-surface Companion composer that lifts cleanly above the Android IME keyboard.
- **Optical Studio & Optional Bento Dashboard**: Live sliders for **Wallpaper Visibility** (`0–100%`), **Card Glass Opacity** (`18–92%`), **Glass Blur** (`0–12px`), **Tab Transition** (`Slide` / `Fade`), **Lite Performance Mode**, and WAAPI FLIP Bento tile editing (the Overview Companion card is optional and off by default for a clean dashboard).
- **Clean, Low-Clutter Navigation**: Balanced 5-tab bar (`Overview · Proxies · Companion · Profiles · Settings`, adapting into a side rail at `>=720px`) with `0ms` `pointerdown` dock switching, dual-layer transitions, and restrained, uncluttered interface copy.

### 3. Multi-Subscription Workflow, Process-Aware Flows & Live DNS Inspector
- **1-Tap Hero Profile Switcher & Subscriptions**: Switch Clash / Mihomo / Concord YAML profiles directly from the Overview hero card; parses `Subscription-Userinfo` quota/expiry, `Profile-Update-Interval`, and RFC 5987 filenames, with **Update All**, **Copy URL**, and confirmed `clash://` / `prisme://` deep-link import.
- **Smart Node Management & Split Tunneling**: Nested proxy group drill-down (`→ Node`), **Locate Active Node**, color-coded latency, live `done/total` batch delay progress, persistent **Hide Timeout**, 1-tap **Faster Alternative**, and Blacklist / Whitelist Per-App Bypass with bulk Select / Invert / Copy / Paste.
- **Opt-In Concord Lab (`By App` Flows & Dedicated DNS Tab)**: Enable **Concord Lab** at the bottom of Settings to inspect active flows grouped by resolved Android app name & native icon (`resolveAppLabels`), filter by TCP/UDP, run live `A / AAAA / CNAME / HTTPS` queries and Fake-IP/DNS cache flushes in the dedicated **DNS** tab, browse lazy-paginated rules, manage Surge `.sgmodule` / Loon / QX / Stash modules, HTTPS MITM + Root CA export, QuickJS scripts, declarative Compose, and on-demand **Tailscale / Headscale**.

### 4. Pure-Rust Core & Hardened Security
- **Offline Bundled GeoDB**: Ships with DEFLATE-compressed `geoip.metadb`, `GeoSite.dat`, and `ASN.mmdb` seeded atomically on first launch with SHA-256 verification.
- **Defense-in-Depth IPC & Routing**: App-private `FILESYSTEM` Unix socket with bidirectional `SO_PEERCRED` UID checks, `0600` secrets excluded from Android backup/D2D, Fail-Closed loopback proxy with zero OS DNS leaks, and IPv4/IPv6 LAN bypass preserving Fake-IP & Tailscale routes.

---

## Architecture Overview

```mermaid
flowchart LR
  subgraph UI["UI Process (dev.prisme.concord)"]
    WV["WebView · React + WebGL2 Liquid Glass & Crystal UI"]
    L2D["Soft-Mesh WebGL2 Live2D (0ms Background Hibernation)"]
    LC["Offline Companion Engine (15 Commands · Zero-Key Default)"]
    BR["PrismeConcordBridge & 512 KiB WebP Icon LRU"]
    WV --- L2D
    WV --- LC
    WV <--> BR
  end

  IPC["App-Private FILESYSTEM Unix Socket\n(noBackupFilesDir/vpn.ipc.sock · SO_PEERCRED UID)"]

  subgraph VPN["Isolated VPN Process (dev.prisme.concord:vpn)"]
    SVC["PrismeVpnService, VpnIpcServer & MemoryPressureController"]
    JNI["C11 JNI Bridge (libprisme_jni.so)"]
    CORE["Pure-Rust Concord Core (libconcord.so)"]
    TS["On-Demand Tailscale (libconcord_tsnet.so · dlopen)"]
    AI["Native BYOK / Local LLM Client (0600 key)"]
    TUN["Android TUN Interface"]

    SVC <--> JNI
    JNI <--> CORE
    CORE -. "dlopen when enabled (0 B when off)" .-> TS
    CORE <--> TUN
    SVC <--> AI
    AI -. "127.0.0.1:mixedPort (Fail-Closed)" .-> CORE
  end

  BR <--> IPC
  IPC <--> SVC
```

---

## Theme & Companion Pack Example (`Spec v1.2`)

Build and validate custom `.zip` wallpaper and full-body 2D Live packs locally using the zero-dependency Python 3 CLI. See [`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md) for the complete schema, camera framing rules, security caps, and backward compatibility (`schemaVersion: 1` supports `v1.0`, `v1.1`, and `v1.2`).

**`pack.json`**

```json
{
  "schemaVersion": 1,
  "id": "example-atelier-pack",
  "name": "Example Atelier Pack",
  "version": "1.0.0",
  "author": "Community Creator",
  "license": "CC-BY-4.0",
  "accentHex": "#C8A97E",
  "wallpapers": {
    "desktopDay": "wallpapers/desktop-day.webp",
    "desktopNight": "wallpapers/desktop-night.webp",
    "mobileDay": "wallpapers/mobile-day.webp",
    "mobileNight": "wallpapers/mobile-night.webp"
  },
  "companion": {
    "displayName": "Companion",
    "live2dManifest": "companion/manifest.json",
    "fallbackSprite": "companion/sprites/idle.webp"
  }
}
```

**`companion/manifest.json` (Full-Body 2D Live Template)**

```json
{
  "schemaVersion": 1,
  "renderer": "soft-mesh-v1",
  "canvasWidth": 832,
  "canvasHeight": 1440,
  "camera": {
    "fovDeg": 30,
    "focusCenterY": 0.50,
    "halfSpanX": 0.92,
    "halfSpanY": 1.02,
    "maxYawDeg": 2.4,
    "maxPitchDeg": 1.8
  },
  "anchors": {
    "neckPivot": [0.50, 0.24],
    "faceCenter": [0.50, 0.17],
    "chestCenter": [0.50, 0.39],
    "armLeft": [0.36, 0.31],
    "armRight": [0.64, 0.31]
  },
  "layers": [
    { "id": "skirt", "file": "layers/skirt.webp", "z": 18, "uv": [0.22, 0.48, 0.78, 0.88], "grid": [12, 16], "rig": "skirt", "anchor": "body" },
    { "id": "arm-left", "file": "layers/arm_left.webp", "z": 24, "uv": [0.24, 0.29, 0.42, 0.56], "grid": [8, 12], "rig": "arm", "anchor": "body", "pivot": "armLeft", "sway": { "dir": -1, "amp": 0.022 } },
    { "id": "arm-right", "file": "layers/arm_right.webp", "z": 25, "uv": [0.58, 0.29, 0.76, 0.56], "grid": [8, 12], "rig": "arm", "anchor": "body", "pivot": "armRight", "sway": { "dir": 1, "amp": 0.022 } },
    { "id": "body", "file": "layers/body.webp", "z": 30, "uv": [0.24, 0.23, 0.76, 0.96], "grid": [14, 18], "rig": "body", "anchor": "root", "pivot": "chestCenter" },
    { "id": "head-base", "file": "layers/head_base.webp", "z": 50, "uv": [0.36, 0.07, 0.64, 0.26], "grid": [14, 16], "rig": "head", "anchor": "head", "pivot": "neckPivot", "role": "face-base" },
    { "id": "eye-mask", "file": "layers/eye_mask.webp", "z": 51, "uv": [0.36, 0.07, 0.64, 0.26], "grid": [14, 16], "rig": "head", "anchor": "head", "pivot": "neckPivot", "role": "eye-mask" },
    { "id": "irises", "file": "layers/irises.webp", "z": 52, "uv": [0.36, 0.07, 0.64, 0.26], "grid": [14, 16], "rig": "head", "anchor": "head", "pivot": "neckPivot", "role": "iris", "maskLayer": "eye-mask" },
    { "id": "blink-smile", "file": "layers/blink_smile.webp", "z": 55, "uv": [0.36, 0.07, 0.64, 0.26], "grid": [14, 16], "rig": "head", "anchor": "head", "pivot": "neckPivot", "role": "blink-smile" }
  ],
  "interaction": {
    "headZoneV": [0.0, 0.20],
    "faceZoneV": [0.20, 0.34],
    "armZoneU": 0.20,
    "gyroScale": 1.0
  },
  "dialogues": {
    "connected": { "en": ["Tunnel online and ready."] },
    "cheekTouch": { "en": ["All signals look steady."] },
    "armTap": { "en": ["Tap to inspect active routes."] }
  },
  "moods": {
    "calm": { "blush": 0.06, "smileLid": 0.0, "headTiltZ": 0.0, "gazeBiasX": 0.0, "gazeBiasY": 0.0, "hipSwayScale": 0.85, "armLift": 0.0, "bounceAmp": 0.002 },
    "happy": { "blush": 0.32, "smileLid": 0.0, "headTiltZ": 0.025, "gazeBiasX": 0.0, "gazeBiasY": -0.04, "hipSwayScale": 1.15, "armLift": 0.20, "bounceAmp": 0.005 },
    "affectionate": { "blush": 0.58, "lidFloor": 0.0, "smileLid": 1.0, "headTiltZ": 0.045, "gazeBiasX": 0.0, "gazeBiasY": -0.05, "hipSwayScale": 1.20, "armLift": 0.25, "bounceAmp": 0.004 },
    "curious": { "blush": 0.10, "smileLid": 0.0, "headTiltZ": -0.055, "gazeBiasX": 0.12, "gazeBiasY": -0.08, "hipSwayScale": 0.95, "armLift": 0.12, "bounceAmp": 0.003 },
    "thinking": { "blush": 0.10, "lidFloor": 0.35, "smileLid": 0.0, "headTiltZ": 0.032, "gazeBiasX": -0.10, "gazeBiasY": -0.12, "hipSwayScale": 0.70, "armLift": 0.08, "bounceAmp": 0.002 },
    "excited": { "blush": 0.44, "smileLid": 1.0, "headTiltZ": 0.030, "gazeBiasX": 0.0, "gazeBiasY": -0.04, "hipSwayScale": 1.35, "armLift": 0.45, "bounceAmp": 0.008 },
    "alert": { "blush": 0.04, "smileLid": 0.0, "headTiltZ": 0.0, "gazeBiasX": 0.0, "gazeBiasY": 0.0, "hipSwayScale": 0.55, "armLift": 0.18, "bounceAmp": 0.001 },
    "sleepy": { "blush": 0.14, "lidFloor": 1.0, "smileLid": 0.0, "headTiltZ": -0.030, "gazeBiasX": -0.06, "gazeBiasY": 0.18, "hipSwayScale": 0.40, "armLift": -0.15, "bounceAmp": 0.001 }
  }
}
```

**Build & Verify**

```bash
python scripts/build-companion-pack.py --input ./example-atelier-pack --output ./example-atelier-pack.zip
python scripts/build-companion-pack.py --verify-only ./example-atelier-pack.zip
```

---

<details>
<summary><strong>Build from Source & Automated Tests (Developers)</strong></summary>

### Prerequisites
- Rust `1.100.0` (matching `third_party/concord` MSRV) + `aarch64-linux-android` target (`rustup target add aarch64-linux-android`)
- Go `1.27.3` (pinned in `third_party/concord/crates/tsnet/go/go.mod`; pass `-SkipTsnet` / `--skip-tsnet` to omit Tailscale)
- Android SDK (API 35), Android NDK `28.2.13676358`, CMake `3.22+` / `3.31+`, JDK 17+
- Node.js `22+` (`npm`), Python `3.10+` (standard library only), and `perl`

### 1. Clone with submodules
```bash
git clone --recursive https://github.com/Prot0Type0/prisme-concord.git
cd prisme-concord
```

### 2. Build `libconcord.so` & `libconcord_tsnet.so` (`arm64-v8a`)
```bash
# Linux / macOS
./scripts/build-concord-android.sh
# Optional: --skip-tsnet or --only-tsnet
```
```powershell
# Windows (PowerShell)
./scripts/build-concord-android.ps1
# Optional: -SkipTsnet or -OnlyTsnet
```

### 3. Build Web Frontend & Sync to `android/app/src/main/assets/www/`
> `android/app/src/main/assets/www/` is gitignored and is not built automatically by Gradle. Always sync `web/dist/` before packaging the APK.

```bash
# Linux / macOS
(cd web && npm ci && npx tsc --noEmit && npm run build)
rm -rf android/app/src/main/assets/www && mkdir -p android/app/src/main/assets/www
cp -r web/dist/* android/app/src/main/assets/www/
```
```powershell
# Windows (PowerShell)
Push-Location web; npm ci; npx tsc --noEmit; npm run build; Pop-Location
if (Test-Path android\app\src\main\assets\www) { Remove-Item android\app\src\main\assets\www -Recurse -Force }
New-Item -ItemType Directory -Path android\app\src\main\assets\www -Force | Out-Null
Copy-Item web\dist\* android\app\src\main\assets\www\ -Recurse -Force
```

### 4. Fetch Bundled GeoDB Assets into `android/app/src/main/assets/geodb/`
```bash
python3 scripts/fetch-geodb.py
```

### 5. Build APK & Verify 16 KB Alignment
```bash
cd android
./gradlew testDebugUnitTest assembleDebug
# Optional (for forks): override or disable the GitHub Releases update repository
./gradlew assembleDebug -PprismeGithubRepo=<owner/repo>
"$ANDROID_SDK_ROOT/build-tools/35.0.0/zipalign" -c -P 16 -v 4 app/build/outputs/apk/debug/app-debug.apk
```

### Automated Tests & Contract Verification
```bash
# Companion Pack CLI unit & security tests (14 tests)
python3 scripts/test_pack_cli.py

# Upstream Concord JSON-RPC 2.0 schema drift check (80 upstream methods)
python3 scripts/check_rpc_schema.py

# Web frontend typecheck & unit tests (13 suites / 93 tests)
(cd web && npx tsc --noEmit && npm test)

# Android JVM unit tests (12 suites / 102 tests)
(cd android && ./gradlew testDebugUnitTest)
```

</details>

---

## Documentation & Project Layout

```text
prisme-concord/
├── android/               # Standalone Android app (Kotlin :vpn/UI + C11 JNI + Gradle)
├── web/                   # WebGL2 Liquid Glass & Crystal UI frontend (Vite + React + TS + 3-locale i18n)
├── third_party/concord/   # Git submodule pinned to concord-net/concord (GPL-3.0-or-later)
├── scripts/               # NDK build scripts, GeoDB fetcher, Companion Pack CLI & contract tests
├── docs/                  # Architecture, JSON-RPC contract & Companion Pack spec
├── .github/workflows/     # Reproducible GitHub Actions CI & signed Release publisher
├── PROGRESS.md            # Engineering progress & verification log
├── CONTRIBUTING.md        # Contribution guidelines & commit conventions
└── LICENSE                # GNU GPL v3.0
```

- [Architecture (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)
- [JSON-RPC 2.0 Contract (`docs/RPC_CONTRACT.md`)](./docs/RPC_CONTRACT.md)
- [Companion & Theme Pack Spec (`docs/COMPANION_PACK_SPEC.md`)](./docs/COMPANION_PACK_SPEC.md)
- [Contributing Guide (`CONTRIBUTING.md`)](./CONTRIBUTING.md)
- [Engineering Progress Log (`PROGRESS.md`)](./PROGRESS.md)

---

## Acknowledgements & License

- Built on the pure-Rust [concord-net/concord](https://github.com/concord-net/concord) core (`GPL-3.0-or-later`).
- Optical WebGL2 refraction primitives adapted from [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass).
- Licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** — see [LICENSE](./LICENSE).
