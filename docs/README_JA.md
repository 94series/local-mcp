<div align="center">

<a href="https://localmcp.net/ja/">
  <img src="https://localmcp.net/favicon.svg" width="56" height="56" alt="LocalMCP" />
</a>

<h1>LocalMCP</h1>

<p><strong>ゼロ中央サーバー LocalMCP — 全端末からローカル AI へ。</strong></p>

<p>公式アカウント不要・台数制限なし・テレメトリゼロ。ChatGPT / Gemini Web から 30 種のローカルシステム MCP へ直結し、PC・Mac・スマホ・Linux で 67+ 純正 AI を一元操作。</p>

<p>
  <a href="https://localmcp.net/ja/"><img src="https://img.shields.io/badge/Website-localmcp.net-dfb053?labelColor=151412" alt="localmcp.net" /></a>
  <a href="https://github.com/ssesweb/local-mcp/releases/latest"><img src="badges/version.svg" alt="version" /></a>
  <img src="badges/platform.svg" alt="platform" />
  <a href="https://www.npmjs.com/package/localmcp-cli"><img src="https://img.shields.io/npm/v/localmcp-cli?label=npx%20localmcp-cli&color=dfb053&labelColor=151412" alt="npx localmcp-cli" /></a>
  <a href="https://skillhub.cn/skills/localmcp"><img src="https://img.shields.io/badge/SkillHub-localmcp-151412?labelColor=dfb053" alt="SkillHub" /></a>
  <a href="https://clawhub.ai/skills/localmcp"><img src="https://img.shields.io/badge/ClawHub-localmcp-151412" alt="ClawHub" /></a>
  <a href="https://glama.ai/mcp/servers/ssesweb/local-mcp"><img src="https://glama.ai/mcp/servers/ssesweb/local-mcp/badges/score.svg" alt="LocalMCP MCP server" /></a>
  <a href="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml"><img src="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="../LICENSE"><img src="badges/license.svg" alt="Apache-2.0 License" /></a>
  <a href="https://github.com/ssesweb/local-mcp/stargazers"><img src="https://img.shields.io/github/stars/ssesweb/local-mcp?style=flat&color=dfb053&labelColor=151412" alt="GitHub Stars" /></a>
</p>

<p>
  <a href="../README.md">English</a> · <a href="README_ZH.md">简体中文</a> · <a href="README_ZH_HANT.md">繁體中文</a> · <strong>日本語</strong> · <a href="README_ES.md">Español</a> · <a href="README_KO.md">한국어</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_PT.md">Português</a> · <a href="https://localmcp.net/ja/"><strong>localmcp.net</strong></a>
</p>

</div>

<p align="center">
  <a href="https://localmcp.net/ja/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-ja-dark.webp?v=20261219v3" />
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-ja-light.webp?v=20261219v3" />
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-ja-dark.webp?v=20261219v3" width="900" alt="1つの基盤で繋がる PC・Mac・スマホ・サーバー" />
    </picture>
  </a>
</p>
<p align="center"><sub><strong>1つの基盤で繋がる PC・Mac・スマホ・サーバー</strong> — LAN と暗号化トンネルで手元の端末へ直結。アカウント不要・中継ゼロ。</sub></p>

<br>

## ダウンロード

