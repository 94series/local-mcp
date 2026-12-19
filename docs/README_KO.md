<div align="center">

<a href="https://localmcp.net/ko/">
  <img src="https://localmcp.net/favicon.svg" width="56" height="56" alt="LocalMCP" />
</a>

<h1>LocalMCP</h1>

<p><strong>중앙 서버 없는 LocalMCP — 모든 로컬 AI를 하나로.</strong></p>

<p>중앙 서버·계정·텔레메트리 제로. ChatGPT와 Gemini 웹을 로컬 30개 시스템 MCP 도구에 직결하고 PC·Mac·모바일·Linux에서 67+ 로컬 AI를 통합 관리하세요.</p>

<p>
  <a href="https://localmcp.net/ko/"><img src="https://img.shields.io/badge/Website-localmcp.net-dfb053?labelColor=151412" alt="localmcp.net" /></a>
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
  <a href="../README.md">English</a> · <a href="README_ZH.md">简体中文</a> · <a href="README_ZH_HANT.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_ES.md">Español</a> · <strong>한국어</strong> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <a href="README_PT.md">Português</a> · <a href="https://localmcp.net/ko/"><strong>localmcp.net</strong></a>
</p>

</div>

<p align="center">
  <a href="https://localmcp.net/ko/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-ko-dark.webp?v=20261219v3" />
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-ko-light.webp?v=20261219v3" />
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-ko-dark.webp?v=20261219v3" width="900" alt="하나의 런타임으로 연결되는 PC · Mac · 모바일 · 서버" />
    </picture>
  </a>
</p>
<p align="center"><sub><strong>하나의 런타임으로 연결되는 PC · Mac · 모바일 · 서버</strong> — 내 하드웨어로 직접 이어지는 LAN 및 암호화 터널. 계정 불필요, 클라우드 중계 제로.</sub></p>

<br>

## 다운로드

