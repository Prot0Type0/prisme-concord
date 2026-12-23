# Prisme Concord — Engineering Progress (SSOT)

## Current Milestone
**v0.2.9 (`versionCode = 10`) COMPLETE, 120Hz PERFORMANCE OVERHAULED, VERIFIED ON GALAXY Z FOLD 7 & AUDITED (`core-auditor` `failed: 0` across `#251`, `#256`, `#262`) — Public GitHub Repo Live (`https://github.com/Prot0Type0/prisme-concord`, `v0.2.8` Release & Green Android CI `#51310359224`); Ready for `v0.2.9` Commit / Push / Optional Release**

## Architecture Decisions
- **Official Public Repository**: `Prot0Type0/prisme-concord` (`https://github.com/Prot0Type0/prisme-concord`, `PUBLIC`, configurable for forks via `-PprismeGithubRepo=<owner/repo>`).
- **License**: `GPL-3.0-or-later` (aligned with `third_party/concord`; GPL-3.0 §5(d) notice & OSS credits displayed in Settings).
- **Package ID**: `dev.prisme.concord` (`versionCode = 10`, `versionName = "0.2.9"`; always install via `--user 0` on multi-user/Dual-Messenger devices).
- **Multi-Process `:vpn` Architecture & Security Boundaries**:
  - `PrismeVpnService` & `PrismeTileService` run in isolated `android:process=":vpn"` (`PrismeApp.onCreate` gates native core loading strictly to `:vpn`).
  - UI ↔ `:vpn` communicate over app-private `Namespace.FILESYSTEM` Unix socket (`noBackupFilesDir/vpn.ipc.sock`, dir `0700`, socket `0600`, stale unlink on start) with **bidirectional `SO_PEERCRED` UID validation**, `20 MiB` frame cap, transactional rollback on live-apply failure, and reconnect generation signaling (`window.__prismeIpcReconnected`).
  - C11 JNI (`concord_jni.c`) uses `pthread_key_create` TLS destructors to detach only newly attached native threads (`JNI_EDETACHED -> AttachCurrentThreadAsDaemon`) + `_Static_assert` ABI layout verification.
  - On-demand Tailscale (`libconcord_tsnet.so`, `16,617,320 B`, Go `1.27.3`, 4/4 `PT_LOAD 0x4000` 16 KB aligned, 14/14 `cts_*` symbols): loaded strictly via `dlopen()` when `tailscaleEnabled == true` (**0 B `:vpn` RAM when disabled**), injected via `source.compose` (`/mesh/tailscale`), `auth-key` isolated in `0600` `noBackupFilesDir/tailscale_auth_key.secret`, `100.64.0.0/10` (65-CIDR IPv4) & `fd7a:115c:a1e0::/48` (41-prefix IPv6 subtraction) preserved in TUN even when `bypassLan == true`.
  - Optional BYOK AI Companion (`aiEnabled = false` by default — 0 network traffic & 5-tab nav when off; centered 6-tab accent sparkle halo when enabled): first-class **OpenAI-compatible (including single-slash `vendor/model` IDs for OpenRouter / SiliconFlow) / DeepSeek (`https://api.deepseek.com/v1`, `deepseek-chat`, `deepseek-reasoner`) / Google Gemini** support, future-proof thinking/reasoning model support, native `listAiModelsAsync` & `aiCompanionChatAsync` on `:vpn` `Dispatchers.IO`, API key isolated in `0600` `noBackupFilesDir/ai_companion_key.secret`, automatically routed through active local `127.0.0.1:<mixedPort>` proxy when VPN is connected, SSRF/private-IP DNS rebinding blocked, `web/index.html` `script-src 'self'` CSP untouched, and full-JSON confirmation cards (`host-effects: false`, 9 control/sensitive config paths blocked).
- **Brand Identity (Option B Flat Vector — Split-Beam Spectral Prism)**:
  - Native Android `VectorDrawable` Adaptive Icon (`r <= 31.5dp` safe circle, `#12141B` obsidian background, Material You monochrome, matching notification & QS tile icons) + theme-aware pure SVG header/favicon badges + adaptive dark/light repository logos (`docs/assets/logo-{dark,light}.svg`).

## Milestones & Checklist

### Milestone 1 — Core Proof & Native Android VPN (COMPLETE)
- [x] `arm64-v8a` `libconcord.so` (`35,682,664 B`, 4/4 `LOAD 0x4000`, 6 C ABI symbols) + `libprisme_jni.so` (`12,232 B`, 3/3 `LOAD 0x4000`, `-std=c11 -Wall -Wextra -Werror`) + `libconcord_tsnet.so` (`16,617,320 B`, 4/4 `LOAD 0x4000`, 14/14 `cts_*` symbols).
- [x] First-boot non-VPN system DNS seeding + HTTPS-redirect-guarded official `MetaCubeX/meta-rules-dat@release` GeoDB pre-seeding.

