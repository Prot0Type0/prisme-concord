# Prisme Concord

An open-source, standalone Android proxy client built on the pure-Rust [Concord](https://github.com/concord-net/concord) core (`libconcord.so`), an isolated `:vpn` Android `VpnService` process, and a foldable-first optical Liquid Glass WebGL2 interface.

> **Status:** `v0.2.8` — Isolated `:vpn` process (~51–60 MB resident PSS), app-private `FILESYSTEM` Unix IPC with bidirectional `SO_PEERCRED` UID verification, 3-language UI (`zh-CN` / `en` / `ja`), 60fps GPU FLIP magnetic drag-reorder & corner-resize Bento home grid (full-card edit drag, inner-tap lockout, edge auto-scroll, half-width Outbound/Probe 13-service detail modal), full-body coupled 2.5D gyroscope Live2D Companion stage (ambient aura backdrop, quick favorite-node switcher dock, framing controls, Pack `v1.1` + optional `personaHint`), opt-in BYOK AI Companion (disabled by default; native OpenAI-compatible / Gemini thinking-model / DeepSeek HTTPS client supporting `vendor/model` namespaced IDs on OpenAI-compatible gateways, `120s` HTTP / `130s` IPC reasoning timeout, automatic model listing via `listAiModelsAsync`, `0600` key isolation, compact outer-screen `<720px` & split-pane `>=720px` chat lounge via bottom-nav entry when enabled, & explicit action confirmation), on-demand Tailscale mesh (`libconcord_tsnet.so`, 0 B RAM when disabled), collapsible profile warnings, Quick Liquid Glass tempo & scroll-safe sliders, Concord Lab, screen-off-aware notification speed monitor, and built-in GitHub Releases update check.

## Why Concord + Prisme?

- **Pure-Rust Embedded Core (`libconcord.so`) in an Isolated `:vpn` Process**: `PrismeVpnService` and `PrismeTileService` run in `dev.prisme.concord:vpn`. The UI process never loads `libconcord.so`; when the UI closes, only the native Rust VPN process stays resident (~55–65 MB PSS) with automatic lossless `core.releaseMemory()` and `memoryWatchdog`.
- **Hardened Android `VpnService` & IPC**: Full control over `VpnService.Builder` (blacklist/whitelist per-app bypass with self-exclusion, IPv4/IPv6 LAN bypass including `fc00::/7` and API 26–32 66-CIDR complement, `protect(fd)`, UID/package resolution, Quick Settings tile, `concord_adopt_fd` single-ownership TUN handoff, and app-private `noBackupFilesDir/vpn.ipc.sock` IPC with bidirectional `SO_PEERCRED` UID validation).
- **In-Process JSON-RPC 2.0**: Direct callback-based bidirectional RPC (`concord_open_callback` / `concord_send`) without exposing local HTTP control ports.
- **Concord-Native Capabilities**: Supports Clash-compatible profiles, VLESS/REALITY, Hysteria2, TUIC, AnyTLS, NaiveProxy, WireGuard/AmneziaWG, on-demand Tailscale / Headscale mesh (`libconcord_tsnet.so`, 0 B RAM when disabled), declarative `config.compose` overrides, Surge `.sgmodule` / Loon / QX / Stash modules, HTTPS MITM + Root CA export, QuickJS scripts, live logs/DNS lab, and 13-service unlock probes.
- **Foldable-First Liquid Glass UI + Open Companion Pack Spec (`v1.1`)**: Ships with a clean, neutral Champagne Pearl / Obsidian Prism default theme, 60fps GPU FLIP magnetic drag-reorder & corner-resize Bento home widgets (with full-card long-press drag, edit-mode inner-tap lockout, viewport-edge auto-scrolling, and a tap-to-expand 13-service detail modal on half-width Outbound/Probe cards), Quick glass transitions (`setGlassTempo('quick')`), scroll-safe sliders preventing accidental vertical-scroll touches, collapsible per-profile compatibility warnings, an optional HTTPS GitHub Releases update checker, and an open `.zip` pack importer ([`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md)) supporting custom multi-aspect wallpapers and zero-SDK soft-body WebGL Live2D companions with full-body coupled 2.5D gyroscope parallax, ambient aura stage, quick favorite-node dock, framing micro-adjustments, status empathy bubbles, and theme-linked outfit variants—keeping all personal assets strictly outside the repository.
- **Optional BYOK AI Companion (Disabled by Default)**: Users who opt in can bring their own **OpenAI-compatible** (including `vendor/model` single-slash aggregator IDs), **Gemini** (including thinking models with internal `thought` part filtering and unconstrained output budgets), or **DeepSeek** API key (`120s` HTTP / `130s` IPC reasoning timeout) to fetch available models natively (`listAiModelsAsync`) and open a dedicated Companion Chat lounge (compact horizontal mini-stage on `<720px` outer screens with keyboard-focus auto-hide, 38%/62% split lounge on `>=720px` unfolded displays, directly accessible from the bottom navigation bar when enabled) using sanitized, non-secret telemetry snapshots (raw YAML, credentials, and server IPs are never sent). Requests execute natively in Kotlin (`AiCompanionClient`, automatically routing remote endpoints via Concord's local proxy while VPN is connected) without relaxing the WebView's strict CSP; API keys live solely in `noBackupFilesDir/ai_companion_key.secret` (`0600`, write-only, excluded from exports/logs), and every state-changing action requires explicit user confirmation.

## Repository Layout

```text
prisme-concord/
├── android/                     # Standalone Android app (Kotlin :vpn/UI + C11 JNI + Gradle)
├── web/                         # Liquid Glass frontend (Vite + React + TypeScript + i18n)
├── third_party/concord/         # Git submodule pinned to concord-net/concord (GPL-3.0-or-later)
├── scripts/                     # NDK build scripts, Companion Pack CLI, and schema/pack tests
├── docs/                        # Architecture, JSON-RPC contract, and Companion Pack spec
├── .github/workflows/           # Reproducible GitHub Actions CI for libconcord.so, tests & APK
├── PROGRESS.md                  # Engineering progress and verification log
└── LICENSE                      # GNU GPL v3.0
```

## Quick Build

### Prerequisites
- Rust `1.100.0` (matching `third_party/concord` MSRV) with `aarch64-linux-android` target (`rustup target add aarch64-linux-android`)
- Go `1.27.3` (exact version pinned in `third_party/concord/crates/tsnet/go/go.mod` for on-demand Tailscale `libconcord_tsnet.so`; pass `-SkipTsnet` / `--skip-tsnet` to omit Tailscale)
- Android SDK (API 35), Android NDK `28.2.13676358`, CMake `3.22+` / `3.31+`, JDK 17
- Node.js `22+` (`npm`) for building the Web frontend bundled into `android/app/src/main/assets/www/`
- Python `3.10+` (standard library only; for Companion Pack tooling and contract tests)
- `perl` (bundled with Git for Windows or standard on Linux/macOS)

### 1. Clone with submodules
```bash
git clone --recursive https://github.com/Prot0Type0/prisme-concord.git
cd prisme-concord
```

### 2. Build `libconcord.so` & `libconcord_tsnet.so` (`arm64-v8a`)
```powershell
# Windows (PowerShell) — builds both libconcord.so and on-demand libconcord_tsnet.so
./scripts/build-concord-android.ps1
# Optional flags: -SkipTsnet (omit Tailscale library) or -OnlyTsnet (rebuild tsnet only)
```
```bash
# Linux / macOS
./scripts/build-concord-android.sh
# Optional flags: --skip-tsnet or --only-tsnet
```
> Both scripts verify 16 KB ELF alignment and exported C ABI symbols, and automatically restore `third_party/concord/assets/ca-certificates.crt` on exit so the submodule stays clean. `libconcord_tsnet.so` is loaded on demand via `dlopen` only when Tailscale is enabled (0 B runtime overhead when disabled).

### 3. Build Web Frontend & Sync to `android/app/src/main/assets/www/`
> **Important:** `android/app/src/main/assets/www/` is gitignored and is **not** automatically built by Gradle. Always run this step on a fresh clone before `gradlew assembleDebug` (otherwise the APK will open to a blank WebView).

```powershell
# Windows (PowerShell)
Push-Location web
npm ci
npx tsc --noEmit
npm run build
Pop-Location
if (Test-Path android\app\src\main\assets\www) { Remove-Item android\app\src\main\assets\www -Recurse -Force }
New-Item -ItemType Directory -Path android\app\src\main\assets\www -Force | Out-Null
Copy-Item web\dist\* android\app\src\main\assets\www\ -Recurse -Force
```
```bash
# Linux / macOS
(cd web && npm ci && npx tsc --noEmit && npm run build)
rm -rf android/app/src/main/assets/www
mkdir -p android/app/src/main/assets/www
cp -r web/dist/* android/app/src/main/assets/www/
```

### 4. Build Android Debug APK & Verify 16 KB Page Alignment
```bash
cd android
./gradlew testDebugUnitTest assembleDebug
# Optional (for forks): override or disable the default Prot0Type0/prisme-concord update repo
./gradlew assembleDebug -PprismeGithubRepo=Prot0Type0/prisme-concord
"$ANDROID_SDK_ROOT/build-tools/35.0.0/zipalign" -c -P 16 -v 4 app/build/outputs/apk/debug/app-debug.apk
```
> `BuildConfig.GITHUB_REPO` defaults to `Prot0Type0/prisme-concord` so **Settings → About → Check for updates** queries `https://api.github.com/repos/Prot0Type0/prisme-concord/releases/latest` (HTTPS-only, browser handoff only—no automatic APK download/install). Forks can override it with `-PprismeGithubRepo=<owner/repo>` or pass `-PprismeGithubRepo=` to report updates as unconfigured.

## Verification & Automated Tests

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

## Documentation

- [Architecture (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)
- [JSON-RPC 2.0 Contract (`docs/RPC_CONTRACT.md`)](./docs/RPC_CONTRACT.md)
- [Companion & Theme Pack Spec (`docs/COMPANION_PACK_SPEC.md`)](./docs/COMPANION_PACK_SPEC.md)

## License

Licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** — see [LICENSE](./LICENSE).
This project embeds and links against [concord-net/concord](https://github.com/concord-net/concord) (`GPL-3.0-or-later`).
