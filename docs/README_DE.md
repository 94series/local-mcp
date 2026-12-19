<div align="center">

<a href="https://localmcp.net/de/">
  <img src="https://localmcp.net/favicon.svg" width="56" height="56" alt="LocalMCP" />
</a>

<h1>LocalMCP</h1>

<p><strong>Serverloses LocalMCP — für jede lokale KI.</strong></p>

<p>Kein zentraler Server, keine Konten, keine Telemetrie. Verbinde ChatGPT & Gemini Web mit 30 lokalen MCP-Tools und steuere 67+ KI-Engines auf PC, Mac, Handy & Linux.</p>

<p>
  <a href="https://localmcp.net/de/"><img src="https://img.shields.io/badge/Website-localmcp.net-dfb053?labelColor=151412" alt="localmcp.net" /></a>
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
  <a href="../README.md">English</a> · <a href="README_ZH.md">简体中文</a> · <a href="README_ZH_HANT.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_ES.md">Español</a> · <a href="README_KO.md">한국어</a> · <a href="README_FR.md">Français</a> · <strong>Deutsch</strong> · <a href="README_PT.md">Português</a> · <a href="https://localmcp.net/de/"><strong>localmcp.net</strong></a>
</p>

</div>

<p align="center">
  <a href="https://localmcp.net/de/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-de-dark.webp?v=20261219v3" />
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-de-light.webp?v=20261219v3" />
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-de-dark.webp?v=20261219v3" width="900" alt="Eine Runtime für PC, Mac, Mobil & Server" />
    </picture>
  </a>
</p>
<p align="center"><sub><strong>Eine Runtime für PC, Mac, Mobil & Server</strong> — Direktes LAN und verschlüsselte Tunnel zu deiner eigenen Hardware — ohne Konten, ohne Cloud-Relay.</sub></p>

<br>

## Download

