# Prisme Concord — Engineering Progress (SSOT)

## Current Milestone
**v0.2.8 (`versionCode = 9`) COMPLETE, VERIFIED ON GALAXY Z FOLD 7 & AUDITED (`carbon-reviewer` `P0: 0 / P1: 0` on v0.2.7 + both P2s resolved in v0.2.8; `core-auditor` `failed: 0` on v0.2.8) — Ready for Clean Initial Git Commit & Public Push to `https://github.com/Prot0Type0/prisme-concord`**

## Architecture Decisions
- **Official Public Repository**: `Prot0Type0/prisme-concord` (`https://github.com/Prot0Type0/prisme-concord`, configurable for forks via `-PprismeGithubRepo=<owner/repo>`).
- **License**: `GPL-3.0-or-later` (aligned with `third_party/concord`; GPL-3.0 §5(d) notice & OSS credits displayed in Settings).
- **Package ID**: `dev.prisme.concord` (`versionCode = 9`, `versionName = "0.2.8"`; always install via `--user 0` on multi-user/Dual-Messenger devices).
- **Multi-Process `:vpn` Architecture & Security Boundaries**:
  - `PrismeVpnService` & `PrismeTileService` run in isolated `android:process=":vpn"` (`PrismeApp.onCreate` gates native core loading strictly to `:vpn`).
  - UI ↔ `:vpn` communicate over app-private `Namespace.FILESYSTEM` Unix socket (`noBackupFilesDir/vpn.ipc.sock`, dir `0700`, socket `0600`, stale unlink on start) with **bidirectional `SO_PEERCRED` UID validation**, `20 MiB` frame cap, transactional rollback on live-apply failure, and reconnect generation signaling (`window.__prismeIpcReconnected`).
  - C11 JNI (`concord_jni.c`) uses `pthread_key_create` TLS destructors to detach only newly attached native threads (`JNI_EDETACHED -> AttachCurrentThreadAsDaemon`) + `_Static_assert` ABI layout verification.
  - On-demand Tailscale (`libconcord_tsnet.so`, `16,617,320 B`, Go `1.27.3`, 4/4 `PT_LOAD 0x4000` 16 KB aligned, 14/14 `cts_*` symbols): loaded strictly via `dlopen()` when `tailscaleEnabled == true` (**0 B `:vpn` RAM when disabled**), injected via `source.compose` (`/mesh/tailscale`), `auth-key` isolated in `0600` `noBackupFilesDir/tailscale_auth_key.secret`, `100.64.0.0/10` (65-CIDR IPv4) & `fd7a:115c:a1e0::/48` (41-prefix IPv6 subtraction) preserved in TUN even when `bypassLan == true`.
  - Optional BYOK AI Companion (`aiEnabled = false` by default — 0 network traffic & 5-tab nav when off; 6th bottom-nav `✨ Chat` tab when enabled): first-class **OpenAI-compatible (including single-slash `vendor/model` IDs for OpenRouter / SiliconFlow) / DeepSeek (`https://api.deepseek.com/v1`, `deepseek-chat`, `deepseek-reasoner`) / Google Gemini** support, future-proof thinking/reasoning model support (default omission of `max_tokens`/`maxOutputTokens` across all providers; automatic omission of `temperature` for `deepseek-reasoner`, `^o\d+`, `^gpt-[5-9]`, `^gpt-\d{2,}`, `reasoner`/`thinking`/`-r1` including `substringAfterLast('/')`; skipping Gemini `thought: true` internal reasoning parts; diagnostic `finishReason`/`blockReason`/`thoughtsTokens`/`reasoning_tokens` error reporting; `120s` HTTP read timeout & `130s` IPC/WebView timeout), native `listAiModelsAsync` & `aiCompanionChatAsync` on `:vpn` `Dispatchers.IO`, API key isolated in `0600` `noBackupFilesDir/ai_companion_key.secret` strictly bound to persisted `VpnSettings.aiProvider`/`aiBaseUrl` (never sent over plaintext `http://localhost`, never exported or logged), automatically routed through Concord's active local `127.0.0.1:<mixedPort>` HTTP/CONNECT proxy when VPN is connected, SSRF/RFC1918/CGNAT/ULA DNS rebinding blocked, `web/index.html` `script-src 'self'` CSP untouched, and every suggested action gated by an explicit full-JSON confirmation card (`host-effects: false`, 9 control/sensitive config paths blocked).
