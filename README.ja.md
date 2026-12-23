<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg">
  <img alt="Prisme Concord Logo" src="./docs/assets/logo-light.svg" width="96" height="96">
</picture>

# Prisme Concord

**純 Rust 製 [Concord](https://github.com/concord-net/concord) コア、独立 `:vpn` プロセス分離、折りたたみ端末最適化 WebGL2 リキッドグラス UI を備えたオープンソース Android プロキシクライアント。**

[English](./README.md) · [简体中文](./README.zh-CN.md) · **日本語**

[![Android CI](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml/badge.svg)](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml)
[![Release](https://img.shields.io/github/v/release/Prot0Type0/prisme-concord?style=flat-square&color=C8A97E&label=Release)](https://github.com/Prot0Type0/prisme-concord/releases/latest)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0--or--later-7EB4E8?style=flat-square)](./LICENSE)
[![Core: Concord Rust](https://img.shields.io/badge/Core-Concord%20(Rust)-D6AE78?style=flat-square)](https://github.com/concord-net/concord)
[![Android API 26+](https://img.shields.io/badge/Android-8.0%2B%20%7C%2016%20KB%20Aligned-52B788?style=flat-square)](./docs/ARCHITECTURE.md)

</div>

---

## Prisme Concord の特徴

多くの Android プロキシクライアントは単一プロセスで UI とバックグラウンド実行環境を同居させているか、Go 製コアの GC オーバーヘッドにより常駐メモリが大きくなりがちです。**Prisme Concord** は、Concord の純 Rust 組み込みエンジンに厳格な Android プロセス分離、WebGL2 光学 UI、およびオープンな拡張規格を統合しています。

| 比較項目 | Prisme Concord | 一般的な単一プロセスクライアント |
| :--- | :--- | :--- |
| **バックグラウンド `:vpn` メモリ** | **常駐 約 55〜63 MB PSS**（`:vpn` 内 Graphics `0 KB` / WebView `0`） | UI や Go ランタイムを含み 110〜180 MB 超になりやすい |
| **プロセス分離・IPC セキュリティ** | 独立 `dev.prisme.concord:vpn` ＋ アプリ私有 `FILESYSTEM` Unix Socket（双方向 `SO_PEERCRED` UID 検証） | 単一プロセスまたはローカル HTTP 制御ポート公開 |
| **Tailscale / Headscale メッシュ** | **オンデマンド `dlopen()`**（`libconcord_tsnet.so`）— 無効時は **0 B** | 常時リンクまたは別 VPN アプリへの切替が必要 |
| **折りたたみ・モバイル UX** | WebGL2 リキッドグラス、60fps FLIP 磁着 Bento ホーム、カバー画面 `<720px`・展開画面 `>=720px` 最適レイアウト | 静的なリスト UI またはデスクトップ移植 |
| **カスタマイズと AI 連携** | 公開 `.zip` Companion Pack `v1.1`（ゼロ SDK ソフトメッシュ Live2D）＋ オプトイン BYOK AI（既定 OFF） | 閉じたテーマ仕様または非対応 |

---

## 主な機能

### 1. 純 Rust コアと堅牢な `:vpn` プロセス分離
- **完全なマルチプロセス分離**：`PrismeVpnService` とクイック設定タイル `PrismeTileService` は `android:process=":vpn"` で独立稼働します。UI を閉じると WebView メモリが解放され、Rust ネイティブプロセスのみが約 55〜63 MB PSS で常駐します（`core.releaseMemory()` / `memoryWatchdog` 自動制御対応）。
- **インプロセス JSON-RPC 2.0**：C11 JNI コールバックブリッジ（`concord_open_callback` / `concord_send`）で直接通信し、ローカル HTTP 制御ポートを開放しません。
- **強化された Android `VpnService` 制御**：アプリ別スプリットトンネリング（切替中リスト順序固定・自己除外）、IPv4/IPv6 LAN バイパス（`fc00::/7` および API 26–32 向け 66-CIDR 補集合対応）、`protect(fd)`、UID/パッケージ解決、画面消灯連動の軽量通知バー速度表示を搭載。
- **Android 15+ 16 KB ページサイズ準拠**：全 3 本のネイティブライブラリ（`libconcord.so`, `libconcord_tsnet.so`, `libprisme_jni.so`）が 16 KB ELF `PT_LOAD` および `zipalign -P 16` 検証を通過しています。

### 2. 折りたたみ端末ファーストの WebGL2 リキッドグラス UI
- **Champagne Pearl / Obsidian Prism テーマ**：ニュートラルで洗練されたライト／ダーク 2 テーマを標準搭載。WebGL2 リアルタイム光学屈折（`bilalgursen/liquid-glass`）、高速トランジション（`setGlassTempo('quick')`）、縦スクロール誤操作防止スライダー、**日本語 / English / 简体中文** の完全 3 言語 UI（508 キー完全一致）を備えています。
- **60fps 磁着 Bento ホームグリッド**：
  - 編集モード中のカード内部タップ遮断（`inert`）、カード全面長押しドラッグ、画面上下端での自動スクロール、右下コーナーでの `1/2 ↔ 2/2` 幅変更に対応。
  - 半幅の **出口とアンロック** カードをタップすると、13 サービスの配信・AI アンロック詳細モーダルを展開できます。
- **高密度ノード一覧とプロファイル管理**：コンパクトなグループカード、遅延ソート、お気に入りノード、折りたたみ可能なプロファイル互換性警告、GitHub Releases ベースの安全なアップデート確認機能を搭載。

### 3. Concord ネイティブ機能・オンデマンド Tailscale・ラボ
- **最新プロトコル群に対応**：Clash 互換 YAML、VLESS/REALITY、Hysteria2、TUIC、AnyTLS、NaiveProxy、WireGuard / AmneziaWG、宣言的 `config.compose` オーバーライドに対応。
- **内蔵オンデマンド Tailscale / Headscale**：有効化時のみ `libconcord_tsnet.so` を `dlopen()`（無効時はメモリ消費 **0 B**）。Auth Key は `0600` 書き込み専用ファイルへ隔離し、LAN バイパス有効時でも CGNAT（`100.64.0.0/10`）および Tailscale IPv6（`fd7a:115c:a1e0::/48`）の TUN 経路を保持します。
- **Concord ラボ**：Surge `.sgmodule` / Loon / QX / Stash モジュール、HTTPS MITM ＋ Root CA 公開証明書エクスポート、QuickJS スクリプト、リアルタイムログ／DNS ウォッチ、13 サービス疎通診断。

### 4. オープン Companion Pack 規格（`v1.1`）とゼロ SDK Live2D
- 外部 `.zip` 形式のテーマ＆コンパニオンパック（[`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md)）を取り込み可能。マルチアスペクト壁紙（デスクトップ／折りたたみ／モバイル、昼夜）とゼロ SDK の WebGL2 ソフトメッシュ Live2D ステージ（`soft-mesh-v1`）に対応します。
- 全身連動 2.5D ジャイロ視差（自動センター復帰付き）、環境オーラ演出、テーマ連動の衣装バリエーション、ズーム・位置のフレーミング微調整、状態連動吹き出し、お気に入りノード切替ドックを内蔵。
- Zip-Slip・シンボリックリンク・Zip ボムを厳格に拒否し、**リポジトリには個人アセットを一切含めません**。

### 5. オプトイン BYOK AI コンパニオン（既定 OFF）
- **既定では通信ゼロ**：初期状態は OFF（`aiEnabled = false`）。有効化するとボトムナビに専用チャット画面が追加され、カバー画面（`<720px`）では高さ 122px の横並びミニステージ（入力フォーカス時に自動非表示）、展開画面（`>=720px`）では 38% / 62% の 2 カラム構成へ自動最適化されます。
- **複数プロバイダ＆思考モデル対応**：**OpenAI 互換**（OpenRouter / SiliconFlow 等の `vendor/model` 単一スラッシュ ID 対応）、**DeepSeek**、**Google Gemini** に対応。思考／推論モデル（Gemini 思考系、DeepSeek Reasoner、`o*`、`gpt-5+`）では既定の出力トークン制限や非互換 `temperature` を自動省略し、Gemini の内部 `thought` パート除外、`120s` HTTP / `130s` IPC タイムアウト、モデル一覧の自動取得（`listAiModelsAsync`）を備えています。
- **プライバシーと明示承認ガード**：API キーは `noBackupFilesDir/ai_companion_key.secret`（`0600` 書き込み専用・エクスポート／ログ対象外）に隔離。通信は Kotlin 側から Concord ローカルプロキシ経由で実行（WebView の厳格 CSP は緩和しません）。YAML・認証情報・実サーバー IP は自動サニタイズされ、アプリ操作の提案はすべてフル JSON 確認カードでの手動承認を必須としています。

---

## アーキテクチャ概要

```mermaid
flowchart LR
  subgraph UI["UI プロセス (dev.prisme.concord)"]
    WV["WebView · React + WebGL2 リキッドグラス"]
    L2D["ソフトメッシュ WebGL2 Live2D ステージ"]
    BR["PrismeConcordBridge"]
    WV --- L2D
    WV <--> BR
  end

  IPC["アプリ私有 FILESYSTEM Unix Socket\n(noBackupFilesDir/vpn.ipc.sock · SO_PEERCRED UID)"]

  subgraph VPN["独立 VPN プロセス (dev.prisme.concord:vpn)"]
    SVC["PrismeVpnService & VpnIpcServer"]
    JNI["C11 JNI ブリッジ (libprisme_jni.so)"]
    CORE["純 Rust Concord コア (libconcord.so)"]
    TS["オンデマンド Tailscale (libconcord_tsnet.so · dlopen)"]
    AI["ネイティブ BYOK AiCompanionClient (0600 鍵)"]
    TUN["Android TUN インターフェース"]

    SVC <--> JNI
    JNI <--> CORE
    CORE -. "有効化時のみ dlopen" .-> TS
    CORE <--> TUN
    SVC <--> AI
    AI -. "127.0.0.1:mixedPort" .-> CORE
  end

  BR <--> IPC
  IPC <--> SVC
```

---

## クイックスタート

### 方法 1：ビルド済み APK をインストール
1. [GitHub Releases](https://github.com/Prot0Type0/prisme-concord/releases/latest) から最新の `prisme-concord-v*-arm64-debug.apk` と `SHA256SUMS.txt` をダウンロードします。
2. SHA-256 を検証のうえ Android 8.0+（`arm64-v8a`）端末へインストールします。
   - Samsung デュアルメッセンジャー等のマルチユーザー端末へ ADB 導入する場合は、重複インストール防止のため `--user 0` を付けてください。
     ```bash
     adb install -r --user 0 prisme-concord-v0.2.8-arm64-debug.apk
     ```
3. **プロファイル**画面から Clash 互換 YAML を取り込み、初回 VPN 権限を許可して **VPN に接続** をタップします。

### 方法 2：ソースからビルド

#### 必要環境
- Rust `1.100.0`（`third_party/concord` MSRV 準拠）＋ `aarch64-linux-android` ターゲット（`rustup target add aarch64-linux-android`）
- Go `1.27.3`（`third_party/concord/crates/tsnet/go/go.mod` 固定版。Tailscale 不要時は `-SkipTsnet` / `--skip-tsnet` を指定可能）
- Android SDK（API 35）、Android NDK `28.2.13676358`、CMake `3.22+` / `3.31+`、JDK 17
- Node.js `22+`（`npm`）、Python `3.10+`（標準ライブラリのみ）、`perl`

#### 1. サブモジュール込みでクローン
```bash
git clone --recursive https://github.com/Prot0Type0/prisme-concord.git
cd prisme-concord
```

#### 2. `libconcord.so` と `libconcord_tsnet.so` をビルド（`arm64-v8a`）
```powershell
# Windows (PowerShell)
./scripts/build-concord-android.ps1
# オプション: -SkipTsnet または -OnlyTsnet
```
```bash
# Linux / macOS
./scripts/build-concord-android.sh
# オプション: --skip-tsnet または --only-tsnet
```

#### 3. Web フロントエンドをビルドして `android/app/src/main/assets/www/` へ同期
> **注意：** `android/app/src/main/assets/www/` は `.gitignore` 対象であり、Gradle からは自動ビルドされません。初回ビルド前に必ず実行してください。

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

#### 4. 同梱用 GeoDB アセットを `android/app/src/main/assets/geodb/` へ取得
> **注意：** `android/app/src/main/assets/geodb/` は `.gitignore` 対象です。`fetch-geodb.py` で `geoip.metadb`・`GeoSite.dat`・`ASN.mmdb` を APK に同梱（DEFLATE 圧縮）することで、初回 VPN 接続時のオンラインダウンロード待ちを解消します。

```bash
python3 scripts/fetch-geodb.py
```

#### 5. Debug APK のビルドと 16 KB アライメント検証
```bash
cd android
./gradlew testDebugUnitTest assembleDebug
# Fork 先でアップデート参照リポジトリを変更・無効化する場合：
./gradlew assembleDebug -PprismeGithubRepo=<owner/repo>
"$ANDROID_SDK_ROOT/build-tools/35.0.0/zipalign" -c -P 16 -v 4 app/build/outputs/apk/debug/app-debug.apk
```

---

## 自動テスト・契約検証

```bash
# Companion Pack CLI テスト＆セキュリティ検証（Zip-Slip・シンボリックリンク・Schema）
python3 scripts/test_pack_cli.py

# 上流 Concord JSON-RPC 2.0 Schema ドリフト検証（third_party/concord/schema/api.json）
python3 scripts/check_rpc_schema.py

# Web 型チェック＆ユニットテスト
(cd web && npx tsc --noEmit && npm test)

# Android JVM ユニットテスト
(cd android && ./gradlew testDebugUnitTest)
```

---

## ドキュメント

- [アーキテクチャ (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)
- [JSON-RPC 2.0 契約 (`docs/RPC_CONTRACT.md`)](./docs/RPC_CONTRACT.md)
- [Companion Pack 仕様 (`docs/COMPANION_PACK_SPEC.md`)](./docs/COMPANION_PACK_SPEC.md)
- [コントリビューションガイド (`CONTRIBUTING.md`)](./CONTRIBUTING.md)
- [開発進捗・検証ログ (`PROGRESS.md`)](./PROGRESS.md)

---

## 謝辞とライセンス

- コアエンジンとして純 Rust 製 [concord-net/concord](https://github.com/concord-net/concord)（`GPL-3.0-or-later`）を組み込んでいます。
- WebGL2 光学屈折コンポーネントは [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass) をベースにしています。
- 本プロジェクトは **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** のもとで公開されています（詳細は [LICENSE](./LICENSE) を参照）。
