<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg">
  <img alt="Prisme Concord Logo" src="./docs/assets/logo-light.svg" width="96" height="96">
</picture>

# Prisme Concord

**A fast, low-memory open-source Android proxy & VPN client compatible with Clash / Mihomo YAML, VLESS REALITY, Hysteria2, TUIC, AnyTLS, WireGuard, and Tailscale — powered by the pure-Rust [Concord](https://github.com/concord-net/concord) core, an isolated `:vpn` process, and a foldable-first WebGL2 Liquid Glass & Crystal UI.**

**English** · [简体中文](./README.zh-CN.md) · [日本語](./README.ja.md)

[![Android CI](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml/badge.svg)](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml)
[![Release](https://img.shields.io/github/v/release/Prot0Type0/prisme-concord?style=flat-square&color=C8A97E&label=Release)](https://github.com/Prot0Type0/prisme-concord/releases/latest)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0--or--later-7EB4E8?style=flat-square)](./LICENSE)
[![Core: Concord Rust](https://img.shields.io/badge/Core-Concord%20(Rust)-D6AE78?style=flat-square)](https://github.com/concord-net/concord)
[![Android API 26+](https://img.shields.io/badge/Android-8.0%2B%20%7C%20arm64%20%7C%2016%20KB-52B788?style=flat-square)](./docs/ARCHITECTURE.md)
[![i18n](https://img.shields.io/badge/Languages-EN%20%C2%B7%20%E7%AE%80%E4%B8%AD%20%C2%B7%20%E6%97%A5%E6%9C%AC%E8%AA%9E-9B8AFB?style=flat-square)](./web/src/lib/i18n.tsx)

<br />

[![Download Latest APK (v0.5.1)](https://img.shields.io/badge/Download%20APK-v0.5.1%20arm64--v8a%20(Signed)-1F8F63?style=for-the-badge&logo=android&logoColor=white)](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.5.1/prisme-concord-v0.5.1-arm64-release.apk)
[![All Releases](https://img.shields.io/badge/GitHub%20Releases-Changelog%20%26%20SHA256-3A3129?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Prot0Type0/prisme-concord/releases/latest)

</div>

---

## Quick Download & Install

| File | Target | Direct Link | Notes |
| :--- | :--- | :--- | :--- |
| **Signed Release APK (`v0.5.1`)** | Android 8.0+ (`arm64-v8a`, Android 15/16 16 KB page-aligned) | [prisme-concord-v0.5.1-arm64-release.apk](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.5.1/prisme-concord-v0.5.1-arm64-release.apk) | Permanent release keystore (`v0.3.0+` upgrades cleanly in-place); offline GeoIP / GeoSite / ASN GeoDB bundled |
| **SHA-256 Checksums** | Integrity verification | [SHA256SUMS.txt](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.5.1/SHA256SUMS.txt) | Run `sha256sum -c SHA256SUMS.txt` before sideloading |
| **Latest Release Page** | Release notes & older builds | [GitHub Releases (Latest)](https://github.com/Prot0Type0/prisme-concord/releases/latest) | Also supports in-app update checks in **Settings → About** |

1. Download **`prisme-concord-v0.5.1-arm64-release.apk`** above and install directly on Android 8.0+ (`arm64-v8a`).
   - Upgrading from `v0.3.0+` works in-place without uninstalling or losing profiles.
   - On Samsung Dual Messenger or multi-user devices via ADB, pass `--user 0` to avoid duplicate secondary-profile icons:
     ```bash
     adb install -r --user 0 prisme-concord-v0.5.1-arm64-release.apk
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

Most Android Clash/proxy clients keep their entire UI runtime resident in the background or wrap garbage-collected cores with unpredictable memory spikes. **Prisme Concord** isolates networking inside a lean pure-Rust `:vpn` process while delivering a tactile 120Hz WebGL2 Liquid Glass & Crystal UI engineered for everyday phones and foldables.

### Memory & Performance Engineering (`v0.5.0`)

| What Matters | Prisme Concord (`v0.5.0`) | Why It Helps |
| :--- | :--- | :--- |
| **Isolated `:vpn` Process** | **~45–63 MB steady PSS** on Galaxy Z Fold 7 (`0 KB` Graphics · `0` WebViews) | Swiping away the UI releases 100% of WebView memory while your tunnel keeps running. |
| **Idle `:vpn` & Background Trim** | Unbinds `ACTION_BIND_IPC` on `onStop()`, evicts icon/WebView RAM caches, applies `Cache-Control: no-store` on local assets, sets `RENDERER_PRIORITY_IMPORTANT` (`waivedWhenNotVisible = true`), and serializes pressure/trim via `MemoryPressureController` | When VPN is OFF, `:vpn` exits cleanly; background UI drops transient caches without breaking foreground dialogs or multi-window splits. |
| **Zero-Overhead Opt-In Lab & Tailscale** | **Concord Lab** stays unmounted at the bottom of Settings until manually enabled (`0` RAM/WebGL when off); Tailscale (`libconcord_tsnet.so`) dynamically `dlopen()`s only when enabled (**0 B** when off) | Full power-user diagnostics and Tailscale/Headscale mesh without paying memory overhead during daily use. |
| **Lean App Listing & Icon Budget** | `getInstalledApplications(0)` (skips multi-MB `<meta-data>` Bundles), deferred loading until Profiles opens, off-tab icon bitmap release, `512 KiB` `72×72` WebP icon LRU, `LruCache(256)` UID lookup cache | Smooth scrolling through 600+ installed apps with minimal RAM spikes. |
| **WebGL2 & Live2D VRAM Discipline** | Clamped textures (`≤1280px` / `≤1024px` Lite), 1-by-1 streaming upload + `bitmap.close()`, instant 0ms background Live2D hibernation, strict off-tab WebGL unmount, **0 `[data-glass-host]` in Lite Mode across all 5 tabs** | Prevents GPU VRAM bloat across tabs and background states while keeping Lite Mode genuinely zero-WebGL. |
| **120Hz Silky Spring Motion** | Keep-Alive tab cache (`9.8–15.2ms` revisit switches), synchronized **420ms spring** tab & `<GlassLens>` glide (`prefers-reduced-motion` compliant), interruptible WAAPI FLIP tile editor | Silky, unhurried tab transitions and zero-jump Bento tile editing. |
| **Android 15/16 16 KB Ready** | All 3 native `.so` libraries CI-verified for 16 KB ELF `PT_LOAD` + `zipalign -P 16` | Ready for modern Android 15/16 `arm64-v8a` devices out of the box. |

---

## Highlights

### 1. Crystal Glass Materiality, Expanded WebGL2 Liquid Glass & 420ms Spring Motion
- **Harmonized Crystal & WebGL2 Refraction**: Non-WebGL surfaces (`.prisme-chrome` `blur(20px)` sticky header & floating dock, `.bento-panel`, `.bento-tile`, `.bento-subpanel`, `.prisme-chip`) share crisp layered crystal bevels, top specular rims, and low-opacity clarity floors matched to real WebGL2 Liquid Glass refraction in both Pearl Light and Obsidian Dark modes.
- **Expanded Liquid Glass Controls**: Merged single-host header **Language + Day/Night** `<GlassButtonGroup>`, WebGL2 Liquid Glass on **Probe** (`GlassSwap` / `<GlassButtonGroup>`), **Release Memory Pool** (`<GlassActionButton>` with `MemoryStick`), active **Proxies Policy Group** pill (0px vertical micro-scroll), Overview VPN CTA (emerald green when connected), Settings `<GlassSelect>` / `<GlassTabs>`, and floating capsule `<GlassLens>` navigation.
- **Silky 420ms Spring Navigation & Centered Companion**: Simplified **5-tab navigation bar** (`Overview · Proxies · Companion · Profiles · Settings`) with synchronized 420ms spring lens & page transitions and a dead-center faceted crystal **Companion** orb (`>=720px` adapts into a compact left side rail; navigation remains visible on Companion).
- **Full Optical Customization & FlClash-Inspired Bento Editor**: Live **Wallpaper Visibility** (`0–100%`), **Card Glass Opacity** (`18–92%`), **Glass Blur** (`0–12px`), **Tab Transition** (`Slide` / `Fade`), **Lite Performance Mode** (`0` WebGL hosts), and straddling corner tile controls (`drag`, `×` hide, `1/2 ↔ 2/2` resize) with WAAPI spring FLIP reordering.

### 2. Intuitive Proxy, Subscription, Split-Tunnel & Opt-In Concord Lab
- **Smart Node Management**: Nested proxy groups show their live resolved exit (`→ Node`) with 1-tap drill-down & Back breadcrumbs, **Locate Active Node**, calibrated latency colors (`<250ms` green / `250–600ms` amber / `>600ms` orange), live `done/total` batch delay progress, persistent **Hide Timeout**, and 1-tap **Faster Alternative** switching on Overview.
- **Rich Subscription Metadata**: Captures `Subscription-Userinfo` quota bars & expiry countdowns, `Profile-Update-Interval`, and RFC 5987 filenames, with **Update All**, **Copy URL**, and confirmed `clash://` / `prisme://` deep-link import.
- **Fast Per-App Split Tunneling**: Blacklist / Whitelist modes with frozen sort order while toggling, automatic self-exclusion, and bulk **Select Visible / Invert / Copy / Paste** package list tools.
- **Opt-In Concord Lab (Bottom of Settings)**: Manually enable **Concord Lab** at the end of Settings whenever you need live **Active Flows** (Pause/Sort + Glass Detail Sheet), lazy-paginated **Routing Rules**, real-time **Logs & DNS**, **Modules** (Surge `.sgmodule` / Loon / QX / Stash), HTTPS **MITM** + Root CA export, **QuickJS** scripting, declarative **Compose**, or on-demand **Tailscale / Headscale**.

### 3. Offline-First Companion (Enabled Out of the Box, Zero API Key)
- **Zero-Key Offline Experience**: Ready immediately in the center navigation slot with **zero API key** and **zero network requests**. Run 15 built-in slash commands (`/diag` 7-point health scorecard, `/fastest` full-group node ranking, `/mode`, `/vpn`, `/test`, `/probe`, `/memory`, `/tailscale`, `/traffic`, `/dns`, `/geodb`, `/tips`, `/pack`, `/help`) or natural trilingual prompts.
- **Optional Local LLM & BYOK Cloud**: Connect loopback local LLMs (`http://127.0.0.1` / `http://localhost`, e.g., Ollama / `llama.cpp`, no key required) or **OpenAI-compatible / DeepSeek / Google Gemini** (including reasoning/thinking models), switching between `Local · Offline` and `LLM` in one tap.
- **Strict Privacy & Confirmation Guardrails**: Local turns never leave the device; API keys live in `0600` write-only `noBackupFilesDir`; cloud requests route natively through Concord's local loopback proxy (Fail-Closed when VPN is active); every state-changing action requires manual approval on a full-JSON confirmation card.
- **Open Companion Pack Spec (`v1.1`)**: Import external `.zip` wallpaper & zero-SDK soft-mesh WebGL2 Live2D packs ([`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md)) with strict Zip-Slip/symlink sandboxing. Zero personal artwork ships in the repo.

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
# Companion Pack CLI unit & security tests (12 tests)
python3 scripts/test_pack_cli.py

# Upstream Concord JSON-RPC 2.0 schema drift check (80 upstream methods)
python3 scripts/check_rpc_schema.py

# Web frontend typecheck & unit tests (10 suites / 73 tests)
(cd web && npx tsc --noEmit && npm test)

# Android JVM unit tests (12 suites / 87 tests)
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