- **Brand Identity (Option B Flat Vector — Split-Beam Spectral Prism)**:
  - Native Android `VectorDrawable` Adaptive Icon (`r <= 31.5dp` safe circle, `#12141B` obsidian background, Material You monochrome, matching notification & QS tile icons) + theme-aware pure SVG header/favicon badges.

## Milestones & Checklist

### Milestone 1 — Core Proof & Native Android VPN (COMPLETE)
- [x] `arm64-v8a` `libconcord.so` (`35,682,664 B`, 4/4 `LOAD 0x4000`, 6 C ABI symbols) + `libprisme_jni.so` (`12,232 B`, 3/3 `LOAD 0x4000`, `-std=c11 -Wall -Wextra -Werror`) + `libconcord_tsnet.so` (`16,617,320 B`, 4/4 `LOAD 0x4000`, 14/14 `cts_*` symbols).
- [x] First-boot non-VPN system DNS seeding + HTTPS-redirect-guarded official `MetaCubeX/meta-rules-dat@release` GeoDB pre-seeding.

### Milestone 2 — v0.2 → v0.2.6 Low-RAM `:vpn`, i18n, Labs, Live2D v1.2, GitHub Updater, Tailscale, BYOK AI & Magnetic Bento (COMPLETE)
- [x] Dedicated `:vpn` isolation (`50.7–62.8 MB TOTAL PSS` steady-state on Fold 7, Native `10.0–13.7 MB`, Graphics `0 KB`, WebViews `0`, `VPN_TSNET_MAPS_WHEN_OFF = 0`).
- [x] 3-Language i18n (`auto` / `zh-CN` / `en` / `ja`, **508 keys 100% aligned**).
- [x] High-density `ProxiesView`, FlClash-style 4-category Settings, Concord Labs (`mitm.*`, Root CA public-cert export, QuickJS, `applyCompose`, 13-service probe, `log.watch`, `dns.watch`, on-demand `TailscalePanel`), `core.stats { view: 'detail' }` live telemetry, collapsible profile warnings, `setGlassTempo('quick')`, `ScrollSafeSlider`, GitHub Releases updater (`Prot0Type0/prisme-concord`), whole-body 2.5D gyro, scenic/practical Live2D v1.2, dedicated `CompanionChatView` + 6-tab bottom nav, DeepSeek API + auto model fetching, and zero-stuck `window`-listener magnetic FLIP Bento layout.

### Milestone 2.9 — v0.2.7 & v0.2.8 Thinking/Reasoning AI, Full-Card Auto-Scroll Bento, Probe Detail Modal & Foldable Cover Chat Ergonomics (COMPLETE)
- [x] **Future-Proof Thinking/Reasoning Model Support (`AiCompanionClient.kt`, `PrismeConcordBridge.kt`, `concord-rpc.ts`, `CompanionChatView.tsx`, `SettingsView.tsx`)**:
  - Default omission of `max_tokens`/`maxOutputTokens` across Gemini, DeepSeek, and OpenAI-compatible endpoints (eliminating `MAX_TOKENS` empty replies on Gemini Helium/2.5/3/4, DeepSeek Reasoner, GPT-5/6+, o1–o5); automatic omission of `temperature` for reasoning models; filtering Gemini `part.optBoolean("thought", false)` parts; actionable `finishReason`/`blockReason`/`thoughtsTokens`/`reasoning_tokens` diagnostics; aligned `120s` HTTP / `130s` IPC & WebView timeouts.
  - Added single-slash `vendor/model` ID support (`deepseek/deepseek-r1`, `openai/gpt-5`) strictly for non-Gemini OpenAI-compatible providers (keeping `..`, multi-slash, and Gemini `/` strictly rejected) + auto-save dirty custom `Base URL` before model fetch (`#216 [P2-1]`).
