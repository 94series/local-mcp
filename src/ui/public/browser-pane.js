const EXT_RE = /^(?:[mc]?js|tsx?|jsx|json|mdx?|s?css|less|html?|xml|svg|ya?ml|toml|ini|env|txt|log|lock|py|rb|go|rs|java|kts?|[ch](?:pp)?|cs|php|sh|ps1|bat|cmd|sql|[ct]sv|pdf|docx?|xlsx?|pptx?|png|jpe?g|webp|gif|ico|bmp|mp[34]|webm|mov|wav|zip|tar|gz|7z|rar|exe|msi|dmg|apk|wasm|map|bak|tmp|vue)$/;
const e = (v) => String(v ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export function isAllowedBrowserUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    return (u.protocol === "http:" || u.protocol === "https:") && Boolean(u.hostname);
  } catch { return false; }
}

export function parseBrowserUrlInput(raw, { requireScheme = false } = {}) {
  const s = String(raw || "").trim();
  if (!s || /\s/.test(s) || /^[a-zA-Z]:[\\/]/.test(s)) return "";
  if (/^https?:\/\//i.test(s)) return isAllowedBrowserUrl(s) ? new URL(s).href : "";
  if (!requireScheme && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:[/?#].*)?$/i.test(s)) {
    return isAllowedBrowserUrl(`http://${s}`) ? new URL(`http://${s}`).href : "";
  }
  if (requireScheme || /^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d{1,5}(?:$|[/?#]))/.test(s)) return "";
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::\d{1,5})?(?:[/?#].*)?$/.exec(s);
  if (ip) return [ip[1], ip[2], ip[3], ip[4]].some((n) => +n > 255) || !isAllowedBrowserUrl(`http://${s}`) ? "" : new URL(`http://${s}`).href;
  const d = /^([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+)(?::(\d{1,5}))?([/?#].*)?$/.exec(s);
  if (!d) return "";
  const ls = d[1].toLowerCase().split("."), tld = ls[ls.length - 1];
  if (!/^(?:[a-z]{2,24}|xn--[a-z0-9-]{2,})$/.test(tld) || (!d[2] && !d[3] && ls.length === 2 && EXT_RE.test(tld))) return "";
  return isAllowedBrowserUrl(`https://${s}`) ? new URL(`https://${s}`).href : "";
}

export function formatBrowserTabTitle(url, customTitle = "") {
  const t = String(customTitle || "").trim();
  if (t) return t.length > 40 ? `${t.slice(0, 39)}…` : t;
  try { const u = new URL(url), h = u.hostname.replace(/^www\./i, ""); return u.port ? `${h}:${u.port}` : h || url; } catch { return String(url || "").slice(0, 40) || "Web"; }
}

export function buildBrowserIframeSandbox(url, locOrigin) {
  try { const u = new URL(url); if (locOrigin && u.origin === locOrigin && !u.pathname.startsWith("/p/")) return "allow-scripts allow-forms allow-popups"; } catch {}
  return "allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox";
}

export function loadSavedBrowserTabs(saved) {
  return Array.isArray(saved) ? saved.filter((t) => t && isAllowedBrowserUrl(t.url)).slice(0, 6).map((t, i) => {
    const u = new URL(t.url).href;
    return { id: String(t.id || `b:${i}`), kind: "browser", url: u, title: formatBrowserTabTitle(u, t.title), h: [u], hi: 0, bk: false, fw: false, err: "", n: 0 };
  }) : [];
}

export function renderRightBrowserMarkup({ tab, isDesktopNative, locOrigin, wb, icons }) {
  if (!tab) return "";
  const u = String(tab.url || ""), ext = wb.bExt || "External";
  const bt = (a, ic, dis, ex = "") => `<button type="button" class="btn btn-icon btn-compact" data-action="${a}"${dis ? " disabled" : ""}${ex}>${ic}</button>`;
  const bk = Boolean(tab.bk || tab.canGoBack || (tab.hi ?? tab.historyIdx) > 0);
  const fw = Boolean(tab.fw || tab.canGoForward || ((tab.h || tab.history) && (tab.hi ?? tab.historyIdx) < (tab.h || tab.history).length - 1));
  let same = false;
  try { same = Boolean(locOrigin) && new URL(u).origin === locOrigin; } catch {}
  const bar = `<div class="wb-b-bar">${bt("b-bk", icons.back, !bk)}${bt("b-fw", icons.chevronRight, !fw)}${bt("b-rl", icons.refresh)}<input id="wb-b-url" class="wb-b-url" type="text" value="${e(u)}" autocomplete="off" spellcheck="false"/>${bt("b-ext", icons.externalLink, 0, ` data-url="${e(u)}" title="${e(ext)}"`)}</div>`;
  const err = tab.err || tab.error;
  if (err) return `${bar}<div class="wb-b-st is-fb" data-bt="${e(tab.id)}"><div class="wb-b-c"><div class="wb-b-u">${e(u)}</div><div>${e(err)}</div><button type="button" class="btn btn-gold btn-compact" data-action="b-ext" data-url="${e(u)}">${icons.externalLink}<span>${e(ext)}</span></button></div></div>`;
  if (isDesktopNative) return `${bar}<div class="wb-b-st is-fb" id="wb-b-st" data-bt="${e(tab.id)}" data-bu="${e(u)}"><div class="wb-b-c">${icons.globe}<span>${e(formatBrowserTabTitle(u, tab.title))}</span></div></div>`;
  const hint = same ? "" : `<div class="wb-b-bar is-h"><span>${e(formatBrowserTabTitle(u))}</span><button type="button" class="btn btn-compact" data-action="b-ext" data-url="${e(u)}">${icons.externalLink}<span>${e(ext)}</span></button></div>`;
  return `${bar}${hint}<div class="wb-b-st" id="wb-b-st" data-bt="${e(tab.id)}"><iframe class="wb-b-fr" data-bf="${e(tab.id)}" data-n="${e(tab.n || 0)}" src="${e(u)}" sandbox="${e(buildBrowserIframeSandbox(u, locOrigin))}" referrerpolicy="no-referrer"></iframe></div>`;
}
