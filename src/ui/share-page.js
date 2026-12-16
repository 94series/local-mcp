import { htmlEscape, normalizeSsrLang } from "../core/auth-page.js";

const SHARE_SHELL_I18N = {
  zh: {
    pageTitle: "只读分享 · LocalMCP",
    loading: "正在载入只读会话...",
    disabledKicker: "403 // SHARE DISABLED",
    disabledHeading: "公开分享已关闭",
    disabledDesc: "该设备已在桌面端关闭“公开只读分享”总开关，当前分享链接已暂停访问。",
    notFoundKicker: "404 // SHARE UNAVAILABLE",
    notFoundHeading: "分享链接不可用",
    notFoundDesc: "该分享链接可能已过期、已被撤销，或地址不正确。",
    readonlyNote: "LocalMCP 只读分享页面，无法控制源设备。",
  },
  en: {
    pageTitle: "Shared Session · LocalMCP",
    loading: "Loading read-only conversation...",
    disabledKicker: "403 // SHARE DISABLED",
    disabledHeading: "Public Sharing Disabled",
    disabledDesc: "The host device turned off the Public Read-Only Sharing switch. Shared links are currently inaccessible.",
    notFoundKicker: "404 // SHARE UNAVAILABLE",
    notFoundHeading: "Share Link Unavailable",
    notFoundDesc: "This share link may have expired, been revoked, or is invalid.",
    readonlyNote: "LocalMCP read-only share view. Host device controls are inaccessible.",
  },
  ja: {
    pageTitle: "共有セッション · LocalMCP",
    loading: "閲覧専用セッションを読み込み中...",
    disabledKicker: "403 // SHARE DISABLED",
    disabledHeading: "公開共有は無効です",
    disabledDesc: "ホスト端末のデスクトップ設定で「公開閲覧共有」がオフになっています。",
    notFoundKicker: "404 // SHARE UNAVAILABLE",
    notFoundHeading: "共有リンクは利用できません",
    notFoundDesc: "このリンクは期限切れ、取り消し済み、または無効です。",
    readonlyNote: "LocalMCP 閲覧専用ページです。ホスト端末の操作はできません。",
  },
  "zh-Hant": {
    pageTitle: "唯讀分享 · LocalMCP",
    loading: "正在載入唯讀工作階段...",
    disabledKicker: "403 // SHARE DISABLED",
    disabledHeading: "公開分享已關閉",
    disabledDesc: "該裝置已在桌面端關閉「公開唯讀分享」總開關，目前分享連結已暫停存取。",
    notFoundKicker: "404 // SHARE UNAVAILABLE",
    notFoundHeading: "分享連結不可用",
    notFoundDesc: "該分享連結可能已過期、已被撤銷，或位址不正確。",
    readonlyNote: "LocalMCP 唯讀分享頁面，無法控制來源裝置。",
  },
  es: {
    pageTitle: "Sesión compartida · LocalMCP",
    loading: "Cargando sesión de solo lectura...",
    disabledKicker: "403 // SHARE DISABLED",
    disabledHeading: "Uso compartido desactivado",
    disabledDesc: "El equipo host desactivó el uso compartido público de solo lectura. Los enlaces no están disponibles.",
    notFoundKicker: "404 // SHARE UNAVAILABLE",
    notFoundHeading: "Enlace no disponible",
    notFoundDesc: "Este enlace puede haber caducado, haber sido revocado o no ser válido.",
    readonlyNote: "Vista compartida de solo lectura de LocalMCP. Sin control del host.",
  },
  ko: {
    pageTitle: "공유 세션 · LocalMCP",
    loading: "읽기 전용 세션 불러오는 중...",
    disabledKicker: "403 // SHARE DISABLED",
    disabledHeading: "공개 공유가 비활성화됨",
    disabledDesc: "호스트 기기에서 공개 읽기 전용 공유 스위치를 껐습니다. 현재 공유 링크에 접근할 수 없습니다.",
    notFoundKicker: "404 // SHARE UNAVAILABLE",
    notFoundHeading: "공유 링크를 사용할 수 없음",
    notFoundDesc: "이 공유 링크가 만료되었거나 취소되었거나 잘못된 주소입니다.",
    readonlyNote: "LocalMCP 읽기 전용 공유 화면입니다. 호스트 기기를 제어할 수 없습니다.",
  },
  fr: {
    pageTitle: "Session partagée · LocalMCP",
    loading: "Chargement de la session en lecture seule...",
    disabledKicker: "403 // SHARE DISABLED",
    disabledHeading: "Partage public désactivé",
    disabledDesc: "L'appareil hôte a désactivé le partage public en lecture seule. Les liens sont suspendus.",
    notFoundKicker: "404 // SHARE UNAVAILABLE",
    notFoundHeading: "Lien indisponible",
    notFoundDesc: "Ce lien a peut-être expiré, été révoqué ou est invalide.",
    readonlyNote: "Vue partagée en lecture seule LocalMCP. Contrôle de l'hôte désactivé.",
  },
  de: {
    pageTitle: "Geteilte Sitzung · LocalMCP",
    loading: "Schreibgeschützte Sitzung wird geladen...",
    disabledKicker: "403 // SHARE DISABLED",
    disabledHeading: "Öffentliches Teilen deaktiviert",
    disabledDesc: "Das Hostgerät hat die öffentliche schreibgeschützte Freigabe deaktiviert. Freigabelinks sind gesperrt.",
    notFoundKicker: "404 // SHARE UNAVAILABLE",
    notFoundHeading: "Freigabelink nicht verfügbar",
    notFoundDesc: "Dieser Link ist abgelaufen, widerrufen oder ungültig.",
    readonlyNote: "Schreibgeschützte LocalMCP-Ansicht. Keine Host-Steuerung.",
  },
  pt: {
    pageTitle: "Sessão compartilhada · LocalMCP",
    loading: "Carregando sessão somente leitura...",
    disabledKicker: "403 // SHARE DISABLED",
    disabledHeading: "Compartilhamento desativado",
    disabledDesc: "O dispositivo host desativou o compartilhamento público somente leitura. Os links estão suspensos.",
    notFoundKicker: "404 // SHARE UNAVAILABLE",
    notFoundHeading: "Link indisponível",
    notFoundDesc: "Este link pode ter expirado, sido revogado ou ser inválido.",
    readonlyNote: "Visualização somente leitura do LocalMCP. Sem controle do host.",
  },
};