- [x] **Overview UX & Full-Card Smooth Auto-Scroll Drag (`OverviewView.tsx`)**:
  - Single-row portrait top bar (`topDiff = 0`, active node pill left + `Edit Layout` right).
  - Full-card `inert` + `pointer-events-none` misclick shield in Edit Mode, instant grip drag + whole-card long-press drag (`160ms` touch / `120ms` mouse, canceling cleanly on `>8px` scroll), `rAF` edge auto-scroll (`drag.startY -= actualScrollDeltaY`), and deferred `localStorage` persistence on drop (`writesDuringDrag = 0`).
  - Tapping the half-width `Outbound & Unlock` card opens a 13-service `GlassDialog` detail modal (Outbound IP/ASN/latency + all 13 service rows + re-probe buttons).
- [x] **Foldable Outer-Cover Companion Chat Expansion (`CompanionChatView.tsx`, `CompanionStage.tsx`)**:
  - Preserved unfolded `>= 720px` 38%/62% split lounge unchanged while converting `< 720px` cover-screen stage into a compact `122px` horizontal Live2D bust mini-bar (`92×104` single WebGL context + 2-line status bubble + `44×44` icon actions), auto-hiding mini-stage + bottom nav during `< 720px` composer focus, and using an icon-only `44×44` Send button on `< 720px` for wider text input.
  - Verified on real Galaxy Z Fold 7 (`411×960` cover): idle chat section **`662px` (68.9%, `564px` thread)**, focused **`853px` (88.9%, `756px` thread)**, `overflowX = 0`.
- [x] **All Automated Tests, Doc Sync & Final v0.2.8 APK**:
  - `README.md` & `docs/ARCHITECTURE.md` synced to `v0.2.8` (`STALE_90S = 0`).
  - `python -B scripts/test_pack_cli.py`: **7/7 PASS**
  - `python -B scripts/check_rpc_schema.py`: **`ok: true`** (`verifiedDefs: 30`, Web 37 methods, Android 14 calls, C ABI 6 symbols — 0 drift)
  - `npx vitest run`: **5 files / 23 tests PASS**, `npx tsc --noEmit`: 0 errors
  - `./gradlew testDebugUnitTest assembleDebug`: **6 suites / 24 JUnit tests PASS** (`AiCompanionClientTest` 6/6), `-Werror` 0 warnings
  - APK: `android/app/build/outputs/apk/debug/app-debug.apk` (`56,656,942 B` / `54.03 MB`, SHA-256 `1278bf9b8df0057ad2e980cbdc59cd2cfed1e27c956fd6f49967bbd96c518aca`, `zipalign -c -P 16 4` PASS across all 3 `.so` libs, installed `--user 0` on Fold 7, `User 95 = 0`, `:vpn` **`55.7–62.8 MB TOTAL PSS`**, user's Gemini Helium settings & `0600` key preserved, `carbon-reviewer` `P0: 0 / P1: 0`, `core-auditor` `failed: 0`).

### Milestone 3 — Public Open-Source Release
- [x] Pre-release hygiene audit passed (`0` secrets, `0` device serials, `0` private assets, `0` `.zip`/`.pyc`, clean `third_party/concord` submodule, executable bits set on `android/gradlew` and `scripts/build-concord-android.sh`).
- [ ] Initial public `main` push to `https://github.com/Prot0Type0/prisme-concord` & GitHub Actions Android CI verification (`.github/workflows/android-build.yml`).
- [ ] Optional signed/tagged `v0.2.8` GitHub Release for in-app **Settings → About → Check for updates**.
- [ ] Optional on-device deployment of v0.2.8 APK to secondary Android devices (`--user 0`).
- [ ] Real-world field checks: live BYOK Gemini / DeepSeek / OpenRouter chat E2E via Concord mixed-port proxy, live Tailscale OAuth peer ping & Exit Node, physical screen-off/on cycle, forced `onRevoke()`, Wi-Fi↔5G roaming, and trusted CA live HTTPS MITM capture.
