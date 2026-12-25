<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg">
  <img alt="Prisme Concord Logo" src="./docs/assets/logo-light.svg" width="96" height="96">
</picture>

# Prisme Concord

**超低内存开源 Android 代理与 VPN 客户端（纯 Rust 独立 `:vpn` 进程约 `21–32 MB`），内置实时 WebGL2 液态玻璃 UI、全屏 2D Live 智能伙伴与免 Key 离线网络诊断，完整兼容 Clash / Mihomo YAML、VLESS REALITY、Hysteria2、TUIC、AnyTLS、WireGuard 与 Tailscale。**

[English](./README.md) · **简体中文** · [日本語](./README.ja.md)

[![Android CI](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml/badge.svg)](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml)
[![Release](https://img.shields.io/github/v/release/Prot0Type0/prisme-concord?style=flat-square&color=C8A97E&label=Release)](https://github.com/Prot0Type0/prisme-concord/releases/latest)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0--or--later-7EB4E8?style=flat-square)](./LICENSE)
[![Core: Concord Rust](https://img.shields.io/badge/Core-Concord%20(Rust)-D6AE78?style=flat-square)](https://github.com/concord-net/concord)
[![Android API 26+](https://img.shields.io/badge/Android-8.0%2B%20%7C%20arm64%20%7C%2016%20KB-52B788?style=flat-square)](./docs/ARCHITECTURE.md)
[![i18n](https://img.shields.io/badge/%E8%AF%AD%E8%A8%80-EN%20%C2%B7%20%E7%AE%80%E4%B8%AD%20%C2%B7%20%E6%97%A5%E6%9C%AC%E8%AA%9E-9B8AFB?style=flat-square)](./web/src/lib/i18n.tsx)

<br />

[![下载最新正式版 APK (v0.7.0)](https://img.shields.io/badge/%E7%AB%8B%E5%8D%B3%E4%B8%8B%E8%BD%BD%20APK-v0.7.0%20arm64--v8a%20%E6%AD%A3%E5%BC%8F%E7%AD%BE%E5%90%8D%E7%89%88-1F8F63?style=for-the-badge&logo=android&logoColor=white)](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.7.0/prisme-concord-v0.7.0-arm64-release.apk)
[![全部版本与更新日志](https://img.shields.io/badge/GitHub%20Releases-%E6%9B%B4%E6%96%B0%E6%97%A5%E5%BF%97%20%26%20SHA256-3A3129?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Prot0Type0/prisme-concord/releases/latest)

</div>

---

## 快速下载与安装

| 下载文件 | 适用设备 | 直链下载 | 说明 |
| :--- | :--- | :--- | :--- |
| **正式签名 APK（`v0.7.0`）** | Android 8.0+（`arm64-v8a`，适配 Android 15/16 16 KB 页对齐） | [prisme-concord-v0.7.0-arm64-release.apk](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.7.0/prisme-concord-v0.7.0-arm64-release.apk) | 永久发布密钥签名（`v0.3.0+` 支持直接覆盖升级）；内置离线 GeoIP / GeoSite / ASN 规则库 |
| **SHA-256 校验文件** | 完整性核验 | [SHA256SUMS.txt](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.7.0/SHA256SUMS.txt) | 安装前可通过 `sha256sum -c SHA256SUMS.txt` 校验文件完整性 |
| **最新版本发布页** | 更新日志与历史版本 | [GitHub Releases（最新版）](https://github.com/Prot0Type0/prisme-concord/releases/latest) | App 内 **设置 → 关于** 也支持一键检查更新 |

1. 点击上方直链下载 **`prisme-concord-v0.7.0-arm64-release.apk`**，在 Android 8.0+（`arm64-v8a`）手机或折叠屏直接安装。
   - 已安装 `v0.3.0+` 的用户可直接覆盖升级，无需卸载、保留全部订阅与设置。
   - 若通过 ADB 安装至三星双开（Dual Messenger）或多用户设备，请加上 `--user 0` 避免出现双份图标：
     ```bash
     adb install -r --user 0 prisme-concord-v0.7.0-arm64-release.apk
     ```
2. 打开 **配置** 页（或直接点击 `clash://` / `prisme://install-config` 订阅导入链接）导入 Clash / Mihomo / Concord YAML 订阅或本地配置文件，首次点击 **连接 VPN** 授予系统权限即可畅用。

---

## 支持的协议与核心能力

| 维度 | 支持范围 |
| :--- | :--- |
| **代理与隧道协议** | 兼容 Clash / Mihomo YAML，支持 **VLESS / REALITY**、**Hysteria2**、**TUIC v5**、**AnyTLS**、**NaiveProxy**、**Trojan**、**Shadowsocks**、**WireGuard / AmneziaWG** 及声明式 `config.compose` 覆写 |
| **分流与分应用代理** | 规则 / 全局 / 直连模式，Fake-IP 与 DNS 分流，离线内置 **GeoIP（`geoip.metadb`）/ GeoSite（`GeoSite.dat`）/ ASN（`ASN.mmdb`）**，分应用黑/白名单（一键全选 / 反选 / 复制 / 粘贴包名） |
| **异地组网与诊断** | 按需 **Tailscale / Headscale** 组网（动态 `dlopen`，关闭 **0 B** 内存）、**13 项流媒体与 AI 解锁检测**、出口 IP 探测，以及设置底部可手动开启的 **Concord 网络实验室**（连接流、规则、日志/DNS、Surge `.sgmodule` / Loon / QX / Stash 模块、HTTPS MITM 与 Root CA 导出、QuickJS 脚本） |
| **设备形态与多语言** | 直板手机（`360px+`）、折叠屏内外屏自适应（如 Galaxy Z Fold）、平板、Android 15/16 16 KB 页对齐，原生简体中文 / English / 日本語三语 |

---

## 为什么选择 Prisme Concord？

大多数 Android 代理客户端退到后台后仍长期驻留沉重的 UI 运行时内存，或基于传统 GC 内核带来较大的内存波动。**Prisme Concord** 将网络转发彻底隔离在纯 Rust 独立 `:vpn` 进程中，退到后台瞬间主动销毁 GPU 与 WebGL2 显存，同时为日常手机与折叠屏提供真正实时折射的 WebGL2 液态玻璃界面与全屏 2D Live 伙伴体验。

### 内存与性能工程亮点（`v0.7.0`）

| 核心维度 | Prisme Concord（`v0.7.0`） | 实际体验收益 |
| :--- | :--- | :--- |
| **独立纯 Rust `:vpn` 进程** | Galaxy Z Fold 7 与 S25 Ultra 实测稳态 **`20.6–31.5 MB` PSS**（`0 KB` 图形 · `0` WebView） | 滑掉主界面即可释放 WebView 内存，底层隧道依然轻量稳跑。 |
| **深度后台 GPU & 内存休眠** | 搭载 18 层全身 2D Live + 壁纸时，Galaxy Z Fold 7 实测 UI 总 PSS 暴降 **`-60.5%`**（`380.3 → 150.3 MB`），**Graphics 暴降 `-83.4%`**（`195.2 → 32.3 MB`） | 退后台 `onStop()` / OS 修剪时自动卸载 Live2D WebGL2 舞台（`bgParked`）、调用 `WEBGL_lose_context` 销毁液态玻璃上下文、同步回收壁纸 Blob URL、卸载应用图标并暂停渲染与 IPC，切回前台零黑屏秒恢复。 |
| **实验室与 Tailscale 零常驻** | **Concord 网络实验室** 默认收至设置底部关闭不挂载（**0** UI 内存/WebGL 占用）；Tailscale（`libconcord_tsnet.so`）仅开启时按需 `dlopen()`（关闭时 **`0 B`**） | 保留极客级诊断与异地组网能力，日常使用不花多余一字节常驻内存。 |
| **精简应用列表与缓存上限** | `getInstalledApplications(0)` 跳过数 MB 无用 `<meta-data>` 反序列化，打开「配置」页才按需加载，切走自动释放图标位图；`512 KiB` `72×72` WebP 图标 LRU 与 `LruCache(256)` UID 缓存 | 600+ 应用分流列表丝滑滚动，内存不暴涨。 |
| **零 WebGL 轻量模式** | 开启轻量高刷模式后，全部 5 个标签页均保持 **`0` 个 `[data-glass-host]` 与 `0` 个 `<canvas>`** | 老机型或长续航场景下真正零 WebGL 负担。 |
| **120Hz 丝滑切换与 `0ms` 底栏** | 底栏 **`0ms`** `pointerdown` 跟手响应、Keep-Alive 缓存（回切 `9.8–15.2ms`）、双层过渡动画，Fold 7 五页巡检 **`5.41%` 掉帧 / 中位 `9ms`** | 既跟手又顺滑，切页和拖拽磁贴无卡顿。 |
| **Android 15/16 16 KB 对齐** | 全部 3 个原生 `.so` 库均通过 16 KB ELF `PT_LOAD` 与 `zipalign -P 16` CI 校验 | 原生适配新一代 Android 15/16 `arm64-v8a` 旗舰设备。 |

---

## 四大核心亮点

### 1. 全屏 2D Live 伙伴系统与免 API Key 离线助手
- **内置 17 层全身预设形象（`Hime · Prisme v1.2.0`）**：开箱即用无需额外下载——完整全身 `soft-mesh-v1` 绑定（可动衣袖、百褶裙摆、`sidelock-left/right` 侧发、`obi-ribbon` 金色腰带飘带，昼/夜双变体）、C1 头皮锁定发顶运动学（歪头零双层发顶）、100% 不透明互斥表情切片（零眼口重影）、8 种遥测联动情绪、4 区域触控互动（`headPat`、`cheekTouch`、`armTap`、`poke`）、纯净观赏模式与上滑对话记录抽屉。
- **零 Key 离线网络助手 + 按需本地 / BYOK 云端**：居中伙伴页默认**免 API 密钥、零外部请求**，内置 15 条离线斜杠指令（`/diag` 7 项健康体检、`/fastest` 全量测速排名、`/mode`、`/vpn`、`/test`、`/probe`、`/memory`、`/tailscale`、`/traffic`、`/dns`、`/geodb`、`/tips`、`/pack`、`/help`）与中/英/日自然语言识别；顶部一键切换本机回环 Ollama / `llama.cpp` 或 **OpenAI 兼容 / DeepSeek / Google Gemini**（适配思考/推理模型）。
- **严格隐私隔离与二次确认**：本地离线对话绝不外发；API 密钥存放在 `0600` 只写 `noBackupFilesDir`；云端请求经 Concord 本地代理转发（VPN 开启时 Fail-Closed）；所有修改状态的动作均需经完整 JSON 预览卡片手动确认。
- **开放扩展包规范（`Spec v1.2`）**：支持导入外部 `.zip` 多比例壁纸与全身 2D Live 扩展包（[`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md)），配套零依赖 Python 3 CLI 校验（严格拦截 Zip-Slip 与软链接），仓库内不含任何私密素材。

### 2. 真 WebGL2 液态玻璃 UI 与 120Hz 丝滑交互
- **全场景多面真实光学折射**：悬浮 `<GlassLens>` 底栏与折叠屏侧栏、`<GlassDropdownMenu>` 顶栏语言与首页订阅切换菜单、原汁原味 WebGL2 **`<Switch>`**（显示系统应用、视口按需挂载的分应用代理开关、Tailscale、实验室）、带滚动计数的 **`<RangeSlider>`**（超时时间与并发数）、**`<GlassSelect>`**（传输协议与 DNS 记录类型），以及随 Android 软键盘平滑抬升的三段式伙伴输入框。
- **实时光学工作室与可选 Bento 首页**：自由调节 **壁纸可见度**（`0–100%`）、**卡片玻璃不透明度**（`18–92%`）、**玻璃模糊度**（`0–12px`）、**切换动效**（滑动 / 淡入）与 **轻量高刷模式**；支持 WAAPI 弹簧 FLIP 磁贴编排（总览页伙伴卡片为可选添加，默认隐藏保持界面清爽）。
- **克制清爽的 5 键导航**：**总览 · 节点 · 伙伴 · 配置 · 设置**（`>=720px` 自动切换为精致左侧导轨），`0ms` `pointerdown` 底栏切换与双层转场，去除多余冗长备注。

### 3. 多订阅秒切、进程级连接流与独立实时 DNS 工具
- **首页一键切换订阅与完整订阅信息**：总览主卡直接弹出液态玻璃菜单切换多条 Clash / Mihomo / Concord YAML 订阅；自动解析 `Subscription-Userinfo` 流量与到期时间、`Profile-Update-Interval` 及 RFC 5987 文件名，支持 **全部更新**、**复制订阅链接** 与确认式 `clash://` / `prisme://` 深度链接导入。
- **高效节点与分应用代理**：嵌套策略组实时显示解析出口（`→ 节点名`）、一键钻入与面包屑返回、**定位当前节点**、延迟三段色阶、实时批量测速进度、持久化 **隐藏超时节点**、首页 **更快备用节点** 一键切换，以及黑/白名单分应用批量 **全选 / 反选 / 复制 / 粘贴**。
- **按需实验室（按应用归组连接 & 独立 DNS 页）**：打开设置底部 **Concord 网络实验室** 即可查看按真实应用名与图标归组的活跃连接（`By App` / `resolveAppLabels`）、按 TCP/UDP 筛选，并在独立 **DNS** 分页实时查询 `A / AAAA / CNAME / HTTPS` 或清空 Fake-IP/DNS 缓存；同时支持懒加载规则、Surge `.sgmodule` / Loon / QX / Stash 模块、HTTPS MITM 与 Root CA 导出、QuickJS 脚本、声明式 Compose 及按需 **Tailscale / Headscale**。

### 4. 纯 Rust 内核与深度安全加固
- **离线内置 GeoDB**：APK 内置 DEFLATE 压缩的 `geoip.metadb`、`GeoSite.dat` 与 `ASN.mmdb`，首次连接离线原子解压并校验 SHA-256。
- **纵深安全边界**：应用私有 `FILESYSTEM` Unix Socket 双向 `SO_PEERCRED` UID 校验、`0600` 密钥禁止云备份与换机迁移、VPN 开启时 Fail-Closed 防 DNS 泄漏代理，以及精准保留 Fake-IP 与 Tailscale 网段的 IPv4/IPv6 局域网绕过。

---

## 系统架构

```mermaid
flowchart LR
  subgraph UI["UI 进程 (dev.prisme.concord)"]
    WV["WebView · React + WebGL2 液态玻璃 & 水晶 UI"]
    L2D["柔体网格 WebGL2 Live2D（后台 0ms 显存休眠）"]
    LC["离线伙伴引擎（15 条内置指令 · 免 Key 默认可用）"]
    BR["PrismeConcordBridge & 512 KiB WebP 图标 LRU"]
    WV --- L2D
    WV --- LC
    WV <--> BR
  end

  IPC["应用私有 FILESYSTEM Unix Socket\n(noBackupFilesDir/vpn.ipc.sock · SO_PEERCRED UID)"]

  subgraph VPN["独立 VPN 进程 (dev.prisme.concord:vpn)"]
    SVC["PrismeVpnService, VpnIpcServer & MemoryPressureController"]
    JNI["C11 JNI 桥接层 (libprisme_jni.so)"]
    CORE["纯 Rust Concord 内核 (libconcord.so)"]
    TS["按需 Tailscale (libconcord_tsnet.so · dlopen)"]
    AI["原生 BYOK / 本地 LLM 客户端 (0600 密钥)"]
    TUN["Android TUN 虚拟网卡"]

    SVC <--> JNI
    JNI <--> CORE
    CORE -. "开启时按需 dlopen（关闭 0 B）" .-> TS
    CORE <--> TUN
    SVC <--> AI
    AI -. "127.0.0.1:mixedPort (Fail-Closed)" .-> CORE
  end

  BR <--> IPC
  IPC <--> SVC
```

---

## 主题与伙伴扩展包示例（`Spec v1.2`）

使用零依赖 Python 3 CLI 即可在本地打包并校验自定义 `.zip` 壁纸与全身 2D Live 扩展包。完整字段说明、构图参数、安全上限及向后兼容性（`schemaVersion: 1` 完整兼容 `v1.0`、`v1.1` 与 `v1.2`）请查阅 [`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md)。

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

**`companion/manifest.json`（全身 2D Live 模板）**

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
    "connected": { "zh-CN": ["连接已就绪。"], "en": ["Tunnel online and ready."] },
    "cheekTouch": { "zh-CN": ["当前状态稳定。"], "en": ["All signals look steady."] },
    "armTap": { "zh-CN": ["轻点可查看当前路由。"], "en": ["Tap to inspect active routes."] }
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

**打包与校验**

```bash
python scripts/build-companion-pack.py --input ./example-atelier-pack --output ./example-atelier-pack.zip
python scripts/build-companion-pack.py --verify-only ./example-atelier-pack.zip
```

---

<details>
<summary><strong>从源码构建与自动化测试（开发者）</strong></summary>

### 环境要求
- Rust `1.100.0`（与 `third_party/concord` MSRV 对齐）+ `aarch64-linux-android` 目标（`rustup target add aarch64-linux-android`）
- Go `1.27.3`（锁定于 `third_party/concord/crates/tsnet/go/go.mod`；不需要 Tailscale 可传 `-SkipTsnet` / `--skip-tsnet`）
- Android SDK（API 35）、Android NDK `28.2.13676358`、CMake `3.22+` / `3.31+`、JDK 17+
- Node.js `22+`（`npm`）、Python `3.10+`（仅标准库）与 `perl`

### 1. 克隆仓库及子模块
```bash
git clone --recursive https://github.com/Prot0Type0/prisme-concord.git
cd prisme-concord
```

### 2. 编译 `libconcord.so` 与 `libconcord_tsnet.so`（`arm64-v8a`）
```bash
# Linux / macOS
./scripts/build-concord-android.sh
# 可选参数：--skip-tsnet 或 --only-tsnet
```
```powershell
# Windows (PowerShell)
./scripts/build-concord-android.ps1
# 可选参数：-SkipTsnet 或 -OnlyTsnet
```

### 3. 构建前端并同步至 `android/app/src/main/assets/www/`
> `android/app/src/main/assets/www/` 已被 `.gitignore` 忽略，且 Gradle 不会自动触发前端构建，打包 APK 前请先同步。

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

### 4. 拉取离线 GeoDB 资源至 `android/app/src/main/assets/geodb/`
```bash
python3 scripts/fetch-geodb.py
```

### 5. 构建 APK 并校验 16 KB 页对齐
```bash
cd android
./gradlew testDebugUnitTest assembleDebug
# Fork 用户可自定义或留空禁用更新检查仓库：
./gradlew assembleDebug -PprismeGithubRepo=<owner/repo>
"$ANDROID_SDK_ROOT/build-tools/35.0.0/zipalign" -c -P 16 -v 4 app/build/outputs/apk/debug/app-debug.apk
```

### 自动化测试与契约校验
```bash
# 扩展包 CLI 单元测试与安全校验（14 用例）
python3 scripts/test_pack_cli.py

# 上游 Concord JSON-RPC 2.0 Schema 漂移检查（80 项上游方法）
python3 scripts/check_rpc_schema.py

# Web 前端类型检查与单元测试（13 套件 / 93 用例）
(cd web && npx tsc --noEmit && npm test)

# Android JVM 单元测试（12 套件 / 102 用例）
(cd android && ./gradlew testDebugUnitTest)
```

</details>

---

## 文档与目录结构

- [系统架构说明 (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)
- [JSON-RPC 2.0 通信契约 (`docs/RPC_CONTRACT.md`)](./docs/RPC_CONTRACT.md)
- [主题与伙伴扩展包规范 (`docs/COMPANION_PACK_SPEC.md`)](./docs/COMPANION_PACK_SPEC.md)
- [贡献指南 (`CONTRIBUTING.md`)](./CONTRIBUTING.md)
- [工程进度与实测记录 (`PROGRESS.md`)](./PROGRESS.md)

---

## 致谢与开源协议

- 底层网络内核基于纯 Rust 开源项目 [concord-net/concord](https://github.com/concord-net/concord)（`GPL-3.0-or-later`）。
- 光学 WebGL2 折射组件参考自 [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass)。
- 本项目采用 **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** 协议开源，详见 [LICENSE](./LICENSE)。
