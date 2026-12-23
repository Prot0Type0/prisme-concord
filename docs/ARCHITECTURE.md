# Prisme Concord Architecture

## Multi-Process Layer Stack (`v0.2.8`)

Prisme Concord isolates the pure-Rust network core inside a dedicated `:vpn` Android process so the UI process never loads `libconcord.so` or `libprisme_jni.so`. When the user closes or swipes away the UI, only the minimal `:vpn` process stays resident (~55–65 MB PSS, 0 KB Graphics, 0 WebViews).

```mermaid
flowchart TB
    subgraph UIProc["UI Process (dev.prisme.concord)"]
        UI["WebGL2 Liquid Glass UI (React + TypeScript + WebViewAssetLoader)"]
        Bridge["PrismeConcordBridge + MainActivity + PackManager (CSP-sandboxed /packs/)"]
        IpcClient["VpnIpcClient (SO_PEERCRED UID verified)"]
        UI <-->|"JS Bridge / Async Callbacks"| Bridge
        Bridge <--> IpcClient
    end

    subgraph VpnProc["Isolated :vpn Process (dev.prisme.concord:vpn)"]
        IpcServer["VpnIpcServer (noBackupFilesDir/vpn.ipc.sock, 0700, SO_PEERCRED UID)"]
        VPN["PrismeVpnService + PrismeTileService + ProfileStore + VpnSettingsStore"]
        CoreWrap["ConcordCore (JSON-RPC 2.0 Router + $/credit Stream Manager)"]
        JNI["C11 JNI Glue (libprisme_jni.so: TLS pthread_key DetachCurrentThread)"]
        Core["Concord Core (Pure Rust libconcord.so: Userspace TUN + JSON-RPC 2.0)"]

        IpcServer <--> VPN
        IpcServer <--> CoreWrap
        VPN <-->|"protect(fd), resolve_uid, resolve_package, adopt_fd"| JNI
        CoreWrap <-->|"concord_open_callback / concord_send / concord_close"| JNI
        JNI <-->|"C ABI"| Core
    end

    IpcClient <-->|"App-private FILESYSTEM Unix Socket (4B len-prefixed JSON, <= 20 MiB)"| IpcServer
    Bridge -.->|"ACTION_BIND_IPC (0-byte wake handle)"| VPN
```

## Inter-Process Security & State Ownership

