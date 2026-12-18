import { downloadSharedFile } from "/assets/file-share-transport.js";

function esc(v) {
  return String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatBytes(n) {
  const num = Math.max(0, Number(n) || 0);
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatRemainingTtl(expiresAtIso) {
  const expMs = Date.parse(String(expiresAtIso || ""));
  if (!Number.isFinite(expMs)) return "--";
  const diffSec = Math.max(0, Math.floor((expMs - Date.now()) / 1000));
  if (diffSec <= 0) return "0m";
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m`;
  return `${diffSec}s`;
}

function transportLabel(code, copy) {
  if (code === "lan") return copy.transportLan || "LAN Direct";
  if (code === "p2p") return copy.transportP2p || "WebRTC P2P";
  if (code === "tunnel") return copy.transportTunnel || "Tunnel Fallback";
  return copy.transportPending || "LAN → P2P → Tunnel";
}

function transportBadgeClass(code) {
  if (code === "lan") return "is-lan";
  if (code === "p2p") return "is-p2p";
  if (code === "tunnel") return "is-tunnel";
  return "is-ready";
}

function triggerBlobDownload(bytes, name, mime) {
  const blob = new Blob([bytes], { type: mime || "application/octet-stream" });
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = name || "download";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try {
      document.body.removeChild(a);
    } catch {}
    URL.revokeObjectURL(blobUrl);
  }, 4000);
}

function readBootstrap() {
  const el = document.getElementById("lmcp-file-share-bootstrap");
  if (!el) return null;
  try {
    return JSON.parse(el.textContent || "null");
  } catch {
    return null;
  }
}

async function boot() {
  const bootData = readBootstrap();
  const bodyEl = document.getElementById("file-share-card-body");
  if (!bootData || !bodyEl) return;

  const copy = bootData.copy || {};
  let meta = bootData.meta || null;
  const token = bootData.token || meta?.token || "";

  if (!meta && token) {
    try {
      const res = await fetch(`/api/file-share/${encodeURIComponent(token)}/meta`, { cache: "no-store" });
      const data = await res.json();
      if (res.ok && data?.ok && data.meta) {
        meta = data.meta;
      }
    } catch {}
  }

  if (!meta) {
    bodyEl.innerHTML = `<p class="share-unavailable-desc">${esc(copy.unavailableDesc || "File link unavailable.")}</p>`;
    return;
  }

  let busy = false;
  let activeTransport = meta.lastTransport || "";
  let progressPct = 0;
  let statusText = "";
  let statusTone = "";

  const renderCard = () => {
    const dlText =
      meta.maxDownloads !== null && meta.maxDownloads !== undefined
        ? `${Number(meta.downloadCount || 0)} / ${meta.maxDownloads}`
        : `${Number(meta.downloadCount || 0)}`;
    const shaShort = meta.sha256 ? `${meta.sha256.slice(0, 16)}…` : "--";
    const tLabel = transportLabel(activeTransport, copy);
    const tClass = transportBadgeClass(activeTransport);

    bodyEl.innerHTML = `
      <div class="file-share-title-row">
        <div class="file-share-title-main">
          <h1 class="file-share-name">${esc(meta.name)}</h1>
          <span class="file-share-transport-badge ${tClass}" data-transport="${esc(activeTransport || "ready")}">${esc(tLabel)}</span>
        </div>
      </div>

      <div class="file-share-meta-grid">
        <div class="file-share-meta-item">
          <span class="file-share-meta-k">${esc(copy.sizeLabel || "Size")}</span>
          <strong class="file-share-meta-v">${esc(formatBytes(meta.size))}</strong>
        </div>
        <div class="file-share-meta-item">
          <span class="file-share-meta-k">${esc(copy.typeLabel || "Type")}</span>
          <strong class="file-share-meta-v">${esc(meta.mime || "application/octet-stream")}</strong>
        </div>
        <div class="file-share-meta-item">
          <span class="file-share-meta-k">${esc(copy.ttlLabel || "Expires In")}</span>
          <strong class="file-share-meta-v" id="file-share-ttl-val">${esc(formatRemainingTtl(meta.expiresAt))}</strong>
        </div>
        <div class="file-share-meta-item">
          <span class="file-share-meta-k">${esc(copy.downloadsLabel || "Downloads")}</span>
          <strong class="file-share-meta-v" id="file-share-dl-val">${esc(dlText)}</strong>
        </div>
        <div class="file-share-meta-item is-wide">
          <span class="file-share-meta-k">${esc(copy.shaLabel || "SHA-256")}</span>
          <code class="file-share-sha-val" title="${esc(meta.sha256 || "")}">${esc(shaShort)}</code>
        </div>
      </div>

      <div class="file-share-progress-wrap${busy || progressPct > 0 ? " is-visible" : ""}">
        <div class="file-share-progress-track">
          <div class="file-share-progress-fill" id="file-share-progress-fill" style="width:${Math.min(100, Math.max(0, progressPct))}%"></div>
        </div>
        <div class="file-share-status-line${statusTone ? ` is-${statusTone}` : ""}" id="file-share-status-line">${esc(statusText)}</div>
      </div>

      <div class="file-share-actions">
        <button type="button" class="btn btn-gold file-share-download-btn" id="file-share-download-btn" ${busy ? "disabled" : ""}>
          <span>${esc(busy ? copy.downloadingBtn || "Transferring..." : statusTone === "err" ? copy.retryBtn || "Retry" : copy.downloadBtn || "Download File")}</span>
        </button>
      </div>
    `;

    const btn = document.getElementById("file-share-download-btn");
    if (btn) {
      btn.addEventListener("click", () => {
        void startDownload();
      });
    }
  };

  const updateProgressUi = () => {
    const fill = document.getElementById("file-share-progress-fill");
    const statusEl = document.getElementById("file-share-status-line");
    if (fill) fill.style.width = `${Math.min(100, Math.max(0, progressPct))}%`;
    if (statusEl) {
      statusEl.textContent = statusText;
      statusEl.className = `file-share-status-line${statusTone ? ` is-${statusTone}` : ""}`;
    }
  };

  const startDownload = async () => {
    if (busy) return;
    busy = true;
    progressPct = 0;
    statusTone = "";
    statusText = copy.statusProbingLan || "Probing LAN direct route...";
    renderCard();

    try {
      const result = await downloadSharedFile({
        meta,
        token,
        origin: window.location.origin,
        pageProtocol: window.location.protocol,
        pageHostname: window.location.hostname,
        iceServers: meta.iceServers || [],
        onTransportChange: ({ transport, phase }) => {
          if (transport) activeTransport = transport;
          const label = transportLabel(transport, copy);
          if (phase === "probing") statusText = copy.statusProbingLan || "Probing LAN direct route...";
          else if (phase === "connecting") statusText = copy.statusConnectingP2p || "Connecting WebRTC P2P...";
          else if (phase === "resuming") statusText = (copy.statusResuming || "Resuming via {transport}...").replace("{transport}", label);
          else if (phase === "verifying") statusText = copy.statusVerifying || "Verifying SHA-256...";
          else if (phase === "downloading") statusText = (copy.statusDownloading || "Transferring via {transport}...").replace("{transport}", label);
          renderCard();
        },
        onProgress: ({ received, total, transport }) => {
          if (transport) activeTransport = transport;
          progressPct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 50;
          const label = transportLabel(transport, copy);
          statusText = `${(copy.statusDownloading || "Transferring via {transport}...").replace("{transport}", label)} ${progressPct}% (${formatBytes(received)} / ${formatBytes(total)})`;
          updateProgressUi();
        },
      });

      activeTransport = result.transport || activeTransport;
      progressPct = 100;
      statusTone = "ok";
      statusText = copy.statusDone || "SHA-256 verified. Saving file...";
      meta.downloadCount = Number(meta.downloadCount || 0) + 1;
      triggerBlobDownload(result.bytes, meta.name, meta.mime);
    } catch (err) {
      statusTone = "err";
      statusText = (copy.statusFailed || "Download failed: {error}").replace("{error}", String(err?.message || err));
    } finally {
      busy = false;
      renderCard();
    }
  };

  renderCard();
  setInterval(() => {
    const ttlEl = document.getElementById("file-share-ttl-val");
    if (ttlEl) ttlEl.textContent = formatRemainingTtl(meta.expiresAt);
  }, 15_000);
}

void boot();