function resolveLang(lang) {
  const hit = normalizeSsrLang(lang, "zh");
  return SHARE_SHELL_I18N[hit] ? hit : "zh";
}

function assetWithVersion(assetPath, version) {
  const v = String(version || "").trim();
  return v ? `${assetPath}?v=${encodeURIComponent(v)}` : assetPath;
}

export const SHARE_PAGE_CSP =
  "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

export function renderShareShellHtml({
  token = "",
  lang = "zh",
  serverName = "LocalMCP",
  assetVersion = "",
} = {}) {
  const l = resolveLang(lang);
  const t = SHARE_SHELL_I18N[l];
  const cssUrl = assetWithVersion("/assets/styles.css", assetVersion);
  const themeUrl = assetWithVersion("/assets/theme-init.js", assetVersion);
  const shareJsUrl = assetWithVersion("/assets/share.js", assetVersion);
  const faviconUrl = assetWithVersion("/assets/favicon.ico", assetVersion);

  return `<!DOCTYPE html>
<html lang="${htmlEscape(l)}" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="robots" content="noindex, nofollow" />
  <meta name="lmcp-share-token" content="${htmlEscape(token)}" />
  <meta name="lmcp-share-lang" content="${htmlEscape(l)}" />
  <meta name="lmcp-share-server" content="${htmlEscape(serverName)}" />
  <title>${htmlEscape(t.pageTitle)}</title>
  <link rel="icon" href="${htmlEscape(faviconUrl)}" />
  <link rel="stylesheet" href="${htmlEscape(cssUrl)}" />
  <script src="${htmlEscape(themeUrl)}"></script>
</head>
<body class="share-page-body">
  <div id="share-root" class="cockpit-shell share-cockpit">
    <div class="share-loading-state">
      <span class="status-dot" style="background:var(--gold)"></span>
      <span>${htmlEscape(t.loading)}</span>
    </div>
  </div>
  <script type="module" src="${htmlEscape(shareJsUrl)}"></script>
</body>
</html>`;
}

export function renderShareUnavailableHtml({
  reason = "not_found",
  lang = "zh",
  assetVersion = "",
} = {}) {
  const l = resolveLang(lang);
  const t = SHARE_SHELL_I18N[l];
  const isDisabled = reason === "disabled";
  const kicker = isDisabled ? t.disabledKicker : t.notFoundKicker;
  const heading = isDisabled ? t.disabledHeading : t.notFoundHeading;
  const desc = isDisabled ? t.disabledDesc : t.notFoundDesc;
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
<body class="share-page-body">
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