### Milestone 2 — v0.2 → v0.2.8 Core UI, Low-RAM `:vpn`, Tailscale, BYOK AI, Public Launch & Green Linux CI (COMPLETE)
- [x] Dedicated `:vpn` isolation (`44.9–63.5 MB TOTAL PSS` steady-state on Fold 7, Native `10.0–15.3 MB`, Graphics `0 KB`, WebViews `0`, `VPN_TSNET_MAPS_WHEN_OFF = 0`).
- [x] Public GitHub launch (`c2cb99e`), `v0.2.8` Release (`prisme-concord-v0.2.8-arm64-debug.apk` + `SHA256SUMS.txt`), trilingual README (`README.md`, `README.zh-CN.md`, `README.ja.md`, `6da467d`), dynamic test-token hygiene (`a7ec6bd`), and 100% green GitHub Actions Linux `Android CI` (`aba3076`, Run `#51310359224`, `12m30s` building `libconcord.so`, `libconcord_tsnet.so`, 16 KB ELF verification, Web & Gradle tests, and `zipalign`ed APK).

### Milestone 2.10 — v0.2.9 FlClash/CMFA Delay Parity, 60fps/120Hz Performance Overhaul, Muse Liquid Glass Companion & Live Wallpaper Controls (COMPLETE)
- [x] **FlClash / CMFA Delay-Testing Parity & History Hydration (`VpnSettingsStore.kt`, `concord-rpc.ts`, `App.tsx`, `ProxiesView.tsx`, `OverviewView.tsx`, `SettingsView.tsx`)**:
  - Raised default `testTimeoutMs` to `8000ms` (slider up to `15000ms`), expanded `testConcurrency` up to `32`, added empty `testUrl = ""` ("Follow Profile / Group URL", omitted in RPC & `toCoreOptionsJson()`), plus FlClash HTTPS 204, CMFA HTTP 204, Cloudflare HTTPS 204, Apple Captive, and Custom presets.
  - Added `proxy.states` RPC & `extractDelaysFromHistory` hydration from Concord's `extra`/`history` delay records, cancelable batch delay testing, `Unified` badge when `unifiedDelay` is active, live active-node `unified-delay` ms in Overview top pill (`topDiff = 0`), and explicit `Cold Probe` labeling on the Outbound IP & 13-service card.
- [x] **60fps/120Hz Sliding Capsule Navigation, Directional Transitions & Muse Liquid Glass Companion (`App.tsx`, `CompanionChatView.tsx`, `CompanionStage.tsx`, `index.css`)**:
  - GPU `translate3d` sliding optical capsule indicator on mobile bottom dock & desktop side rail (`240ms cubic-bezier(0.32, 0.72, 0, 1)`), press micro-feedback (`scale(0.94)`), and snappy `150ms` directional view transitions settling cleanly at `transform: none`.
  - `aiEnabled === false` maintains a clean 5-tab bar (no `companion` tab); `aiEnabled === true` centers `companion` (`['overview', 'proxies', 'companion', 'profiles', 'network', 'settings']`) with a prominent accent sparkle halo.
  - `< 720px` outer cover: full-bleed frameless message thread, floating frosted Back button, unified 2-icon top-right capsule, sharp `84px` circular WebGL2 Live2D medallion (`gl.generateMipmap` + `LINEAR_MIPMAP_LINEAR` + `EXT_texture_filter_anisotropic` + up to `3x` DPR = `219×219` on Fold 7 `2.625x`, `252×252` at `3x`, idle `transform: none`, outside `pointerdown` & `Escape` dismiss), and authentic 3-surface WebGL2 Liquid Glass bottom composer. `>= 720px` unfolded preserves single-WebGL2 38%/62% split (`live2dCanvasCount === 1`).