> **localmcp.net**: [https://localmcp.net/ko/](https://localmcp.net/ko/) · **AI Docs (`llms.txt`)**: [https://localmcp.net/llms.txt](https://localmcp.net/llms.txt) · **SHA-256 & Releases**: [GitHub Releases](https://github.com/ssesweb/local-mcp/releases/latest)

| 플랫폼 | 유형 | 직접 다운로드 (최신 버전) |
| :--- | :--- | :--- |
| **Windows x64** | Windows 원클릭 MSI 설치 파일 (권장) | [LocalMCP-win-x64.msi](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64.msi) |
| **Windows x64** | Windows 포터블 ZIP (무설치 실행) | [LocalMCP-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64-portable.zip) |
| **macOS** | macOS 네이티브 데스크톱 DMG (Apple Silicon) | [LocalMCP-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-mac-arm64.dmg) |
| **Android** | Android 네이티브 클라이언트 프리뷰 (순수 Kotlin APK) | [LocalMCP-android-preview.apk](https://github.com/ssesweb/local-mcp/releases/download/preview/LocalMCP-android-preview.apk) |

- **AI 에이전트 원프롬프트 자동 설치**: [AGENT_SETUP.md](AGENT_SETUP.md)

```text
https://raw.githubusercontent.com/ssesweb/local-mcp/main/docs/AGENT_SETUP.md 문서를 읽고 이 기기(또는 Linux 호스트)에 LocalMCP를 자동 설치 및 시작해 주세요
```

- **헤드리스 CLI 및 Linux 서버 (Node >= 24)**: [CLI.md](CLI.md) — `npx localmcp-cli` · `npx localmcp-cli --read-only --root . --tunnel local --daemon` · `localmcp status / ui / stop`

<br>

## 3단계 빠른 시작

<table>
  <tr>
    <td width="33.3%" valign="top">
      <strong>01 · 시작 및 URL 복사</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step1-ko.webp?v=20261219v1" width="100%" alt="01 · 시작 및 URL 복사" /><br>
      <sub>중앙 원을 누르고 연결되면 <strong>연결 URL 복사</strong> 버튼으로 <code>/mcp</code> 주소를 복사하세요.</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>02 · 클라우드 AI 연결</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-gemini-en.webp" width="100%" alt="02 · 클라우드 AI 연결" /><br>
      <sub>Gemini 웹(<code>맞춤설정</code>) 또는 ChatGPT(<code>커스텀 MCP</code>)에 암호화된 URL을 붙여넣습니다.</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>03 · 채팅에서 @LocalMCP 호출</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step3-live-en.webp" width="100%" alt="03 · 채팅에서 @LocalMCP 호출" /><br>
      <sub>채팅창에 <code>@LocalMCP</code>를 입력해 상태 조회, 초고속 파일 검색, 명령 실행을 수행합니다.</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>ChatGPT 웹 커스텀 MCP 연결 데모 보기</strong></summary>
<br>
<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-chatgpt-en.webp" width="760" alt="ChatGPT Custom MCP Demo" />
</p>
</details>

<details>
<summary><strong>보안, 트레이 및 스킬</strong></summary>
<br>

- **연결 URL 비공개 유지**: `secret-key`가 포함된 URL은 허용 폴더에 대한 열쇠와 같습니다. 본인 클라이언트에만 입력하고 필요 시 **랜덤** 버튼으로 기존 링크를 즉시 폐기하세요.
- **창을 닫아 메모리 절약**: 연결 중 `×` 버튼을 눌러도 끊기지 않고 시스템 트레이에서 가볍게 상주하며 UI 메모리를 자동 해제합니다.
- **전역 규칙 및 자주 쓰는 스킬 고정**: 전역 `AGENTS.md` 연결 및 최대 10개 핵심 스킬 고정으로 연결 즉시 우선 반영됩니다.

</details>

### 휴대폰으로 연결

연결 후 워크벤치에서 공개 또는 같은 네트워크의 LAN을 선택하세요. 카메라로 스캔하면 웹이 열립니다. Android 앱에서는 QR 스캔으로 PC 연결을 누르세요.

<details>
<summary><strong>휴대폰 연결 및 Android 앱 설치 방법</strong></summary>

**워크벤치 → Android 앱 다운로드** · 브라우저로 다운로드 코드를 스캔해 설치하세요. 연결로 돌아가 앱에서 워크벤치 연결 코드를 스캔하세요. iPhone에서는 브라우저를 사용하세요.

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/mobile-ko.webp?v=20261219v3" width="720" alt="휴대폰 연결 및 Android 앱 설치 방법" />
</p>
</details>

<h3 id="lock-fixed-domain">고정 주소 선택</h3>

다시 연결할 때 임시 주소가 바뀔 수 있습니다. 연결하기 전에 연결 화면에서 **스마트 라우팅** 메뉴를 열고 고정 터널을 선택하세요.

- 도메인 보유 → **CF 고정 도메인** (Cloudflare)
- 도메인 없음 → **Tailscale Funnel**
- 서버 보유 → **사용자 FRP**

또는 **튜토리얼 → 같은 주소 유지 → 에이전트용 설정 복사** 를 선택하고 로컬 에이전트에 붙여 넣으세요.

<details>
<summary><strong>터널 설정 가이드</strong></summary>

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/domain-ko.webp?v=20261219v3" width="720" alt="고정 주소 선택" />
</p>

[터널 설정 가이드](https://localmcp.net/web/doc/tunnel/#lock-fixed-domain)

</details>

<br>

## 로컬 아웃바운드 MCP 스위치

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-light.webp" />
    <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" width="900" alt="로컬 시스템 기능을 그대로 표준 외부 MCP로" />
  </picture>
</p>
<p align="center"><sub><code>↖ 클라우드 AI</code> · <code>↙ 로컬 워크스테이션</code> · <code>↗ 멀티 에이전트 협업</code> · <code>↘ 사용자 간 상호 연결</code><br><strong>로컬 시스템 기능을 그대로 표준 외부 MCP로</strong> — 암호화된 /mcp URL 하나로 즉시 연결. 허용 폴더 목록과 원클릭 키 폐기로 안전하게 보호합니다.</sub></p>

| 업링크 AI 클라이언트 (`4 IN`) | 로컬 시스템 기능 (`6 OUT · 30개 도구`) |
| :--- | :--- |
| **Gemini 웹 / 앱** (`클라우드`) — 암호화 /mcp URL 붙여넣기로 로컬 앱 직결 | **밀리초 파일 검색** (`search_files`) — Everything · Spotlight 로컬 고속 인덱싱 |
| **ChatGPT 웹 / 앱** (`클라우드`) — 커스텀 커넥터 직결 · OAuth 설정 불필요 | **파일 편집 및 멀티 패치** (`apply_patch`) — 허용 루트 내에서만 안전한 정밀 수정 |
| **Claude Desktop / Code** (`로컬`) — 로컬 직접 연결 또는 암호화 터널 | **로컬 앱 백그라운드 제어** (`desktop_act`) — 클라우드 AI가 포커스 없이 로컬 앱 조작 |
| **Cursor · Codex · 모든 MCP** (`로컬`) — 표준 /mcp로 로컬 IDE 및 CLI 통합 | **제어형 로컬 터미널** (`run_shell`) — 보안 정책 하에 빌드 및 스크립트 실행 |
| — | **로컬 포트 원격 미리보기** (`expose_port`) — 암호화 터널로 localhost 웹 앱 즉시 확인 |
| — | **로컬 에이전트 및 스킬** (`GUIDE.md`) — 로컬 AI 세션 및 GUIDE.md 규칙 연동 |

<br>

## 멀티 엔진 오케스트레이션 및 원격 워크벤치

### 하나로 통합하는 67+ 네이티브 AI 엔진

기존 로컬 구독을 그대로 활용하세요. 중계 서버도 추가 수수료도 없이 모든 세션을 한곳에서 제어합니다.

> **Antigravity** · **Claude Code** · **Codex** · **Gemini CLI** · **OpenCode** · **Pi** · **DSH** · **ZCode** · **WorkBuddy** · **CodeBuddy** · **Cursor** · **Windsurf** · **TRAE** · **Kiro** · **Copilot CLI** · **Kimi** · **Qwen Code** · **MiniMax Design** · **OpenClaw** + **50** ACP CLIs

### 5단계 반응형 원격 워크벤치 (`/remote/chat`)

- **세션 간 작업 전달 및 결과 수집**: `agent_dispatch`로 다른 엔진에 작업을 위임하고 `agent_project`로 프로젝트를 관리하며 `agent_result` / `agent_notify`로 결과를 수집합니다.
- **밀리초 세션 검색 및 파일 편집**: **67+** 네이티브 로컬 AI 엔진 세션을 통합 탐색하고 `/remote/chat` 브라우저에서 즉시 파일을 미리보거나 편집합니다.
- **미디어 스트리밍 및 모바일 QR 접속**: WebP 최적화 미리보기, HTTP `206` 오디오/비디오 스트리밍, 웹 터미널 및 데스크톱 QR 스캔 즉시 인증을 지원합니다.

<br>

## 내장 도구 및 스킬

운영체제별로 필요한 도구만 자동 노출하며 `GUIDE.md` 규칙과 로컬 스킬(`~/.agents` / `~/.codex` / `~/.claude` / `~/.cursor` / `~/.dsh`)을 동기화합니다. `localmcp-calendar`는 9개 UI 언어를 네이티브 지원하며 `localmcp-mesh`와 기본 `GUIDE.md` 힌트는 `zh` / `en` / `ja` 자동 폴백을 지원합니다.

<details>
<summary><strong>내장된 30개 MCP 도구 및 스킬 팩 전체 보기</strong></summary>

<br>

| 분류 | 도구 / 스킬 | 설명 |
| :--- | :--- | :--- |
| 파일 및 검색 | `list_directory` | 허용된 폴더 내 파일과 하위 폴더를 1~3단계 깊이로 탐색 |
| 파일 및 검색 | `read_file` | 행 범위 또는 바이트 오프셋으로 로컬 파일 안전하게 읽기 |
| 파일 및 검색 | `write_file` | UTF-8 텍스트 또는 Base64 파일 생성, 덮어쓰기 또는 추가 |
| 파일 및 검색 | `edit_file` | 지정된 UTF-8 파일의 문자열 치환, 일괄 편집 또는 행 범위 수정 |
| 파일 및 검색 | `apply_patch` | 통합 Diff 또는 구조화된 패치를 대상 파일에 직접 적용 |
| 파일 및 검색 | `transfer_file` | 파일 속성 조회, 분할 입출력, 복사/이동, 삭제 및 HTTP 송수신 |
| 파일 및 검색 | `search_files` | Windows Everything 또는 macOS Spotlight로 초고속 파일 검색 |
| 터미널 및 터널 | `computer_status` | 호스트 상태, 허용 경로, 권한, 가이드 규칙 및 스킬 조회 |
| 터미널 및 터널 | `code_diagnostics` | TypeScript(tsc), ESLint, Ruff 정적 분석 실행 및 오류 보고 |
| 터미널 및 터널 | `run_shell` / `run_powershell` / `run_command` | 허용된 경로 내에서 셸 스크립트 실행 및 출력 반환 |
| 터미널 및 터널 | `expose_port` | 활성 터널을 통해 SSH 없이 localhost 포트 또는 리버스 릴레이 노출; 단일 파일 공유는 `/f/<token>` (LAN 직결 → WebRTC DataChannel 64KB 청크 → 터널 HTTP Range 폴백) 및 **설정 → 임시 파일**에서 관리 |
| 터미널 및 터널 | `localmcp_info` | 버전, 공개 URL, 호출 통계, 업데이트 확인 또는 무중단 리로드 |
| 백그라운드 데스크톱 제어 | `desktop_inspect` | 포커스를 뺏지 않고 백그라운드에서 창 및 UI 트리 검사 |
| 백그라운드 데스크톱 제어 | `desktop_act` | 포커스를 뺏지 않고 데스크톱 앱 UI 작업 실행 |
| 백그라운드 데스크톱 제어 | `take_screenshot` | 현재 데스크톱 화면을 PNG 이미지로 캡처 |
| 백그라운드 데스크톱 제어 | `open_target` | OS 기본 앱으로 URL, 로컬 파일 경로 또는 프로그램 실행 |
| 백그라운드 데스크톱 제어 | `run_applescript` | macOS 네이티브 앱을 제어하는 AppleScript 자동화 실행 |
| 멀티 에이전트 | `agent_list` / `agent_project` / `agent_register` | 로컬 AI 엔진, 프로젝트, 활성 세션 및 작업 검색 · 멀티 에이전트 협업을 위한 워크스페이스 프로젝트 관리 |
| 멀티 에이전트 | `agent_dispatch` / `agent_result` / `agent_notify` | 로컬 에이전트에 작업을 전달하고 실시간 미리보기 링크 반환 · 전달된 에이전트 작업의 상태, 출력 조회 또는 취소 |
| 스킬 팩 | `localmcp-mesh` | 로컬 멀티 에이전트 협업 스킬 팩 |
| 스킬 팩 | `localmcp-calendar` | Windows 및 macOS 호환: 일정 생성, 미리 알림 설정, 예정된 일정 조회 및 RFC 5545 ICS 내보내기 |

</details>

<br>

## 커뮤니티

- **X (Twitter)**: [@sses_alain](https://x.com/sses_alain)
- **GitHub Issues**: [github.com/ssesweb/local-mcp/issues](https://github.com/ssesweb/local-mcp/issues)
- **LINUX DO**: [linux.do](https://linux.do)

<details>
<summary>WeChat 커뮤니티 그룹 및 QQ 그룹 (<code>801123215</code>) QR 코드</summary>
<br>
<table>
  <tr>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-group-qr.webp" width="156" alt="WeChat 그룹 (LocalMCP)" /><br />
      <sub>WeChat 그룹 (LocalMCP)</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/qq-group-qr.webp" width="156" alt="QQ 그룹 (801123215)" /><br />
      <sub>QQ 그룹 (801123215)</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-qr.webp" width="156" alt="개발자 WeChat (Quiet_Phoenix)" /><br />
      <sub>개발자 WeChat (Quiet_Phoenix)</sub>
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

## 라이선스 및 개발자

`secret-key`가 포함된 연결 URL은 기기 제어 권한과 직결되므로 본인의 신뢰할 수 있는 클라이언트에서만 사용하세요.

[Apache License 2.0](../LICENSE) 라이선스로 배포됩니다 (Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)). 라이선스 제4(d)항에 따라 재배포 및 파생 저작물은 [NOTICE](../NOTICE) 파일을 유지해야 합니다. 서드파티 고지는 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), 공식 [개인정보처리방침](https://localmcp.net/privacy)은 `localmcp.net/privacy`에서 확인할 수 있습니다.

**Tong Li (QuietPhoenix)**가 설계 및 유지보수합니다. **AI / 에이전트 엔지니어링 채용**, 기업 도입 및 기술 협업 문의는 X [@sses_alain](https://x.com/sses_alain), `tongfeng5861#foxmail.com`(`#`을 `@`로 변경) 또는 [www.quietphoenix.top](https://www.quietphoenix.top)으로 연락해 주세요.
