import { htmlEscape, normalizeSsrLang } from "../core/auth-page.js";

export const FILE_SHARE_PAGE_I18N = Object.freeze({
  zh: {
    pageTitle: "临时文件分享 · LocalMCP",
    kicker: "TEMP FILE // P2P FIRST",
    loading: "正在载入文件信息...",
    downloadBtn: "下载文件",
    downloadingBtn: "传输中...",
    retryBtn: "重新下载",
    sizeLabel: "文件大小",
    typeLabel: "文件类型",
    ttlLabel: "剩余有效期",
    downloadsLabel: "已下载次数",
    shaLabel: "SHA-256 校验",
    transportLabel: "传输通道",
    transportPending: "待传输（LAN → P2P → 隧道）",
    transportLan: "LAN 直连",
    transportP2p: "WebRTC P2P",
    transportTunnel: "隧道回退",
    statusProbingLan: "正在探测局域网直连...",
    statusConnectingP2p: "正在建立 WebRTC P2P 直连...",
    statusDownloading: "正在高速传输（{transport}）...",
    statusResuming: "断线续传中（{transport}）...",
    statusVerifying: "正在校验 SHA-256 完整性...",
    statusDone: "SHA-256 校验通过，已开始保存文件",
    statusFailed: "下载失败：{error}",
    unavailableKicker: "410 // FILE LINK UNAVAILABLE",
    unavailableHeading: "文件分享链接不可用",
    unavailableDesc: "该临时文件链接可能已过期、已达下载上限或已被撤销（源文件不受影响）。",
    disabledKicker: "403 // FILE SHARE DISABLED",
    disabledHeading: "公开分享已关闭",
    disabledDesc: "该设备已关闭公开分享开关，当前临时文件链接暂停访问。",
    readonlyNote: "单文件能力链接 · 仅限下载此文件，无法访问主机其他路径。",
  },
  "zh-Hant": {
    pageTitle: "暫存檔案分享 · LocalMCP",
    kicker: "TEMP FILE // P2P FIRST",
    loading: "正在載入檔案資訊...",
    downloadBtn: "下載檔案",
    downloadingBtn: "傳輸中...",
    retryBtn: "重新下載",
    sizeLabel: "檔案大小",
    typeLabel: "檔案類型",
    ttlLabel: "剩餘有效期",
    downloadsLabel: "已下載次數",
    shaLabel: "SHA-256 校驗",
    transportLabel: "傳輸通道",
    transportPending: "待傳輸（LAN → P2P → 通道）",
    transportLan: "LAN 直連",
    transportP2p: "WebRTC P2P",
    transportTunnel: "通道回退",
    statusProbingLan: "正在探測區網直連...",
    statusConnectingP2p: "正在建立 WebRTC P2P 直連...",
    statusDownloading: "正在高速傳輸（{transport}）...",
    statusResuming: "斷線續傳中（{transport}）...",
    statusVerifying: "正在校驗 SHA-256 完整性...",
    statusDone: "SHA-256 校驗通過，已開始儲存檔案",
    statusFailed: "下載失敗：{error}",
    unavailableKicker: "410 // FILE LINK UNAVAILABLE",
    unavailableHeading: "檔案分享連結不可用",
    unavailableDesc: "該暫存檔案連結可能已過期、已達下載上限或已被撤銷（來源檔案不受影響）。",
    disabledKicker: "403 // FILE SHARE DISABLED",
    disabledHeading: "公開分享已關閉",
    disabledDesc: "該裝置已關閉公開分享開關，目前暫存檔案連結暫停存取。",
    readonlyNote: "單檔案能力連結 · 僅限下載此檔案，無法存取主機其他路徑。",
  },
  en: {
    pageTitle: "Shared File · LocalMCP",
    kicker: "TEMP FILE // P2P FIRST",
    loading: "Loading file metadata...",
    downloadBtn: "Download File",
    downloadingBtn: "Transferring...",
    retryBtn: "Retry Download",
    sizeLabel: "Size",
    typeLabel: "Type",
    ttlLabel: "Expires In",
    downloadsLabel: "Downloads",
    shaLabel: "SHA-256",
    transportLabel: "Transport",
    transportPending: "Ready (LAN → P2P → Tunnel)",
    transportLan: "LAN Direct",
    transportP2p: "WebRTC P2P",
    transportTunnel: "Tunnel Fallback",
    statusProbingLan: "Probing LAN direct route...",
    statusConnectingP2p: "Connecting WebRTC P2P DataChannel...",
    statusDownloading: "Transferring via {transport}...",
    statusResuming: "Resuming transfer via {transport}...",
    statusVerifying: "Verifying SHA-256 checksum...",
    statusDone: "SHA-256 verified. Saving file...",
    statusFailed: "Download failed: {error}",
    unavailableKicker: "410 // FILE LINK UNAVAILABLE",
    unavailableHeading: "File Link Unavailable",
    unavailableDesc: "This temporary link has expired, reached its download limit, or been revoked (source file untouched).",
    disabledKicker: "403 // FILE SHARE DISABLED",
    disabledHeading: "Public Sharing Disabled",
    disabledDesc: "The host device turned off public sharing. Temporary file links are currently paused.",
    readonlyNote: "Scoped single-file link. No other host paths or controls are accessible.",
  },
  ja: {
    pageTitle: "一時ファイル共有 · LocalMCP",
    kicker: "TEMP FILE // P2P FIRST",
    loading: "ファイル情報を読み込み中...",
    downloadBtn: "ファイルをダウンロード",
    downloadingBtn: "転送中...",
    retryBtn: "再試行",
    sizeLabel: "サイズ",
    typeLabel: "形式",
    ttlLabel: "有効期限",
    downloadsLabel: "ダウンロード数",
    shaLabel: "SHA-256",
    transportLabel: "転送経路",
    transportPending: "待機中（LAN → P2P → トンネル）",
    transportLan: "LAN 直結",
    transportP2p: "WebRTC P2P",
    transportTunnel: "トンネル経由",
    statusProbingLan: "LAN 直結を確認中...",
    statusConnectingP2p: "WebRTC P2P に接続中...",
    statusDownloading: "{transport} で転送中...",
    statusResuming: "{transport} でレジューム中...",
    statusVerifying: "SHA-256 を検証中...",
    statusDone: "SHA-256 検証完了・保存を開始しました",
    statusFailed: "ダウンロード失敗：{error}",
    unavailableKicker: "410 // FILE LINK UNAVAILABLE",
    unavailableHeading: "共有リンクは利用できません",
    unavailableDesc: "期限切れ、ダウンロード上限到達、または取り消し済みです（元ファイルは削除されません）。",
    disabledKicker: "403 // FILE SHARE DISABLED",
    disabledHeading: "公開共有は無効です",
    disabledDesc: "ホスト端末で公開共有がオフになっているためアクセスできません。",
    readonlyNote: "単一ファイル専用リンクです。ホスト端末の他パスにはアクセスできません。",
  },
  es: {
    pageTitle: "Archivo compartido · LocalMCP",
    kicker: "TEMP FILE // P2P FIRST",
    loading: "Cargando metadatos...",
    downloadBtn: "Descargar archivo",
    downloadingBtn: "Transfiriendo...",
    retryBtn: "Reintentar",
    sizeLabel: "Tamaño",
    typeLabel: "Tipo",
    ttlLabel: "Expira en",
    downloadsLabel: "Descargas",
    shaLabel: "SHA-256",
    transportLabel: "Transporte",
    transportPending: "Listo (LAN → P2P → Túnel)",
    transportLan: "LAN directo",
    transportP2p: "WebRTC P2P",
    transportTunnel: "Túnel",
    statusProbingLan: "Probando ruta LAN directa...",
    statusConnectingP2p: "Conectando canal WebRTC P2P...",
    statusDownloading: "Transfiriendo vía {transport}...",
    statusResuming: "Reanudando vía {transport}...",
    statusVerifying: "Verificando SHA-256...",
    statusDone: "SHA-256 verificado. Guardando archivo...",
    statusFailed: "Error de descarga: {error}",
    unavailableKicker: "410 // FILE LINK UNAVAILABLE",
    unavailableHeading: "Enlace no disponible",
    unavailableDesc: "Este enlace temporal caducó, alcanzó el límite o fue revocado (el archivo original sigue intacto).",
    disabledKicker: "403 // FILE SHARE DISABLED",
    disabledHeading: "Uso compartido desactivado",
    disabledDesc: "El host desactivó el uso compartido público. El enlace está pausado.",
    readonlyNote: "Enlace de archivo único. Sin acceso a otras rutas del equipo host.",
  },
  ko: {
    pageTitle: "임시 파일 공유 · LocalMCP",
    kicker: "TEMP FILE // P2P FIRST",
    loading: "파일 정보 불러오는 중...",
    downloadBtn: "파일 다운로드",
    downloadingBtn: "전송 중...",
    retryBtn: "다시 시도",
    sizeLabel: "크기",
    typeLabel: "유형",
    ttlLabel: "남은 시간",
    downloadsLabel: "다운로드 수",
    shaLabel: "SHA-256",
    transportLabel: "전송 경로",
    transportPending: "대기 (LAN → P2P → 터널)",
    transportLan: "LAN 직결",
    transportP2p: "WebRTC P2P",
    transportTunnel: "터널 폴백",
    statusProbingLan: "LAN 직결 경로 확인 중...",
    statusConnectingP2p: "WebRTC P2P 연결 중...",
    statusDownloading: "{transport} 경로로 전송 중...",
    statusResuming: "{transport} 경로로 이어받기 중...",
    statusVerifying: "SHA-256 무결성 검증 중...",
    statusDone: "SHA-256 검증 완료 · 파일 저장을 시작합니다",
    statusFailed: "다운로드 실패: {error}",
    unavailableKicker: "410 // FILE LINK UNAVAILABLE",
    unavailableHeading: "파일 링크를 사용할 수 없음",
    unavailableDesc: "링크가 만료되었거나 다운로드 한도에 도달했거나 취소되었습니다 (원본 파일은 유지됨).",
    disabledKicker: "403 // FILE SHARE DISABLED",
    disabledHeading: "공개 공유 비활성화됨",
    disabledDesc: "호스트 기기에서 공개 공유를 꺼두어 접근이 중지되었습니다.",
    readonlyNote: "단일 파일 전용 링크입니다. 호스트의 다른 경로에는 접근할 수 없습니다.",
  },
  fr: {
    pageTitle: "Fichier partagé · LocalMCP",
    kicker: "TEMP FILE // P2P FIRST",
    loading: "Chargement des métadonnées...",
    downloadBtn: "Télécharger",
    downloadingBtn: "Transfert...",
    retryBtn: "Réessayer",
    sizeLabel: "Taille",
    typeLabel: "Type",
    ttlLabel: "Expire dans",
    downloadsLabel: "Téléchargements",
    shaLabel: "SHA-256",
    transportLabel: "Transport",
    transportPending: "Prêt (LAN → P2P → Tunnel)",
    transportLan: "LAN direct",
    transportP2p: "WebRTC P2P",
    transportTunnel: "Repli Tunnel",
    statusProbingLan: "Test de la route LAN directe...",
    statusConnectingP2p: "Connexion WebRTC P2P...",
    statusDownloading: "Transfert via {transport}...",
    statusResuming: "Reprise via {transport}...",
    statusVerifying: "Vérification SHA-256...",
    statusDone: "SHA-256 vérifié. Enregistrement...",
    statusFailed: "Échec du téléchargement : {error}",
    unavailableKicker: "410 // FILE LINK UNAVAILABLE",
    unavailableHeading: "Lien indisponible",
    unavailableDesc: "Ce lien temporaire a expiré, atteint sa limite ou a été révoqué (fichier source intact).",
    disabledKicker: "403 // FILE SHARE DISABLED",
    disabledHeading: "Partage public désactivé",
    disabledDesc: "L'hôte a désactivé le partage public. Ce lien est suspendu.",
    readonlyNote: "Lien à fichier unique. Aucun accès aux autres chemins de l'hôte.",
  },
  de: {
    pageTitle: "Geteilte Datei · LocalMCP",
    kicker: "TEMP FILE // P2P FIRST",
    loading: "Dateimetadaten werden geladen...",
    downloadBtn: "Datei laden",
    downloadingBtn: "Übertragung...",
    retryBtn: "Erneut laden",
    sizeLabel: "Größe",
    typeLabel: "Typ",
    ttlLabel: "Läuft ab in",
    downloadsLabel: "Downloads",
    shaLabel: "SHA-256",
    transportLabel: "Übertragung",
    transportPending: "Bereit (LAN → P2P → Tunnel)",
    transportLan: "LAN direkt",
    transportP2p: "WebRTC P2P",
    transportTunnel: "Tunnel-Fallback",
    statusProbingLan: "Prüfe direkte LAN-Verbindung...",
    statusConnectingP2p: "Verbinde WebRTC P2P...",
    statusDownloading: "Übertragung über {transport}...",
    statusResuming: "Fortsetzen über {transport}...",
    statusVerifying: "Prüfe SHA-256-Prüfsumme...",
    statusDone: "SHA-256 bestätigt. Datei wird gespeichert...",
    statusFailed: "Download fehlgeschlagen: {error}",
    unavailableKicker: "410 // FILE LINK UNAVAILABLE",
    unavailableHeading: "Dateilink nicht verfügbar",
    unavailableDesc: "Dieser temporäre Link ist abgelaufen, erschöpft oder widerrufen (Quelldatei bleibt unberührt).",
    disabledKicker: "403 // FILE SHARE DISABLED",
    disabledHeading: "Öffentliches Teilen deaktiviert",
    disabledDesc: "Der Host hat öffentliches Teilen deaktiviert. Der Link ist pausiert.",
    readonlyNote: "Einzeldatei-Link. Kein Zugriff auf weitere Host-Pfade oder Steuerungen.",
  },
  pt: {
    pageTitle: "Arquivo compartilhado · LocalMCP",
    kicker: "TEMP FILE // P2P FIRST",
    loading: "Carregando metadados...",
    downloadBtn: "Baixar arquivo",
    downloadingBtn: "Transferindo...",
    retryBtn: "Tentar novamente",
    sizeLabel: "Tamanho",
    typeLabel: "Tipo",
    ttlLabel: "Expira em",
    downloadsLabel: "Downloads",
    shaLabel: "SHA-256",
    transportLabel: "Transporte",
    transportPending: "Pronto (LAN → P2P → Túnel)",
    transportLan: "LAN direto",
    transportP2p: "WebRTC P2P",
    transportTunnel: "Fallback Túnel",
    statusProbingLan: "Testando rota LAN direta...",
    statusConnectingP2p: "Conectando WebRTC P2P...",
    statusDownloading: "Transferindo via {transport}...",
    statusResuming: "Retomando via {transport}...",
    statusVerifying: "Verificando SHA-256...",
    statusDone: "SHA-256 verificado. Salvando arquivo...",
    statusFailed: "Falha no download: {error}",
    unavailableKicker: "410 // FILE LINK UNAVAILABLE",
    unavailableHeading: "Link indisponível",
    unavailableDesc: "Este link temporário expirou, atingiu o limite ou foi revogado (arquivo original preservado).",
    disabledKicker: "403 // FILE SHARE DISABLED",
    disabledHeading: "Compartilhamento desativado",
    disabledDesc: "O host desativou o compartilhamento público. O link está pausado.",
    readonlyNote: "Link de arquivo único. Sem acesso a outros caminhos do host.",
  },
});

