// Three-layer P2P-first file download transport controller for /f/<token>.
// Layer 1: LAN direct HTTP Range (http://<lan-ip>:<port>)
// Layer 2: Existing WebRTC RTCDataChannel (64 KB binary chunks, bufferedAmountLowThreshold, offset resume)
// Layer 3: Tunnel HTTP Range fallback (seamlessly resumes from received offset)
// V2 hook: Service Worker 206 Partial Content Range interception (createSwRangeBridge)
// V3 hook: Edge offload presigned URL (resolveEdgeOffloadUrl)

export const FILE_SHARE_CHUNK_BYTES = 65536;
export const FILE_SHARE_FRAME_HEADER_BYTES = 12;
export const DEFAULT_LAN_PROBE_TIMEOUT_MS = 1200;
export const DEFAULT_P2P_HANDSHAKE_TIMEOUT_MS = 6500;
export const DEFAULT_P2P_STALL_TIMEOUT_MS = 10_000;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256FallbackHex(bytes) {
  const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const len = src.length;
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const padLen = ((len + 9 + 63) & ~63);
  const padded = new Uint8Array(padLen);
  padded.set(src, 0);
  padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padLen - 8, bitLenHi, false);
  dv.setUint32(padLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = dv.getUint32(off + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, "0"))
    .join("");
}

/**
 * Compute lowercase hex SHA-256 digest of a Uint8Array (uses WebCrypto when available,
 * with a deterministic pure-JS fallback for non-HTTPS LAN origins).
 */
export async function sha256Hex(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (typeof globalThis.crypto?.subtle?.digest === "function") {
    try {
      const digest = await globalThis.crypto.subtle.digest("SHA-256", u8);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    } catch {
      // Fallback to pure-JS SHA-256
    }
  }
  return sha256FallbackHex(u8);
}

/**
 * Decode one binary file chunk frame received over RTCDataChannel (binaryType = 'arraybuffer').
 */
export function decodeFileChunkFrame(raw) {
  const u8 =
    raw instanceof Uint8Array
      ? raw
      : raw instanceof ArrayBuffer
        ? new Uint8Array(raw)
        : ArrayBuffer.isView(raw)
          ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
          : new Uint8Array(0);
  if (u8.byteLength < FILE_SHARE_FRAME_HEADER_BYTES) {
    throw new Error("Truncated binary chunk frame header");
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const hi = dv.getUint32(0, false);
  const lo = dv.getUint32(4, false);
  const offset = hi * 0x100000000 + lo;
  const length = dv.getUint32(8, false);
  if (FILE_SHARE_FRAME_HEADER_BYTES + length > u8.byteLength) {
    throw new Error("Truncated binary chunk frame payload");
  }
  return {
    offset,
    length,
    payload: u8.subarray(FILE_SHARE_FRAME_HEADER_BYTES, FILE_SHARE_FRAME_HEADER_BYTES + length),
  };
}

export function concatChunks(chunks, expectedTotal = 0) {
  let total = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    total += chunks[i].byteLength;
  }
  const out = new Uint8Array(expectedTotal > 0 ? Math.min(total, expectedTotal) : total);
  let pos = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    const c = chunks[i];
    if (pos + c.byteLength > out.byteLength) {
      out.set(c.subarray(0, out.byteLength - pos), pos);
      break;
    }
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

export function isLocalOrLanHostname(hostname) {
  const h = String(hostname || "").trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (!h) return false;
  if (h === "localhost" || h === "::1" || h.startsWith("127.")) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split(".").map((n) => Number(n));
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
  }
  return h.endsWith(".local");
}

