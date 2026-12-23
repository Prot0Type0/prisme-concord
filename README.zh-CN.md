<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg">
  <img alt="Prisme Concord Logo" src="./docs/assets/logo-light.svg" width="96" height="96">
</picture>

# Prisme Concord

**基于纯 Rust [Concord](https://github.com/concord-net/concord) 内核、独立 `:vpn` 进程隔离与折叠屏优先 WebGL2 液态玻璃界面的开源独立 Android 代理客户端。**

[English](./README.md) · **简体中文** · [日本語](./README.ja.md)

[![Android CI](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml/badge.svg)](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml)
[![Release](https://img.shields.io/github/v/release/Prot0Type0/prisme-concord?style=flat-square&color=C8A97E&label=Release)](https://github.com/Prot0Type0/prisme-concord/releases/latest)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0--or--later-7EB4E8?style=flat-square)](./LICENSE)
[![Core: Concord Rust](https://img.shields.io/badge/Core-Concord%20(Rust)-D6AE78?style=flat-square)](https://github.com/concord-net/concord)
[![Android API 26+](https://img.shields.io/badge/Android-8.0%2B%20%7C%2016%20KB%20%E5%AF%B9%E9%BD%90-52B788?style=flat-square)](./docs/ARCHITECTURE.md)

</div>

---

## 为什么选择 Prisme Concord？

大多数 Android 代理客户端要么采用单进程架构、退到后台仍长期驻留沉重的 UI/运行时内存，要么基于传统 Go 内核带来较高的常驻占用与 GC 波动。**Prisme Concord** 将 Concord 的纯 Rust 嵌入式内核与 Android 多进程隔离、实时光学液态玻璃交互及开放扩展生态结合在一起：

| 对比维度 | Prisme Concord | 常见单进程代理客户端 |
| :--- | :--- | :--- |
| **后台 `:vpn` 内存占用** | **常驻约 55–63 MB PSS**（`:vpn` 进程内 `0 KB` 图形 / `0` WebView） | 常见 110–180+ MB（UI 与 Go 运行时常驻） |
| **进程隔离与通信安全** | 独立 `dev.prisme.concord:vpn` + 应用私有 `FILESYSTEM` Unix Socket（双向 `SO_PEERCRED` UID 校验） | 单进程耦合或暴露本地 HTTP 控制端口 |
| **Tailscale / Headscale 组网** | **按需 `dlopen()` 加载**（`libconcord_tsnet.so`），关闭时 **0 B 内存占用** | 常驻链接或需切换独立 VPN 应用 |
| **折叠屏与移动端交互** | WebGL2 实时折射液态玻璃、60fps FLIP 磁吸 Bento 首页、外屏 `<720px` 与展开内屏 `>=720px` 双态适配 | 静态传统列表或桌面端直接移植 |
| **个性化与 AI 扩展** | 开放 `.zip` 扩展包规范 `v1.1`（零 SDK 柔体网格 Live2D）+ 可选 BYOK AI 伙伴（默认关闭） | 封闭主题或无扩展体系 |

---

## 核心特性

### 1. 纯 Rust 内核与强隔离 `:vpn` 架构
- **真正的多进程隔离**：`PrismeVpnService` 与快捷磁贴 `PrismeTileService` 严格运行于 `android:process=":vpn"`。滑掉 UI 进程后 WebView 内存彻底释放，仅保留轻量原生 Rust 隧道进程（约 55–63 MB PSS），并支持 `core.releaseMemory()` 与 `memoryWatchdog` 自动内存回收。
- **进程内 JSON-RPC 2.0**：通过 C11 JNI 回调桥（`concord_open_callback` / `concord_send`）直接通信，不暴露本地 HTTP 控制端口。
- **加固的 Android `VpnService` 路由**：支持分应用黑/白名单代理（勾选时锁定列表顺序不跳顶、自动排除自身防回环）、IPv4/IPv6 局域网绕过（涵盖 `fc00::/7` 与 API 26–32 的 66-CIDR 补集）、`protect(fd)`、UID/包名归属识别、系统快捷设置磁贴，以及息屏自动暂停的轻量通知栏实时网速监控。
- **原生适配 Android 15+ 16 KB 页大小**：`libconcord.so`、`libconcord_tsnet.so` 与 `libprisme_jni.so` 均满足 16 KB ELF `PT_LOAD` 对齐并通过 `zipalign -P 16` CI 校验。

### 2. 折叠屏优先的 WebGL2 液态玻璃界面
- **香槟珍珠 / 黑曜棱镜双主题**：默认提供纯净中性的杂志级浅/深双主题，采用 WebGL2 实时光学折射控件（`bilalgursen/liquid-glass`）、疾速玻璃动效（`setGlassTempo('quick')`）、防误触滚动滑轨，内置 **简体中文 / English / 日本語** 完整三语切换（508 键 100% 对齐）。
- **60fps 磁吸 Bento 可编排首页**：
  - 编辑模式下自动屏蔽卡片内部误触（`inert`），支持整卡任意位置长按拖拽、拖近屏幕上下边缘自动滚屏、右下角 `1/2 ↔ 2/2` 半宽/全宽缩放，以及无卡死 `window` 级指针状态复位。
  - 点击半宽 **出口与解锁** 卡片可直接展开 13 项流媒体与 AI 解锁详情玻璃弹窗。
- **高密度节点与配置管理**：紧凑策略组卡片、延迟排序、收藏常用节点、可折叠的配置兼容性告警，以及基于 GitHub Releases 的安全更新检查。

### 3. Concord 原生协议、按需 Tailscale 与实验室
- **丰富现代协议支持**：兼容 Clash YAML 配置，支持 VLESS/REALITY、Hysteria2、TUIC、AnyTLS、NaiveProxy、WireGuard / AmneziaWG，以及声明式 `config.compose` 配置覆写。
- **内置按需 Tailscale / Headscale 组网**：仅在开启时动态 `dlopen()` 加载 `libconcord_tsnet.so`（关闭时 **0 B** 运行时开销），Auth Key 独立存放于 `0600` 只写私有文件，且在开启「绕过局域网」时依然精准保留 Tailscale CGNAT（`100.64.0.0/10`）与 IPv6（`fd7a:115c:a1e0::/48`）路由。
- **Concord 实验室**：支持 Surge `.sgmodule` / Loon / QX / Stash 模块、HTTPS MITM 与 Root CA 公钥证书导出、QuickJS 脚本、实时日志与 DNS 监控、13 项流媒体/AI 解锁探测。

### 4. 开放扩展主题包规范（`v1.1`）与零 SDK 柔体 Live2D
- 支持导入外部 `.zip` 壁纸与伙伴主题包（详见 [`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md)），覆盖桌面 / 折叠屏 / 手机日夜多比例壁纸与零 SDK 的 WebGL2 柔体网格 Live2D 舞台（`soft-mesh-v1`）。
- 支持全身联动 2.5D 陀螺仪视差（带自动回正）、流光呼吸氛围舞台、跟随浅/深色主题自动换装、构图缩放/垂直位移微调、状态共情气泡及收藏节点快捷切换栏。
- 严格拦截 Zip-Slip、软链接与解压炸弹；**仓库内不包含任何私密立绘或个人素材**。

### 5. 可选 BYOK AI 伙伴（默认关闭）
- **默认零联网**：默认关闭（`aiEnabled = false`）；开启后在底部导航栏出现专属 **伙伴对话** 页面（`<720px` 外屏采用 122px 紧凑横排立绘条，输入聚焦自动隐藏释放近 90% 聊天空间；`>=720px` 展开内屏为 38% / 62% 双栏对话空间）。
- **多通道与思考模型原生适配**：支持 **OpenAI 兼容**（支持 OpenRouter / SiliconFlow 等 `vendor/model` 单斜杠模型 ID）、**DeepSeek** 与 **Google Gemini**——针对思考/推论模型（Gemini 思考系、DeepSeek Reasoner、`o*`、`gpt-5+`）默认不限制输出 token 预算并省略不兼容的 `temperature`，自动过滤 Gemini `thought` 内部思考段，HTTP `120s` / IPC `130s` 超时对齐，并支持原生自动拉取可用模型列表（`listAiModelsAsync`）。
- **隐私与动作二次确认**：API 密钥仅保存在 `noBackupFilesDir/ai_companion_key.secret`（`0600` 只写、绝不导出或打印日志）；请求在 Kotlin 原生层经由 Concord 本地混合代理转发（不放宽 WebView CSP）；诊断上下文自动脱敏剔除 YAML、凭证与真实服务器 IP；所有修改 App 状态的建议均需用户在完整 JSON 预览卡片上手动确认后才会执行。

---

## 系统架构

```mermaid
flowchart LR
  subgraph UI["UI 进程 (dev.prisme.concord)"]
    WV["WebView · React + WebGL2 液态玻璃"]
    L2D["柔体网格 WebGL2 Live2D 舞台"]
    BR["PrismeConcordBridge"]
    WV --- L2D
    WV <--> BR
  end

  IPC["应用私有 FILESYSTEM Unix Socket\n(noBackupFilesDir/vpn.ipc.sock · SO_PEERCRED UID)"]

  subgraph VPN["独立 VPN 进程 (dev.prisme.concord:vpn)"]
    SVC["PrismeVpnService & VpnIpcServer"]
    JNI["C11 JNI 桥接层 (libprisme_jni.so)"]
    CORE["纯 Rust Concord 内核 (libconcord.so)"]
    TS["按需 Tailscale (libconcord_tsnet.so · dlopen)"]
    AI["原生 BYOK AiCompanionClient (0600 密钥)"]
    TUN["Android TUN 虚拟网卡"]

    SVC <--> JNI
    JNI <--> CORE
    CORE -. "开启时按需 dlopen" .-> TS
    CORE <--> TUN
    SVC <--> AI
    AI -. "127.0.0.1:mixedPort" .-> CORE
  end

  BR <--> IPC
  IPC <--> SVC
```

---

## 快速开始

### 方式一：直接安装预编译 APK
1. 前往 [GitHub Releases](https://github.com/Prot0Type0/prisme-concord/releases/latest) 下载最新的 `prisme-concord-v*-arm64-debug.apk` 与 `SHA256SUMS.txt`。
2. 核对 SHA-256 后在 Android 8.0+（`arm64-v8a`）设备安装。
   - 若通过 ADB 安装至三星双开（Dual Messenger）或多用户设备，请加上 `--user 0` 避免在次用户空间产生双份图标：
     ```bash
     adb install -r --user 0 prisme-concord-v0.2.8-arm64-debug.apk
     ```
3. 在 **配置** 页导入 Clash 兼容 YAML 配置文件，首次点击 **连接 VPN** 授予系统权限即可使用。

### 方式二：从源码构建

#### 环境要求
- Rust `1.100.0`（与 `third_party/concord` MSRV 对齐）并安装 `aarch64-linux-android` 目标（`rustup target add aarch64-linux-android`）
- Go `1.27.3`（与 `third_party/concord/crates/tsnet/go/go.mod` 版本锁定一致；如不需要 Tailscale 可传 `-SkipTsnet` / `--skip-tsnet`）
- Android SDK（API 35）、Android NDK `28.2.13676358`、CMake `3.22+` / `3.31+`、JDK 17
- Node.js `22+`（`npm`）、Python `3.10+`（仅使用标准库）与 `perl`

#### 1. 克隆仓库及子模块
```bash
git clone --recursive https://github.com/Prot0Type0/prisme-concord.git
cd prisme-concord
```

#### 2. 编译 `libconcord.so` 与 `libconcord_tsnet.so`（`arm64-v8a`）
```powershell
# Windows (PowerShell)
./scripts/build-concord-android.ps1
# 可选参数：-SkipTsnet 或 -OnlyTsnet
```
```bash
# Linux / macOS
./scripts/build-concord-android.sh
# 可选参数：--skip-tsnet 或 --only-tsnet
```

#### 3. 构建前端并同步至 `android/app/src/main/assets/www/`
> **注意：** `android/app/src/main/assets/www/` 已被 `.gitignore` 忽略，且 Gradle 不会自动触发前端构建。在全新克隆下务必先执行此步再打包 APK。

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

#### 4. 拉取离线 GeoDB 资源至 `android/app/src/main/assets/geodb/`
> **注意：** `android/app/src/main/assets/geodb/` 已被 `.gitignore` 忽略。执行 `fetch-geodb.py` 会将 `geoip.metadb`、`GeoSite.dat` 与 `ASN.mmdb` 打包进 APK（DEFLATE 压缩），避免首次连接 VPN 时阻塞等待在线下载。

```bash
python3 scripts/fetch-geodb.py
```

#### 5. 构建 Debug APK 并校验 16 KB 页对齐
```bash
cd android
./gradlew testDebugUnitTest assembleDebug
# Fork 用户可自定义或留空禁用更新检查仓库：
./gradlew assembleDebug -PprismeGithubRepo=<owner/repo>
"$ANDROID_SDK_ROOT/build-tools/35.0.0/zipalign" -c -P 16 -v 4 app/build/outputs/apk/debug/app-debug.apk
```

---

## 自动化测试与契约校验

```bash
# 扩展包 CLI 单元测试与安全校验（Zip-Slip、软链接、Schema、旧版 Rig 升级）
python3 scripts/test_pack_cli.py

# 上游 Concord JSON-RPC 2.0 Schema 漂移检查（third_party/concord/schema/api.json）
python3 scripts/check_rpc_schema.py

# Web 前端类型检查与单元测试
(cd web && npx tsc --noEmit && npm test)

# Android JVM 单元测试
(cd android && ./gradlew testDebugUnitTest)
```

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