> **localmcp.net**: [https://localmcp.net/ja/](https://localmcp.net/ja/) · **AI Docs (`llms.txt`)**: [https://localmcp.net/llms.txt](https://localmcp.net/llms.txt) · **SHA-256 & Releases**: [GitHub Releases](https://github.com/ssesweb/local-mcp/releases/latest)

| OS | 種類 | 直接ダウンロード（常に最新版） |
| :--- | :--- | :--- |
| **Windows x64** | Windows インストーラー版（MSI サイレント更新対応・推奨） | [LocalMCP-win-x64.msi](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64.msi) |
| **Windows x64** | Windows ポータブル版（ZIP 解凍してすぐ起動） | [LocalMCP-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64-portable.zip) |
| **macOS** | macOS ネイティブ版（Apple Silicon DMG） | [LocalMCP-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-mac-arm64.dmg) |
| **Android** | Android ネイティブアプリ Preview（純 Kotlin APK） | [LocalMCP-android-preview.apk](https://github.com/ssesweb/local-mcp/releases/download/preview/LocalMCP-android-preview.apk) |

- **AI エージェント自動セットアップ**: [AGENT_SETUP.md](AGENT_SETUP.md)

```text
https://raw.githubusercontent.com/ssesweb/local-mcp/main/docs/AGENT_SETUP.md を読み込み、この端末（または指定の Linux ホスト）へ LocalMCP を自動導入・起動してください
```

- **CLI・Linux ヘッドレスサーバー（Node >= 24）**: [CLI_JA.md](CLI_JA.md) — `npx localmcp-cli` · `npx localmcp-cli --read-only --root . --tunnel local --daemon` · `localmcp status / ui / stop`

<br>

## 3ステップ導入ガイド

<table>
  <tr>
    <td width="33.3%" valign="top">
      <strong>01 · 起動して URL をコピー</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step1-ja.webp?v=20261219v1" width="100%" alt="01 · 起動して URL をコピー" /><br>
      <sub>中央のリングを押し、接続後に「接続URLをコピー」で <code>/mcp</code> URL をコピーします。</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>02 · クラウド AI に連携</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-gemini-ja.webp" width="100%" alt="02 · クラウド AI に連携" /><br>
      <sub>Gemini Web（<code>カスタマイズ</code>）または ChatGPT（<code>カスタム MCP</code>）に URL を貼り付けて連携します。</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>03 · チャットから即時操作</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step3-live-ja.webp" width="100%" alt="03 · チャットから即時操作" /><br>
      <sub>チャット欄で <code>@LocalMCP</code> を呼び出し、状態確認・高速ファイル検索・コマンド実行を行います。</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>ChatGPT Web でのカスタム MCP 連携デモを見る</strong></summary>
<br>
<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-chatgpt-ja.webp" width="760" alt="ChatGPT Custom MCP Demo" />
</p>
</details>

<details>
<summary><strong>安全性、トレイ、スキル</strong></summary>
<br>

- **接続 URL は自分専用に保管**：`secret-key` を含む URL は許可フォルダへの鍵と同等です。第三者へ共有せず、万一漏洩した際は「ランダム」でキーを更新すれば即座に無効化できます。
- **ウィンドウを閉じて省メモリ常駐**：接続中に右上の `×` を閉じても切断されず、UI メモリを解放してシステムトレイで軽量動作を続けます。
- **標準ルールと常用スキルを優先同期**：`AGENTS.md` の関連付けと最大 10 個の常用スキルピン留めにより、接続時にクラウド AI へ優先共有されます。

</details>

### スマホから接続

接続後に「ワークベンチ」でパブリックか同一ネットワークの LAN を選択。カメラで読み取るとウェブ版が開きます。Android アプリでは「QRコードで PC に接続」をタップします。

<details>
<summary><strong>スマホ接続と Android アプリのインストール手順</strong></summary>

**ワークベンチ → Android アプリを入手** · ブラウザでダウンロード用コードを読み取り、インストール後に「接続に戻る」を選びます。アプリで接続コードを読み取ります。iPhone ではブラウザを使えます。

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/mobile-ja.webp?v=20261219v3" width="720" alt="スマホ接続と Android アプリのインストール手順" />
</p>
</details>

<h3 id="lock-fixed-domain">固定 URL の選び方</h3>

一時 URL は再接続時に変わる場合があります。接続前に「接続」の「スマート経路」を開き、固定経路を選びます。

- ドメインあり → **CF 固定ドメイン** (Cloudflare)
- ドメインなし → **Tailscale Funnel**
- 自前のサーバー → **カスタム FRP**

「使い方」→「接続先を固定する」→「Agent 用の設定をコピー」でコピーし、ローカルの Agent に貼り付けても設定できます。

<details>
<summary><strong>トンネルの設定方法</strong></summary>

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/domain-ja.webp?v=20261219v3" width="720" alt="固定 URL の選び方" />
</p>

[トンネルの設定方法](https://localmcp.net/web/doc/tunnel/#lock-fixed-domain)

</details>

<br>

## 外部公開ローカル MCP スイッチ

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-light.webp" />
    <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" width="900" alt="ローカル機能をそのまま 標準外部 MCP へ" />
  </picture>
</p>
<p align="center"><sub><code>↖ クラウド AI</code> · <code>↙ ローカル端末</code> · <code>↗ マルチエージェント協調</code> · <code>↘ ユーザー間相互接続</code><br><strong>ローカル機能をそのまま 標準外部 MCP へ</strong> — 暗号化 /mcp URL を 1 つ貼るだけで接続。許可フォルダ制限と鍵の即時無効化に対応。</sub></p>

| 上り接続 AI クライアント（`4 IN`） | ローカルシステム機能（`6 OUT · 30 ツール`） |
| :--- | :--- |
| **Gemini Web / アプリ** (`クラウド`) — 暗号化 URL でローカルアプリまで直結 | **ミリ秒ファイル検索** (`search_files`) — ローカル全ファイルを瞬時に索引検索 |
| **ChatGPT Web / アプリ** (`クラウド`) — カスタム接続・複雑な認証設定は不要 | **ファイル編集・一括パッチ** (`apply_patch`) — 許可フォルダ内のみ安全に差分適用 |
| **Claude Desktop / Code** (`ローカル`) — ローカル直結・暗号化トンネル対応 | **ローカルソフト自動操作** (`desktop_act`) — クラウド AI から手元のデスクトップアプリを操作 |
| **Cursor・Codex・任意 MCP** (`ローカル`) — ローカル IDE・CLI を標準 /mcp で統合 | **制御付きローカル端末** (`run_shell`) — 権限ポリシー下でビルドやスクリプトを実行 |
| — | **ローカルポート公開** (`expose_port`) — 暗号化トンネルで開発画面をそのまま共有 |
| — | **ローカル AI 連携＆スキル** (`GUIDE.md`) — 手元の AI セッションと GUIDE.md を即時連携 |

<br>

## マルチエンジン協調＆リモートワークベンチ

### 一元管理 67+ の純正 AI エンジン

手元のサブスクをそのまま活用。中継ゼロ・追加課金ゼロで、ローカルセッションを1画面から操作。

> **Antigravity** · **Claude Code** · **Codex** · **Gemini CLI** · **OpenCode** · **Pi** · **DSH** · **ZCode** · **WorkBuddy** · **CodeBuddy** · **Cursor** · **Windsurf** · **TRAE** · **Kiro** · **Copilot CLI** · **Kimi** · **Qwen Code** · **MiniMax Design** · **OpenClaw** + **50** ACP CLIs

### 5段階レスポンシブ リモートワークベンチ（`/remote/chat`）

- **セッション間のタスク委譲と結果回収**：`agent_dispatch` で別エンジンへ作業を委譲し、`agent_project` でプロジェクト管理、`agent_result` / `agent_notify` で完了結果と通知を受け取れます。
- **ミリ秒セッション検索＆ファイル編集**：**67+** の純正ローカル AI エンジンを統合検出し、`/remote/chat` 上で高速フィルタリングやファイル閲覧・編集が可能です。
- **メディアストリーミング＆QR ワンタップ接続**：WebP 最適化プレビュー、HTTP `206` 動画・音声ストリーミング、Web ターミナルを備え、デスクトップの QR 読取で即アクセスできます。

<br>

## 内蔵ツールとスキル

OS に応じて必要なツールのみを自動公開し、`GUIDE.md` ルールとローカルスキル（`~/.agents` / `~/.codex` / `~/.claude` / `~/.cursor` / `~/.dsh`）を自動同期します。内蔵スキル `localmcp-calendar` は全 9 言語にネイティブ対応し、`localmcp-mesh` と既定の `GUIDE.md` ヒントは日・英・中（その他言語は自動フォールバック）で切り替わります。

<details>
<summary><strong>全 30 種の内蔵 MCP ツール・スキル一覧を見る</strong></summary>

<br>

| カテゴリ | ツール / スキル | 説明 |
| :--- | :--- | :--- |
| ファイル・検索 | `list_directory` | 許可フォルダ内のファイルとサブフォルダを深さ 1〜3 階層で一覧表示 |
| ファイル・検索 | `read_file` | 行範囲またはバイト位置を指定してローカルファイルを読み取り |
| ファイル・検索 | `write_file` | UTF-8 テキストまたは Base64 ファイルを新規作成・上書き・追記 |
| ファイル・検索 | `edit_file` | UTF-8 ファイルに対して文字列置換・一括編集・行範囲置換を実行 |
| ファイル・検索 | `apply_patch` | 統一 Diff または構造化パッチを対象ファイルへ直接適用 |
| ファイル・検索 | `transfer_file` | 属性取得・分割 I/O・コピー/移動・削除・HTTP 経由の送受信を実行 |
| ファイル・検索 | `search_files` | Windows Everything や macOS Spotlight でローカルファイルを高速検索 |
| シェル・中継 | `computer_status` | ホスト状態・許可ルート・権限・GUIDE ルール・スキル一覧を取得 |
| シェル・中継 | `code_diagnostics` | TypeScript (tsc)・ESLint・Ruff の静的解析を実行してエラーを報告 |
| シェル・中継 | `run_shell` / `run_powershell` / `run_command` | 許可ワークスペース内でシェルスクリプトを実行し結果を取得 |
| シェル・中継 | `expose_port` | 既存トンネルを再利用し SSH 不要で localhost ポートを公開・中継；単一ファイル共有は `/f/<token>`（LAN 直結 → WebRTC DataChannel 64KB 分割 → トンネル HTTP Range 回退）で **設定 → 一時ファイル** から管理 |
| シェル・中継 | `localmcp_info` | バージョン・公開 URL・呼び出し統計・更新状態の確認や無停止リロード |
| 背景デスクトップ操作 | `desktop_inspect` | フォーカスを奪わずバックグラウンドでウィンドウと UI ツリーを解析 |
| 背景デスクトップ操作 | `desktop_act` | フォーカスを奪わずにデスクトップアプリの UI 操作を実行 |
| 背景デスクトップ操作 | `take_screenshot` | 現在のデスクトップ画面を PNG 画像としてキャプチャ |
| 背景デスクトップ操作 | `open_target` | URL・ローカルパス・アプリを OS の既定ハンドラで開く |
| 背景デスクトップ操作 | `run_applescript` | macOS 上で AppleScript を実行しネイティブアプリを自動操作 |
| マルチエージェント | `agent_list` / `agent_project` / `agent_register` | ローカル AI エンジン・プロジェクト・セッション・タスクを一覧検索 · マルチエージェント連携用のワークスペースプロジェクトを作成・登録 |
| マルチエージェント | `agent_dispatch` / `agent_result` / `agent_notify` | 指定エンジン・エージェントへタスクを委任しライブ確認リンクを返却 · 委任済みタスクの進捗・結果の取得、またはキャンセルを実行 |
| スキルパック | `localmcp-mesh` | マルチエージェント協調スキルパック |
| スキルパック | `localmcp-calendar` | Windows・macOS 対応：カレンダーへの予定追加、リマインダー設定、直近の予定確認（ICS 標準対応） |

</details>

<br>

## コミュニティ

- **X (Twitter)**: [@sses_alain](https://x.com/sses_alain)
- **GitHub Issues**: [github.com/ssesweb/local-mcp/issues](https://github.com/ssesweb/local-mcp/issues)
- **LINUX DO**: [linux.do](https://linux.do)

<details>
<summary>WeChat グループ · QQ グループ（<code>801123215</code>）· 開発者 WeChat QR コード</summary>
<br>
<table>
  <tr>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-group-qr.webp" width="156" alt="WeChat グループ (LocalMCP)" /><br />
      <sub>WeChat グループ (LocalMCP)</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/qq-group-qr.webp" width="156" alt="QQ グループ (801123215)" /><br />
      <sub>QQ グループ (801123215)</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-qr.webp" width="156" alt="開発者 WeChat (Quiet_Phoenix)" /><br />
      <sub>開発者 WeChat (Quiet_Phoenix)</sub>
    </td>
  </tr>
</table>
</details>

<br>

## Star History

<a href="https://www.star-history.com/#ssesweb/local-mcp&Date">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=ssesweb/local-mcp&type=Date&theme=dark" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=ssesweb/local-mcp&type=Date" />
   <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=ssesweb/local-mcp&type=Date" />
 </picture>
</a>

<br>

## ライセンスと連絡先

`secret-key` を含む接続 URL は端末の操作権限に直結するため、ご自身の信頼できるクライアントのみで使用してください。

本プロジェクトは [Apache License 2.0](../LICENSE) の下で公開されています（Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)）。ライセンス第 4(d) 項に従い、再配布および派生物には [NOTICE](../NOTICE) 帰属ファイルを保持してください。第三者コンポーネント表記は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)、公式プライバシーポリシーは [localmcp.net/privacy](https://localmcp.net/privacy) を参照してください。

**Tong Li（QuietPhoenix）** による個人設計・メンテナンスです。**AI / Agent エンジニアリング関連の採用・チーム参画**や技術連携のご相談は、X [@sses_alain](https://x.com/sses_alain)、`tongfeng5861#foxmail.com`（`#` を `@` に置換）、または [www.quietphoenix.top](https://www.quietphoenix.top) までお気軽にご連絡ください。
