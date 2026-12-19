<div align="center">

<a href="https://localmcp.net/zh/">
  <img src="https://localmcp.net/favicon.svg" width="56" height="56" alt="LocalMCP" />
</a>

<h1>LocalMCP</h1>

<p><strong>零中心服务器 LocalMCP — 全端直连本机 AI 与工具。</strong></p>

<p>零官方账号、零收费墙、零后台遥测。让 ChatGPT / Gemini 网页端一键直连本机 30 项系统级 MCP 工具，在 PC、Mac、手机与无头服务器上统一掌控 67+ 原版 AI 引擎。</p>

<p>
  <a href="https://localmcp.net/zh/"><img src="https://img.shields.io/badge/Website-localmcp.net-dfb053?labelColor=151412" alt="localmcp.net" /></a>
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
  <a href="../README.md">English</a> · <strong>简体中文</strong> · <a href="README_ZH_HANT.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_ES.md">Español</a> · <a href="README_KO.md">한국어</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_PT.md">Português</a> · <a href="https://localmcp.net/zh/"><strong>localmcp.net</strong></a>
</p>

</div>

<p align="center">
  <a href="https://localmcp.net/zh/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-zh-dark.webp?v=20261219v2" />
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-zh-light.webp?v=20261219v2" />
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-zh-dark.webp?v=20261219v2" width="900" alt="一套底座贯穿 PC · Mac · 手机 · 服务器" />
    </picture>
  </a>
</p>
<p align="center"><sub><strong>一套底座贯穿 PC · Mac · 手机 · 服务器</strong> — 局域网与加密隧道直连自有硬件，零账号、零云端中转留存。</sub></p>

<br>

## 下载与安装

