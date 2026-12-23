<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg">
  <img alt="Prisme Concord Logo" src="./docs/assets/logo-light.svg" width="96" height="96">
</picture>

# Prisme Concord

**A standalone Android proxy client built on the pure-Rust [Concord](https://github.com/concord-net/concord) core, an isolated `:vpn` process, and a foldable-first WebGL2 Liquid Glass interface.**

**English** · [简体中文](./README.zh-CN.md) · [日本語](./README.ja.md)

[![Android CI](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml/badge.svg)](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml)
[![Release](https://img.shields.io/github/v/release/Prot0Type0/prisme-concord?style=flat-square&color=C8A97E&label=Release)](https://github.com/Prot0Type0/prisme-concord/releases/latest)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0--or--later-7EB4E8?style=flat-square)](./LICENSE)
[![Core: Concord Rust](https://img.shields.io/badge/Core-Concord%20(Rust)-D6AE78?style=flat-square)](https://github.com/concord-net/concord)
[![Android API 26+](https://img.shields.io/badge/Android-8.0%2B%20%7C%2016%20KB%20Aligned-52B788?style=flat-square)](./docs/ARCHITECTURE.md)

</div>

---

## Why Prisme Concord?

Most Android proxy clients either run a single monolithic process that keeps heavy UI/runtime memory resident in the background, or wrap an older Go core with high GC overhead. **Prisme Concord** combines Concord's pure-Rust embedded engine with strict Android process isolation, tactile optical UI craft, and open extensibility:

| Dimension | Prisme Concord | Typical Single-Process Clients |
| :--- | :--- | :--- |
| **Background `:vpn` Footprint** | **~55–63 MB resident PSS** (`0 KB` Graphics / `0` WebViews in `:vpn`) | Often 110–180+ MB with UI & Go GC retained |
| **Process Isolation & IPC** | Dedicated `dev.prisme.concord:vpn` + private `FILESYSTEM` Unix socket with bidirectional `SO_PEERCRED` UID checks | Single process or loopback HTTP control port |
| **Tailscale / Headscale Mesh** | **On-demand `dlopen()`** (`libconcord_tsnet.so`) — **0 B RAM when disabled** | Always linked in or requires a separate VPN app |
| **Foldable & Mobile UX** | WebGL2 Liquid Glass, 60fps FLIP magnetic Bento home, adaptive `<720px` cover & `>=720px` unfolded layouts | Static list layout, desktop ports |
| **Personalization & AI** | Open `.zip` Companion Pack `v1.1` (zero-SDK soft-mesh WebGL2 Live2D) + opt-in BYOK AI (disabled by default) | Closed themes or none |

---

## Key Features

### 1. Pure-Rust Core & Hardened `:vpn` Architecture
- **True Multi-Process Isolation**: `PrismeVpnService` and `PrismeTileService` run exclusively in `android:process=":vpn"`. Closing the UI frees WebView memory completely while the native Rust core stays alive at ~55–63 MB PSS with automatic `core.releaseMemory()` and `memoryWatchdog`.
- **In-Process JSON-RPC 2.0**: Direct C11 JNI callback bridge (`concord_open_callback` / `concord_send`) without exposing local HTTP control APIs.
- **Hardened `VpnService` & Routing**: Per-app blacklist/whitelist split tunneling (frozen sort order while toggling, automatic self-exclusion), IPv4/IPv6 LAN bypass (including `fc00::/7` and API 26–32 66-CIDR complement), `protect(fd)`, UID/package attribution, Quick Settings tile, and screen-off-aware notification speed monitor.
- **Android 15+ 16 KB Page-Size Ready**: All three native libraries (`libconcord.so`, `libconcord_tsnet.so`, `libprisme_jni.so`) are built and CI-verified for 16 KB ELF `PT_LOAD` and `zipalign -P 16` alignment.

### 2. Foldable-First WebGL2 Liquid Glass UI
- **Adaptive Champagne Pearl & Obsidian Prism Themes**: Ships with a clean, neutral editorial aesthetic powered by WebGL2 optical refraction (`bilalgursen/liquid-glass`), Quick glass transitions (`setGlassTempo('quick')`), scroll-safe sliders, and full 3-language UI (**English / 简体中文 / 日本語**, 508 aligned keys).
- **60fps Magnetic Bento Home Grid**:
  - Edit-mode inner-tap lockout (`inert`) + full-card long-press drag + viewport-edge auto-scrolling + corner `1/2 ↔ 2/2` resize with zero-stuck `window`-level pointer recovery.
  - Tap the half-width **Outbound & Unlock** card to open a full 13-service media/AI probe detail dialog.
- **High-Density Node & Profile Management**: Compact proxy group cards, latency sorting, favorite nodes, collapsible per-profile compatibility warnings, and built-in HTTPS GitHub Releases update check.

### 3. Concord-Native Protocols, On-Demand Tailscale & Power-User Lab
- **Broad Protocol Support**: Clash-compatible YAML profiles, VLESS/REALITY, Hysteria2, TUIC, AnyTLS, NaiveProxy, WireGuard / AmneziaWG, and declarative `config.compose` overrides.
- **Built-In On-Demand Tailscale / Headscale**: Dynamically `dlopen()`s `libconcord_tsnet.so` only when enabled (**0 B** `:vpn` RAM when off), with `0600` write-only auth-key storage and CGNAT (`100.64.0.0/10`) + Tailscale IPv6 (`fd7a:115c:a1e0::/48`) route preservation even when LAN bypass is enabled.
- **Concord Lab**: Surge `.sgmodule` / Loon / QX / Stash modules, HTTPS MITM with Root CA public-certificate export, QuickJS scripting, real-time log & DNS watchers, and 13-service unlock probes.

### 4. Open Companion Pack Spec (`v1.1`) & Zero-SDK Soft-Mesh Live2D
- Import external `.zip` theme & companion packs ([`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md)) with multi-aspect wallpapers (desktop / foldable / mobile, day & night) and a lightweight WebGL2 soft-mesh Live2D stage (`soft-mesh-v1`).
- Features whole-body coupled 2.5D gyroscope parallax with auto-recenter, ambient optical aura, theme-linked outfit variants, framing zoom/offset micro-tuning, status empathy bubbles, and a quick favorite-node switcher dock.
- Strictly sandboxed against Zip-Slip, symlinks, and zip bombs; **zero personal artwork ships in the repository**.

### 5. Optional BYOK AI Companion (Disabled by Default)
- **Zero Traffic When Off**: Disabled by default (`aiEnabled = false`); enabling it reveals a dedicated **Companion Chat** tab (`<720px` compact 122px horizontal mini-stage with keyboard-focus auto-hide; `>=720px` 38%/62% unfolded split lounge).
- **Multi-Provider & Thinking-Model Native**: Supports **OpenAI-compatible** (including single-slash `vendor/model` gateways like OpenRouter & SiliconFlow), **DeepSeek**, and **Google Gemini**—with unconstrained output budgets for thinking/reasoning models (Gemini thinking models, DeepSeek Reasoner, `o*`, `gpt-5+`), Gemini `thought` part filtering, `120s` HTTP / `130s` IPC timeouts, and automatic model listing (`listAiModelsAsync`).
- **Privacy & Confirmation Guardrails**: API keys live solely in `noBackupFilesDir/ai_companion_key.secret` (`0600`, write-only, never exported or logged); requests execute natively in Kotlin over Concord's local mixed-port proxy while VPN is connected (no WebView CSP relaxation); diagnostic context is scrubbed of YAML/credentials/IPs; and every app action requires an explicit full-JSON confirmation card.

---

## Architecture Overview

```mermaid
flowchart LR
  subgraph UI["UI Process (dev.prisme.concord)"]
    WV["WebView · React + WebGL2 Liquid Glass"]
    L2D["Soft-Mesh WebGL2 Live2D Stage"]
    BR["PrismeConcordBridge"]
    WV --- L2D
    WV <--> BR
  end

  IPC["App-Private FILESYSTEM Unix Socket\n(noBackupFilesDir/vpn.ipc.sock · SO_PEERCRED UID)"]

  subgraph VPN["Isolated VPN Process (dev.prisme.concord:vpn)"]
    SVC["PrismeVpnService & VpnIpcServer"]
    JNI["C11 JNI Bridge (libprisme_jni.so)"]
    CORE["Pure-Rust Concord Core (libconcord.so)"]
    TS["On-Demand Tailscale (libconcord_tsnet.so · dlopen)"]
    AI["Native BYOK AiCompanionClient (0600 key)"]
    TUN["Android TUN Interface"]

    SVC <--> JNI
    JNI <--> CORE
    CORE -. "dlopen when enabled" .-> TS
    CORE <--> TUN
    SVC <--> AI
    AI -. "127.0.0.1:mixedPort" .-> CORE
  end

  BR <--> IPC
  IPC <--> SVC
```

---

## Quick Start

### Option 1 — Install Prebuilt APK
1. Download the latest `prisme-concord-v*-arm64-debug.apk` and `SHA256SUMS.txt` from [GitHub Releases](https://github.com/Prot0Type0/prisme-concord/releases/latest).
2. Verify the SHA-256 checksum and install on Android 8.0+ (`arm64-v8a`).
   - On Samsung Dual Messenger or multi-user devices via ADB, pass `--user 0` to avoid duplicate secondary-profile installs:
     ```bash
     adb install -r --user 0 prisme-concord-v0.2.8-arm64-debug.apk
     ```
3. Import a Clash-compatible YAML profile in **Profiles**, grant Android VPN permission once, and tap **Connect VPN**.

### Option 2 — Build from Source

#### Prerequisites
- Rust `1.100.0` (matching `third_party/concord` MSRV) + `aarch64-linux-android` target (`rustup target add aarch64-linux-android`)
- Go `1.27.3` (pinned in `third_party/concord/crates/tsnet/go/go.mod`; pass `-SkipTsnet` / `--skip-tsnet` to omit Tailscale)
- Android SDK (API 35), Android NDK `28.2.13676358`, CMake `3.22+` / `3.31+`, JDK 17
- Node.js `22+` (`npm`), Python `3.10+` (standard library only), and `perl`

#### 1. Clone with submodules
```bash
git clone --recursive https://github.com/Prot0Type0/prisme-concord.git
cd prisme-concord
```

#### 2. Build `libconcord.so` & `libconcord_tsnet.so` (`arm64-v8a`)
```powershell
# Windows (PowerShell)
./scripts/build-concord-android.ps1
# Optional: -SkipTsnet or -OnlyTsnet
```
```bash
# Linux / macOS
./scripts/build-concord-android.sh
# Optional: --skip-tsnet or --only-tsnet
```

#### 3. Build Web Frontend & Sync to `android/app/src/main/assets/www/`
> **Note:** `android/app/src/main/assets/www/` is gitignored and is not built automatically by Gradle. Always sync `web/dist/` before running `gradlew assembleDebug`.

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

#### 4. Fetch Bundled GeoDB Assets into `android/app/src/main/assets/geodb/`
> **Note:** `android/app/src/main/assets/geodb/` is gitignored. Running `fetch-geodb.py` bundles `geoip.metadb`, `GeoSite.dat`, and `ASN.mmdb` (DEFLATE-compressed inside the APK) so first-connect startup seeds them offline without blocking on network downloads.

```bash
python3 scripts/fetch-geodb.py
```

#### 5. Build Debug APK & Verify 16 KB Alignment
```bash
cd android
./gradlew testDebugUnitTest assembleDebug
# Optional (for forks): override or disable the GitHub Releases update repository
./gradlew assembleDebug -PprismeGithubRepo=<owner/repo>
"$ANDROID_SDK_ROOT/build-tools/35.0.0/zipalign" -c -P 16 -v 4 app/build/outputs/apk/debug/app-debug.apk
```

---

## Automated Tests & Contract Verification

```bash
# Companion Pack CLI unit & security tests (Zip-Slip, symlink, schema, legacy rig upgrade)
python3 scripts/test_pack_cli.py

# Upstream Concord JSON-RPC 2.0 schema drift check (third_party/concord/schema/api.json)
python3 scripts/check_rpc_schema.py

# Web frontend typecheck & unit tests
(cd web && npx tsc --noEmit && npm test)

# Android JVM unit tests
(cd android && ./gradlew testDebugUnitTest)
```

---

## Documentation & Project Layout

```text
prisme-concord/
├── android/                     # Standalone Android app (Kotlin :vpn/UI + C11 JNI + Gradle)
├── web/                         # Liquid Glass frontend (Vite + React + TypeScript + i18n)
├── third_party/concord/         # Git submodule pinned to concord-net/concord (GPL-3.0-or-later)
├── scripts/                     # NDK build scripts, Companion Pack CLI, and schema/pack tests
├── docs/                        # Architecture, JSON-RPC contract, and Companion Pack spec
├── .github/workflows/           # Reproducible GitHub Actions CI for libconcord.so, tests & APK
├── PROGRESS.md                  # Engineering progress and verification log
├── CONTRIBUTING.md              # Contribution guidelines & commit conventions
└── LICENSE                      # GNU GPL v3.0
```

- [Architecture (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)
- [JSON-RPC 2.0 Contract (`docs/RPC_CONTRACT.md`)](./docs/RPC_CONTRACT.md)
- [Companion & Theme Pack Spec (`docs/COMPANION_PACK_SPEC.md`)](./docs/COMPANION_PACK_SPEC.md)
- [Contributing Guide (`CONTRIBUTING.md`)](./CONTRIBUTING.md)

---

## Acknowledgements & License

- Built on the pure-Rust [concord-net/concord](https://github.com/concord-net/concord) core (`GPL-3.0-or-later`).
- Optical WebGL2 refraction primitives adapted from [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass).
- Licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** — see [LICENSE](./LICENSE).
