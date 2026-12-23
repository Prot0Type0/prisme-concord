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
[![i18n](https://img.shields.io/badge/Languages-EN%20%C2%B7%20%E7%AE%80%E4%B8%AD%20%C2%B7%20%E6%97%A5%E6%9C%AC%E8%AA%9E-9B8AFB?style=flat-square)](./web/src/lib/i18n.tsx)

</div>

---

## Prisme Concord を選ぶ理由

多くの Android プロキシクライアントは単一プロセスで UI ランタイムを常駐させたり、GC ベースのコアによりバックグラウンドメモリ消費が膨らみがちです。**Prisme Concord** は通信エンジンを純 Rust 製の独立 `:vpn` プロセスへ厳格に分離しつつ、スマートフォンと折りたたみ端末のために設計された 120Hz WebGL2 リキッドグラス UI を両立しています。

### メモリとパフォーマンス設計

| 注目ポイント | Prisme Concord (`v0.4.0`) | ユーザーへのメリット |
| :--- | :--- | :--- |
| **独立 `:vpn` プロセス** | Galaxy Z Fold 7 実測 **約 45〜63 MB PSS**（Graphics `0 KB`・WebView `0`） | UI を閉じると WebView メモリが 100% 解放され、VPN トンネルだけが軽量に稼働します。 |
| **待機時 `:vpn` 解放 (`v0.4.0`)** | バックグラウンド移行時（`onStop()`）に `ACTION_BIND_IPC` を自動アンバインド | VPN 切断中は `:vpn` プロセスが安全に終了でき、無駄な常駐 RAM を削減します。 |
| **オンデマンド Tailscale** | 有効時のみ `libconcord_tsnet.so` を動的 `dlopen()`（無効時 **0 B**） | Tailscale / Headscale を内蔵しつつ、使わないときのメモリ消費は完全にゼロです。 |
| **Live2D & VRAM 休止 (`v0.4.0`)** | テクスチャ上限クランプ（`≤1280px` / 軽量 `≤1024px`）、1 枚ずつ転送＋即 `bitmap.close()`、他タブ・背景 `1.5s` 後に GPU 休止 | タブ切替やバックグラウンド待機中の VRAM 膨張を防ぎ、復帰時に素早く再描画します。 |
| **UI メモリ最適化 (`v0.4.0`)** | `512 KiB` 上限 `72×72` WebP アイコン LRU、`onTrimMemory()` 連携解放、ルール／アプリ遅延ページング、Chrome 全 6 タブ巡回で JS ヒープ **`9.5〜15.2 MB`** | 600 件以上のアプリ一覧や数千件のルールも軽快にスクロールできます。 |
| **120Hz スムーズ操作** | Keep-Alive タブキャッシュ（再訪 `9.8〜15.2ms`・Fold 7 中央フレーム `8ms`）、GPU 合成スライド／フェード遷移、割り込み可能な WAAPI バネ FLIP | タブ切替の引っかかりを解消し、タイル編集も滑らかに追従します。 |
| **Android 15+ 16 KB 準拠** | 全 3 本のネイティブ `.so` が 16 KB ELF `PT_LOAD` と `zipalign -P 16` CI 検証を通過 | 次世代 Android 15/16 `arm64-v8a` 端末へそのまま対応します。 |

---

## 主な機能

### 1. 本格 3 層 WebGL2 リキッドグラスと 120Hz モーション
- **光学屈折＋実 GPU フロストブラー**：WebGL2 リアルタイム屈折コントロール（`<GlassLens>`, `<GlassActionButton>`, `<GlassSelect>`, `<GlassTabs>`, `<GlassInput>`）と 3 層フロストガラス（`.bento-panel`, `.bento-tile`, `.prisme-chrome`）を組み合わせ、二辺スペキュラーリム・微細プリズムリング・押下追従ライトを実現。
- **フローティングカプセル・ナビゲーション**：カバー画面／スマホ（`<720px`）には `<GlassLens>` を備えた浮遊ガラスドック、展開画面／タブレット（`>=720px`）には洗練された左サイドレールを自動適用。
- **リアルタイム光学調整と軽量モード**：**壁紙の視認性**（`0〜100%`）・**カード不透明度**（`18〜92%`）・**ガラスぼかし**（`0〜12px`）・**タブ切替アニメ**（スライド／フェード）・**軽量パフォーマンスモード**を即座に調整でき、ワンタップで既定値へ戻せます。
- **FlClash 着想の Bento ホーム編集**：カード高さ変動 0px の縁またぎバッジ（ドラッグ・`×` 非表示・右下 `1/2 ↔ 2/2` リサイズ）、面積重なり IoU による自然な並べ替え、バネ FLIP アニメーション、非表示ウィジェット追加トレイを搭載。

### 2. わかりやすく快適なノード・プロファイル・アプリ別管理
- **高密度ノード操作**：ネストされたプロキシグループの現在出口（`→ ノード名`）表示とワンタップ展開／戻るパンくず、**現在ノードへ移動**ボタン、FlClash 準拠の遅延カラー（`<250ms` 緑 / `250〜600ms` 琥珀 / `>600ms` 橙）、`完了/総数` の進捗表示、永続的な **タイムアウト非表示**、概要カードからの **最速候補ワンタップ切替** を搭載。
- **サブスクリプション情報表示**：`Subscription-Userinfo` の通信量ゲージと有効期限カウントダウン、`Profile-Update-Interval`、RFC 5987 ファイル名を自動取得。**すべて更新** と **URL コピー** にも対応。
- **一括アプリ別ルーティング**：ブラックリスト／ホワイトリスト切替（切替中リスト順序固定・自己除外）、**表示中を全選択／反転／コピー／貼り付け** の一括ツールを搭載。
- **Concord ラボ**：一時停止・並び替え・ガラス詳細シート付きの **アクティブ接続**、遅延ページング対応 **ルーティングルール**、リアルタイム **ログ・DNS**、**モジュール**（Surge `.sgmodule` / Loon / QX / Stash）、HTTPS **MITM** と Root CA 公開証明書エクスポート、**QuickJS** スクリプト、**13 サービス疎通診断**、オンデマンド **Tailscale / Headscale** を統合。

### 3. API キー不要で使えるオフライン・コンパニオン
- **キーなしで即オフライン稼働**：設定または概要から有効化するだけで、**API キー不要・外部通信ゼロ**のまま 15 種のコマンド（`/diag` 7 項目ヘルスチェック、`/fastest` 全ノード最速ランキング、`/mode`、`/vpn`、`/test`、`/probe`、`/memory`、`/tailscale`、`/traffic`、`/dns`、`/geodb`、`/tips`、`/pack`、`/help`）と日・英・中の自然文操作に対応します。
- **ローカル LLM・BYOK クラウドへ自在に拡張**：ループバック上のローカル LLM（`http://127.0.0.1` / `http://localhost`、Ollama / `llama.cpp` 等・キー不要）や **OpenAI 互換 / DeepSeek / Google Gemini**（思考モデル対応）も設定可能で、チャット上部から `オフライン` と `LLM` をワンタップで切り替えられます。
- **厳格なプライバシーと確認ガード**：ローカル応答はクラウド LLM へ送信しません。API キーは `0600` 書き込み専用の `noBackupFilesDir` に隔離し、通信は Kotlin 側から Concord ローカルプロキシ経由（VPN 接続時は Fail-Closed）で実行。アプリ設定変更はすべてフル JSON 確認カードでの手動承認を必須としています。
- **公開 Companion Pack 規格 (`v1.1`)**：外部 `.zip` 壁紙・ゼロ SDK ソフトメッシュ WebGL2 Live2D パック（[`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md)）に対応。Zip-Slip とシンボリックリンクを厳格に拒否し、リポジトリに個人素材は含めません。

### 4. 純 Rust コアと堅牢なセキュリティ設計
- **最新プロトコル対応**：Clash 互換 YAML、VLESS/REALITY、Hysteria2、TUIC、AnyTLS、NaiveProxy、WireGuard / AmneziaWG、宣言的 `config.compose` オーバーライド。
- **オフライン同梱 GeoDB**：DEFLATE 圧縮済み `geoip.metadb`・`GeoSite.dat`・`ASN.mmdb` を同梱し、初回起動時に SHA-256 検証付きでローカル展開。
- **多層防御**：アプリ私有 `FILESYSTEM` Unix Socket の双方向 `SO_PEERCRED` UID 検証、バックアップ／D2D 除外の `0600` シークレット管理、VPN 接続時の Fail-Closed ループバックプロキシ、Fake-IP と Tailscale 経路を保護する IPv4/IPv6 LAN バイパスを実装。

---

## アーキテクチャ概要

```mermaid
flowchart LR
  subgraph UI["UI プロセス (dev.prisme.concord)"]
    WV["WebView · React + WebGL2 リキッドグラス"]
    L2D["ソフトメッシュ WebGL2 Live2D（VRAM 休止対応）"]
    LC["オフライン・コンパニオンエンジン（15 コマンド）"]
    BR["PrismeConcordBridge & 512 KiB WebP アイコン LRU"]
    WV --- L2D
    WV --- LC
    WV <--> BR
  end

  IPC["アプリ私有 FILESYSTEM Unix Socket\n(noBackupFilesDir/vpn.ipc.sock · SO_PEERCRED UID)"]

  subgraph VPN["独立 VPN プロセス (dev.prisme.concord:vpn)"]
    SVC["PrismeVpnService & VpnIpcServer"]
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

## クイックスタート

### 署名済みリリース APK をインストール（推奨）
1. [GitHub Releases](https://github.com/Prot0Type0/prisme-concord/releases/latest) から最新の **`prisme-concord-v*-arm64-release.apk`** と `SHA256SUMS.txt` をダウンロードします。
2. SHA-256 を検証のうえ Android 8.0+（`arm64-v8a`）端末へインストールします。
   - `v0.3.0+` 以降は恒久リリース鍵で署名されており、アンインストール不要でそのまま上書きアップデートできます。
   - Samsung デュアルメッセンジャー等のマルチユーザー端末へ ADB 導入する場合は `--user 0` を指定してください：
     ```bash
     adb install -r --user 0 prisme-concord-v0.4.0-arm64-release.apk
     ```
3. **プロファイル**画面から Clash / Concord YAML のサブスクリプション URL またはローカルファイルを取り込み、初回 VPN 権限を許可して **VPN に接続** をタップします。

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
# Companion Pack CLI テスト＆セキュリティ検証
python3 scripts/test_pack_cli.py

# 上流 Concord JSON-RPC 2.0 Schema ドリフト検証（80 メソッド）
python3 scripts/check_rpc_schema.py

# Web 型チェック＆ユニットテスト（9 スイート / 67 テスト）
(cd web && npx tsc --noEmit && npm test)

# Android JVM ユニットテスト（12 スイート / 82 テスト）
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
