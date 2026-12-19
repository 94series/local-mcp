<div align="center">

<a href="https://localmcp.net/fr/">
  <img src="https://localmcp.net/favicon.svg" width="56" height="56" alt="LocalMCP" />
</a>

<h1>LocalMCP</h1>

<p><strong>Sans serveur LocalMCP — pour chaque IA locale.</strong></p>

<p>Zéro serveur central, zéro compte, zéro télémétrie. Reliez ChatGPT et Gemini Web à 30 outils MCP locaux et pilotez 67+ moteurs IA sur PC, Mac, mobile et Linux.</p>

<p>
  <a href="https://localmcp.net/fr/"><img src="https://img.shields.io/badge/Website-localmcp.net-dfb053?labelColor=151412" alt="localmcp.net" /></a>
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
  <a href="../README.md">English</a> · <a href="README_ZH.md">简体中文</a> · <a href="README_ZH_HANT.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_ES.md">Español</a> · <a href="README_KO.md">한국어</a> · <strong>Français</strong> · <a href="README_DE.md">Deutsch</a> · <a href="README_PT.md">Português</a> · <a href="https://localmcp.net/fr/"><strong>localmcp.net</strong></a>
</p>

</div>

<p align="center">
  <a href="https://localmcp.net/fr/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-fr-dark.webp?v=20261219v3" />
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-fr-light.webp?v=20261219v3" />
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-fr-dark.webp?v=20261219v3" width="900" alt="Un runtime unique sur PC, Mac, Mobile et Serveur" />
    </picture>
  </a>
</p>
<p align="center"><sub><strong>Un runtime unique sur PC, Mac, Mobile et Serveur</strong> — LAN direct et tunnels chiffrés vers vos propres machines — zéro compte, zéro relais cloud.</sub></p>

<br>

## Téléchargement

