<div align="center">

<a href="https://localmcp.net/pt/">
  <img src="https://localmcp.net/favicon.svg" width="56" height="56" alt="LocalMCP" />
</a>

<h1>LocalMCP</h1>

<p><strong>Sem servidor LocalMCP — para cada IA local.</strong></p>

<p>Zero servidor central, zero contas e zero telemetria. Conecte ChatGPT e Gemini Web a 30 ferramentas MCP locais e controle 67+ motores IA no PC, Mac, celular e Linux.</p>

<p>
  <a href="https://localmcp.net/pt/"><img src="https://img.shields.io/badge/Website-localmcp.net-dfb053?labelColor=151412" alt="localmcp.net" /></a>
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
  <a href="../README.md">English</a> · <a href="README_ZH.md">简体中文</a> · <a href="README_ZH_HANT.md">繁體中文</a> · <a href="README_JA.md">日本語</a> · <a href="README_ES.md">Español</a> · <a href="README_KO.md">한국어</a> · <a href="README_FR.md">Français</a> · <a href="README_DE.md">Deutsch</a> · <strong>Português</strong> · <a href="https://localmcp.net/pt/"><strong>localmcp.net</strong></a>
</p>

</div>

<p align="center">
  <a href="https://localmcp.net/pt/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-pt-dark.webp?v=20261219v2" />
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-pt-light.webp?v=20261219v2" />
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/surfaces-pt-dark.webp?v=20261219v2" width="900" alt="Um runtime único em PC, Mac, Celular e Servidor" />
    </picture>
  </a>
</p>
<p align="center"><sub><strong>Um runtime único em PC, Mac, Celular e Servidor</strong> — LAN direta e túneis criptografados para seu próprio hardware — zero contas e zero relay na nuvem.</sub></p>

<br>

## Download

