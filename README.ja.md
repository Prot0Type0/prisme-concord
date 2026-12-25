<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg">
  <img alt="Prisme Concord Logo" src="./docs/assets/logo-light.svg" width="96" height="96">
</picture>

# Prisme Concord

**純 Rust 独立 `:vpn` プロセス（約 `21〜32 MB`）の超低メモリ設計に加え、リアルタイム WebGL2 リキッドグラス UI、フルページ 2D Live コンパニオン＆キー不要オフライン診断、Clash / Mihomo YAML・VLESS REALITY・Hysteria2・TUIC・AnyTLS・WireGuard・Tailscale を統合したオープンソース Android プロキシ＆VPN クライアント。**

[English](./README.md) · [简体中文](./README.zh-CN.md) · **日本語**

[![Android CI](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml/badge.svg)](https://github.com/Prot0Type0/prisme-concord/actions/workflows/android-build.yml)
[![Release](https://img.shields.io/github/v/release/Prot0Type0/prisme-concord?style=flat-square&color=C8A97E&label=Release)](https://github.com/Prot0Type0/prisme-concord/releases/latest)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0--or--later-7EB4E8?style=flat-square)](./LICENSE)
[![Core: Concord Rust](https://img.shields.io/badge/Core-Concord%20(Rust)-D6AE78?style=flat-square)](https://github.com/concord-net/concord)
[![Android API 26+](https://img.shields.io/badge/Android-8.0%2B%20%7C%20arm64%20%7C%2016%20KB-52B788?style=flat-square)](./docs/ARCHITECTURE.md)
[![i18n](https://img.shields.io/badge/Languages-EN%20%C2%B7%20%E7%AE%80%E4%B8%AD%20%C2%B7%20%E6%97%A5%E6%9C%AC%E8%AA%9E-9B8AFB?style=flat-square)](./web/src/lib/i18n.tsx)

<br />

[![最新 APK をダウンロード (v0.7.0)](https://img.shields.io/badge/APK%20%E3%83%80%E3%82%A6%E3%83%B3%E3%83%AD%E3%83%BC%E3%83%89-v0.7.0%20arm64--v8a%20%E7%BD%B2%E5%90%8D%E6%B8%88%E3%81%BF-1F8F63?style=for-the-badge&logo=android&logoColor=white)](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.7.0/prisme-concord-v0.7.0-arm64-release.apk)
[![すべてのリリース・変更履歴](https://img.shields.io/badge/GitHub%20Releases-%E5%A4%89%E6%9B%B4%E5%B1%A5%E6%AD%B4%20%26%20SHA256-3A3129?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Prot0Type0/prisme-concord/releases/latest)

</div>

---

## クイックダウンロード＆導入

| ファイル | 対象環境 | ダイレクトリンク | 備考 |
| :--- | :--- | :--- | :--- |
| **署名済みリリース APK (`v0.7.0`)** | Android 8.0+（`arm64-v8a`・Android 15/16 16 KB ページ対応） | [prisme-concord-v0.7.0-arm64-release.apk](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.7.0/prisme-concord-v0.7.0-arm64-release.apk) | 恒久リリース鍵署名（`v0.3.0+` からアンインストール不要で上書き更新可）・オフライン GeoIP / GeoSite / ASN 同梱 |
| **SHA-256 チェックサム** | 整合性検証 | [SHA256SUMS.txt](https://github.com/Prot0Type0/prisme-concord/releases/download/v0.7.0/SHA256SUMS.txt) | 導入前に `sha256sum -c SHA256SUMS.txt` で検証可能 |
| **最新リリースページ** | 変更履歴・過去ビルド | [GitHub Releases（最新版）](https://github.com/Prot0Type0/prisme-concord/releases/latest) | アプリ内 **設定 → このアプリについて** からも更新確認可能 |

1. 上のダイレクトリンクから **`prisme-concord-v0.7.0-arm64-release.apk`** をダウンロードし、Android 8.0+（`arm64-v8a`）端末にインストールします。
   - `v0.3.0+` 以降は恒久リリース鍵で署名されており、プロファイルを消さずにそのまま上書きアップデートできます。
   - Samsung デュアルメッセンジャー等のマルチユーザー端末へ ADB 導入する場合は `--user 0` を指定してください：
     ```bash
     adb install -r --user 0 prisme-concord-v0.7.0-arm64-release.apk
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

多くの Android プロキシクライアントは単一プロセスで UI ランタイムを常駐させたり、GC ベースのコアによりバックグラウンドメモリ消費が膨らみがちです。**Prisme Concord** は通信エンジンを純 Rust 製の独立 `:vpn` プロセスへ厳格に分離し、バックグラウンド移行時は GPU / WebGL2 リソースを徹底解放。さらに実時間の WebGL2 リキッドグラス UI とフルページ 2D Live コンパニオンを両立しています。

### メモリとパフォーマンス設計（`v0.7.0`）

| 注目ポイント | Prisme Concord (`v0.7.0`) | ユーザーへのメリット |
| :--- | :--- | :--- |
| **独立純 Rust `:vpn` プロセス** | Galaxy Z Fold 7・S25 Ultra 実測 **`20.6〜31.5 MB` PSS**（Graphics `0 KB`・WebView `0`） | UI を閉じると WebView メモリが解放され、VPN トンネルだけが軽量に稼働します。 |
| **深いバックグラウンド GPU 解放** | 18 レイヤー全身 2D Live＋壁紙稼働状態から Galaxy Z Fold 7 実測で **総 PSS `-60.5%`**（`380.3 → 150.3 MB`）・**Graphics `-83.4%`**（`195.2 → 32.3 MB`） | `onStop()` / OS トリム時に Live2D WebGL2 破棄（`bgParked`）、Liquid Glass の `WEBGL_lose_context`、壁紙 Blob URL の同期 revoke、アイコン解除、キャッシュ解放＆IPC 休止を実行し、復帰時は黒画面ゼロで即座に復元します。 |
| **ラボ＆Tailscale のゼロ常駐設計** | **Concord ラボ** は設定下部で手動有効化するまで完全アンマウント（オフ時 RAM/WebGL 負荷 **0**）；Tailscale（`libconcord_tsnet.so`）も有効時のみ `dlopen()`（無効時 **`0 B`**） | 高度な診断・メッシュ機能を備えつつ、普段使いのメモリ消費を一切増やしません。 |
| **軽量アプリ一覧＆キャッシュ上限** | `getInstalledApplications(0)` で数 MB の不要 `<meta-data>` 読み込みを廃止、プロファイル遷移時まで遅延取得、離脱時にアイコンビットマップ解放、`512 KiB` `72×72` WebP LRU＆`LruCache(256)` UID キャッシュ | 600 件以上のアプリ一覧も軽快かつ低メモリでスクロールできます。 |
| **完全 WebGL レス軽量モード** | 軽量高リフレッシュモード時は全 5 タブで **`0` `[data-glass-host]` / `0` `<canvas>`** | 省電力重視や旧端末でも軽快に動作します。 |
| **120Hz スムーズ遷移＆ `0ms` ドック** | **`0ms`** `pointerdown` ドック応答、Keep-Alive キャッシュ（再訪 `9.8〜15.2ms`）、デュアルレイヤー遷移、Fold 7 巡回 **`5.41%` jank / 中央値 `9ms`** | 即座の応答性と滑らかな画面遷移を両立します。 |
| **Android 15/16 16 KB 準拠** | 全 3 本のネイティブ `.so` が 16 KB ELF `PT_LOAD` と `zipalign -P 16` CI 検証を通過 | 次世代 Android 15/16 `arm64-v8a` 端末へそのまま対応します。 |

---

## 4 つの主要機能

### 1. フルページ 2D Live コンパニオン＆キー不要オフライン診断
- **内蔵 17 レイヤー全身プリセット（`Hime · Prisme v1.2.0`）**：追加ダウンロード不要で即利用可能——全身 `soft-mesh-v1` 可動（着物袖・袴スカート・`sidelock-left/right`・`obi-ribbon`・昼/夜バリアント）、C1 頭皮ロックによる頭頂二重髪ゼロの傾き追従、100% 不透明排他セルによる目・口重影ゼロ、8 種の状態連動ムード、4 ゾーンタッチ反応（`headPat`・`cheekTouch`・`armTap`・`poke`）、鑑賞モード、履歴シートを搭載。
- **キー不要オフライン助手＋ローカル / BYOK LLM 対応**：中央タブから**API キー不要・通信ゼロ**で 15 コマンド（`/diag` 7 項目診断、`/fastest` 最速ランキング、`/mode`、`/vpn`、`/test`、`/probe`、`/memory`、`/tailscale`、`/traffic`、`/dns`、`/geodb`、`/tips`、`/pack`、`/help`）と日・英・中自然文が利用可能。ワンタップで Ollama / `llama.cpp` や **OpenAI 互換 / DeepSeek / Google Gemini**（思考モデル対応）へ切替できます。
- **厳格なプライバシー＆確認ガード**：ローカル応答は外部送信せず、API キーは `0600` 書込専用 `noBackupFilesDir` に隔離。クラウド通信は Concord ローカルプロキシ経由（Fail-Closed）で実行し、設定変更はすべてフル JSON 確認カードでの手動承認を必須としています。
- **公開 Companion Pack 規格 (`v1.2`)**：ゼロ依存 Python 3 CLI（Zip-Slip・シンボリックリンク厳格拒否）で検証された外部 `.zip` 壁紙／全身 2D Live パック（[`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md)）を取り込めます。リポジトリに個人素材は含みません。

### 2. リアルタイム WebGL2 リキッドグラス UI＆120Hz モーション
- **多面 WebGL2 光学屈折**：浮遊 `<GlassLens>` ドック＆サイドレール、`<GlassDropdownMenu>` 言語・プロファイル切替、実 WebGL2 **`<Switch>`**（システムアプリ表示・視口ウィンドウ化アプリ別バイパス・Tailscale・ラボ）、ロールカウンタ付き **`<RangeSlider>`**（タイムアウト・並列数）、**`<GlassSelect>`**（転送プロトコル・DNS レコード種別）、Android IME に滑らかに追従する 3 面コンパニオン入力欄。
- **光学調整＆Bento ホーム編集**：**壁紙視認性**（`0〜100%`）・**カード不透明度**（`18〜92%`）・**ぼかし**（`0〜12px`）・**タブ切替アニメ**（スライド／フェード）・**軽量モード** を即座に調整可能。WAAPI FLIP タイル編集にも対応し、概要のコンパニオンカードは任意追加（既定非表示）。
- **すっきり 5 タブ構成**：**概要・ノード・チャット・構成・設定**（`>=720px` ではサイドレールへ自動切替）。`0ms` `pointerdown` 切替とデュアルレイヤー遷移で軽快に操作できます。

### 3. マルチプロファイル即切替・アプリ別接続流・独立 DNS 診断
- **概要からのワンタップ切替＆サブスク管理**：概要ヒーローカードから複数 Clash / Mihomo / Concord YAML を即切替。`Subscription-Userinfo` 残量／期限、`Profile-Update-Interval`、RFC 5987 ファイル名を解析し、**すべて更新**・**URL コピー**・確認付き `clash://` / `prisme://` ディープリンク取込に対応。
- **ノード＆一括アプリ別ルーティング**：ネストグループ展開（`→ ノード名`）、**現在ノードへ移動**、遅延カラー、進捗表示、**タイムアウト非表示**、概要の **最速候補切替**、およびブラック／ホワイトリストの一括選択／反転／コピー／貼付を搭載。
- **オプトイン Concord ラボ（アプリ別接続＆専用 DNS）**：設定下部のトグルで **Concord ラボ** を開くと、解決済みアプリ名＆アイコン別のアクティブ接続（`By App` / `resolveAppLabels`）、TCP/UDP フィルタ、専用 **DNS** タブでの `A / AAAA / CNAME / HTTPS` クエリ＆キャッシュ消去、遅延ページングルール、Surge `.sgmodule` / Loon / QX / Stash モジュール、HTTPS MITM＆Root CA 出力、QuickJS、Compose、オンデマンド **Tailscale / Headscale** を利用できます。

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

## テーマ＆Companion Pack 作成例（`Spec v1.2`）

外部 `.zip` の壁紙および全身 2D Live パックは、標準ライブラリのみで動作する Python 3 CLI で作成・検証できます。全フィールド仕様、カメラ構図、セキュリティ上限、互換性（`schemaVersion: 1` は `v1.0`・`v1.1`・`v1.2` すべてに対応）の詳細は [`docs/COMPANION_PACK_SPEC.md`](./docs/COMPANION_PACK_SPEC.md) を参照してください。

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

**`companion/manifest.json`（全身 2D Live テンプレート）**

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
    "connected": { "ja": ["接続が安定しています。"], "en": ["Tunnel online and ready."] },
    "cheekTouch": { "ja": ["状態は安定しています。"], "en": ["All signals look steady."] },
    "armTap": { "ja": ["タップして現在の経路を確認できます。"], "en": ["Tap to inspect active routes."] }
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

**ビルドと検証**

```bash
python scripts/build-companion-pack.py --input ./example-atelier-pack --output ./example-atelier-pack.zip
python scripts/build-companion-pack.py --verify-only ./example-atelier-pack.zip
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
# Companion Pack CLI テスト＆セキュリティ検証（14 テスト）
python3 scripts/test_pack_cli.py

# 上流 Concord JSON-RPC 2.0 Schema ドリフト検証（80 メソッド）
python3 scripts/check_rpc_schema.py

# Web 型チェック＆ユニットテスト（13 スイート / 93 テスト）
(cd web && npx tsc --noEmit && npm test)

# Android JVM ユニットテスト（12 スイート / 102 テスト）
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