> **localmcp.net**: [https://localmcp.net/fr/](https://localmcp.net/fr/) · **AI Docs (`llms.txt`)**: [https://localmcp.net/llms.txt](https://localmcp.net/llms.txt) · **SHA-256 & Releases**: [GitHub Releases](https://github.com/ssesweb/local-mcp/releases/latest)

| Plateforme | Format | Téléchargement Direct |
| :--- | :--- | :--- |
| **Windows x64** | Installateur MSI Silencieux Windows (Recommandé) | [LocalMCP-win-x64.msi](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64.msi) |
| **Windows x64** | Archive Portable Windows ZIP (Sans installation) | [LocalMCP-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64-portable.zip) |
| **macOS** | Application Native macOS DMG (Apple Silicon) | [LocalMCP-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-mac-arm64.dmg) |
| **Android** | Client Android Natif Aperçu (APK Kotlin pur) | [LocalMCP-android-preview.apk](https://github.com/ssesweb/local-mcp/releases/download/preview/LocalMCP-android-preview.apk) |

- **Auto-Installation en 1 Prompt par Agent IA**: [AGENT_SETUP.md](AGENT_SETUP.md)

```text
Lis https://raw.githubusercontent.com/ssesweb/local-mcp/main/docs/AGENT_SETUP.md et installe puis démarre automatiquement LocalMCP sur cette machine (ou mon hôte Linux)
```

- **CLI & Serveur Linux Headless (Node >= 24)**: [CLI.md](CLI.md) — `npx localmcp-cli` · `npx localmcp-cli --read-only --root . --tunnel local --daemon` · `localmcp status / ui / stop`

<br>

## Démarrage Rapide en 3 Étapes

<table>
  <tr>
    <td width="33.3%" valign="top">
      <strong>01 · Démarrer & Copier l'URL</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step1-fr.webp?v=20261219v1" width="100%" alt="01 · Démarrer & Copier l'URL" /><br>
      <sub>Cliquez sur le cercle central. Une fois connecté, cliquez sur <strong>Copier l'URL</strong> pour obtenir l’URL <code>/mcp</code>.</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>02 · Connecter l'IA Cloud</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-gemini-en.webp" width="100%" alt="02 · Connecter l'IA Cloud" /><br>
      <sub>Collez l'URL chiffrée <code>/mcp</code> dans Gemini Web (<code>Personnaliser</code>) ou ChatGPT (<code>Custom MCP</code>).</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>03 · Appeler @LocalMCP en Direct</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step3-live-en.webp" width="100%" alt="03 · Appeler @LocalMCP en Direct" /><br>
      <sub>Tapez <code>@LocalMCP</code> dans le chat pour lire l'état, chercher des fichiers ou lancer des commandes.</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>Voir la démo de connexion Custom MCP dans ChatGPT Web</strong></summary>
<br>
<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-chatgpt-en.webp" width="760" alt="ChatGPT Custom MCP Demo" />
</p>
</details>

<details>
<summary><strong>Sécurité, zone de notification et compétences</strong></summary>
<br>

- **Gardez votre URL privée** : Toute URL contenant `secret-key` donne accès à vos dossiers autorisés — utilisez-la uniquement dans vos propres clients et cliquez sur **Aléatoire** pour révoquer immédiatement un ancien lien.
- **Fermez la fenêtre pour économiser la RAM** : Cliquer sur `×` garde le tunnel actif dans la barre système tout en libérant la mémoire de l'interface.
- **Instructions et skills favorites** : Liez votre `AGENTS.md` global et épinglez jusqu'à 10 skills fréquentes pour les partager automatiquement dès la connexion.

</details>

### Connecter le téléphone

Une fois connecté, ouvrez Console. Choisissez Public ou LAN sur le même réseau. Scannez avec l’appareil photo pour le web ou avec l’appli Android pour relier le PC.

<details>
<summary><strong>Connexion mobile et installation sur Android</strong></summary>

**Console → Télécharger l’appli Android** · Scannez le code de téléchargement dans le navigateur. Après installation, revenez à la connexion et scannez le code de la console avec l’appli. Sur iPhone, utilisez le navigateur.

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/mobile-fr.webp?v=20261219v3" width="720" alt="Connexion mobile et installation sur Android" />
</p>
</details>

<h3 id="lock-fixed-domain">Choisir une adresse fixe</h3>

L’adresse temporaire peut changer à la reconnexion. Avant de vous connecter, ouvrez **Route Smart** dans Connexion et choisissez un tunnel fixe.

- Avec domaine → **Domaine CF** (Cloudflare)
- Sans domaine → **Tailscale Funnel**
- Serveur privé → **FRP perso**

Vous pouvez aussi ouvrir **Guide → Garder la même adresse → Copier pour l’agent** et coller les instructions dans votre agent local.

<details>
<summary><strong>Guide des tunnels</strong></summary>

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/domain-fr.webp?v=20261219v3" width="720" alt="Choisir une adresse fixe" />
</p>

[Guide des tunnels](https://localmcp.net/web/doc/tunnel/#lock-fixed-domain)

</details>

<br>

## Switch MCP Local Sortant

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-light.webp" />
    <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" width="900" alt="Exposez votre poste en MCP Standard" />
  </picture>
</p>
<p align="center"><sub><code>↖ IA Cloud</code> · <code>↙ Poste Local</code> · <code>↗ Maillage Multi-Agents</code> · <code>↘ Interconnexion Pairs</code><br><strong>Exposez votre poste en MCP Standard</strong> — Collez une URL chiffrée /mcp pour connecter, protégée par dossiers autorisés et révocation en un clic.</sub></p>

| Clients IA Entrants (`4 IN`) | Capacités Système Locales (`6 OUT · 30 Outils`) |
| :--- | :--- |
| **Gemini Web / App** (`Cloud`) — Collez l'URL chiffrée /mcp pour piloter vos apps | **Recherche Instantanée** (`search_files`) — Index local Everything et Spotlight |
| **ChatGPT Web / App** (`Cloud`) — Connecteur personnalisé · zéro config OAuth | **Fichiers & Multi-Patch** (`apply_patch`) — Édition ciblée dans les dossiers autorisés |
| **Claude Desktop / Code** (`Local`) — Lien local direct ou tunnel chiffré | **Piloter vos Apps Locales** (`desktop_act`) — L'IA agit en arrière-plan sans voler le focus |
| **Cursor · Codex · Tout MCP** (`Local`) — IDE et CLI locaux via /mcp standard | **Shell Local Contrôlé** (`run_shell`) — Exécutez builds et scripts selon vos règles |
| — | **Aperçu de Port Local** (`expose_port`) — Partagez localhost via votre tunnel chiffré |
| — | **Agents & Skills Locaux** (`GUIDE.md`) — Reliez vos sessions locales et règles GUIDE.md |

<br>

## Orchestration Multi-Moteurs & Workbench Distant

### Unifiez 67+ Moteurs IA Natifs

Réutilisez vos abonnements locaux dans un seul espace. Zéro relais, zéro commission.

> **Antigravity** · **Claude Code** · **Codex** · **Gemini CLI** · **OpenCode** · **Pi** · **DSH** · **ZCode** · **WorkBuddy** · **CodeBuddy** · **Cursor** · **Windsurf** · **TRAE** · **Kiro** · **Copilot CLI** · **Kimi** · **Qwen Code** · **MiniMax Design** · **OpenClaw** + **50** ACP CLIs

### Workbench Distant Adaptatif à 5 Points (`/remote/chat`)

- **Délégation Inter-Sessions** : Déléguez des tâches entre moteurs locaux (`agent_dispatch`), gérez vos projets (`agent_project`) et récupérez les résultats (`agent_result` / `agent_notify`).
- **Recherche en Millisecondes** : Filtrez instantanément les sessions de **67+** moteurs IA natifs et parcourez ou éditez vos fichiers dans `/remote/chat`.
- **Streaming Média & QR Mobile** : Aperçu WebP adaptatif, streaming audio/vidéo HTTP `206`, terminal web interactif et connexion mobile instantanée par QR code.

<br>

## Outils et Skills Intégrés

Adapté automatiquement selon l'OS à la connexion, avec synchronisation de `GUIDE.md` et des skills locales (`~/.agents` / `~/.codex` / `~/.claude` / `~/.cursor` / `~/.dsh`) ; `localmcp-calendar` prend en charge nativement les 9 langues d'interface, tandis que `localmcp-mesh` et les conseils `GUIDE.md` basculent entre `zh` / `en` / `ja` avec repli automatique.

<details>
<summary><strong>Afficher les 30 outils MCP et packs de skills intégrés</strong></summary>

<br>

| Catégorie | Outil / Skill | Description |
| :--- | :--- | :--- |
| Fichiers & Recherche | `list_directory` | Parcourir fichiers et sous-dossiers autorisés (profondeur 1 à 3) |
| Fichiers & Recherche | `read_file` | Lire le contenu d'un fichier local par lignes ou décalage d'octets |
| Fichiers & Recherche | `write_file` | Créer, écraser ou compléter un fichier texte UTF-8 ou Base64 |
| Fichiers & Recherche | `edit_file` | Appliquer des remplacements exacts ou modifications par lignes |
| Fichiers & Recherche | `apply_patch` | Appliquer un diff unifié ou un correctif structuré aux fichiers |
| Fichiers & Recherche | `transfer_file` | Gérer métadonnées, copie, déplacement, suppression et HTTP |
| Fichiers & Recherche | `search_files` | Recherche indexée instantanée via Everything ou Spotlight |
| Terminal & Tunnel | `computer_status` | Voir système, dossiers autorisés, droits, guide et skills |
| Terminal & Tunnel | `code_diagnostics` | Exécuter TypeScript (tsc), ESLint et Ruff sur le workspace |
| Terminal & Tunnel | `run_shell` / `run_powershell` / `run_command` | Exécuter un script shell dans les racines autorisées |
| Terminal & Tunnel | `expose_port` | Exposer un port localhost sur le tunnel actif sans SSH ; le partage de fichier unique passe par `/f/<token>` (LAN → WebRTC DataChannel 64 Ko → repli Tunnel Range) dans **Paramètres → Fichiers temporaires** |
| Terminal & Tunnel | `localmcp_info` | Voir version, URL publique, stats, mises à jour ou rechargement |
| Contrôle Bureau | `desktop_inspect` | Inspecter les fenêtres et l'arbre d'accessibilité en arrière-plan |
| Contrôle Bureau | `desktop_act` | Exécuter des actions UI en arrière-plan sans voler le focus |
| Contrôle Bureau | `take_screenshot` | Capturer l'écran du bureau actuel en image PNG |
| Contrôle Bureau | `open_target` | Ouvrir une URL, un chemin local ou une app par défaut |
| Contrôle Bureau | `run_applescript` | Exécuter une automatisation AppleScript sur les apps macOS |
| Multi-Agents | `agent_list` / `agent_project` / `agent_register` | Lister ou rechercher moteurs AI, projets et sessions locales · Lister, créer ou enregistrer des projets multi-agents |
| Multi-Agents | `agent_dispatch` / `agent_result` / `agent_notify` | Envoyer une tâche à un agent local avec aperçu en direct · Consulter l'état, récupérer la sortie ou annuler une tâche |
| Packs de Skills | `localmcp-mesh` | Pack de collaboration multi-agents inter-sessions locales |
| Packs de Skills | `localmcp-calendar` | Compatible Windows et macOS : créez des événements, rappels, consultez l'agenda et exportez au format ICS RFC 5545 |

</details>

<br>

## Communauté

- **X (Twitter)**: [@sses_alain](https://x.com/sses_alain)
- **GitHub Issues**: [github.com/ssesweb/local-mcp/issues](https://github.com/ssesweb/local-mcp/issues)
- **LINUX DO**: [linux.do](https://linux.do)

<details>
<summary>Codes QR du Groupe WeChat et du Groupe QQ (<code>801123215</code>)</summary>
<br>
<table>
  <tr>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-group-qr.webp" width="156" alt="Groupe WeChat (LocalMCP)" /><br />
      <sub>Groupe WeChat (LocalMCP)</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/qq-group-qr.webp" width="156" alt="Groupe QQ (801123215)" /><br />
      <sub>Groupe QQ (801123215)</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-qr.webp" width="156" alt="WeChat Auteur (Quiet_Phoenix)" /><br />
      <sub>WeChat Auteur (Quiet_Phoenix)</sub>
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

## Licence et Auteur

Gardez les URLs contenant `secret-key` strictement privées pour vos seuls clients de confiance.

Publié sous [Apache License 2.0](../LICENSE) (Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)). Conformément à la Section 4(d), toute redistribution ou œuvre dérivée doit conserver le fichier [NOTICE](../NOTICE). Les mentions tierces figurent dans [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) et la [Politique de Confidentialité](https://localmcp.net/privacy) sur `localmcp.net/privacy`.

Conçu et maintenu par **Tong Li (QuietPhoenix)**. Ouvert aux **opportunités d'ingénierie IA / Agents**, aux déploiements d'entreprise et aux collaborations techniques — contact via X [@sses_alain](https://x.com/sses_alain), `tongfeng5861#foxmail.com` (remplacer `#` par `@`) ou [www.quietphoenix.top](https://www.quietphoenix.top).