- [x] **Live Wallpaper Visibility & 120Hz Lightweight Performance Overhaul (`MainActivity.kt`, `GlassToggle.tsx`, `GlassField.tsx`, `GlassPillButton.tsx`, `GlassPopoverSelect.tsx`, `OpticalBackdrop.tsx`, `theme.ts`, `App.tsx`, `ProfilesBypassView.tsx`, `NetworkView.tsx`, `TailscalePanel.tsx`, `OverviewView.tsx`, `SettingsView.tsx`, `CompanionStage.tsx`)**:
  - **Opaque HWC WebView Compositor (`MainActivity.kt`)**: replaced `Color.TRANSPARENT` with theme-synced opaque background (`0xFFF4EFE6` / `0xFF0B0E14`) on both `window.decorView` and `webView` to skip full-screen Android SurfaceFlinger alpha blending.
  - **Zero `MutationObserver` Storm & Lean `backdrop-filter`**: moved optical CSS vars (`--prisme-wallpaper-opacity`, `--prisme-bg-panel`, `--prisme-panel-blur`, etc.) onto `document.body.style` (`docElStyleMutations = 0` — avoids `liquid-glass/engine.ts` `documentElement[style]` `invalidateAll()` storms); fixed `#root { background-color: transparent }` + root `isolate` with `position: absolute` `OpticalBackdrop`; removed `.bento-panel` `saturate(135%)`, added `contain: layout style`, dropped header/nav blur to `backdrop-blur-md`, and made `reducedEffects` (Lite Mode) disable `backdrop-filter` cleanly while preserving wallpaper visibility.
  - **Hero-Only WebGL2 Budget & Zero Legacy `controls/Switch`**: removed all remaining `controls/Switch` usages across the codebase (eliminating the separate `runtime-*.js` WebGL chunk completely!), replaced secondary buttons/inputs/popovers with zero-WebGL CSS specular controls (`GlassToggle`, `GlassField`, `GlassPillButton`, `GlassPopoverSelect`, 0 native `<select>`), cutting simultaneous `[data-glass-host]` to **`0–4` per tab** (`Overview 13→2`, `Proxies 2`, `Companion 3`, `Profiles 18→2`, `Network+Tailscale 52→0–2`, `Settings →3–4`, header theme button `1→0`).
  - **Keep-Alive Tab Cache, 693-App Windowing & Live2D Idle Throttle**: lazy-mounted & kept visited non-Live2D tabs (`proxies`, `profiles`, `network`, `settings`) warm with `hidden` (revisit switch times **`9.8–15.2ms`**, eliminating `200–550ms` remount spikes), windowed `ProfilesBypassView` to **48 initial rows + `IntersectionObserver` `+48`** with `content-visibility: auto`, throttled idle Live2D to **30fps** (60fps boost on interaction, auto-paused for `120ms` during scroll), and removed 6 infinite `STAGE_MOTES` / `prisme-stage-aura` CSS animations.
  - **3 Live Appearance Sliders (EN / zh-CN / ja, 517 / 517 / 517 keys)**: **Wallpaper Visibility** (`0–100%`, default `82%`), **Card Glass Opacity** (`18–92%`, default `62%`), and **Glass Blur** (`0–12px`, default `3` → `6px`).
- [x] **All Automated Tests, APK Integrity & Real Galaxy Z Fold 7 Benchmark (`core-auditor` `#262`, `failed: 0`)**:
  - `python -B scripts/check_rpc_schema.py`: **`ok: true`** (`verifiedDefs: 30`, Web 38 methods, Android 14 calls, C ABI 6 symbols — 0 drift)
  - `python -B scripts/test_pack_cli.py`: **7/7 PASS**
  - `npx vitest run`: **5 files / 24 tests PASS**, `npx tsc --noEmit`: 0 errors
  - `./gradlew testDebugUnitTest --rerun-tasks`: **6 suites / 25 JUnit tests PASS** (`-Werror` 0 warnings)
  - APK: `android/app/build/outputs/apk/debug/app-debug.apk` (`57,078,224 B` / `54.43 MB`, SHA-256 `07973a5e4018af01909b8d4c68126dde3775b938351916f3d9386e6ef9e31788`, `versionCode = 10`, `versionName = 0.2.9`, `zipalign -c -P 16 4` PASS across `3/3 .so`, `web/dist` (8) === `assets/www` (8) === APK `assets/www` (8) SHA-256 match).
  - OSS hygiene: `third_party/concord` 0 dirty, `web/src/components/liquid-glass/` 29 files untouched, `web/index.html` CSP unchanged, `CONTROLS_SWITCH_HITS = 0`, `REPO_ZIPS = 0`, `REPO_PYCS = 0`, `HYGIENE_HITS = 0`.
  - Real Galaxy Z Fold 7 (`--user 0`, `User 95 = 0`):
    - **Active 6-tab + touch-fling `gfxinfo`**: `50th = 8ms` (down from `10ms`, inside 120Hz `8.3ms` budget), `90th = 12ms` (down from `17ms`), `GPU 50th = 4ms` / `GPU 95th = 8ms` (down from `6ms / 14ms`), `Slow UI thread = 1–3` (down from `161`), Keep-Alive revisit switches **`9.8–15.2ms`**.
    - **`:vpn` process**: **`44.9–50.6 MB TOTAL PSS`** (`Graphics 0 KB`, `WebViews 0`), `curl 204` (`0.43–0.504s`), `BAD_LOG_COUNT = 0`.
    - **Note**: Steady UI `GL mtrack` sits around `108–125 MB` when a high-res multi-layer custom Live2D/wallpaper pack is loaded; optional future texture upload downscaling (`<= 1024px`) can trim UI VRAM further if desired.

### Milestone 3 — Release & Field Verification
- [x] Initial public `main` push (`c2cb99e`), `v0.2.8` GitHub Release, trilingual README (`6da467d`), and green Linux `Android CI` (`aba3076`, Run `#51310359224`).
- [ ] Commit & push `v0.2.9` to `main` (upon user approval) and verify GitHub Actions `Android CI` green.
- [ ] Optional `v0.2.9` GitHub Release with APK + `SHA256SUMS.txt`.
- [ ] Optional deployment of `v0.2.9` APK to secondary Android devices (`--user 0`) when connected.
- [ ] Real-world field checks: live BYOK Gemini / DeepSeek / OpenRouter chat E2E via Concord mixed-port proxy, live Tailscale OAuth peer ping & Exit Node, physical screen-off/on cycle, forced `onRevoke()`, Wi-Fi↔5G roaming, and trusted CA live HTTPS MITM capture.
