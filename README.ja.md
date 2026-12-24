<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg">
  <img alt="Prisme Concord Logo" src="./docs/assets/logo-light.svg" width="96" height="96">
</picture>

# Prisme Concord

**Clash / Mihomo YAML・VLESS REALITY・Hysteria2・TUIC・AnyTLS・WireGuard・Tailscale に対応した低メモリ・オープンソース Android プロキシ＆VPN クライアント。純 Rust 製 [Concord](https://github.com/concord-net/concord) コア、独立 `:vpn` プロセス分離、折りたたみ端末最適化 WebGL2 リキッドグラス＆クリスタル UI を備えています。**

[English](./README.md) · [简体中文](./README.zh-CN.md) · **日本語**

[![Android CI](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml/badge.svg)](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml)
[![Release](https://img.shields.io/github/v/release/Prot0Type0/prisme-concord?style=flat-square&color=C8A97E&label=Release)](https://github.com/Prot0Type0/prisme-concord/releases/latest)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0--or--later-7EB4E8?style=flat-square)](./LICENSE)
[![Core: Concord Rust](https://img.shields.io/badge/Core-Concord%20(Rust)-D6AE78?style=flat-square)](https://github.com/concord-net/concord)
[![Android API 26+](https://img.shields.io/badge/Android-8.0%2B%20%7C%20arm64%20%7C%2016%20KB-52B788?style=flat-square)](./docs/ARCHITECTURE.md)
[![i18n](https://img.shields.io/badge/Languages-EN%20%C2%B7%20%E7%AE%80%E4%B8%AD%20%C2%B7%20%E6%97%A5%E6%9C%AC%E8%AA%9E-9B8AFB?style=flat-square)](./web/src/lib/i18n.tsx)

<br />

[![最新 APK をダウンロード (v0.5.0)](https://img.shields.io/badge/APK%20%E3%83%80%E3%82%A6%E3%83%B3%E3%83%AD%E3%83%BC%E3%83%89-v0.5.0%20arm64--v8a%20%E7%BD%B2%E5%90%8D%E6%B8%88%E3%81%BF-1F8F63?style=for-the-badge&logo=android&logoColor=white)](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.5.0/prisme-concord-v0.5.0-arm64-release.apk)
[![すべてのリリース・変更履歴](https://img.shields.io/badge/GitHub%20Releases-%E5%A4%89%E6%9B%B4%E5%B1%A5%E6%AD%B4%20%26%20SHA256-3A3129?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Prot0Type0/prisme-concord/releases/latest)

</div>

---

## クイックダウンロード＆導入

| ファイル | 対象環境 | ダイレクトリンク | 備考 |
| :--- | :--- | :--- | :--- |
| **署名済みリリース APK (`v0.5.0`)** | Android 8.0+（`arm64-v8a`・Android 15/16 16 KB ページ対応） | [prisme-concord-v0.5.0-arm64-release.apk](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.5.0/prisme-concord-v0.5.0-arm64-release.apk) | 恒久リリース鍵署名（`v0.3.0+` からアンインストール不要で上書き更新可）・オフライン GeoIP / GeoSite / ASN 同梱 |
| **SHA-256 チェックサム** | 整合性検証 | [SHA256SUMS.txt](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.5.0/SHA256SUMS.txt) | 導入前に `sha256sum -c SHA256SUMS.txt` で検証可能 |
| **最新リリースページ** | 変更履歴・過去ビルド | [GitHub Releases（最新版）](https://github.com/Prot0Type0/prisme-concord/releases/latest) | アプリ内 **設定 → このアプリについて** からも更新確認可能 |

1. 上のダイレクトリンクから **`prisme-concord-v0.5.0-arm64-release.apk`** をダウンロードし、Android 8.0+（`arm64-v8a`）端末にインストールします。
   - `v0.3.0+` 以降は恒久リリース鍵で署名されており、プロファイルを消さずにそのまま上書きアップデートできます。
   - Samsung デュアルメッセンジャー等のマルチユーザー端末へ ADB 導入する場合は `--user 0` を指定してください：
     ```bash
     adb install -r --user 0 prisme-concord-v0.5.0-arm64-release.apk
     ```
2. **プロファイル**画面（または `clash://` / `prisme://install-config` ディープリンク）から Clash / Mihomo / Concord YAML のサブスクリプション URL またはローカルファイルを取り込み、初回 VPN 権限を許可して **VPN に接続** をタップします。

---

## 対応プロトコルと機能一覧

| カテゴリ | 対応プロトコル・機能 |
| :--- | :--- |
| **プロキシプロトコル** | Clash / Mihomo YAML 互換、**VLESS / REALITY**、**Hysteria2**、**TUIC v5**、**AnyTLS**、**NaiveProxy**、**Trojan**、**Shadowsocks**、**WireGuard / AmneziaWG**、宣言的 `config.compose` |
| **ルーティング＆スプリット** | ルール / グローバル / ダイレクト切替、Fake-IP＆DNS ルーティング、オフライン同梱 **GeoIP (`geoip.metadb`)・GeoSite (`GeoSite.dat`)・ASN (`ASN.mmdb`)**、アプリ別スプリットトンネリング（ブラック／ホワイトリスト・一括選択／反転／コピー／貼付） |
| **メッシュ＆診断ツール** | オンデマンド **Tailscale / Headscale** メッシュ（動的 `dlopen`・無効時 **0 B**）、**13 サービス到達性チェック**、出口 IP 診断、設定下部の手動オン対応 **Concord ラボ**（アクティブ接続・ルール・ログ/DNS・Surge `.sgmodule`/Loon/QX/Stash モジュール・HTTPS MITM＆Root CA 出力・QuickJS スクリプト） |
| **対応フォームファクタ** | スマートフォン（`360px+`）、折りたたみ端末（Galaxy Z Fold カバー＆展開画面最適化）、タブレット、Android 15/16 16 KB アライメント、日本語 / English / 简体中文 |

---

## Prisme Concord を選ぶ理由

多くの Android プロキシクライアントは単一プロセスで UI ランタイムを常駐させたり、GC ベースのコアによりバックグラウンドメモリ消費が膨らみがちです。**Prisme Concord** は通信エンジンを純 Rust 製の独立 `:vpn` プロセスへ厳格に分離しつつ、スマートフォンと折りたたみ端末のために設計された 120Hz WebGL2 リキッドグラス＆クリスタル UI を両立しています。

### メモリとパフォーマンス設計（`v0.5.0`）

| 注目ポイント | Prisme Concord (`v0.5.0`) | ユーザーへのメリット |
| :--- | :--- | :--- |
| **独立 `:vpn` プロセス** | Galaxy Z Fold 7 実測 **約 45〜63 MB PSS**（Graphics `0 KB`・WebView `0`） | UI を閉じると WebView メモリが 100% 解放され、VPN トンネルだけが軽量に稼働します。 |
| **待機解放＆バックグラウンド最適化** | `onStop()` で `ACTION_BIND_IPC` 自動アンバインド＆アイコン／WebView キャッシュ回収、ローカル配信 `Cache-Control: no-store`、`RENDERER_PRIORITY_IMPORTANT`（`waivedWhenNotVisible = true`）、`MemoryPressureController` による排他制御 | VPN 切断中は `:vpn` が安全終了可能。背景待機時の余分な RAM を削りつつ、前面の許可ダイアログやマルチウィンドウを妨げません。 |
| **ラボ＆Tailscale のゼロ常駐設計** | **Concord ラボ** は設定下部で手動有効化するまで完全アンマウント（オフ時 RAM/WebGL 負荷 **0**）；Tailscale（`libconcord_tsnet.so`）も有効時のみ `dlopen()`（無効時 **0 B**） | 高度な診断・メッシュ機能を備えつつ、普段使いのメモリ消費を一切増やしません。 |
| **軽量アプリ一覧＆キャッシュ上限** | `getInstalledApplications(0)` で数 MB の不要 `<meta-data>` 読み込みを廃止、プロファイル遷移時まで遅延取得、離脱時にアイコンビットマップ解放、`512 KiB` `72×72` WebP LRU＆`LruCache(256)` UID キャッシュ | 600 件以上のアプリ一覧も軽快かつ低メモリでスクロールできます。 |
| **WebGL2・Live2D VRAM 管理** | テクスチャ上限クランプ（`≤1280px` / 軽量 `≤1024px`）、1 枚ずつ転送＋即 `bitmap.close()`、バックグラウンド **0ms** Live2D 休止、非表示タブの WebGL 厳格解放、軽量モード全 5 タブ **0 `[data-glass-host]`** | タブ切替やバックグラウンド待機中の VRAM 膨張を抑え、軽量モードは完全 WebGL レスで動作します。 |
| **120Hz 滑らかスプリング遷移** | Keep-Alive タブキャッシュ（再訪 `9.8〜15.2ms`）、レンズと同期する **420ms スプリング** 切替（視覚効果の軽減に完全準拠）、割り込み可能な WAAPI バネ FLIP | 急ぎすぎず吸い付くように滑らかなナビゲーションとタイル編集を実現します。 |
| **Android 15/16 16 KB 準拠** | 全 3 本のネイティブ `.so` が 16 KB ELF `PT_LOAD` と `zipalign -P 16` CI 検証を通過 | 次世代 Android 15/16 `arm64-v8a` 端末へそのまま対応します。 |

---

## 主な機能

### 1. クリスタル質感・強化された WebGL2 リキッドグラス・420ms スプリングモーション
- **クリスタル質感と光学屈折の統一**：固定ヘッダー＆浮遊ドック（`.prisme-chrome`, `blur(20px)`）や各種カード（`.bento-panel`, `.bento-tile`, `.bento-subpanel`, `.prisme-chip`）に立体クリスタルベベル・上部スペキュラーリム・低不透明度時の視認性ガードを導入し、ライト／ダーク双方で WebGL2 リキッドグラスとシームレスに調和します。
- **操作部へのリキッドグラス拡大**：ヘッダー右上の **言語切替＋昼夜切替** 単一ホスト `<GlassButtonGroup>`、概要の **疎通診断**・**メモリ解放**（`MemoryStick`）、ノード画面のアクティブ **ポリシーグループタブ**（縦ブレ 0px）、接続 CTA（接続中エメラルドグリーン）、設定の `<GlassSelect>` / `<GlassTabs>`、ドックの `<GlassLens>` まで実 WebGL2 屈折を適用。
- **すっきり 5 タブ構成＆中央コンパニオン宝石バッジ**：メインナビゲーションを **概要・ノード・チャット・構成・設定** の 5 項目に集約し、**コンパニオン** を中央の多面クリスタルオーブとして際立たせています（`>=720px` では左サイドレールへ自動切替・チャット中もナビ常時表示）。
- **リアルタイム光学調整＆Bento ホーム編集**：**壁紙の視認性**（`0〜100%`）・**カード不透明度**（`18〜92%`）・**ガラスぼかし**（`0〜12px`）・**タブ切替アニメ**（スライド／フェード）・**軽量モード** を即座に調整可能。カード高さ変動 0px の縁またぎバッジでドラッグ並べ替えや `1/2 ↔ 2/2` リサイズが行えます。

### 2. 快適なノード・サブスクリプション・アプリ別設定＆オプトインラボ
- **高密度ノード操作**：ネストグループの現在出口（`→ ノード名`）表示とワンタップ展開／戻るパンくず、**現在ノードへ移動**、遅延カラー（`<250ms` 緑 / `250〜600ms` 琥珀 / `>600ms` 橙）、`完了/総数` 進捗、永続 **タイムアウト非表示**、概要の **最速候補ワンタップ切替** を搭載。
- **サブスクリプション情報**：`Subscription-Userinfo` 通信量ゲージ＆有効期限カウントダウン、`Profile-Update-Interval`、RFC 5987 ファイル名を自動解析し、**すべて更新**・**URL コピー**・確認付き `clash://` / `prisme://` ディープリンク取込に対応。
- **一括アプリ別ルーティング**：ブラック／ホワイトリスト切替（切替中リスト順序固定・自己除外）に加え、**表示中を全選択／反転／コピー／貼り付け** を装備。
- **Concord ラボ（設定下部で手動有効化）**：普段はアンマウントして省メモリを維持し、必要なときだけオンにして **アクティブ接続**・遅延ページング **ルール**・**ログ＆DNS**・**モジュール**（Surge `.sgmodule` / Loon / QX / Stash）・HTTPS **MITM**＆Root CA 出力・**QuickJS**・宣言的 **Compose**・オンデマンド **Tailscale / Headscale** を利用できます。

### 3. API キー不要で即使えるオフライン・コンパニオン
- **既定オン・通信ゼロで即稼働**：中央タブからそのまま、**API キー不要・外部通信ゼロ**で 15 種のコマンド（`/diag` 7 項目ヘルスチェック、`/fastest` 全ノード最速ランキング、`/mode`、`/vpn`、`/test`、`/probe`、`/memory`、`/tailscale`、`/traffic`、`/dns`、`/geodb`、`/tips`、`/pack`、`/help`）と日・英・中の自然文操作が使えます。
- **ローカル LLM・BYOK クラウドへ自在に拡張**：ループバック上のローカル LLM（`http://127.0.0.1` / `http://localhost`、Ollama / `llama.cpp` 等・キー不要）や **OpenAI 互換 / DeepSeek / Google Gemini**（思考モデル対応）も接続でき、チャット上部から `オフライン` と `LLM` をワンタップ切替可能。
- **厳格なプライバシーと確認ガード**：ローカル応答は外部送信せず、API キーは `0600` 書込専用 `noBackupFilesDir` に隔離。クラウド通信は Kotlin 側から Concord ローカルプロキシ経由（VPN 接続時は Fail-Closed）で実行し、設定変更はすべてフル JSON 確認カードでの手動承認を必須としています。
- **公開 Companion Pack 規格 (`v1.1`)**：外部 `.zip` 壁紙・ゼロ SDK ソフトメッシュ WebGL2 Live2D パック（[`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md)）に対応。Zip-Slip／シンボリックリンクを厳格に拒否し、リポジトリに個人素材は含めません。

### 4. 純 Rust コアと堅牢なセキュリティ設計
- **オフライン同梱 GeoDB**：DEFLATE 圧縮済み `geoip.metadb`・`GeoSite.dat`・`ASN.mmdb` を同梱し、初回起動時に SHA-256 検証付きでローカル展開。
- **多層防御**：アプリ私有 `FILESYSTEM` Unix Socket の双方向 `SO_PEERCRED` UID 検証、バックアップ／D2D 除外の `0600` シークレット管理、VPN 接続時の Fail-Closed ループバックプロキシ、Fake-IP と Tailscale 経路を保護する IPv4/IPv6 LAN バイパスを実装。

---

## アーキテクチャ概要

```mermaid
flowchart LR
  subgraph UI["UI プロセス (dev.prisme.concord)"]
    WV["WebView · React + WebGL2 リキッドグラス＆クリスタル UI"]
    L2D["ソフトメッシュ WebGL2 Live2D（背景 0ms 休止）"]
    LC["オフライン・コンパニオン（15 コマンド・キー不要既定オン）"]
    BR["PrismeConcordBridge & 512 KiB WebP アイコン LRU"]
    WV --- L2D
    WV --- LC
    WV <--> BR
  end

  IPC["アプリ私有 FILESYSTEM Unix Socket\n(noBackupFilesDir/vpn.ipc.sock · SO_PEERCRED UID)"]

  subgraph VPN["独立 VPN プロセス (dev.prisme.concord:vpn)"]
    SVC["PrismeVpnService, VpnIpcServer & MemoryPressureController"]
    JNI["C11 JNI ブリッジ (libprisme_jni.so)"]
    CORE["純 Rust Concord コア (libconcord.so)"]
    TS["オンデマンド Tailscale (libconcord_tsnet.so · dlopen)"]
    AI["ネイティブ BYOK / ローカル LLM クライアント (0600 鍵)"]
    TUN["Android TUN インターフェース"]

    SVC <--> JNI
    JNI <--> CORE
    CORE -. "有効時のみ dlopen（無効 0 B）" .-> TS
    CORE <--> TUN
    SVC <--> AI
    AI -. "127.0.0.1:mixedPort (Fail-Closed)" .-> CORE
  end

  BR <--> IPC
  IPC <--> SVC
```

---

<details>
<summary><strong>ソースからのビルド・自動テスト（開発者向け）</strong></summary>

### 必要環境
- Rust `1.100.0`（`third_party/concord` MSRV 準拠）＋ `aarch64-linux-android` ターゲット（`rustup target add aarch64-linux-android`）
- Go `1.27.3`（`third_party/concord/crates/tsnet/go/go.mod` 固定版。Tailscale 不要時は `-SkipTsnet` / `--skip-tsnet` を指定可能）
- Android SDK（API 35）、Android NDK `28.2.13676358`、CMake `3.22+` / `3.31+`、JDK 17+
- Node.js `22+`（`npm`）、Python `3.10+`（標準ライブラリのみ）、`perl`

### 1. サブモジュール込みでクローン
```bash
git clone --recursive https://github.com/Prot0Type0/prisme-concord.git
cd prisme-concord
```

### 2. `libconcord.so` と `libconcord_tsnet.so` をビルド（`arm64-v8a`）
```bash
# Linux / macOS
./scripts/build-concord-android.sh
# オプション: --skip-tsnet または --only-tsnet
```
```powershell
# Windows (PowerShell)
./scripts/build-concord-android.ps1
# オプション: -SkipTsnet または -OnlyTsnet
```

### 3. Web フロントエンドをビルドして `android/app/src/main/assets/www/` へ同期
> `android/app/src/main/assets/www/` は `.gitignore` 対象であり、Gradle からは自動ビルドされません。APK 作成前に必ず同期してください。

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

### 4. 同梱用 GeoDB アセットを `android/app/src/main/assets/geodb/` へ取得
```bash
python3 scripts/fetch-geodb.py
```

### 5. APK ビルドと 16 KB アライメント検証
```bash
cd android
./gradlew testDebugUnitTest assembleDebug
# Fork 先でアップデート参照リポジトリを変更・無効化する場合：
./gradlew assembleDebug -PprismeGithubRepo=<owner/repo>
"$ANDROID_SDK_ROOT/build-tools/35.0.0/zipalign" -c -P 16 -v 4 app/build/outputs/apk/debug/app-debug.apk
```

### 自動テスト・契約検証
```bash
# Companion Pack CLI テスト＆セキュリティ検証（12 テスト）
python3 scripts/test_pack_cli.py

# 上流 Concord JSON-RPC 2.0 Schema ドリフト検証（80 メソッド）
python3 scripts/check_rpc_schema.py

# Web 型チェック＆ユニットテスト（10 スイート / 73 テスト）
(cd web && npx tsc --noEmit && npm test)

# Android JVM ユニットテスト（12 スイート / 87 テスト）
(cd android && ./gradlew testDebugUnitTest)
```

</details>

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