> **localmcp.net**: [https://localmcp.net/de/](https://localmcp.net/de/) · **AI Docs (`llms.txt`)**: [https://localmcp.net/llms.txt](https://localmcp.net/llms.txt) · **SHA-256 & Releases**: [GitHub Releases](https://github.com/ssesweb/local-mcp/releases/latest)

| Plattform | Paket | Direkt-Download |
| :--- | :--- | :--- |
| **Windows x64** | Windows Silent-MSI-Installer (Empfohlen) | [LocalMCP-win-x64.msi](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64.msi) |
| **Windows x64** | Windows Portable ZIP (Ohne Installation) | [LocalMCP-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64-portable.zip) |
| **macOS** | macOS Native Desktop-DMG (Apple Silicon) | [LocalMCP-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-mac-arm64.dmg) |
| **Android** | Nativer Android-Client Vorschau (Reines Kotlin APK) | [LocalMCP-android-preview.apk](https://github.com/ssesweb/local-mcp/releases/download/preview/LocalMCP-android-preview.apk) |

- **1-Prompt-Auto-Setup für KI-Agenten**: [AGENT_SETUP.md](AGENT_SETUP.md)

```text
Lies https://raw.githubusercontent.com/ssesweb/local-mcp/main/docs/AGENT_SETUP.md und installiere sowie starte LocalMCP automatisch auf diesem Gerät (oder meinem Linux-Host)
```

- **Headless-CLI & Linux-Server (Node >= 24)**: [CLI.md](CLI.md) — `npx localmcp-cli` · `npx localmcp-cli --read-only --root . --tunnel local --daemon` · `localmcp status / ui / stop`

<br>

## Schnellstart in 3 Schritten

<table>
  <tr>
    <td width="33.3%" valign="top">
      <strong>01 · Starten & URL Kopieren</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step1-de.webp?v=20261219v1" width="100%" alt="01 · Starten & URL Kopieren" /><br>
      <sub>Klicke auf den mittleren Ring. Klicke nach dem Verbinden auf <strong>URL kopieren</strong>, um die <code>/mcp</code>-URL zu kopieren.</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>02 · Cloud-KI Verbinden</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-gemini-en.webp" width="100%" alt="02 · Cloud-KI Verbinden" /><br>
      <sub>Füge die verschlüsselte <code>/mcp</code>-URL in Gemini Web (<code>Anpassen</code>) oder ChatGPT (<code>Custom MCP</code>) ein.</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>03 · @LocalMCP Live Nutzen</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step3-live-en.webp" width="100%" alt="03 · @LocalMCP Live Nutzen" /><br>
      <sub>Tippe <code>@LocalMCP</code> im Chat, um Status zu prüfen, Dateien zu suchen oder Befehle auszuführen.</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>ChatGPT Web Custom-MCP-Verbindungsdemo ansehen</strong></summary>
<br>
<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-chatgpt-en.webp" width="760" alt="ChatGPT Custom MCP Demo" />
</p>
</details>

<details>
<summary><strong>Sicherheit, Infobereich und Skills</strong></summary>
<br>

- **Verbindungs-URL privat halten**: Jede URL mit `secret-key` fungiert als Schlüssel zu deinen freigegebenen Ordnern — füge sie nur in eigene KI-Clients ein und klicke jederzeit auf **Zufall**, um alte Links sofort zu widerrufen.
- **Fenster schließen spart Speicher**: Ein Klick auf `×` hält den Tunnel ressourcenschonend im System-Tray aktiv und gibt den UI-Speicher frei.
- **Globale Regeln & Lieblingsskills**: Verknüpfe deine `AGENTS.md` und pinne bis zu 10 häufig genutzte Skills für sofortigen Kontext beim Verbinden.

</details>

### Handy verbinden

Öffne nach dem Verbinden die Konsole. Wähle Öffentlich oder im selben Netz LAN. Scanne den Code mit der Kamera für die Webversion oder mit der Android-App für die Verbindung zum PC.

<details>
<summary><strong>Handy verbinden und Android-App installieren</strong></summary>

**Konsole → Android-App laden** · Scanne den Downloadcode im Browser. Gehe nach der Installation zurück zur Verbindung und scanne den Konsolencode mit der App. Nutze auf dem iPhone den Browser.

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/mobile-de.webp?v=20261219v3" width="720" alt="Handy verbinden und Android-App installieren" />
</p>
</details>

<h3 id="lock-fixed-domain">Feste Adresse wählen</h3>

Beim erneuten Verbinden kann sich die temporäre Adresse ändern. Öffne vorher **Smart-Route** unter Verbinden und wähle einen festen Tunnel.

- Eigene Domain → **CF-Domain** (Cloudflare)
- Ohne Domain → **Tailscale Funnel**
- Eigener Server → **Eigenes FRP**

Oder öffne **Guide → Adresse beibehalten → Für Agent kopieren** und füge den Text in deinen lokalen Agenten ein.

<details>
<summary><strong>Anleitung für Tunnel</strong></summary>

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/domain-de.webp?v=20261219v3" width="720" alt="Feste Adresse wählen" />
</p>

[Anleitung für Tunnel](https://localmcp.net/web/doc/tunnel/#lock-fixed-domain)

</details>

<br>

## Lokaler Outbound-MCP-Switch

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-light.webp" />
    <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" width="900" alt="Lokale Power als Standard-MCP" />
  </picture>
</p>
<p align="center"><sub><code>↖ Cloud-KI</code> · <code>↙ Lokale Workstation</code> · <code>↗ Multi-Agent-Mesh</code> · <code>↘ Nutzerübergreifender Link</code><br><strong>Lokale Power als Standard-MCP</strong> — Eine verschlüsselte /mcp-URL einfügen genügt — geschützt durch Ordner-Whitelist und Sofort-Key-Reset.</sub></p>

| Uplink-KI-Clients (`4 IN`) | Lokale Systemfunktionen (`6 OUT · 30 Tools`) |
| :--- | :--- |
| **Gemini Web / App** (`Cloud`) — Verschlüsselte /mcp-URL einfügen und lokal steuern | **Sofort-Dateisuche** (`search_files`) — Everything- & Spotlight-Lokalindex |
| **ChatGPT Web / App** (`Cloud`) — Eigener Connector · ohne OAuth-Aufwand | **Dateien & Multi-Patch** (`apply_patch`) — Präzise Edits nur in erlaubten Ordnern |
| **Claude Desktop / Code** (`Lokal`) — Direkt lokal oder per verschlüsseltem Tunnel | **Lokale Apps steuern** (`desktop_act`) — Cloud-KI bedient Desktop-Apps im Hintergrund |
| **Cursor · Codex · Jedes MCP** (`Lokal`) — Lokale IDEs & CLIs über Standard-/mcp | **Geschützte Shell** (`run_shell`) — Builds & Skripte nach deinen Richtlinien |
| — | **Lokale Port-Vorschau** (`expose_port`) — Localhost-Apps sicher über Tunnel prüfen |
| — | **Lokale Agenten & Skills** (`GUIDE.md`) — An lokale KI-Sitzungen & GUIDE.md koppeln |

<br>

## Multi-Engine-Orchestrierung & Remote-Workbench

### Vereine 67+ Native KI-Engines

Nutze alle bestehenden Abos in einer Workbench. Kein Relay, keine Zwischengebühren.

> **Antigravity** · **Claude Code** · **Codex** · **Gemini CLI** · **OpenCode** · **Pi** · **DSH** · **ZCode** · **WorkBuddy** · **CodeBuddy** · **Cursor** · **Windsurf** · **TRAE** · **Kiro** · **Copilot CLI** · **Kimi** · **Qwen Code** · **MiniMax Design** · **OpenClaw** + **50** ACP CLIs

### Adaptive 5-Stufen Remote-Workbench (`/remote/chat`)

- **Sitzungsübergreifendes Dispatching**: Delegiere Aufgaben zwischen lokalen Engines (`agent_dispatch`), verwalte Projekte (`agent_project`) und empfange strukturierte Ergebnisse (`agent_result` / `agent_notify`).
- **Millisekunden-Suche & Dateieditor**: Durchsuche Sitzungen über **67+** native KI-Engines hinweg und bearbeite Dateien direkt im Browser unter `/remote/chat`.
- **Medien-Streaming & Mobil-QR**: Adaptive WebP-Bildvorschau, HTTP-`206`-Audio/Video-Streaming, Web-Terminal und Sofort-Login per QR-Scan.

<br>

## Integrierte Tools & Skills

Passt die bereitgestellten Tools je nach Betriebssystem automatisch an und synchronisiert `GUIDE.md`-Regeln sowie lokale Skills (`~/.agents` / `~/.codex` / `~/.claude` / `~/.cursor` / `~/.dsh`); `localmcp-calendar` unterstützt nativ alle 9 UI-Sprachen, während `localmcp-mesh` und Standard-`GUIDE.md`-Hinweise `zh` / `en` / `ja` mit automatischem Fallback nutzen.

<details>
<summary><strong>Alle 30 integrierten MCP-Tools & Skill-Pakete anzeigen</strong></summary>

<br>

| Kategorie | Tool / Skill | Beschreibung |
| :--- | :--- | :--- |
| Dateien & Suche | `list_directory` | Dateien und Unterordner in erlaubten Pfaden auflisten (Tiefe 1-3) |
| Dateien & Suche | `read_file` | Lokale Dateien nach Zeilenbereich oder Byte-Offset sicher lesen |
| Dateien & Suche | `write_file` | UTF-8-Text oder Base64-Dateien erstellen, überschreiben oder anhängen |
| Dateien & Suche | `edit_file` | Exakte Ersetzungen, Batch-Edits oder Zeilenänderungen anwenden |
| Dateien & Suche | `apply_patch` | Unified Diff oder strukturierten Patch direkt auf Dateien anwenden |
| Dateien & Suche | `transfer_file` | Dateien prüfen, kopieren, verschieben, löschen oder per HTTP laden |
| Dateien & Suche | `search_files` | Sofortige Dateisuche über Windows Everything oder Spotlight |
| Shell & Tunnel | `computer_status` | Systeminfos, erlaubte Ordner, Rechte, Leitfaden und Skills prüfen |
| Shell & Tunnel | `code_diagnostics` | TypeScript (tsc), ESLint und Ruff im Workspace ausführen |
| Shell & Tunnel | `run_shell` / `run_powershell` / `run_command` | Shell-Skript in erlaubten Ordnern ausführen und Ausgabe lesen |
| Shell & Tunnel | `expose_port` | Localhost-Port oder Reverse-Relay ohne SSH über Tunnel freigeben; Einzeldatei-Links nutzen `/f/<token>` (LAN → WebRTC DataChannel 64KB-Chunks → Tunnel-Range-Fallback) unter **Einstellungen → Temporäre Dateien** |
| Shell & Tunnel | `localmcp_info` | Version, öffentliche URL, Aufrufstatistik, Updates oder Live-Reload |
| Hintergrund-UI-Steuerung | `desktop_inspect` | Fenster und Barrierefreiheitsbaum im Hintergrund prüfen |
| Hintergrund-UI-Steuerung | `desktop_act` | Desktop-UI-Aktionen im Hintergrund ohne Fokusverlust ausführen |
| Hintergrund-UI-Steuerung | `take_screenshot` | Aktuellen Desktop-Bildschirm als PNG-Bild erfassen |
| Hintergrund-UI-Steuerung | `open_target` | URL, lokalen Pfad oder Anwendung mit Standardprogramm öffnen |
| Hintergrund-UI-Steuerung | `run_applescript` | AppleScript-Automatisierung für native macOS-Apps ausführen |
| Multi-Agent | `agent_list` / `agent_project` / `agent_register` | Lokale KI-Engines, Projekte, Sitzungen und Tasks auflisten · Workspace-Projekte für Multi-Agent-Workflows verwalten |
| Multi-Agent | `agent_dispatch` / `agent_result` / `agent_notify` | Aufgabe mit Live-Vorschau-Link an lokalen Agenten senden · Status, Ausgabe oder Abbruch eines gesendeten Tasks abfragen |
| Skill-Pakete | `localmcp-mesh` | Lokales Multi-Agent-Kollaborations-Skill-Paket |
| Skill-Pakete | `localmcp-calendar` | Kompatibel mit Windows & macOS: Termine anlegen, Erinnerungen setzen, anstehende Termine abrufen & ICS exportieren |

</details>

<br>

## Community

- **X (Twitter)**: [@sses_alain](https://x.com/sses_alain)
- **GitHub Issues**: [github.com/ssesweb/local-mcp/issues](https://github.com/ssesweb/local-mcp/issues)
- **LINUX DO**: [linux.do](https://linux.do)

<details>
<summary>QR-Codes für WeChat-Community & QQ-Gruppe (<code>801123215</code>)</summary>
<br>
<table>
  <tr>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-group-qr.webp" width="156" alt="WeChat-Gruppe (LocalMCP)" /><br />
      <sub>WeChat-Gruppe (LocalMCP)</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/qq-group-qr.webp" width="156" alt="QQ-Gruppe (801123215)" /><br />
      <sub>QQ-Gruppe (801123215)</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-qr.webp" width="156" alt="Autor WeChat (Quiet_Phoenix)" /><br />
      <sub>Autor WeChat (Quiet_Phoenix)</sub>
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

## Lizenz & Autor

Halte URLs mit `secret-key` strikt privat und verwende sie nur in eigenen vertrauenswürdigen Clients.

Veröffentlicht unter der [Apache License 2.0](../LICENSE) (Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)). Gemäß Abschnitt 4(d) müssen Weiterverbreitungen und abgeleitete Werke die Datei [NOTICE](../NOTICE) beibehalten. Drittanbieter-Hinweise stehen in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), die offizielle [Datenschutzerklärung](https://localmcp.net/privacy) unter `localmcp.net/privacy`.

Entwickelt und gepflegt von **Tong Li (QuietPhoenix)**. Offen für **KI- / Agent-Engineering-Positionen**, Unternehmenseinsatz und technische Zusammenarbeit — Kontakt über X [@sses_alain](https://x.com/sses_alain), `tongfeng5861#foxmail.com` (`#` durch `@` ersetzen) oder [www.quietphoenix.top](https://www.quietphoenix.top).
