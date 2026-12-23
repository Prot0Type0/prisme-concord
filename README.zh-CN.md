<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg">
  <img alt="Prisme Concord Logo" src="./docs/assets/logo-light.svg" width="96" height="96">
</picture>

# Prisme Concord

**基于纯 Rust [Concord](https://github.com/concord-net/concord) 内核、独立 `:vpn` 进程隔离与折叠屏优先 WebGL2 液态玻璃界面的开源 Android 代理客户端。**

[English](./README.md) · **简体中文** · [日本語](./README.ja.md)

[![Android CI](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml/badge.svg)](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml)
[![Release](https://img.shields.io/github/v/release/Prot0Type0/prisme-concord?style=flat-square&color=C8A97E&label=Release)](https://github.com/Prot0Type0/prisme-concord/releases/latest)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0--or--later-7EB4E8?style=flat-square)](./LICENSE)
[![Core: Concord Rust](https://img.shields.io/badge/Core-Concord%20(Rust)-D6AE78?style=flat-square)](https://github.com/concord-net/concord)
[![Android API 26+](https://img.shields.io/badge/Android-8.0%2B%20%7C%2016%20KB%20%E5%AF%B9%E9%BD%90-52B788?style=flat-square)](./docs/ARCHITECTURE.md)
[![i18n](https://img.shields.io/badge/%E8%AF%AD%E8%A8%80-EN%20%C2%B7%20%E7%AE%80%E4%B8%AD%20%C2%B7%20%E6%97%A5%E6%9C%AC%E8%AA%9E-9B8AFB?style=flat-square)](./web/src/lib/i18n.tsx)

</div>

---

## 为什么选择 Prisme Concord？

大多数 Android 代理客户端要么采用单进程架构、退到后台仍长期驻留沉重的 UI 内存，要么基于传统 GC 运行时带来较高的内存占用与波动。**Prisme Concord** 将网络转发彻底隔离在纯 Rust 独立 `:vpn` 进程中，同时为手机与折叠屏打造了 120Hz 高帧率、真正可交互的 WebGL2 液态玻璃体验。

### 内存与性能工程亮点

| 核心维度 | Prisme Concord（`v0.4.0`） | 实际体验收益 |
| :--- | :--- | :--- |
| **独立 `:vpn` 后台进程** | Galaxy Z Fold 7 实测稳态 **约 45–63 MB PSS**（`0 KB` 图形 · `0` WebView） | 滑掉主界面即可 100% 释放 WebView 内存，底层隧道依然轻量稳跑。 |
| **空闲 `:vpn` 自动释放（`v0.4.0`）** | 切入后台 `onStop()` 时自动解绑 `ACTION_BIND_IPC` | VPN 未开启时 `:vpn` 进程可干净退出、不白占内存；已连隧道不受影响。 |
| **按需 Tailscale 组网** | 仅开启时动态 `dlopen()` 加载 `libconcord_tsnet.so`（关闭时 **0 B**） | 原生内置 Tailscale / Headscale，不用时不花一字节常驻内存。 |
| **Live2D 与显存休眠（`v0.4.0`）** | 纹理尺寸上限钳制（`≤1280px` / 省电 `≤1024px`）、逐层流式上传即刻 `bitmap.close()`、切走标签或退后台 `1.5s` 自动显存休眠 | 杜绝浏览节点/设置或切后台时的 GPU 显存堆积，切回无感瞬醒。 |
| **UI 内存与图标预算（`v0.4.0`）** | `512 KiB` 字节级 `72×72` WebP 图标 LRU 缓存、`onTrimMemory()` 联动清理、规则/应用列表按需懒加载与分页、Chrome 全 6 页运行 JS 堆仅 **`9.5–15.2 MB`** | 600+ 应用分流列表与数千条路由规则依然流畅不卡顿、不暴涨内存。 |
| **120Hz 顺滑交互** | Keep-Alive 标签缓存（回切仅 `9.8–15.2ms`，Fold 7 帧时中位数 `8ms`）、GPU 合成方向切换动效、可打断 WAAPI 弹簧 FLIP 磁贴编排 | Tab 切换零重挂闪烁，拖拽和缩放磁贴如原生桌面般跟手。 |
| **Android 15+ 16 KB 页对齐** | 全部 3 个原生 `.so` 库均通过 16 KB ELF `PT_LOAD` 与 `zipalign -P 16` CI 校验 | 原生适配新一代 Android 15/16 `arm64-v8a` 旗舰设备。 |

---

## 核心特性

### 1. 真正的三层级 WebGL2 液态玻璃与 120Hz 顺滑动效
- **光学折射 + 真 GPU 毛玻璃**：融合真实 WebGL2 折射控件（`<GlassLens>`、`<GlassActionButton>`、`<GlassSelect>`、`<GlassTabs>`、`<GlassInput>`）与三层级毛玻璃材质（`.bento-panel` / `.bento-tile` / `.prisme-chrome`），包含双边镜面高光描边、微棱镜色散环与指尖按压追光效果。
- **悬浮液态胶囊底栏 & 折叠屏侧栏**：手机外屏（`<720px`）采用悬浮磨砂胶囊底栏配真实 WebGL2 `<GlassLens>` 滑动透镜；展开内屏与平板（`>=720px`）自动切为优雅的左侧垂直导轨。
- **实时光学调校与轻量省电模式**：自由实时调节 **壁纸可见度**（`0–100%`）、**卡片玻璃不透明度**（`18–92%`）、**玻璃模糊度**（`0–12px`）、**页面切换动效**（`滑动` / `淡入`）与 **轻量省电模式**，支持一键 **恢复默认外观**。
- **借鉴 FlClash 的 Bento 磁贴编排**：进入编辑模式 0px 高度抖动，骑边悬浮角标（拖拽抓手、`×` 隐藏、右下角 `1/2 ↔ 2/2` 拖拽缩放）零遮挡卡片信息，支持面积重叠 IoU 换位、140ms 防抖滞回、弹簧 FLIP 顺滑避让与清晰的 **添加磁贴** 面板。

### 2. 顺手直觉的节点、订阅与分应用体验
- **高效节点页**：嵌套策略组卡片实时展示解析后的当前出口（`→ 节点名`）并支持一键钻入与面包屑返回；新增 **定位当前节点**、FlClash 同款延迟色阶（`<250ms` 翠绿 / `250–600ms` 琥珀 / `>600ms` 橘红）、实时 `已完成/总数` 批量测速进度、持久化 **隐藏超时节点**，以及首页一键切换 **更快备用节点**。
- **完整订阅信息**：自动解析 `Subscription-Userinfo` 流量进度条与到期倒计时、`Profile-Update-Interval` 及 RFC 5987 文件名，支持 **全部更新** 与 **复制订阅链接**。
- **快捷分应用代理**：黑/白名单模式（勾选时锁定列表顺序不跳顶、自动排除自身），支持 **全选当前 / 反选当前 / 复制包名 / 粘贴导入** 一键批量操作。
- **Concord 实验室**：默认展示 **活跃连接流**（支持暂停、排序与玻璃连接详情弹窗）、懒加载分页 **路由规则**、实时 **日志与 DNS**、**模块管理**（Surge `.sgmodule` / Loon / QX / Stash）、HTTPS **MITM** 与 Root CA 导出、**QuickJS** 脚本、**13 项流媒体/AI 解锁探测**，以及按需 **Tailscale / Headscale** 组网。

### 3. 零 API Key 离线可用的智能伙伴
- **免密钥开箱即用**：在设置或首页一键开启伙伴功能，无需任何 API 密钥、**零外部网络请求**。内置 15 条离线斜杠指令（`/diag` 7 项网络健康体检、`/fastest` 全量节点测速排名与切换建议、`/mode`、`/vpn`、`/test`、`/probe`、`/memory`、`/tailscale`、`/traffic`、`/dns`、`/geodb`、`/tips`、`/pack`、`/help`）与中/英/日自然语言意图识别。
- **平滑扩展至本地大模型 / BYOK 云端**：填入本机回环地址（`http://127.0.0.1` / `http://localhost`，如 Ollama / `llama.cpp`）免 Key 直连本地 LLM，或按需配置 **OpenAI 兼容 / DeepSeek / Google Gemini**（原生适配思考/推理模型），聊天页顶部一键在 `本地离线` 与 `LLM` 模式间切换。
- **严格隐私隔离与二次确认**：本地离线对话绝不发往云端模型；API 密钥独立存放在 `0600` 只写 `noBackupFilesDir`；云端请求由 Kotlin 原生层经 Concord 本地代理转发（VPN 开启时 Fail-Closed 防泄漏）；所有修改 App 状态的动作都必须经完整 JSON 预览卡片手动确认后才会执行。
- **开放扩展主题包规范（`v1.1`）**：支持导入外部 `.zip` 壁纸与零 SDK 柔体网格 Live2D 扩展包（[`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md)），严格拦截 Zip-Slip 与软链接。仓库内不包含任何私密素材。

### 4. 纯 Rust 内核与深度安全加固
- **现代协议全覆盖**：兼容 Clash YAML，支持 VLESS/REALITY、Hysteria2、TUIC、AnyTLS、NaiveProxy、WireGuard / AmneziaWG 与声明式 `config.compose` 覆写。
- **离线内置 GeoDB**：APK 内置 DEFLATE 压缩的 `geoip.metadb`、`GeoSite.dat` 与 `ASN.mmdb`，首次连接离线原子解压并校验 SHA-256，不卡在线下载。
- **纵深安全边界**：应用私有 `FILESYSTEM` Unix Socket 双向 `SO_PEERCRED` UID 校验、`0600` 密钥禁止云备份与换机迁移、VPN 开启时 Fail-Closed 防 DNS 泄漏代理，以及精准保留 Fake-IP 与 Tailscale 网段的 IPv4/IPv6 局域网绕过。

---

## 系统架构

```mermaid
flowchart LR
  subgraph UI["UI 进程 (dev.prisme.concord)"]
    WV["WebView · React + WebGL2 液态玻璃"]
    L2D["柔体网格 WebGL2 Live2D（显存自动休眠）"]
    LC["离线伙伴引擎（15 条内置指令）"]
    BR["PrismeConcordBridge & 512 KiB WebP 图标 LRU"]
    WV --- L2D
    WV --- LC
    WV <--> BR
  end

  IPC["应用私有 FILESYSTEM Unix Socket\n(noBackupFilesDir/vpn.ipc.sock · SO_PEERCRED UID)"]

  subgraph VPN["独立 VPN 进程 (dev.prisme.concord:vpn)"]
    SVC["PrismeVpnService & VpnIpcServer"]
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

## 快速开始

### 直接安装正式签名 APK（推荐）
1. 前往 [GitHub Releases](https://github.com/Prot0Type0/prisme-concord/releases/latest) 下载最新的 **`prisme-concord-v*-arm64-release.apk`** 与 `SHA256SUMS.txt`。
2. 核对 SHA-256 后在 Android 8.0+（`arm64-v8a`）设备直接安装。
   - 自 `v0.3.0+` 起使用永久发布密钥签名，新版本可直接覆盖升级、无需卸载重装。
   - 若通过 ADB 安装至三星双开（Dual Messenger）或多用户设备，请加上 `--user 0` 避免产生双份图标：
     ```bash
     adb install -r --user 0 prisme-concord-v0.4.0-arm64-release.apk
     ```
3. 打开 **配置** 页导入 Clash / Concord YAML 订阅链接或本地文件，首次点击 **连接 VPN** 授予系统权限即可畅用。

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
# 扩展包 CLI 单元测试与安全校验
python3 scripts/test_pack_cli.py

# 上游 Concord JSON-RPC 2.0 Schema 漂移检查（80 项上游方法）
python3 scripts/check_rpc_schema.py

# Web 前端类型检查与单元测试（9 套件 / 67 用例）
(cd web && npx tsc --noEmit && npm test)

# Android JVM 单元测试（12 套件 / 82 用例）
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