> **localmcp.net**: [https://localmcp.net/zh/](https://localmcp.net/zh/) · **AI Docs (`llms.txt`)**: [https://localmcp.net/llms.txt](https://localmcp.net/llms.txt) · **SHA-256 & Releases**: [GitHub Releases](https://github.com/ssesweb/local-mcp/releases/latest)

| 平台 | 形态 | 直接下载（始终最新） |
| :--- | :--- | :--- |
| **Windows x64** | Windows 安装版（MSI 静默安装与托盘常驻，推荐） | [LocalMCP-win-x64.msi](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64.msi) |
| **Windows x64** | Windows 绿色便携版（ZIP 解压即用） | [LocalMCP-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64-portable.zip) |
| **macOS** | macOS 原生桌面版（Apple Silicon DMG） | [LocalMCP-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-mac-arm64.dmg) |
| **Android** | Android 原生客户端预览版（纯 Kotlin APK） | [LocalMCP-android-preview.apk](https://github.com/ssesweb/local-mcp/releases/download/preview/LocalMCP-android-preview.apk) |

- **AI Agent 一句话自动安装**: [AGENT_SETUP.md](AGENT_SETUP.md)

```text
阅读 https://raw.githubusercontent.com/ssesweb/local-mcp/main/docs/AGENT_SETUP.md 并为当前设备（或指定 Linux 主机）自动安装与启动 LocalMCP
```

- **命令行与无头 Linux 服务器（Node >= 24）**: [CLI_ZH.md](CLI_ZH.md) — `npx localmcp-cli` · `npx localmcp-cli --read-only --root . --tunnel local --daemon` · `localmcp status / ui / stop`

<br>

## 三步快速接入

<table>
  <tr>
    <td width="33.3%" valign="top">
      <strong>01 · 启动并复制地址</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step1-zh.webp?v=20261219v1" width="100%" alt="01 · 启动并复制地址" /><br>
      <sub>点中央圆环。连接就绪后点「复制连接地址」，复制 <code>/mcp</code> 地址。</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>02 · 接入云端 AI</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-gemini-zh.webp" width="100%" alt="02 · 接入云端 AI" /><br>
      <sub>在 Gemini 网页版（<code>自定义</code>）或 ChatGPT（<code>添加自定义 MCP</code>）粘贴地址即可完成关联。</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>03 · 对话中实时操控</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step3-live-zh.webp" width="100%" alt="03 · 对话中实时操控" /><br>
      <sub>在聊天框输入 <code>@LocalMCP</code> 即可读取本机状态、毫秒搜文件、改代码或跑命令。</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>查看 ChatGPT 网页版添加自定义 MCP 动图演示</strong></summary>
<br>
<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-chatgpt-zh.webp" width="760" alt="ChatGPT Custom MCP Demo" />
</p>
</details>

<details>
<summary><strong>安全、托盘和常用技能</strong></summary>
<br>

- **连接地址只给自己用**：带 `secret-key` 的地址等同授权目录钥匙，请勿发给他人或群聊；点「随机」换新密钥即可让旧链接立即作废。
- **关窗口不断连、更省内存**：连接后点右上角 `×` 自动收进系统托盘轻量常驻，释放界面渲染内存。
- **预设全局规矩与常用技能**：关联全局 `AGENTS.md` 并置顶最多 10 个常用技能，云端 AI 每次连上自动优先读取。

</details>

### 用手机连接电脑

电脑连接后，点「工作台」，选公网或同一网络下的局域网。用手机相机扫码打开网页版，或在 Android 客户端点「扫码连接电脑」。

<details>
<summary><strong>手机连接与 Android 安装演示</strong></summary>

**工作台 → 下载 Android 客户端** · 用手机浏览器扫下载码安装 App，再点「返回连接」，用 App 扫工作台的连接码。iPhone 可直接用浏览器。

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/mobile-zh.webp?v=20261219v3" width="720" alt="手机连接与 Android 安装演示" />
</p>
</details>

<h3 id="lock-fixed-domain">固定地址怎么选</h3>

临时地址重连后可能变化。想保留同一地址，连接前点「接入」里的「智能路由」，在固定域名一栏选一种。

- 已有域名 → **CF 账号授权** (Cloudflare)
- 没有域名 → **Tailscale Funnel**
- 自有服务器 → **自定义 FRP**

也可以点「教程」→「让地址保持不变」→「复制配置给 Agent」，粘贴给本机 Agent。

<details>
<summary><strong>查看通道设置</strong></summary>

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/domain-zh.webp?v=20261219v3" width="720" alt="固定地址怎么选" />
</p>

[查看通道设置](https://localmcp.net/web/doc/tunnel/#lock-fixed-domain)

</details>

<br>

## 对外本地 MCP 安全交换

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-light.webp" />
    <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" width="900" alt="把本机能力封装为 标准对外 MCP" />
  </picture>
</p>
<p align="center"><sub><code>↖ 云端 AI</code> · <code>↙ 本地工作站</code> · <code>↗ 多智能体协同</code> · <code>↘ 他人跨端互联</code><br><strong>把本机能力封装为 标准对外 MCP</strong> — 复制一条加密 /mcp 地址即可接入，全程受目录白名单与密钥一键作废保护。</sub></p>

| 上游接入客户端（`4 IN`） | 本机系统级能力（`6 OUT · 30 项工具`） |
| :--- | :--- |
| **Gemini 网页端 / 手机** (`云端`) — 粘贴加密 /mcp 地址，直接打通本机软件 | **毫秒全盘检索** (`search_files`) — 秒搜本机文件 · Everything / Spotlight |
| **ChatGPT 网页端 / App** (`云端`) — 自定义连接器直连 · 免复杂鉴权配置 | **文件读写与补丁** (`apply_patch`) — 多文件精准修改 · 严守目录白名单 |
| **Claude 桌面 / Code** (`本地`) — 本机原生直连或加密隧道接入 | **打通本机桌面软件** (`desktop_act`) — 云端 AI 也可无焦点操控本地软件 · Cua |
| **Cursor · Codex · 任意 MCP** (`本地`) — 本地 IDE 与命令行工具统一接入 | **受控终端执行** (`run_shell`) — 运行本机脚本与构建 · 权限按需放行 |
| — | **内网端口透出** (`expose_port`) — 复用加密隧道 · 远程直看本地服务 |
| — | **联动本地 AI 与技能** (`GUIDE.md`) — 调起本机引擎会话与 GUIDE.md 技能规则 |

<br>

## 多引擎跨会话编排与远程工作台

### 统一纳管 67+ 原版 AI 引擎

复用本机已有订阅，零中转、零抽成，在一个工作台随时查看并接管全部本地会话。

> **Antigravity** · **Claude Code** · **Codex** · **Gemini CLI** · **OpenCode** · **Pi** · **DSH** · **ZCode** · **WorkBuddy** · **CodeBuddy** · **Cursor** · **Windsurf** · **TRAE** · **Kiro** · **Copilot CLI** · **Kimi** · **Qwen Code** · **MiniMax Design** · **OpenClaw** + **50** ACP CLIs

### 五档自适应远程工作台（`/remote/chat`）

- **跨会话派活与结果回执**：通过 `agent_dispatch` 跨引擎派发任务、`agent_project` 纳管工程，并由 `agent_result` / `agent_notify` 回收结构化回执。
- **毫秒级会话检索与文件协作**：统一发现本机 **67+** 款原版 AI 引擎会话，在 `/remote/chat` 浏览器内毫秒过滤会话、浏览目录与预览编辑代码。
- **流式多媒体与手机扫码直达**：内置 WebP 自适应预览、音视频 HTTP `206` 分片流式播放与在线终端，桌面端扫码即带鉴权直达工作台。

<br>

## 内置工具与技能

按运行平台自动精简暴露，同时注入 `GUIDE.md` 规则与本机技能索引（同步 `~/.agents` / `~/.codex` / `~/.claude` / `~/.cursor` / `~/.dsh`）；内置技能 `localmcp-calendar` 原生支持全部 9 语文档，`localmcp-mesh` 与默认 `GUIDE.md` 提示按中/英/日自动切换（繁体中文回退简体中文，其余语种回退英文）。

<details>
<summary><strong>查看全部内置 MCP 工具与技能清单</strong></summary>

<br>

| 类别 | 工具 / 技能 | 说明 |
| :--- | :--- | :--- |
| 文件与检索 | `list_directory` | 按 1 到 3 层深度列出指定目录中的文件与子文件夹 |
| 文件与检索 | `read_file` | 按行号区间或字节偏移读取本地文件内容，避免一次性加载超大文件 |
| 文件与检索 | `write_file` | 创建、覆盖或追加写入 UTF-8 文本或 Base64 二进制文件 |
| 文件与检索 | `edit_file` | 对指定 UTF-8 文件执行精确文本替换、批量改动或按行段替换 |
| 文件与检索 | `apply_patch` | 将统一 Diff 或结构化补丁直接应用到目标文件 |
| 文件与检索 | `transfer_file` | 查看文件属性、分块读写、复制移动、永久删除或通过 HTTP 下载上传 |
| 文件与检索 | `search_files` | 调用 Windows Everything 或 macOS Spotlight 毫秒级检索本地文件路径 |
| 终端与端口 | `computer_status` | 查看主机系统信息、已授权根目录、权限能力、引导规则与技能列表 |
| 终端与端口 | `code_diagnostics` | 运行 TypeScript (tsc)、ESLint 或 Ruff 静态检查并返回代码错误 |
| 终端与端口 | `run_shell` / `run_powershell` / `run_command` | 在已授权工作区内运行 Shell 脚本并返回退出码与输出 |
| 终端与端口 | `expose_port` | 复用现有公网隧道免 SSH 透出本机 localhost 端口或反向代理；单文件临时分享使用 `/f/<token>`（优先 LAN 直连 → 现有 WebRTC DataChannel 64KB 分片 → 隧道 HTTP Range 回退），在 **设置 → 临时文件** 中管理 TTL 与撤销 |
| 终端与端口 | `localmcp_info` | 查看版本、公网入口与工作台地址、调用统计、更新状态或原地热重载 |
| 无焦点操控 | `desktop_inspect` | 后台无焦点读取桌面应用窗口列表与无障碍 UI 控件树 |
| 无焦点操控 | `desktop_act` | 在后台不抢占鼠标键盘焦点的前提下操作桌面应用控件 |
| 无焦点操控 | `take_screenshot` | 捕获当前桌面或指定显示器的 PNG 屏幕画面 |
| 无焦点操控 | `open_target` | 使用本机默认程序打开网页链接、本地路径或应用程序 |
| 无焦点操控 | `run_applescript` | 在 macOS 上运行 AppleScript 自动化脚本控制本机应用 |
| 多智能体 | `agent_list` / `agent_project` / `agent_register` | 列出或全文检索本机已发现的 AI 引擎、项目、会话与任务 · 列出、新建或注册供多智能体协同使用的工作区项目 |
| 多智能体 | `agent_dispatch` / `agent_result` / `agent_notify` | 将子任务派发给本机指定 AI 引擎或智能体并返回实时预览链接 · 查询已派发异步任务的执行状态、回传结果或取消任务 |
| 内置技能包 | `localmcp-mesh` | 多智能体跨会话协同技能包 |
| 内置技能包 | `localmcp-calendar` | 兼容 Windows 与 macOS：写入日程提醒、查询近期安排、生成标准 ICS 日历项 |

</details>

<br>

## 社区与联系

- **X (Twitter)**: [@sses_alain](https://x.com/sses_alain)
- **GitHub Issues**: [github.com/ssesweb/local-mcp/issues](https://github.com/ssesweb/local-mcp/issues)
- **LINUX DO**: [linux.do](https://linux.do)

<details>
<summary>微信交流群 · QQ 交流群（<code>801123215</code>）· 作者微信二维码</summary>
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

## 安全与开源许可

带 `secret-key` 的连接地址等同本机控制权限，仅限本人可信客户端使用。

本项目采用 [Apache License 2.0](../LICENSE) 开源（Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)）。根据协议第 4(d) 条，任何分发或衍生作品均需保留根目录 [NOTICE](../NOTICE) 署名文件；内置二进制与第三方依赖声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，官方隐私政策见 [localmcp.net/privacy](https://localmcp.net/privacy)。

由 **Tong Li（QuietPhoenix）** 独立设计与维护。欢迎技术交流、企业私有化接入合作与 **AI / Agent 工程方向全职团队机会** — 可通过 X [@sses_alain](https://x.com/sses_alain)、微信 `Quiet_Phoenix`（备注 `LocalMCP`）、邮箱 `tongfeng5861#foxmail.com`（将 `#` 替换为 `@`）或 [www.quietphoenix.top](https://www.quietphoenix.top) 联系。
