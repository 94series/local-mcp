---
name: localmcp
description: "Connects AI agents to local files, indexed search (Everything / Spotlight / locate), shell commands, code diagnostics, desktop UI inspection, and 67+ local coding agents via LocalMCP (Apache-2.0). Use when searching or editing local workspaces, running tsc/ESLint/Ruff diagnostics, orchestrating multi-agent local workflows (Mesh), or bridging a local machine to web/mobile AI clients over loopback or an opt-in encrypted tunnel."
license: Apache-2.0
compatibility: "Requires Node.js 24+ (for npx localmcp-cli) or the LocalMCP desktop app on Windows, macOS, or Linux. Compatible with Claude Code, Codex, Cursor, Gemini CLI, and MCP-compatible agents."
metadata:
  author: ssesweb
  version: "0.3.1"
  homepage: "https://localmcp.net"
  repository: "https://github.com/ssesweb/local-mcp"
---

# LocalMCP

**LocalMCP** is an open-source (Apache-2.0) local-first MCP server and multi-engine agent orchestration bridge for **Windows, macOS, and Linux**. It runs strictly on loopback by default (`--tunnel local`) and supports opt-in encrypted tunnels (`--tunnel auto`) for web AI clients (ChatGPT, Gemini, Claude) and the mobile remote workbench (`/remote/chat`).

- Homepage: `https://localmcp.net`
- Repository: `https://github.com/ssesweb/local-mcp`
- npm CLI: `localmcp-cli` (Node.js >= 24)
- Skill registries: [skills.sh](https://skills.sh/ssesweb/local-mcp/localmcp) · [SkillHub](https://skillhub.cn/skills/localmcp) · [ClawHub](https://clawhub.ai/skills/localmcp)

## Core Capabilities

- **Indexed File Search (`search_files`)**: Native Windows Everything, macOS Spotlight (`mdfind`), and Linux `plocate`/`mlocate` with safe directory-walk fallback, `offset`/`maxResults` pagination, and unreadability `warnings`.
- **Multi-Engine Agent Mesh (`agent_list`, `agent_dispatch`, `agent_notify`, `agent_result`, `agent_project`)**: Discovers and coordinates 67+ local agent engines (Claude Code, Codex, Antigravity, Gemini CLI, OpenCode, Cursor, 50+ ACP CLIs) and exposes key-free `sessionUrl` links for the remote workbench.
- **Local Developer Toolbox**: Paginated `list_directory`, UTF-8 safe `read_file`, atomic `write_file` / `edit_file` / `apply_patch`, `run_command` / `run_shell`, `code_diagnostics` (`tsc`, ESLint, Ruff), background desktop UI tools (`desktop_inspect`, `desktop_act`), and runtime self-check (`localmcp_info`).
- **Dual Transport Modes**:
  - **Local-only (default)**: `--tunnel local` binds strictly to `127.0.0.1` with zero public exposure.
  - **Opt-in public tunnel**: `--tunnel auto` creates an encrypted HTTPS endpoint only when explicitly requested by the user.

## Standard Workflow

1. **Probe for an existing local instance first (read-only)**
   Check whether a LocalMCP daemon is already running before starting a new one:
   ```bash
   npx -y localmcp-cli status
   ```
   If an instance is already online, reuse it directly and call `agent_list` or `localmcp_info` to inspect available agents and authorized roots.

2. **Start in local-only mode when not running (with user consent)**
   If LocalMCP is not running, inform the user of the open-source package (`localmcp-cli`, Apache-2.0, npm / `ssesweb/local-mcp`) and confirm before starting the local-only daemon:
   ```bash
   npx -y localmcp-cli start --tunnel local --daemon
   ```

3. **Enable public tunnel only on explicit user request**
   Only when the user explicitly asks to connect from cloud web AI clients (ChatGPT, Gemini, Claude) or a mobile device, confirm the public tunnel action and run:
   ```bash
   npx -y localmcp-cli start --tunnel auto --daemon
   npx -y localmcp-cli url
   ```

4. **Optional: Sync local Mesh skill across installed coding agents**
   ```bash
   npx -y localmcp-cli mesh install
   ```

5. **Stop the local daemon**
   ```bash
   npx -y localmcp-cli stop
   ```

## Security & Operating Principles

- **Local-first by default**: Never enable `--tunnel auto` or expose a public URL unless the user explicitly asks for remote/cloud access.
- **Least privilege**: Prefer `--read-only` when only search or inspection is required; request `--full-control` only when file edits or shell execution are needed.
- **Explicit transparency & secret hygiene**: State the package name, source, and mode before starting any daemon, and never print, log, or echo connector secret keys or auth tokens in outputs.

---

## 中文速览（LocalMCP 技能）

LocalMCP 是开源（Apache-2.0）跨平台本地 MCP 桥接与多引擎 Agent 协同工具：默认纯本地回环运行（`--tunnel local`），按需经用户明确确认后开启加密公网隧道（`--tunnel auto`）；提供毫秒级本机检索、文件读写补丁、代码诊断与 67+ 本地编码 Agent 编排。使用前先通过 `npx -y localmcp-cli status` 只读探测本机实例，未运行时向用户说明包来源并确认后再启动，切勿在输出中泄露任何密钥或 Token。