function resolveLang(lang) {
  const hit = normalizeSsrLang(lang, "zh");
  return FILE_SHARE_PAGE_I18N[hit] ? hit : "zh";
}

function assetWithVersion(assetPath, version) {
  const v = String(version || "").trim();
  return v ? `${assetPath}?v=${encodeURIComponent(v)}` : assetPath;
}

function safeJsonForHtmlScript(value) {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

// Allow LAN http/https probing and WebRTC while preventing framing & arbitrary scripts.
export const FILE_SHARE_PAGE_CSP =
  "default-src 'self'; img-src 'self' data: blob:; font-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' http: https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

export function renderFileSharePageHtml({
  token = "",
  meta = null,
  iceServers = [],
  lang = "zh",
  serverName = "LocalMCP",
  assetVersion = "",
} = {}) {
  const l = resolveLang(lang);
  const t = FILE_SHARE_PAGE_I18N[l];
  const cssUrl = assetWithVersion("/assets/styles.css", assetVersion);
  const themeUrl = assetWithVersion("/assets/theme-init.js", assetVersion);
  const jsUrl = assetWithVersion("/assets/file-share.js", assetVersion);
  const faviconUrl = assetWithVersion("/assets/favicon.ico", assetVersion);

  // Strict sanitization: only public metadata fields ever reach the HTML payload.
  const bootstrap = {
    token: String(token || meta?.token || ""),
    lang: l,
    serverName: String(serverName || "LocalMCP"),
    copy: t,
    meta: meta
      ? {
          token: String(meta.token || token || ""),
          name: String(meta.name || "file"),
          size: Number(meta.size || 0),
          mime: String(meta.mime || "application/octet-stream"),
          sha256: String(meta.sha256 || ""),
          expiresAt: String(meta.expiresAt || ""),
          remainingMs: Number(meta.remainingMs || 0),
          downloadCount: Number(meta.downloadCount || 0),
          maxDownloads: meta.maxDownloads ?? null,
          lastTransport: String(meta.lastTransport || ""),
          lanUrls: Array.isArray(meta.lanUrls) ? meta.lanUrls : [],
          iceServers: Array.isArray(iceServers) ? iceServers : [],
          extensions: meta.extensions || null,
        }
      : null,
  };

  return `<!DOCTYPE html>
<html lang="${htmlEscape(l)}" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${htmlEscape(meta?.name ? `${meta.name} · ${t.pageTitle}` : t.pageTitle)}</title>
  <link rel="icon" href="${htmlEscape(faviconUrl)}" />
  <link rel="stylesheet" href="${htmlEscape(cssUrl)}" />
  <script src="${htmlEscape(themeUrl)}"></script>
</head>
<body class="share-page-body file-share-page-body">
  <main id="file-share-root" class="file-share-landing-wrap">
    <section class="file-share-landing-card">
      <div class="share-unavailable-head">
        <span class="share-kicker">${htmlEscape(t.kicker)}</span>
        <span class="file-share-host-tag">${htmlEscape(serverName)}</span>
      </div>
      <div class="file-share-landing-body" id="file-share-card-body">
        <div class="share-loading-state">
          <span class="status-dot tone-gold"></span>
          <span>${htmlEscape(t.loading)}</span>
        </div>
      </div>
      <div class="share-unavailable-foot">${htmlEscape(t.readonlyNote)}</div>
    </section>
  </main>
  <script id="lmcp-file-share-bootstrap" type="application/json">${safeJsonForHtmlScript(bootstrap)}</script>
  <script type="module" src="${htmlEscape(jsUrl)}"></script>
</body>
</html>`;
}

export function renderFileShareUnavailableHtml({
  reason = "not_found",
  lang = "zh",
  assetVersion = "",
} = {}) {
  const l = resolveLang(lang);
  const t = FILE_SHARE_PAGE_I18N[l];
  const isDisabled = reason === "disabled";
  const kicker = isDisabled ? t.disabledKicker : t.unavailableKicker;
  const heading = isDisabled ? t.disabledHeading : t.unavailableHeading;
  const desc = isDisabled ? t.disabledDesc : t.unavailableDesc;
  const cssUrl = assetWithVersion("/assets/styles.css", assetVersion);
  const themeUrl = assetWithVersion("/assets/theme-init.js", assetVersion);
  const faviconUrl = assetWithVersion("/assets/favicon.ico", assetVersion);

  return `<!DOCTYPE html>
<html lang="${htmlEscape(l)}" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${htmlEscape(heading)} · LocalMCP</title>
  <link rel="icon" href="${htmlEscape(faviconUrl)}" />
  <link rel="stylesheet" href="${htmlEscape(cssUrl)}" />
  <script src="${htmlEscape(themeUrl)}"></script>
</head>
<body class="share-page-body file-share-page-body">
  <main class="share-unavailable-wrap">
    <section class="share-unavailable-card">
      <div class="share-unavailable-head">
        <span class="share-kicker">${htmlEscape(kicker)}</span>
      </div>
      <div class="share-unavailable-body">
        <h1 class="share-unavailable-title">${htmlEscape(heading)}</h1>
        <p class="share-unavailable-desc">${htmlEscape(desc)}</p>
        <div class="share-unavailable-foot">${htmlEscape(t.readonlyNote)}</div>
      </div>
    </section>
  </main>
</body>
</html>`;
}