> **localmcp.net**: [https://localmcp.net/pt/](https://localmcp.net/pt/) · **AI Docs (`llms.txt`)**: [https://localmcp.net/llms.txt](https://localmcp.net/llms.txt) · **SHA-256 & Releases**: [GitHub Releases](https://github.com/ssesweb/local-mcp/releases/latest)

| Plataforma | Pacote | Download Direto |
| :--- | :--- | :--- |
| **Windows x64** | Instalador MSI Silencioso para Windows (Recomendado) | [LocalMCP-win-x64.msi](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64.msi) |
| **Windows x64** | Windows Portátil ZIP (Sem instalação) | [LocalMCP-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-win-x64-portable.zip) |
| **macOS** | App Nativo macOS DMG (Apple Silicon) | [LocalMCP-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/latest/download/LocalMCP-mac-arm64.dmg) |
| **Android** | Cliente Android Nativo Prévia (APK Kotlin puro) | [LocalMCP-android-preview.apk](https://github.com/ssesweb/local-mcp/releases/download/preview/LocalMCP-android-preview.apk) |

- **Auto-Instalação com 1 Prompt para Agentes IA**: [AGENT_SETUP.md](AGENT_SETUP.md)

```text
Leia https://raw.githubusercontent.com/ssesweb/local-mcp/main/docs/AGENT_SETUP.md e instale e inicie automaticamente o LocalMCP nesta máquina (ou no meu host Linux)
```

- **CLI e Servidor Linux Headless (Node >= 24)**: [CLI.md](CLI.md) — `npx localmcp-cli` · `npx localmcp-cli --read-only --root . --tunnel local --daemon` · `localmcp status / ui / stop`

<br>

## Início Rápido em 3 Passos

<table>
  <tr>
    <td width="33.3%" valign="top">
      <strong>01 · Iniciar e Copiar URL</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step1-pt.webp?v=20261219v1" width="100%" alt="01 · Iniciar e Copiar URL" /><br>
      <sub>Clique no círculo central. Após conectar, clique em <strong>Copiar URL</strong> para obter a URL <code>/mcp</code>.</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>02 · Conectar IA na Nuvem</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-gemini-en.webp" width="100%" alt="02 · Conectar IA na Nuvem" /><br>
      <sub>Cole a URL criptografada <code>/mcp</code> no Gemini Web (<code>Personalizar</code>) ou ChatGPT (<code>Custom MCP</code>).</sub>
    </td>
    <td width="33.3%" valign="top">
      <strong>03 · Usar @LocalMCP ao Vivo</strong><br><br>
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step3-live-en.webp" width="100%" alt="03 · Usar @LocalMCP ao Vivo" /><br>
      <sub>Digite <code>@LocalMCP</code> no chat para ver status, buscar arquivos ou executar comandos.</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>Ver demonstração de conexão Custom MCP no ChatGPT Web</strong></summary>
<br>
<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/demos/step2-chatgpt-en.webp" width="760" alt="ChatGPT Custom MCP Demo" />
</p>
</details>

<details>
<summary><strong>Segurança, bandeja e habilidades</strong></summary>
<br>

- **Mantenha sua URL privada**: Qualquer URL com `secret-key` funciona como chave das pastas autorizadas — cole apenas em seus próprios clientes e clique em **Aleatório** para revogar links antigos na hora.
- **Feche a janela para economizar memória**: Clicar em `×` mantém o túnel ativo de forma leve na bandeja do sistema e libera a memória da interface.
- **Regras globais e skills favoritas**: Vincule seu `AGENTS.md` global e fixe até 10 skills frequentes para aplicação imediata ao conectar.

</details>

### Conectar o celular

Após a conexão, abra o Painel. Escolha Público ou LAN na mesma rede. Escaneie com a câmera para abrir a web ou com o app Android para conectar ao PC.

<details>
<summary><strong>Conexão do celular e instalação no Android</strong></summary>

**Painel → Baixar app Android** · Escaneie o código de download no navegador. Após instalar o app, volte à conexão e escaneie o código do painel pelo app. No iPhone, use o navegador.

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/mobile-pt.webp?v=20261219v3" width="720" alt="Conexão do celular e instalação no Android" />
</p>
</details>

<h3 id="lock-fixed-domain">Escolher um endereço fixo</h3>

O endereço temporário pode mudar ao reconectar. Antes de conectar, abra **Rota Smart** em Conectar e escolha um túnel fixo.

- Com domínio → **Domínio CF** (Cloudflare)
- Sem domínio → **Tailscale Funnel**
- Servidor próprio → **FRP próprio**

Ou abra **Guia → Manter o mesmo endereço → Copiar para o agente** e cole as instruções no agente local.

<details>
<summary><strong>Guia de túneis</strong></summary>

<p align="center">
  <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/tutorials/domain-pt.webp?v=20261219v3" width="720" alt="Escolher um endereço fixo" />
</p>

[Guia de túneis](https://localmcp.net/web/doc/tunnel/#lock-fixed-domain)

</details>

<br>

## Switch MCP Local de Saída

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-light.webp" />
    <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/screenshots/mcp-switch-dark.webp" width="900" alt="Exponha seu computador como MCP Padrão" />
  </picture>
</p>
<p align="center"><sub><code>↖ IA na Nuvem</code> · <code>↙ Estação Local</code> · <code>↗ Malha Multi-Agente</code> · <code>↘ Conexão entre Usuários</code><br><strong>Exponha seu computador como MCP Padrão</strong> — Cole uma URL criptografada /mcp para conectar, protegida por pastas permitidas e revogação em 1 clique.</sub></p>

| Clientes IA de Entrada (`4 IN`) | Capacidades Locais (`6 OUT · 30 Ferramentas`) |
| :--- | :--- |
| **Gemini Web / App** (`Nuvem`) — Cole a URL /mcp criptografada para controlar apps | **Busca Instantânea** (`search_files`) — Índice local Everything e Spotlight |
| **ChatGPT Web / App** (`Nuvem`) — Conector personalizado · sem configurar OAuth | **Arquivos e Multi-Patch** (`apply_patch`) — Edições precisas nas pastas autorizadas |
| **Claude Desktop / Code** (`Local`) — Conexão local direta ou túnel criptografado | **Controlar Apps Locais** (`desktop_act`) — IA na nuvem opera apps em segundo plano |
| **Cursor · Codex · Qualquer MCP** (`Local`) — IDEs e CLIs locais via /mcp padrão | **Shell Local Protegido** (`run_shell`) — Execute builds e scripts sob suas regras |
| — | **Prévia de Porta Local** (`expose_port`) — Acesse localhost pelo túnel criptografado |
| — | **Agentes e Skills Locais** (`GUIDE.md`) — Integre sessões locais e regras GUIDE.md |

<br>

## Orquestração Multimotor e Workbench Remoto

### Unifique 67+ Motores IA Nativos

Reaproveite todas as suas assinaturas locais em um só lugar. Sem intermediários nem taxas.

> **Antigravity** · **Claude Code** · **Codex** · **Gemini CLI** · **OpenCode** · **Pi** · **DSH** · **ZCode** · **WorkBuddy** · **CodeBuddy** · **Cursor** · **Windsurf** · **TRAE** · **Kiro** · **Copilot CLI** · **Kimi** · **Qwen Code** · **MiniMax Design** · **OpenClaw** + **50** ACP CLIs

### Workbench Remoto Adaptativo de 5 Pontos (`/remote/chat`)

- **Despacho entre Sessões**: Delegue tarefas entre motores locais (`agent_dispatch`), gerencie projetos (`agent_project`) e receba resultados estruturados (`agent_result` / `agent_notify`).
- **Busca em Milissegundos**: Filtre sessões de **67+** motores IA nativos instantaneamente e navegue ou edite arquivos direto em `/remote/chat`.
- **Streaming de Mídia e QR Mobile**: Prévia WebP adaptativa, streaming HTTP `206` de áudio/vídeo, terminal web interativo e login móvel imediato via QR code.

<br>

## Ferramentas e Skills Integradas

Ajustado automaticamente por sistema operacional ao conectar, sincronizando regras `GUIDE.md` e skills locais (`~/.agents` / `~/.codex` / `~/.claude` / `~/.cursor` / `~/.dsh`); `localmcp-calendar` suporta nativamente os 9 idiomas da interface, enquanto `localmcp-mesh` e dicas padrão do `GUIDE.md` alternam entre `zh` / `en` / `ja` com fallback automático.

<details>
<summary><strong>Ver todas as 30 ferramentas MCP e pacotes de skills integrados</strong></summary>

<br>

| Categoria | Ferramenta / Skill | Descrição |
| :--- | :--- | :--- |
| Arquivos e Busca | `list_directory` | Explorar arquivos e subpastas autorizadas (profundidade 1-3) |
| Arquivos e Busca | `read_file` | Ler conteúdo de arquivos locais por intervalo de linhas ou bytes |
| Arquivos e Busca | `write_file` | Criar, sobrescrever ou anexar texto UTF-8 ou conteúdo Base64 |
| Arquivos e Busca | `edit_file` | Aplicar substituições exatas, edições em lote ou por linhas |
| Arquivos e Busca | `apply_patch` | Aplicar um diff unificado ou patch estruturado nos arquivos alvo |
| Arquivos e Busca | `transfer_file` | Inspecionar, copiar, mover, excluir ou enviar arquivos via HTTP |
| Arquivos e Busca | `search_files` | Busca instantânea indexada via Windows Everything ou Spotlight |
| Terminal e Túnel | `computer_status` | Ver sistema, pastas autorizadas, permissões, guia e skills |
| Terminal e Túnel | `code_diagnostics` | Executar TypeScript (tsc), ESLint e Ruff nos arquivos do projeto |
| Terminal e Túnel | `run_shell` / `run_powershell` / `run_command` | Executar script shell dentro de pastas raiz autorizadas |
| Terminal e Túnel | `expose_port` | Expor porta localhost ou relay reverso no túnel ativo sem SSH; compartilhamento de arquivo único usa `/f/<token>` (LAN → WebRTC DataChannel 64KB → fallback Túnel Range) em **Configurações → Arquivos temporários** |
| Terminal e Túnel | `localmcp_info` | Ver versão, URL pública, painel, estatísticas ou recarga ao vivo |
| Controle de Desktop | `desktop_inspect` | Inspecionar janelas e árvore de acessibilidade em segundo plano |
| Controle de Desktop | `desktop_act` | Executar ações UI em apps desktop sem roubar o foco |
| Controle de Desktop | `take_screenshot` | Capturar a tela atual da área de trabalho como imagem PNG |
| Controle de Desktop | `open_target` | Abrir URL, caminho local ou app com o manipulador do sistema |
| Controle de Desktop | `run_applescript` | Executar automação AppleScript em apps nativos do macOS |
| Multi-Agente | `agent_list` / `agent_project` / `agent_register` | Listar ou buscar motores AI, projetos, sessões e tarefas locais · Listar, criar ou registrar projetos para fluxos multi-agente |
| Multi-Agente | `agent_dispatch` / `agent_result` / `agent_notify` | Enviar tarefa para agente local com link de visualização ao vivo · Consultar status, obter saída ou cancelar tarefa enviada |
| Pacotes de Skills | `localmcp-mesh` | Pacote de colaboração multi-agente entre sessões locais |
| Pacotes de Skills | `localmcp-calendar` | Compatível com Windows e macOS: crie eventos, defina lembretes, consulte a agenda e exporte ICS RFC 5545 |

</details>

<br>

## Comunidade

- **X (Twitter)**: [@sses_alain](https://x.com/sses_alain)
- **GitHub Issues**: [github.com/ssesweb/local-mcp/issues](https://github.com/ssesweb/local-mcp/issues)
- **LINUX DO**: [linux.do](https://linux.do)

<details>
<summary>QR Codes do Grupo WeChat e Grupo QQ (<code>801123215</code>)</summary>
<br>
<table>
  <tr>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-group-qr.webp" width="156" alt="Grupo WeChat (LocalMCP)" /><br />
      <sub>Grupo WeChat (LocalMCP)</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/qq-group-qr.webp" width="156" alt="Grupo QQ (801123215)" /><br />
      <sub>Grupo QQ (801123215)</sub>
    </td>
    <td align="center">
      <img src="https://raw.githubusercontent.com/ssesweb/local-mcp/assets/community/wechat-qr.webp" width="156" alt="WeChat do Autor (Quiet_Phoenix)" /><br />
      <sub>WeChat do Autor (Quiet_Phoenix)</sub>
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

## Licença e Autor

Mantenha URLs contendo `secret-key` estritamente privadas para seus próprios clientes confiáveis.

Distribuído sob a [Apache License 2.0](../LICENSE) (Copyright © 2026 Tong Li / [@ssesweb](https://github.com/ssesweb)). Conforme a Seção 4(d), redistribuições e trabalhos derivados devem manter o arquivo [NOTICE](../NOTICE). Avisos de componentes de terceiros estão em [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) e a [Política de Privacidade](https://localmcp.net/privacy) oficial em `localmcp.net/privacy`.

Projetado e mantido por **Tong Li (QuietPhoenix)**. Aberto a **oportunidades em engenharia de IA / Agentes**, adoção corporativa e colaboração técnica — contato via X [@sses_alain](https://x.com/sses_alain), `tongfeng5861#foxmail.com` (substitua `#` por `@`) ou [www.quietphoenix.top](https://www.quietphoenix.top).
