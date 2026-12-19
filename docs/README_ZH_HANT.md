<div align="center">

<a href="https://localmcp.net/zh-hant/">
  <img src="https://localmcp.net/favicon.svg" width="56" height="56" alt="LocalMCP" />
</a>

<h1>LocalMCP</h1>

<p><strong>零中心伺服器 LocalMCP — 全端直連本機 AI 與工具。</strong></p>

<p>零官方帳號、零收費牆、零後台遙測。讓 ChatGPT / Gemini 網頁端一鍵直連本機 30 項系統級 MCP 工具，在 PC、Mac、手機與無頭伺服器上統一掌控 67+ 原版 AI 引擎。</p>

<p>
  <a href="https://localmcp.net/zh-hant/"><img src="https://img.shields.io/badge/Website-localmcp.net-dfb053?labelColor=151412" alt="localmcp.net" /></a>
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
  <a href="../README.md">English</a> · <a href="README_ZH.md">简体中文</a> · <strong>繁體中文</strong> · <a href="README_JA.md">日本語</a> · <a href="README_ES.md">Español</a> · <a href="README_KO.md">한국어</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_PT.md">Português</a> · <a href="https://localmcp.net/zh-hant/"><strong>localmcp.net</strong></a>
</p>

</div>

<p align="center">
  <a href="https://localmcp.net/zh-hant/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-zh-hant-dark.webp?v=20261219v2" />
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-zh-hant-light.webp?v=20261219v2" />
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-zh-hant-dark.webp?v=20261219v2" width="900" alt="一套底座貫穿 PC · Mac · 手機 · 伺服器" />
    </picture>
  </a>
</p>
<p align="center"><sub><strong>一套底座貫穿 PC · Mac · 手機 · 伺服器</strong> — 區域網路與加密通道直連自有硬體，零帳號、零雲端中轉留存。</sub></p>

<br>

## 下載與安裝

