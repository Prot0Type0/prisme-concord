<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg">
  <img alt="Prisme Concord Logo" src="./docs/assets/logo-light.svg" width="96" height="96">
</picture>

# Prisme Concord

**兼容 Clash / Mihomo YAML、VLESS REALITY、Hysteria2、TUIC、AnyTLS、WireGuard 与 Tailscale 的低内存开源 Android 代理客户端 —— 基于纯 Rust [Concord](https://github.com/concord-net/concord) 内核、独立 `:vpn` 进程隔离，以及折叠屏优先的 WebGL2 液态玻璃与水晶质感界面。**

[English](./README.md) · **简体中文** · [日本語](./README.ja.md)

[![Android CI](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml/badge.svg)](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml)
[![Release](https://img.shields.io/github/v/release/Prot0Type0/prisme-concord?style=flat-square&color=C8A97E&label=Release)](https://github.com/Prot0Type0/prisme-concord/releases/latest)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0--or--later-7EB4E8?style=flat-square)](./LICENSE)
[![Core: Concord Rust](https://img.shields.io/badge/Core-Concord%20(Rust)-D6AE78?style=flat-square)](https://github.com/concord-net/concord)
[![Android API 26+](https://img.shields.io/badge/Android-8.0%2B%20%7C%20arm64%20%7C%2016%20KB-52B788?style=flat-square)](./docs/ARCHITECTURE.md)
[![i18n](https://img.shields.io/badge/%E8%AF%AD%E8%A8%80-EN%20%C2%B7%20%E7%AE%80%E4%B8%AD%20%C2%B7%20%E6%97%A5%E6%9C%AC%E8%AA%9E-9B8AFB?style=flat-square)](./web/src/lib/i18n.tsx)

<br />

[![下载最新正式版 APK (v0.5.1)](https://img.shields.io/badge/%E7%AB%8B%E5%8D%B3%E4%B8%8B%E8%BD%BD%20APK-v0.5.1%20arm64--v8a%20%E6%AD%A3%E5%BC%8F%E7%AD%BE%E5%90%8D%E7%89%88-1F8F63?style=for-the-badge&logo=android&logoColor=white)](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.5.1/prisme-concord-v0.5.1-arm64-release.apk)
[![全部版本与更新日志](https://img.shields.io/badge/GitHub%20Releases-%E6%9B%B4%E6%96%B0%E6%97%A5%E5%BF%97%20%26%20SHA256-3A3129?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Prot0Type0/prisme-concord/releases/latest)

</div>

---

## 快速下载与安装

| 下载文件 | 适用设备 | 直链下载 | 说明 |
| :--- | :--- | :--- | :--- |
| **正式签名 APK（`v0.5.1`）** | Android 8.0+（`arm64-v8a`，适配 Android 15/16 16 KB 页对齐） | [prisme-concord-v0.5.1-arm64-release.apk](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.5.1/prisme-concord-v0.5.1-arm64-release.apk) | 永久发布密钥签名（`v0.3.0+` 支持直接覆盖升级）；内置离线 GeoIP / GeoSite / ASN 规则库 |
| **SHA-256 校验文件** | 完整性核验 | [SHA256SUMS.txt](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.5.1/SHA256SUMS.txt) | 安装前可通过 `sha256sum -c SHA256SUMS.txt` 校验文件完整性 |
| **最新版本发布页** | 更新日志与历史版本 | [GitHub Releases（最新版）](https://github.com/Prot0Type0/prisme-concord/releases/latest) | App 内 **设置 → 关于** 也支持一键检查更新 |

1. 点击上方直链下载 **`prisme-concord-v0.5.1-arm64-release.apk`**，在 Android 8.0+（`arm64-v8a`）手机或折叠屏直接安装。
   - 已安装 `v0.3.0+` 的用户可直接覆盖升级，无需卸载、保留全部订阅与设置。
   - 若通过 ADB 安装至三星双开（Dual Messenger）或多用户设备，请加上 `--user 0` 避免出现双份图标：
     ```bash
     adb install -r --user 0 prisme-concord-v0.5.1-arm64-release.apk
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

大多数 Android 代理客户端（如单进程 Clash 客户端）退到后台后仍长期驻留沉重的 UI 运行时内存，或基于传统 GC 内核带来较大的内存波动。**Prisme Concord** 将网络转发彻底隔离在纯 Rust 独立 `:vpn` 进程中，同时为日常手机与折叠屏打造了 120Hz 高帧率、真正可交互的 WebGL2 液态玻璃与水晶质感界面。

### 内存与性能工程亮点（`v0.5.0`）

| 核心维度 | Prisme Concord（`v0.5.0`） | 实际体验收益 |
| :--- | :--- | :--- |
| **独立 `:vpn` 后台进程** | Galaxy Z Fold 7 实测稳态 **约 45–63 MB PSS**（`0 KB` 图形 · `0` WebView） | 滑掉主界面即可 100% 释放 WebView 内存，底层隧道依然轻量稳跑。 |
| **空闲释放与后台瘦身** | 切后台 `onStop()` 解绑 `ACTION_BIND_IPC` 并回收图标/WebView 缓存，本地资源响应 `Cache-Control: no-store`，`RENDERER_PRIORITY_IMPORTANT`（`waivedWhenNotVisible = true`），`MemoryPressureController` 串行压力控制 | VPN 未开启时 `:vpn` 进程可干净退出；后台主动回收瞬态缓存，且不影响前台权限弹窗与分屏使用。 |
| **实验室与 Tailscale 零常驻** | **Concord 网络实验室** 默认收至设置底部关闭不挂载（**0** UI 内存/WebGL 占用）；Tailscale（`libconcord_tsnet.so`）仅开启时按需 `dlopen()`（关闭时 **0 B**） | 保留极客级诊断与异地组网能力，日常使用不花多余一字节常驻内存。 |
| **精简应用列表与缓存上限** | `getInstalledApplications(0)` 跳过数 MB 无用 `<meta-data>` 反序列化，打开「配置」页才按需加载，切走自动释放图标位图；`512 KiB` `72×72` WebP 图标 LRU 与 `LruCache(256)` UID 缓存 | 600+ 应用分流列表丝滑滚动，内存不暴涨。 |
| **WebGL2 与 Live2D 显存纪律** | 纹理尺寸上限钳制（`≤1280px` / 省电 `≤1024px`）、逐层流式上传即刻 `bitmap.close()`、切后台 **0ms** Live2D 显存休眠、切走标签严格卸载 WebGL、轻量模式全 5 页 **0 个 `[data-glass-host]`** | 杜绝切页或切后台的 GPU 显存堆积，轻量模式真正零 WebGL 负担。 |
| **120Hz 丝滑弹簧动效** | Keep-Alive 标签缓存（回切 `9.8–15.2ms`）、与液态透镜同步的 **420ms 弹簧** 切页与底栏滑轨（完整遵循系统减弱动态）、可打断 WAAPI 弹簧 FLIP 磁贴编排 | 切页不急促、回弹跟手，拖拽缩放磁贴如原生桌面般顺滑。 |
| **Android 15/16 16 KB 对齐** | 全部 3 个原生 `.so` 库均通过 16 KB ELF `PT_LOAD` 与 `zipalign -P 16` CI 校验 | 原生适配新一代 Android 15/16 `arm64-v8a` 旗舰设备。 |

---

## 核心特性

### 1. 水晶质感材质、全面强化的 WebGL2 液态玻璃与 420ms 弹簧动效
- **水晶透亮质感 + 真实光学折射**：吸顶顶栏与悬浮底栏（`.prisme-chrome`，`blur(20px)`）、卡片（`.bento-panel` / `.bento-tile` / `.bento-subpanel`）与操作胶囊（`.prisme-chip`）全面升级分层水晶倒角、顶边镜面高光与低不透明度清晰度保护，在香槟珍珠浅色与黑曜棱镜深色模式下均与 WebGL2 液态玻璃自然统一。
- **高频交互全面液态玻璃化**：顶栏右上角合并单实例 **语言切换 + 昼夜切换** `<GlassButtonGroup>`；首页 **探测**、**释放内存池**（`MemoryStick` 图标）、节点页当前选中 **策略组标签**（0px 纵向微抖动）、连接 VPN 主按钮（已连接保持翠绿）、设置下拉/分段栏与悬浮底栏 `<GlassLens>` 均具备真 WebGL2 折射与按压追光。
- **极简 5 键导航与居中伙伴水晶徽章**：主导航精简为 **总览 · 节点 · 伙伴 · 配置 · 设置** 5 项，**伙伴** 稳居正中并配有独立棱镜水晶徽章（`>=720px` 自动切换为精致左侧导轨；伙伴页始终保留导航栏），配合 420ms 弹簧滑轨动效更从容丝滑。
- **实时光学调校与 Bento 磁贴编排**：自由实时调节 **壁纸可见度**（`0–100%`）、**卡片玻璃不透明度**（`18–92%`）、**玻璃模糊度**（`0–12px`）、**切换动效**（滑动 / 淡入）与 **轻量省电模式**；首页编辑模式 0px 高度抖动，支持 `1/2 ↔ 2/2` 拖拽缩放与面积重叠换位。

### 2. 顺手直觉的节点、订阅、分应用与按需实验室
- **高效节点页**：嵌套策略组实时显示解析出口（`→ 节点名`）并支持一键钻入与面包屑返回；内置 **定位当前节点**、延迟三段色阶（`<250ms` 翠绿 / `250–600ms` 琥珀 / `>600ms` 橘红）、实时 `已完成/总数` 批量测速进度、持久化 **隐藏超时节点** 与首页 **更快备用节点** 一键切换。
- **完整订阅管理**：自动解析 `Subscription-Userinfo` 流量进度条与到期倒计时、`Profile-Update-Interval` 及 RFC 5987 文件名，支持 **全部更新**、**复制订阅链接** 与弹窗确认式 `clash://` / `prisme://` 深度链接导入。
- **快捷分应用代理**：黑/白名单模式（勾选锁定列表顺序不跳顶、自动排除自身），支持 **全选当前 / 反选当前 / 复制包名 / 粘贴导入**。
- **Concord 网络实验室（设置底部手动开关）**：平时隐藏不占内存，在设置页最底部手动打开后即可随时进入 **活跃连接流**、懒加载 **路由规则**、**日志与 DNS**、**模块管理**（Surge `.sgmodule` / Loon / QX / Stash）、HTTPS **MITM** 与 Root CA 导出、**QuickJS** 脚本、声明式 **Compose** 与按需 **Tailscale / Headscale** 组网。

### 3. 免 API Key 开箱即用的离线智能伙伴
- **默认可用 · 零外部请求**：居中伙伴页开箱即用，**无需任何 API 密钥、零外部网络请求**。内置 15 条离线斜杠指令（`/diag` 7 项网络健康体检、`/fastest` 全量节点测速排名与切换建议、`/mode`、`/vpn`、`/test`、`/probe`、`/memory`、`/tailscale`、`/traffic`、`/dns`、`/geodb`、`/tips`、`/pack`、`/help`）与中/英/日自然语言意图识别。
- **按需扩展本地大模型 / BYOK 云端**：支持免 Key 直连本机回环 LLM（`http://127.0.0.1` / `http://localhost`，如 Ollama / `llama.cpp`）或 **OpenAI 兼容 / DeepSeek / Google Gemini**（原生适配思考/推理模型），顶部一键切换 `本地离线` 与 `LLM`。
- **严格隐私隔离与二次确认**：本地离线对话绝不外发；API 密钥独立存放在 `0600` 只写 `noBackupFilesDir`；云端请求由 Kotlin 原生层经 Concord 本地代理转发（VPN 开启时 Fail-Closed 防泄漏）；所有修改状态的动作均需经完整 JSON 预览卡片手动确认。
- **开放主题与 Live2D 扩展包规范（`v1.1`）**：支持导入外部 `.zip` 壁纸与零 SDK 柔体网格 WebGL2 Live2D 扩展包（[`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md)），严格拦截 Zip-Slip 与软链接。仓库内不含任何私密素材。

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
# 扩展包 CLI 单元测试与安全校验（12 用例）
python3 scripts/test_pack_cli.py

# 上游 Concord JSON-RPC 2.0 Schema 漂移检查（80 项上游方法）
python3 scripts/check_rpc_schema.py

# Web 前端类型检查与单元测试（10 套件 / 73 用例）
(cd web && npx tsc --noEmit && npm test)

# Android JVM 单元测试（12 套件 / 87 用例）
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