function makeDownloadId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `dl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function withTimeoutSignal(timeoutMs, parentSignal) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("timeout")), Math.max(100, timeoutMs));
  const onParentAbort = () => ac.abort(parentSignal?.reason || new Error("aborted"));
  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  return {
    signal: ac.signal,
    cleanup() {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort);
    },
  };
}

/**
 * Layer 1 probe: race candidate LAN direct URLs using HEAD and pick the fastest reachable one.
 */
export async function probeLanCandidates(
  lanUrls = [],
  { fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_LAN_PROBE_TIMEOUT_MS, pageProtocol = "", signal = null } = {}
) {
  const list = Array.isArray(lanUrls) ? lanUrls.filter((u) => typeof u === "string" && u.trim()) : [];
  if (list.length === 0 || typeof fetchImpl !== "function") return null;

  // Mixed-content guard: browsers block http:// LAN fetch from https:// pages unless loopback.
  const isHttpsPage = String(pageProtocol || "").toLowerCase() === "https:";
  const filtered = list.filter((rawUrl) => {
    try {
      const u = new URL(rawUrl);
      if (isHttpsPage && u.protocol === "http:" && u.hostname !== "127.0.0.1" && u.hostname !== "localhost") {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  });
  if (filtered.length === 0) return null;

  const probes = filtered.map(async (url) => {
    const t = withTimeoutSignal(timeoutMs, signal);
    try {
      const res = await fetchImpl(url, {
        method: "HEAD",
        mode: "cors",
        cache: "no-store",
        signal: t.signal,
      });
      if (res && res.ok) {
        return url;
      }
      throw new Error(`LAN probe status ${res?.status || 0}`);
    } finally {
      t.cleanup();
    }
  });

  try {
    return await Promise.any(probes);
  } catch {
    return null;
  }
}

/**
 * HTTP Range download helper used by both Layer 1 (LAN direct) and Layer 3 (Tunnel fallback).
 * Supports resuming from any byte offset via `Range: bytes=<startOffset>-`.
 */
export async function downloadViaHttpRange({
  url,
  startOffset = 0,
  totalSize = 0,
  dlId = "",
  transport = "tunnel",
  fetchImpl = globalThis.fetch,
  signal = null,
  chunkBuffers = [],
  onProgress = null,
} = {}) {
  const headers = {};
  if (dlId) headers["X-File-Share-Download-Id"] = dlId;
  const offset = Math.max(0, Math.floor(Number(startOffset) || 0));
  if (offset > 0) {
    headers.Range = `bytes=${offset}-`;
  }

  const res = await fetchImpl(url, {
    method: "GET",
    headers,
    cache: "no-store",
    signal,
  });

  if (!res || (res.status !== 200 && res.status !== 206)) {
    const err = new Error(`HTTP ${transport} download failed with status ${res?.status || 0}`);
    err.statusCode = res?.status || 0;
    throw err;
  }

  let received = offset;
  if (offset > 0 && res.status === 200) {
    // Server ignored Range and sent full file; reset chunks to avoid duplicating prefix.
    chunkBuffers.length = 0;
    received = 0;
  }

  const reader = res.body?.getReader?.();
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        const copy = value instanceof Uint8Array ? value : new Uint8Array(value);
        chunkBuffers.push(copy);
        received += copy.byteLength;
        onProgress?.({ received, total: totalSize || received, transport });
      }
    }
  } else {
    const ab = await res.arrayBuffer();
    const u8 = new Uint8Array(ab);
    if (u8.byteLength > 0) {
      chunkBuffers.push(u8);
      received += u8.byteLength;
      onProgress?.({ received, total: totalSize || received, transport });
    }
  }

  return {
    completed: totalSize > 0 ? received >= totalSize : true,
    nextOffset: received,
    transport,
  };
}

/**
 * Layer 2: download file over existing WebRTC RTCDataChannel in 64 KB binary chunks,
 * with offset resume on mid-stream disconnect.
 */
export async function downloadViaWebRtcP2p({
  token,
  signalUrl,
  iceServers = [],
  startOffset = 0,
  totalSize = 0,
  dlId = "",
  rtcPeerConnectionCtor = globalThis.RTCPeerConnection,
  fetchImpl = globalThis.fetch,
  handshakeTimeoutMs = DEFAULT_P2P_HANDSHAKE_TIMEOUT_MS,
  stallTimeoutMs = DEFAULT_P2P_STALL_TIMEOUT_MS,
  maxReconnects = 1,
  signal = null,
  chunkBuffers = [],
  onProgress = null,
  onPhase = null,
} = {}) {
  if (typeof rtcPeerConnectionCtor !== "function") {
    return { completed: false, nextOffset: startOffset, reason: "webrtc_unavailable" };
  }

  let currentOffset = Math.max(0, Math.floor(Number(startOffset) || 0));
  let attempts = 0;
  let lastReason = "p2p_failed";

  while (attempts <= maxReconnects) {
    if (signal?.aborted) {
      throw new Error("Download aborted");
    }
    attempts += 1;
    onPhase?.({ transport: "p2p", attempt: attempts, offset: currentOffset });

    const attemptResult = await new Promise((resolve) => {
      let settled = false;
      let peerId = "";
      let pc = null;
      let dc = null;
      let handshakeTimer = null;
      let stallTimer = null;
      const pendingLocalCandidates = [];

      const cleanup = (notifyClose = true) => {
        if (handshakeTimer) clearTimeout(handshakeTimer);
        if (stallTimer) clearTimeout(stallTimer);
        handshakeTimer = null;
        stallTimer = null;
        if (signal) signal.removeEventListener("abort", onAbort);
        try {
          dc?.close?.();
        } catch {}
        try {
          pc?.close?.();
        } catch {}
        if (notifyClose && peerId && typeof fetchImpl === "function") {
          void fetchImpl(signalUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "close", peerId }),
          }).catch(() => {});
        }
      };

      const finish = (result, notifyClose = true) => {
        if (settled) return;
        settled = true;
        cleanup(notifyClose);
        resolve(result);
      };

      const armStallTimer = () => {
        if (stallTimer) clearTimeout(stallTimer);
        stallTimer = setTimeout(() => {
          finish({ completed: false, nextOffset: currentOffset, reason: "p2p_stall_timeout" });
        }, Math.max(1000, stallTimeoutMs));
      };

      const onAbort = () => {
        finish({ completed: false, nextOffset: currentOffset, reason: "aborted", aborted: true });
      };
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener("abort", onAbort, { once: true });
      }

      handshakeTimer = setTimeout(() => {
        finish({ completed: false, nextOffset: currentOffset, reason: "p2p_handshake_timeout" });
      }, Math.max(1000, handshakeTimeoutMs));

      const sendCandidate = (candStr) => {
        if (!candStr || typeof fetchImpl !== "function") return;
        if (!peerId) {
          pendingLocalCandidates.push(candStr);
          return;
        }
        void fetchImpl(signalUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "candidate", peerId, candidate: candStr }),
        }).catch(() => {});
      };

      try {
        pc = new rtcPeerConnectionCtor({
          iceServers: Array.isArray(iceServers) ? iceServers : [],
        });
        dc = pc.createDataChannel("lmcp-file", { ordered: true });
        dc.binaryType = "arraybuffer";
        try {
          dc.bufferedAmountLowThreshold = FILE_SHARE_CHUNK_BYTES;
        } catch {}
      } catch (err) {
        finish({ completed: false, nextOffset: currentOffset, reason: String(err?.message || "pc_init_error") }, false);
        return;
      }

      pc.onicecandidate = (ev) => {
        const cand = ev?.candidate?.candidate || "";
        if (cand) sendCandidate(cand);
      };
      pc.onconnectionstatechange = () => {
        const st = String(pc?.connectionState || "");
        if (st === "failed" || st === "closed") {
          finish({ completed: false, nextOffset: currentOffset, reason: `pc_${st}` });
        }
      };

      dc.onopen = () => {
        if (handshakeTimer) {
          clearTimeout(handshakeTimer);
          handshakeTimer = null;
        }
        armStallTimer();
        try {
          dc.send(
            JSON.stringify({
              type: "file_pull",
              token,
              offset: currentOffset,
              dlId,
            })
          );
        } catch (err) {
          finish({ completed: false, nextOffset: currentOffset, reason: String(err?.message || "dc_send_error") });
        }
      };

      dc.onerror = () => {
        finish({ completed: false, nextOffset: currentOffset, reason: "dc_error" });
      };

      dc.onclose = () => {
        if (!settled) {
          finish({ completed: false, nextOffset: currentOffset, reason: "dc_closed" }, false);
        }
      };

      dc.onmessage = (ev) => {
        if (settled) return;
        armStallTimer();
        const raw = ev?.data;
        if (typeof raw === "string") {
          let msg;
          try {
            msg = JSON.parse(raw);
          } catch {
            return;
          }
          if (msg?.type === "file_error") {
            finish({
              completed: false,
              nextOffset: currentOffset,
              reason: msg.code || "file_error",
              fatal: msg.code === "FILE_SHARE_EXHAUSTED" || msg.code === "FILE_SHARE_UNAVAILABLE",
            });
            return;
          }
          if (msg?.type === "file_done") {
            const doneOk = totalSize <= 0 || currentOffset >= totalSize;
            finish({
              completed: doneOk,
              nextOffset: currentOffset,
              reason: doneOk ? "ok" : "incomplete_eof",
              serverSha256: String(msg.sha256 || ""),
            });
            return;
          }
          return;
        }

        // Binary chunk frame (ArrayBuffer / Uint8Array)
        try {
          const frame = decodeFileChunkFrame(raw);
          if (frame.offset === currentOffset) {
            if (frame.length > 0) {
              // Copy slice out of ArrayBuffer in case underlying buffer is reused
              const copy = new Uint8Array(frame.length);
              copy.set(frame.payload);
              chunkBuffers.push(copy);
              currentOffset += frame.length;
              onProgress?.({ received: currentOffset, total: totalSize || currentOffset, transport: "p2p" });
            }
          } else if (frame.offset < currentOffset && frame.offset + frame.length > currentOffset) {
            // Overlapping resumed chunk: keep only unseen suffix
            const skip = currentOffset - frame.offset;
            const suffixLen = frame.length - skip;
            const copy = new Uint8Array(suffixLen);
            copy.set(frame.payload.subarray(skip));
            chunkBuffers.push(copy);
            currentOffset += suffixLen;
            onProgress?.({ received: currentOffset, total: totalSize || currentOffset, transport: "p2p" });
          } else if (frame.offset > currentOffset) {
            // Gap detected; abort this attempt to resume cleanly from currentOffset
            finish({ completed: false, nextOffset: currentOffset, reason: "offset_gap" });
          }
        } catch (err) {
          finish({ completed: false, nextOffset: currentOffset, reason: String(err?.message || "frame_decode_error") });
        }
      };

      void (async () => {
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          const res = await fetchImpl(signalUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "offer",
              sdp: pc.localDescription?.sdp || offer.sdp,
            }),
            signal,
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data?.ok || !data?.sdp) {
            finish({
              completed: false,
              nextOffset: currentOffset,
              reason: data?.code || `signal_http_${res.status}`,
              fatal: res.status === 404 || res.status === 410,
            }, false);
            return;
          }
          peerId = String(data.peerId || "");
          await pc.setRemoteDescription({ type: "answer", sdp: data.sdp });
          if (Array.isArray(data.candidates)) {
            for (const c of data.candidates) {
              if (c) {
                try {
                  await pc.addIceCandidate({ candidate: c, sdpMid: "0", sdpMLineIndex: 0 });
                } catch {}
              }
            }
          }
          while (pendingLocalCandidates.length > 0) {
            sendCandidate(pendingLocalCandidates.shift());
          }
        } catch (err) {
          finish({ completed: false, nextOffset: currentOffset, reason: String(err?.message || "offer_error") });
        }
      })();
    });

    if (attemptResult.aborted) {
      throw new Error("Download aborted");
    }
    if (attemptResult.completed) {
      return {
        completed: true,
        nextOffset: attemptResult.nextOffset,
        transport: "p2p",
        attempts,
      };
    }
    lastReason = attemptResult.reason || "p2p_failed";
    if (attemptResult.fatal) {
      const err = new Error(lastReason);
      err.fatal = true;
      throw err;
    }
    // Continue loop to resume from currentOffset if reconnect budget remains
  }

  return {
    completed: false,
    nextOffset: currentOffset,
    reason: lastReason,
    attempts,
  };
}

/**
 * V3 extension point: resolve optional R2 / EdgeOne presigned offload URL from share metadata.
 */
export function resolveEdgeOffloadUrl(meta) {
  const edge = meta?.extensions?.edgeOffload;
  if (edge?.enabled && typeof edge.presignedUrl === "string" && edge.presignedUrl.trim()) {
    return edge.presignedUrl.trim();
  }
  return null;
}

/**
 * V2 extension point: declarative Service Worker 206 Partial Content Range bridge contract
 * for streaming <video> seek and multi-GB downloads without buffering full files in RAM.
 */
export function createSwRangeBridge({ token, meta, fetchRange } = {}) {
  return {
    version: "v2-hook",
    token: String(token || ""),
    chunkSize: meta?.extensions?.rangeStream?.chunkSize || FILE_SHARE_CHUNK_BYTES,
    scope: meta?.extensions?.rangeStream?.swRangeScope || `/f/${encodeURIComponent(String(token || ""))}`,
    supported: Boolean(meta?.extensions?.rangeStream?.supported !== false),
    async readRange(start, end) {
      if (typeof fetchRange !== "function") {
        throw new Error("V2 Service Worker Range fetcher not mounted.");
      }
      return fetchRange({ token, start, end });
    },
  };
}

/**
 * Master three-layer transport racer:
 * 1) LAN direct HTTP Range (fastest when on same LAN or already opened via LAN IP)
 * 2) Existing WebRTC RTCDataChannel P2P (64 KB binary chunks + offset resume)
 * 3) Tunnel HTTP Range fallback (seamlessly resumes from any offset already received!)
 * Verifies final SHA-256 against meta.sha256 before returning.
 */
export async function downloadSharedFile({
  meta,
  token,
  origin = "",
  pageProtocol = "",
  pageHostname = "",
  signalUrl = "",
  tunnelUrl = "",
  lanUrls = null,
  iceServers = [],
  fetchImpl = globalThis.fetch,
  rtcPeerConnectionCtor = globalThis.RTCPeerConnection,
  lanProbeTimeoutMs = DEFAULT_LAN_PROBE_TIMEOUT_MS,
  p2pHandshakeTimeoutMs = DEFAULT_P2P_HANDSHAKE_TIMEOUT_MS,
  p2pStallTimeoutMs = DEFAULT_P2P_STALL_TIMEOUT_MS,
  maxP2pReconnects = 1,
  verifySha256 = true,
  signal = null,
  onTransportChange = null,
  onProgress = null,
} = {}) {
  const cleanToken = encodeURIComponent(String(token || meta?.token || ""));
  const baseOrigin = String(origin || "").replace(/\/+$/, "");
  const resolvedSignalUrl = signalUrl || `${baseOrigin}/api/file-share/${cleanToken}/webrtc/signal`;
  const resolvedTunnelUrl = tunnelUrl || `${baseOrigin}/api/file-share/${cleanToken}/download?via=tunnel`;
  const candidateLanUrls = Array.isArray(lanUrls) ? lanUrls : Array.isArray(meta?.lanUrls) ? meta.lanUrls : [];
  const totalSize = Math.max(0, Number(meta?.size || 0));
  const dlId = makeDownloadId();

  const chunkBuffers = [];
  let receivedOffset = 0;
  let activeTransport = "";
  let fallbackUsed = false;
  let resumedFromOffset = 0;

  // V3 optional edge offload hook (inactive by default in V1)
  const edgeUrl = resolveEdgeOffloadUrl(meta);
  if (edgeUrl) {
    try {
      onTransportChange?.({ transport: "edge", phase: "downloading" });
      const edgeRes = await downloadViaHttpRange({
        url: edgeUrl,
        startOffset: 0,
        totalSize,
        dlId,
        transport: "edge",
        fetchImpl,
        signal,
        chunkBuffers,
        onProgress,
      });
      if (edgeRes.completed) {
        activeTransport = "edge";
        receivedOffset = edgeRes.nextOffset;
      }
    } catch {
      // Fall through cleanly to LAN -> P2P -> Tunnel
    }
  }

  // Layer 1: LAN direct HTTP Range
  if (!activeTransport) {
    onTransportChange?.({ transport: "lan", phase: "probing" });
    let lanWinnerUrl = null;
    if (isLocalOrLanHostname(pageHostname) && baseOrigin) {
      lanWinnerUrl = `${baseOrigin}/api/file-share/${cleanToken}/download?via=lan`;
    } else if (candidateLanUrls.length > 0) {
      lanWinnerUrl = await probeLanCandidates(candidateLanUrls, {
        fetchImpl,
        timeoutMs: lanProbeTimeoutMs,
        pageProtocol,
        signal,
      });
    }

    if (lanWinnerUrl) {
      try {
        onTransportChange?.({ transport: "lan", phase: "downloading" });
        const lanRes = await downloadViaHttpRange({
          url: lanWinnerUrl,
          startOffset: receivedOffset,
          totalSize,
          dlId,
          transport: "lan",
          fetchImpl,
          signal,
          chunkBuffers,
          onProgress,
        });
        receivedOffset = lanRes.nextOffset;
        if (lanRes.completed) {
          activeTransport = "lan";
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        resumedFromOffset = receivedOffset;
      }
    }
  }

  // Layer 2: Existing WebRTC RTCDataChannel P2P (64 KB binary chunks + offset resume)
  if (!activeTransport && typeof rtcPeerConnectionCtor === "function") {
    onTransportChange?.({ transport: "p2p", phase: "connecting" });
    const p2pRes = await downloadViaWebRtcP2p({
      token: String(token || meta?.token || ""),
      signalUrl: resolvedSignalUrl,
      iceServers: Array.isArray(iceServers) && iceServers.length > 0 ? iceServers : meta?.iceServers || [],
      startOffset: receivedOffset,
      totalSize,
      dlId,
      rtcPeerConnectionCtor,
      fetchImpl,
      handshakeTimeoutMs: p2pHandshakeTimeoutMs,
      stallTimeoutMs: p2pStallTimeoutMs,
      maxReconnects: maxP2pReconnects,
      signal,
      chunkBuffers,
      onProgress,
      onPhase: ({ offset }) => {
        onTransportChange?.({ transport: "p2p", phase: offset > 0 ? "resuming" : "downloading" });
      },
    });
    receivedOffset = p2pRes.nextOffset;
    if (p2pRes.completed) {
      activeTransport = "p2p";
    } else {
      resumedFromOffset = receivedOffset;
    }
  }

  // Layer 3: Tunnel HTTP Range fallback (resumes seamlessly from receivedOffset)
  if (!activeTransport) {
    fallbackUsed = true;
    onTransportChange?.({
      transport: "tunnel",
      phase: receivedOffset > 0 ? "resuming" : "downloading",
    });
    const tunnelRes = await downloadViaHttpRange({
      url: resolvedTunnelUrl,
      startOffset: receivedOffset,
      totalSize,
      dlId,
      transport: "tunnel",
      fetchImpl,
      signal,
      chunkBuffers,
      onProgress,
    });
    receivedOffset = tunnelRes.nextOffset;
    activeTransport = "tunnel";
  }

  const bytes = concatChunks(chunkBuffers, totalSize);
  let sha256 = "";
  let verified = false;
  if (verifySha256) {
    onTransportChange?.({ transport: activeTransport, phase: "verifying" });
    sha256 = await sha256Hex(bytes);
    const expectedSha = String(meta?.sha256 || "").trim().toLowerCase();
    if (expectedSha) {
      if (sha256 !== expectedSha) {
        const err = new Error(`SHA-256 checksum mismatch (expected ${expectedSha.slice(0, 12)}, got ${sha256.slice(0, 12)})`);
        err.code = "SHA256_MISMATCH";
        throw err;
      }
      verified = true;
    }
  }

  onTransportChange?.({ transport: activeTransport, phase: "done" });

  return {
    bytes,
    sha256,
    verified,
    transport: activeTransport,
    fallbackUsed,
    resumedFromOffset,
    dlId,
  };
}
