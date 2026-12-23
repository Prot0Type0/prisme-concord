<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg">
  <img alt="Prisme Concord Logo" src="./docs/assets/logo-light.svg" width="96" height="96">
</picture>

# Prisme Concord

**A fast, low-memory Android proxy client powered by the pure-Rust [Concord](https://github.com/concord-net/concord) core, an isolated `:vpn` process, and a foldable-first WebGL2 Liquid Glass UI.**

**English** · [简体中文](./README.zh-CN.md) · [日本語](./README.ja.md)

[![Android CI](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml/badge.svg)](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml)
[![Release](https://img.shields.io/github/v/release/Prot0Type0/prisme-concord?style=flat-square&color=C8A97E&label=Release)](https://github.com/Prot0Type0/prisme-concord/releases/latest)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0--or--later-7EB4E8?style=flat-square)](./LICENSE)
[![Core: Concord Rust](https://img.shields.io/badge/Core-Concord%20(Rust)-D6AE78?style=flat-square)](https://github.com/concord-net/concord)
[![Android API 26+](https://img.shields.io/badge/Android-8.0%2B%20%7C%2016%20KB%20Aligned-52B788?style=flat-square)](./docs/ARCHITECTURE.md)
[![i18n](https://img.shields.io/badge/Languages-EN%20%C2%B7%20%E7%AE%80%E4%B8%AD%20%C2%B7%20%E6%97%A5%E6%9C%AC%E8%AA%9E-9B8AFB?style=flat-square)](./web/src/lib/i18n.tsx)

</div>

---

## Why Prisme Concord?

Most Android proxy clients keep their entire UI runtime resident in the background or wrap garbage-collected cores with unpredictable memory spikes. **Prisme Concord** separates networking into a lean pure-Rust `:vpn` process while pairing it with a tactile, 120Hz WebGL2 Liquid Glass interface engineered for phones and foldables.

### Memory & Performance Engineering

| What Matters | Prisme Concord (`v0.4.0`) | Why It Helps |
| :--- | :--- | :--- |
| **Isolated `:vpn` Process** | **~45–63 MB steady PSS** on Galaxy Z Fold 7 (`0 KB` Graphics · `0` WebViews) | Swiping away the UI releases 100% of WebView memory while your tunnel keeps running. |
| **Idle `:vpn` Release (`v0.4.0`)** | Automatically unbinds `ACTION_BIND_IPC` on `onStop()` when backgrounded | When VPN is OFF, `:vpn` is free to exit cleanly instead of staying pinned in RAM. |
| **On-Demand Tailscale Mesh** | Dynamically `dlopen()`s `libconcord_tsnet.so` only when enabled (**0 B** when off) | Full Tailscale / Headscale mesh without paying memory overhead when unused. |
| **Live2D & WebGL VRAM Trim (`v0.4.0`)** | Clamped textures (`≤1280px` / `≤1024px` Lite), 1-by-1 streaming upload + `bitmap.close()`, `1.5s` off-tab/background GPU hibernation | Prevents GPU memory bloat when switching tabs or backgrounding the app. |
| **UI RAM & Icon Budget (`v0.4.0`)** | Byte-bounded `512 KiB` `72×72` WebP icon LRU, `onTrimMemory()` hook, lazy paginated Rules/Apps, **`9.5–15.2 MB` JS heap** across all 6 tabs (Chrome runtime) | Smooth scrolling through 600+ installed apps and thousands of routing rules with minimal footprint. |
| **120Hz Fluidity** | Keep-Alive tab cache (`9.8–15.2ms` revisit switches, `50th = 8ms` frame time on Fold 7), GPU-composited Slide/Fade transitions, interruptible WAAPI FLIP tile grid | Snappy tab switching and butter-smooth tile editing with zero layout jump. |
| **Android 15+ 16 KB Ready** | All 3 native `.so` libraries CI-verified for 16 KB ELF `PT_LOAD` + `zipalign -P 16` | Ready for modern Android 15/16 arm64 devices out of the box. |

---

## Highlights

### 1. True 3-Level WebGL2 Liquid Glass & 120Hz Motion
- **Real GPU Refraction & Vibrancy**: Powered by real WebGL2 optical lenses (`<GlassLens>`, `<GlassActionButton>`, `<GlassSelect>`, `<GlassTabs>`, `<GlassInput>`) paired with 3-level CSS frosted surfaces (`.bento-panel`, `.bento-tile`, `.prisme-chrome`) featuring dual-edge specular rims, conic prism rings, and pointer-tracked press illumination.
- **Floating Refractive Capsule Navigation**: Phones (`<720px`) feature a floating frosted capsule bottom dock with a real refractive `<GlassLens>`; unfolded foldables & tablets (`>=720px`) adapt into a refined left side rail.
- **Full Optical Customization & Lite Mode**: Tune **Wallpaper Visibility** (`0–100%`), **Card Glass Opacity** (`18–92%`), **Glass Blur** (`0–12px`), **Tab Transition** (`Slide` / `Fade`), and **Lite Performance Mode** live—with 1-tap **Reset to Default**.
- **FlClash-Inspired Bento Home Editor**: Zero-height-jump straddling corner controls (`drag grip`, `×` hide, `1/2 ↔ 2/2` corner resize), area-overlap IoU reordering with dwell hysteresis, spring FLIP sibling gliding, and a clean **Add Widgets** tray.

### 2. Intuitive Proxy, Subscription & Split-Tunnel UX
- **Smart Node Management**: Nested proxy groups show their live resolved exit (`→ Node`) with 1-tap drill-down & Back breadcrumbs, **Locate Active Node** button, FlClash-calibrated latency colors (`<250ms` green / `250–600ms` amber / `>600ms` orange), live `done/total` batch test progress, persistent **Hide Timeout** toggle, and Overview 1-tap **Faster Alternative** switching.
- **Rich Subscription Metadata**: Automatically captures `Subscription-Userinfo` quota bars & expiry countdowns, `Profile-Update-Interval`, and RFC 5987 filenames, with **Update All** and **Copy URL** actions.
- **Fast Per-App Split Tunneling**: Blacklist / Whitelist modes with frozen sort order while toggling, automatic self-exclusion, and bulk **Select Visible / Invert / Copy / Paste** package list tools.
- **Concord Lab**: Live **Active Flows** with Pause/Sort and a Glass Connection Detail Sheet, lazy-paginated **Routing Rules**, real-time **Logs & DNS**, **Modules** (Surge `.sgmodule` / Loon / QX / Stash), HTTPS **MITM** + Root CA export, **QuickJS** scripting, **13-service Unlock Probes**, and on-demand **Tailscale / Headscale**.

### 3. Offline-First Companion (Zero API Key Required)
- **Works 100% Offline Out of the Box**: Enable Companion in Settings (or directly from Overview) with **zero API key** and **zero network requests**. Run 15 built-in slash commands (`/diag` 7-point health scorecard, `/fastest` full-group node ranking, `/mode`, `/vpn`, `/test`, `/probe`, `/memory`, `/tailscale`, `/traffic`, `/dns`, `/geodb`, `/tips`, `/pack`, `/help`) or natural trilingual prompts.
- **Optional Local LLM & BYOK Cloud**: Seamlessly scales up to loopback local LLMs (`http://127.0.0.1` / `http://localhost`, e.g., Ollama / `llama.cpp`, no key required) or **OpenAI-compatible / DeepSeek / Google Gemini** (including reasoning/thinking models), with 1-tap switching between `Local · Offline` and `LLM` modes.
- **Strict Privacy & Confirmation Guardrails**: Local turns are never sent to cloud LLMs; API keys live in `0600` write-only `noBackupFilesDir`; requests execute natively over Concord's local loopback proxy (Fail-Closed when VPN is active); and every app action requires explicit approval on a full-JSON confirmation card.
- **Open Companion Pack Spec (`v1.1`)**: Import external `.zip` wallpaper & zero-SDK soft-mesh WebGL2 Live2D packs ([`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md)) with strict Zip-Slip/symlink sandboxing. Zero personal artwork ships in the repo.

### 4. Pure-Rust Core & Hardened Security
- **Broad Modern Protocol Support**: Clash-compatible YAML, VLESS/REALITY, Hysteria2, TUIC, AnyTLS, NaiveProxy, WireGuard / AmneziaWG, and declarative `config.compose` overrides.
- **Offline Bundled GeoDB**: Ships with DEFLATE-compressed `geoip.metadb`, `GeoSite.dat`, and `ASN.mmdb` seeded atomically on first launch with SHA-256 verification.
- **Defense-in-Depth IPC & Routing**: App-private `FILESYSTEM` Unix socket with bidirectional `SO_PEERCRED` UID checks, `0600` secrets excluded from Android backup/D2D, Fail-Closed loopback proxy with zero OS DNS leaks, and IPv4/IPv6 LAN bypass preserving Fake-IP & Tailscale routes.

---

## Architecture Overview

```mermaid
flowchart LR
  subgraph UI["UI Process (dev.prisme.concord)"]
    WV["WebView · React + WebGL2 Liquid Glass"]
    L2D["Soft-Mesh WebGL2 Live2D (VRAM Hibernation)"]
    LC["Offline Companion Engine (15 Commands)"]
    BR["PrismeConcordBridge & 512 KiB WebP Icon LRU"]
    WV --- L2D
    WV --- LC
    WV <--> BR
  end

  IPC["App-Private FILESYSTEM Unix Socket\n(noBackupFilesDir/vpn.ipc.sock · SO_PEERCRED UID)"]

  subgraph VPN["Isolated VPN Process (dev.prisme.concord:vpn)"]
    SVC["PrismeVpnService & VpnIpcServer"]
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

## Quick Start

### Install Prebuilt Signed Release APK (Recommended)
1. Download the latest **`prisme-concord-v*-arm64-release.apk`** and `SHA256SUMS.txt` from [GitHub Releases](https://github.com/Prot0Type0/prisme-concord/releases/latest).
2. Verify the SHA-256 checksum and install on Android 8.0+ (`arm64-v8a`).
   - Releases from `v0.3.0+` are signed with the permanent release keystore and upgrade cleanly in-place without uninstalling.
   - On Samsung Dual Messenger or multi-user devices via ADB, pass `--user 0` to avoid duplicate secondary-profile icons:
     ```bash
     adb install -r --user 0 prisme-concord-v0.4.0-arm64-release.apk
     ```
3. Open **Profiles**, import a Clash / Concord YAML subscription URL or local file, grant Android VPN permission once, and tap **Connect VPN**.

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
# Companion Pack CLI unit & security tests
python3 scripts/test_pack_cli.py

# Upstream Concord JSON-RPC 2.0 schema drift check (80 upstream methods)
python3 scripts/check_rpc_schema.py

# Web frontend typecheck & unit tests (9 suites / 67 tests)
(cd web && npx tsc --noEmit && npm test)

# Android JVM unit tests (12 suites / 82 tests)
(cd android && ./gradlew testDebugUnitTest)
```

</details>

---

## Documentation & Project Layout

```text
prisme-concord/
├── android/               # Standalone Android app (Kotlin :vpn/UI + C11 JNI + Gradle)
├── web/                   # WebGL2 Liquid Glass frontend (Vite + React + TypeScript + 3-locale i18n)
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