- **App-Private `FILESYSTEM` Unix Domain Socket**: `VpnIpcServer` binds `File(appContext.noBackupFilesDir, "vpn.ipc.sock")` using `LocalSocketAddress.Namespace.FILESYSTEM` (protected by `0700` app-private directory permissions and SELinux `app_data_file` labeling, removing any stale socket file on startup). This eliminates Android Binder's 1 MB transaction limit and prevents global `Namespace.ABSTRACT` squatting/DoS by third-party apps.
- **Bidirectional `SO_PEERCRED` Verification**: Both `VpnIpcServer` (on `accept()`) and `VpnIpcClient` (immediately after `connect()`) verify `socket.peerCredentials?.uid == Process.myUid()` and drop any mismatched peer before exchanging frames. Frame length is strictly bounded (`MAX_FRAME_BYTES = 20 MiB`).
- **Single-Writer State Partitioning**: `ProfileStore` and `VpnSettingsStore` are owned exclusively by `:vpn`; `PackManager` is owned exclusively by the UI process. Zero cross-process `SharedPreferences` or concurrent file writes occur.
- **WebView Origin, Pack Isolation & External Links**: Bundled UI assets are served on `https://localhost/` via `WebViewAssetLoader`. Imported `.zip` companion packs (`v1.0` and `v1.1` with optional `dialogues`, `variants[].themeHint`, and `interaction`) served under `/packs/<id>/` carry `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` and `X-Content-Type-Options: nosniff`, with strict Zip-Slip, symlink, manifest-path, `<= 160` entries, and `64 MiB` byte-counted decompression limits. Optional GitHub Releases update checks (`checkForUpdatesAsync`, defaulting to `Prot0Type0/prisme-concord` and overridable via `-PprismeGithubRepo=<owner/repo>`) enforce HTTPS-only requests to `api.github.com` (no cross-host redirects, `512 KiB` cap) and open release and OAuth pages exclusively through a strict allowlist in `openExternalUrl` (`https://github.com/`, `https://objects.githubusercontent.com/`, `https://login.tailscale.com/`, and the user's explicitly configured HTTPS Headscale origin)—never auto-downloading or auto-installing APKs.
- **Interactive UI Architecture (`v0.2.8`)**: Home Bento cards perform 60fps GPU-composited magnetic drag-reorder and corner drag-resize using direct DOM transforms plus Web Animations FLIP transitions inside a single flat `grid-cols-2` container (zero drag-time React re-renders, edit-mode inner-card tap lockout via `pointer-events-none`, full-card long-press drag + viewport-edge auto-scrolling with deferred drop-time `localStorage` persistence, window-level `pointermove`/`pointerup`/`pointercancel`/`blur`/`visibilitychange` tracking with midpoint-crossing hysteresis and deterministic style reset so DOM reorders never leave floating overlays, preserving a single WebGL Live2D context). Half-width Outbound/Probe cards open a 13-service detail `GlassDialog` modal on tap. `CompanionStage` pairs full-body coupled 2.5D gyroscope parallax (auto-recentering, 0px head-neck continuity) with an ambient aura backdrop, quick favorite-node switcher dock, framing micro-adjustments, Quick Liquid Glass tempo (`setGlassTempo('quick')`), scroll-safe touch sliders (`ScrollSafeSlider`), and collapsible fingerprint-keyed profile warnings.
- **Optional BYOK AI Companion (Disabled by Default)**: When explicitly enabled by the user, a dedicated Companion Chat tab appears in the bottom navigation bar (auto-hiding on `<720px` soft-keyboard focus; default-off keeps 5 tabs untouched). On narrow `<720px` outer screens, `CompanionChatView` renders a compact horizontal mini-stage bar (~120–136px, auto-hiding while the composer is focused) to maximize message thread height while preserving the 38%/62% split-pane lounge on `>=720px` unfolded displays and keeping a single WebGL context. `PrismeConcordBridge.aiCompanionChatAsync` and `PrismeConcordBridge.listAiModelsAsync` dispatch **OpenAI-compatible** (`Authorization: Bearer`, allowing single-`/` `vendor/model` namespaced IDs while blocking `..`), **DeepSeek** (`https://api.deepseek.com/v1`, `Authorization: Bearer`, `message.content` extraction alongside `reasoning_content`), or **Gemini** (`x-goog-api-key` header, strict no-`/` path-safe model IDs, filtering internal `thought: true` parts, avoiding restrictive `maxOutputTokens` caps on thinking models, and reporting `finishReason`/`blockReason`/`thoughtsTokenCount` on empty replies) HTTPS calls from native Kotlin (`AiCompanionClient` on `Dispatchers.IO`), keeping the WebView's strict `script-src 'self'` CSP completely unmodified. Non-localhost requests route through Concord's local `127.0.0.1:<mixedPort>` proxy while the VPN is connected. The API key is write-only (`setAiApiKey`), stored strictly in `noBackupFilesDir/ai_companion_key.secret` (`0600`, never sent to plaintext `http://127.0.0.1` loopback, excluded from settings JSON exports and logs). Endpoint validation enforces HTTPS (allowing `http://127.0.0.1` / `http://localhost` only for local inference without cloud keys), rejects userinfo, private/CGNAT/ULA/cloud-metadata SSRF targets (`169.254.169.254`), and cross-host redirects, caps responses (`1 MiB`, `120s` HTTP / `130s` IPC chat / `15s` model listing), and requires an explicit user confirmation card before executing any allowlisted companion action.

## C ABI Boundary (`libconcord.so` & `libprisme_jni.so`)

Exported by `third_party/concord/bins/android` and `third_party/concord/crates/ffi`, declared in `android/app/src/main/cpp/concord_abi.h`, and guarded at compile time by `_Static_assert` size/offset checks in `android/app/src/main/cpp/concord_jni.c`:

1. `int32_t concord_start(void (*on_thread_start)(void *ctx), void *ctx)`
   - Starts the singleton Concord runtime once per `:vpn` process.
   - `on_thread_start` and lazy callback attachment (`get_jni_env`) attach non-JVM threads via `AttachCurrentThreadAsDaemon` and register a `pthread_key_create` TLS destructor (`detach_thread_dtor`) so every attached thread—including short-lived Tokio `spawn_blocking` threads created for `resolve_uid`—always invokes `DetachCurrentThread()` cleanly before pthread exit. Existing JVM threads (`JNI_OK`) are never detached.
2. `int32_t concord_set_platform_host(const ConcordPlatformHost *host)`
   - Registers `protect(ctx, fd)`, `resolve_uid(ctx, proto, src, dst)`, `resolve_package(ctx, uid, buf, cap)`, and `release(ctx)`.
   - Must be cleared (`NULL`) when `PrismeVpnService` stops or is revoked so no stale JNI global references linger.
3. `uint64_t concord_adopt_fd(int32_t fd)`
   - Transfers sole ownership of the TUN file descriptor obtained from `VpnService.Builder.establish().detachFd()` to Concord's Rust userspace TCP/IP stack before calling JSON-RPC `tun.start`.
   - For any `fd >= 0`, Rust wraps `fd` in an `OwnedFd` immediately—even if it returns `0` when the core is stopped—so the caller must never close `fd` afterwards.
4. `uint64_t concord_open_callback(bool (*deliver)(void *ctx, const uint8_t *data, size_t len), void *ctx, void (*release)(void *ctx))`
   - Opens an in-process JSON-RPC 2.0 session (invokes `release(ctx)` immediately on failure `0`).
5. `int32_t concord_send(uint64_t session, const uint8_t *data, size_t len)` (returns `1` on success, `0` on failure) / `void concord_close(uint64_t session)`
   - Sends JSON-RPC requests and closes sessions cleanly (cancelling all active stream subscriptions).

Both `libconcord.so`, `libprisme_jni.so`, and the optional on-demand `libconcord_tsnet.so` enforce 16 KB ELF segment alignment (`-Wl,-z,max-page-size=16384` for `arm64-v8a` and `x86_64`) for Android 15+ compatibility.

## On-Demand Tailscale Mesh (`libconcord_tsnet.so`)

- `libconcord_tsnet.so` (Go `1.27.3` `c-shared`, built from `third_party/concord/crates/tsnet/go/`) is bundled alongside `libconcord.so` in `jniLibs/arm64-v8a/` and is dynamically loaded via `dlopen()` inside `:vpn` **only when `mesh.tailscale.enable: true`** is applied (0 B Go runtime overhead when disabled; tracked via `core.stats.tailscale.goBytes` once active).
- When Tailscale is enabled, `:vpn` injects `/mesh/tailscale` via `config.apply` (`source.compose`), keeps `100.64.0.0/10` and `fd7a:115c:a1e0::/48` routed inside the TUN even while `bypassLan` is active, stores auth keys only in `0600` private storage (`noBackupFilesDir`), and confines OAuth browser launches to `https://login.tailscale.com/` or the user's explicitly configured HTTPS Headscale origin.

## Process, Network & Memory Lifecycle

- **Memory Reclamation**: When the UI IPC socket disconnects, `:vpn` closes the UI's Concord session (`concord_close`, stopping all UI `*.watch` streams) and triggers lossless `core.releaseMemory()`. `ComponentCallbacks2.onTrimMemory` maps moderate/background trims to `core.setPressure(2)` and critical trims to `core.setPressure(3)`. Lossless `memoryWatchdog` (`memoryReportOnly: true`) is enabled via `config.apply` / `config.patch`.
- **Screen-Off Power Guard**: The optional notification live speed monitor runs a single throttled `traffic.watch` stream inside `:vpn`, automatically sends `$/cancel` on `ACTION_SCREEN_OFF`, resumes on `ACTION_SCREEN_ON`, and unregisters its broadcast receiver in `onDestroy()`.
- **Network & Routing**: Non-VPN DNS seeding runs before `config.apply`; `ConnectivityManager.NetworkCallback` pushes `network.update`; `VpnService.Builder` supports `blacklist` and `whitelist` per-app bypass (always self-excluding `dev.prisme.concord`), IPv4/IPv6 LAN bypass (API 33+ `excludeRoute` including `fc00::/7` ULA while preserving `172.19.0.0/16` TUN and `198.18.0.0/15` Fake-IP; API 26–32 exact 66-CIDR complement), and API 29+ `ConnectivityManager.getConnectionOwnerUid` for `resolve_uid`.
- **Zero-Secret Hygiene**: Profiles, credentials, MITM keys, and custom companion packs live exclusively inside app-private storage (`Context.filesDir` / `noBackupFilesDir`) and are never logged or committed to source control.