> **localmcp.net**: [https://localmcp.net/zh-hant/](https://localmcp.net/zh-hant/) · **AI Docs (`llms.txt`)**: [https://localmcp.net/llms.txt](https://localmcp.net/llms.txt) · **SHA-256 & Releases**: [GitHub Releases](https://github.com/ssesweb/local-mcp/releases/latest)

| 平台 | 形態 | 直接下載（始終最新） |
| :--- | :--- | :--- |
| **Windows x64** | Windows 安裝版（MSI 靜默安裝與系統匣常駐，推薦） | [LocalMCP-win-x64.msi](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64.msi) |
| **Windows x64** | Windows 可攜版（ZIP 解壓即用） | [LocalMCP-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64-portable.zip) |
| **macOS** | macOS 原生桌面版（Apple Silicon DMG） | [LocalMCP-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-mac-arm64.dmg) |
| **Android** | Android 原生用戶端預覽版（純 Kotlin APK） | [LocalMCP-android-preview.apk](https://github.com/ssesweb/local-mcp/releases/download/preview/LocalMCP-android-preview.apk) |

- **AI Agent 一句話自動安裝**: [AGENT_SETUP.md](AGENT_SETUP.md)

```text
閱讀 https://raw.githubusercontent.com/ssesweb/local-mcp/main/docs/AGENT_SETUP.md 並為目前裝置（或指定 Linux 主機）自動安裝與啟動 LocalMCP
```

- **命令列與無頭 Linux 伺服器（Node >= 24）**: [CLI_ZH.md](CLI_ZH.md) — `npx localmcp-cli` · `npx localmcp-cli --read-only --root . --tunnel local --daemon` · `localmcp status / ui / stop`

<br>

## 三步快速接入

<table>
  <tr>
    <td width="33.3%" valign="top">
      <strong>01 · 啟動並複製位址</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step1-zh-hant.webp?v=20261219v1" width="100%" alt="01 · 啟動並複製位址" /><br>
      <sub>點擊中央圓環建立加密通道，一鍵複製預設遮罩保護的 <code>/mcp</code> 連線位址（手機端可掃碼直連）。</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>02 · 接入雲端 AI</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-gemini-zh.webp" width="100%" alt="02 · 接入雲端 AI" /><br>
      <sub>於 Gemini 網頁版（<code>自訂</code>）或 ChatGPT（<code>新增自訂 MCP</code>）貼上位址即可完成綁定。</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>03 · 對話中即時操控</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step3-live-zh.webp" width="100%" alt="03 · 對話中即時操控" /><br>
      <sub>在對話框輸入 <code>@LocalMCP</code> 即可讀取本機狀態、毫秒搜檔、改程式碼或執行指令。</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>查看 ChatGPT 網頁版新增自訂 MCP 動圖示範</strong></summary>
<br>
<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-chatgpt-zh.webp" width="760" alt="ChatGPT Custom MCP Demo" />
</p>
</details>

<details>
<summary><strong>實用須知（連線金鑰安全 · 關窗省記憶體 · 固定專屬網址 · 預設指令與置頂技能）</strong></summary>
<br>

- **連線位址只給自己用**：含 `secret-key` 的位址等同授權目錄鑰匙，請勿貼至公開群組；點擊「隨機」換新金鑰即可讓舊連結立即作廢。
- **關視窗不斷線、更省記憶體**：連上後點擊右上角 `×` 僅收進系統匣輕量常駐，自動釋放前端介面記憶體。
- **綁定固定網址免重填**：於設定中綁定 Cloudflare 網域或使用自訂 FRP Agent 提示詞，重開機網址亦維持不變。
- **預設全域規則與常用技能**：關聯全域 `AGENTS.md` 並置頂最多 10 個常用技能，雲端 AI 每次連線自動優先套用。

</details>

<h3 id="lock-fixed-domain">把隨機網址變成永久固定網域（推薦關聯 Gemini / ChatGPT）</h3>

<p>預設臨時隨機網址（<code>*.trycloudflare.com</code>）每次重啟都會變，Gemini / ChatGPT 網頁版只能刪掉應用關聯後重建。點 3 下滑鼠綁一次固定網域，以後永久不用重填：</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/domain-zh-hant.webp?v=20261219v1" width="720" alt="3 步綁定固定網域示範動圖" />
</p>

1. 在桌面端連線頁點 **「臨時網址重啟會變 · 綁固定網域」**（或進 **設定 → Cloudflare 固定網域**）。
2. 點 **「授權繫結網域」** → 瀏覽器選你的網域點 **Authorize** → 回軟體填個短前綴（如 <code>mcp</code>）。
3. 連線頁通道切到 **CF 固定通道** 即可（無自有網域也可用免費 **Tailscale Funnel** <code>*.ts.net</code>，或把提示詞交給 Agent 一鍵設 **自訂 FRP**）。

> **命令列快捷入口**：無頭伺服器直接執行 <code>npx localmcp-cli --tunnel auto</code>（或 <code>--tunnel frp_custom</code>）。完整圖文文件：<a href="https://localmcp.net/zh-hant/web/doc/tunnel/#lock-fixed-domain">localmcp.net/zh-hant/web/doc/tunnel</a>

<br>

## 對外本機 MCP 安全交換

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-light.webp" />
    <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" width="900" alt="把本機能力封裝為 標準對外 MCP" />
  </picture>
</p>
<p align="center"><sub><code>↖ 雲端 AI</code> · <code>↙ 本機工作站</code> · <code>↗ 多代理協同</code> · <code>↘ 跨用戶互聯</code><br><strong>把本機能力封裝為 標準對外 MCP</strong> — 複製一條加密 /mcp 位址即可接入，全程受目錄白名單與金鑰一鍵作廢保護。</sub></p>

| 上游接入用戶端（`4 IN`） | 本機系統級能力（`6 OUT · 30 項工具`） |
| :--- | :--- |
| **Gemini 網頁端 / 手機** (`雲端`) — 貼上加密 /mcp 位址，直接打通本機軟體 | **毫秒全碟檢索** (`search_files`) — 秒搜本機檔案 · Everything / Spotlight |
| **ChatGPT 網頁端 / App** (`雲端`) — 自訂連接器直連 · 免複雜鑑權設定 | **檔案讀寫與修補** (`apply_patch`) — 多檔精準修改 · 嚴守目錄白名單 |
| **Claude 桌面 / Code** (`本機`) — 本機原生直連或加密通道接入 | **打通本機桌面軟體** (`desktop_act`) — 雲端 AI 也能無焦點操控本機軟體 · Cua |
| **Cursor · Codex · 任意 MCP** (`本機`) — 本機 IDE 與命令列工具統一接入 | **受控終端執行** (`run_shell`) — 執行本機腳本與建置 · 權限按需放行 |
| — | **內網連接埠透出** (`expose_port`) — 複用加密通道 · 遠端直看本機服務 |
| — | **聯動本機 AI 與技能** (`GUIDE.md`) — 喚起本機引擎對話與 GUIDE.md 技能規則 |

<br>

## 多引擎跨工作階段編排與遠端工作台

### 統一納管 67+ 原版 AI 引擎

複用本機既有訂閱，零中轉、零抽成，在同一個工作台隨時查看並接管全部本機對話。

> **Antigravity** · **Claude Code** · **Codex** · **Gemini CLI** · **OpenCode** · **Pi** · **DSH** · **ZCode** · **WorkBuddy** · **CodeBuddy** · **Cursor** · **Windsurf** · **TRAE** · **Kiro** · **Copilot CLI** · **Kimi** · **Qwen Code** · **MiniMax Design** · **OpenClaw** + **50** ACP CLIs

### 五檔自適應遠端工作台（`/remote/chat`）

- **跨對話派工與結果回執**：透過 `agent_dispatch` 跨引擎指派任務、`agent_project` 納管專案，並由 `agent_result` / `agent_notify` 回收結構化結果。
- **毫秒級對話檢索與檔案協作**：統一納管本機 **67+** 款原版 AI 引擎對話，於 `/remote/chat` 瀏覽器內毫秒篩選、瀏覽目錄與預覽編輯檔案。
- **串流多媒體與手機掃碼直達**：內建 WebP 影像自適應預覽、音訊視訊 HTTP `206` 分段串流與線上終端機，桌面端掃碼即攜帶鑑權直達工作台。

<br>

## 內建工具與技能

依執行平台自動精簡暴露，同時注入 `GUIDE.md` 規則與本機技能索引（同步 `~/.agents` / `~/.codex` / `~/.claude` / `~/.cursor` / `~/.dsh`）；內建技能 `localmcp-calendar` 原生支援全部 9 語文件，`localmcp-mesh` 與預設 `GUIDE.md` 提示依中/英/日自動切換（繁體中文回退簡體中文，其餘語種回退英文）。

<details>
<summary><strong>查看全部內建 MCP 工具與技能清單</strong></summary>

<br>

| 類別 | 工具 / 技能 | 說明 |
| :--- | :--- | :--- |
| 檔案與檢索 | `list_directory` | 依 1 到 3 層深度列出指定目錄中的檔案與子資料夾 |
| 檔案與檢索 | `read_file` | 依行號區間或位元組偏移讀取本機檔案內容，避免一次載入超大檔案 |
| 檔案與檢索 | `write_file` | 建立、覆寫或附加寫入 UTF-8 文字或 Base64 二進位檔案 |
| 檔案與檢索 | `edit_file` | 對指定 UTF-8 檔案執行精確文字取代、批次修改或依行段取代 |
| 檔案與檢索 | `apply_patch` | 將統一 Diff 或結構化修補程式直接套用到目標檔案 |
| 檔案與檢索 | `transfer_file` | 查看檔案屬性、分塊讀寫、複製移動、永久刪除或透過 HTTP 下載上傳 |
| 檔案與檢索 | `search_files` | 呼叫 Windows Everything 或 macOS Spotlight 毫秒級檢索本機檔案路徑 |
| 終端機與連接埠 | `computer_status` | 查看主機系統資訊、已授權根目錄、權限能力、引導規則與技能清單 |
| 終端機與連接埠 | `code_diagnostics` | 執行 TypeScript (tsc)、ESLint 或 Ruff 靜態檢查並回傳錯誤 |
| 終端機與連接埠 | `run_shell` / `run_powershell` / `run_command` | 在已授權工作區內執行 Shell 指令碼並回傳結束碼與輸出 |
| 終端機與連接埠 | `expose_port` | 複用現有公網通道免 SSH 透出本機 localhost 埠或反向代理；單檔暫存分享使用 `/f/<token>`（優先 LAN 直連 → 現有 WebRTC DataChannel 64KB 分片 → 通道 HTTP Range 回退），於 **設定 → 暫存檔案** 管理 TTL 與撤銷 |
| 終端機與連接埠 | `localmcp_info` | 查看版本、公網入口與工作台網址、呼叫統計、更新狀態或原地熱重載 |
| 無焦點操控 | `desktop_inspect` | 在背景無焦點讀取桌面應用視窗清單與無障礙 UI 控制項樹 |
| 無焦點操控 | `desktop_act` | 在背景不搶占滑鼠鍵盤焦點的前提下操作桌面應用控制項 |
| 無焦點操控 | `take_screenshot` | 擷取目前桌面或指定顯示器的 PNG 螢幕畫面 |
| 無焦點操控 | `open_target` | 使用本機預設程式開啟網頁連結、本機路徑或應用程式 |
| 無焦點操控 | `run_applescript` | 在 macOS 上執行 AppleScript 自動化腳本控制本機應用 |
| 多代理協同 | `agent_list` / `agent_project` / `agent_register` | 列出或全文檢索本機已發現的 AI 引擎、專案、工作階段與任務 · 列出、新建或註冊供多代理協同使用的工作區專案 |
| 多代理協同 | `agent_dispatch` / `agent_result` / `agent_notify` | 將子任務派發給本機指定 AI 引擎或代理並回傳即時預覽連結 · 查詢已派發非同步任務的執行狀態、回傳結果或取消任務 |
| 內建技能包 | `localmcp-mesh` | 多代理跨工作階段協同技能包 |
| 內建技能包 | `localmcp-calendar` | 相容 Windows 與 macOS：寫入行事曆提醒、查詢近期安排、產生標準 ICS 行事曆項目 |

</details>

<br>

## 社群與聯絡

- **X (Twitter)**: [@sses_alain](https://x.com/sses_alain)
- **GitHub Issues**: [github.com/ssesweb/local-mcp/issues](https://github.com/ssesweb/local-mcp/issues)
- **LINUX DO**: [linux.do](https://linux.do)

<details>
<summary>微信交流群 · QQ 交流群（<code>801123215</code>）· 作者微信 QR Code</summary>
<br>
<table>
  <tr>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-group-qr.webp" width="156" alt="微信交流群（LocalMCP）" /><br />
      <sub>微信交流群（LocalMCP）</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/qq-group-qr.webp" width="156" alt="QQ 交流群（801123215）" /><br />
      <sub>QQ 交流群（801123215）</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-qr.webp" width="156" alt="作者微信（Quiet_Phoenix）" /><br />
      <sub>作者微信（Quiet_Phoenix）</sub>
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

## 安全與開源授權

含 `secret-key` 的連線位址等同本機控制權限，僅限本人可信用戶端使用。

本專案採用 [Apache License 2.0](../LICENSE) 開源（Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)）。依授權條款第 4(d) 條，任何散佈或衍生作品均須保留根目錄 [NOTICE](../NOTICE) 署名檔案；第三方元件聲明見 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，官方隱私政策見 [localmcp.net/privacy](https://localmcp.net/privacy)。

由 **Tong Li（QuietPhoenix）** 獨立設計與維護。歡迎技術交流、企業私有化整合合作與 **AI / Agent 工程方向全職團隊機會** — 可透過 X [@sses_alain](https://x.com/sses_alain)、微信 `Quiet_Phoenix`（備註 `LocalMCP`）、信箱 `tongfeng5861#foxmail.com`（將 `#` 替換為 `@`）或 [www.quietphoenix.top](https://www.quietphoenix.top) 聯絡。
