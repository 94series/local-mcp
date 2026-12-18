import { createReadStream } from "node:fs";

import { FILE_SHARE_CHUNK_BYTES } from "./file-share-store.js";

export const FILE_SHARE_FRAME_HEADER_BYTES = 12;
export const DEFAULT_BUFFERED_LOW_THRESHOLD = FILE_SHARE_CHUNK_BYTES; // 64 KB
export const DEFAULT_BUFFERED_HIGH_WATER = FILE_SHARE_CHUNK_BYTES * 4; // 256 KB
export const DEFAULT_DRAIN_TIMEOUT_MS = 10_000;

/**
 * Encode one binary file chunk frame:
 * [0..7]  BigUInt64BE byte offset in source file
 * [8..11] UInt32BE    payload length in bytes
 * [12..]  raw payload bytes
 */
export function encodeFileChunkFrame(offset, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const frame = Buffer.allocUnsafe(FILE_SHARE_FRAME_HEADER_BYTES + buf.length);
  frame.writeBigUInt64BE(BigInt(Math.max(0, Number(offset) || 0)), 0);
  frame.writeUInt32BE(buf.length >>> 0, 8);
  buf.copy(frame, FILE_SHARE_FRAME_HEADER_BYTES);
  return frame;
}

/**
 * Decode a binary file chunk frame produced by encodeFileChunkFrame.
 */
export function decodeFileChunkFrame(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length < FILE_SHARE_FRAME_HEADER_BYTES) {
    throw new Error("Truncated file chunk frame header.");
  }
  const offset = Number(buf.readBigUInt64BE(0));
  const length = buf.readUInt32BE(8);
  if (FILE_SHARE_FRAME_HEADER_BYTES + length > buf.length) {
    throw new Error("Truncated file chunk frame payload.");
  }
  return {
    offset,
    length,
    payload: buf.subarray(FILE_SHARE_FRAME_HEADER_BYTES, FILE_SHARE_FRAME_HEADER_BYTES + length),
  };
}

function isChannelOpen(channel) {
  if (!channel) return false;
  if (typeof channel.isOpen === "function") return Boolean(channel.isOpen());
  if (typeof channel.readyState === "string") return channel.readyState === "open";
  return !channel.closed;
}

function readChannelBufferedBytes(channel) {
  if (!channel) return 0;
  if (typeof channel.getBufferedBytes === "function") {
    return Math.max(0, Number(channel.getBufferedBytes()) || 0);
  }
  if (typeof channel.bufferedAmount === "number") {
    return Math.max(0, channel.bufferedAmount);
  }
  return 0;
}

function sendChannelJson(channel, obj) {
  if (!isChannelOpen(channel)) return false;
  if (typeof channel.sendJson === "function") {
    return Boolean(channel.sendJson(obj));
  }
  if (typeof channel.sendText === "function") {
    return Boolean(channel.sendText(JSON.stringify(obj)));
  }
  if (typeof channel.send === "function") {
    channel.send(JSON.stringify(obj));
    return true;
  }
  return false;
}

function sendChannelBinary(channel, buf) {
  if (!isChannelOpen(channel)) return false;
  if (typeof channel.sendBinary === "function") {
    return Boolean(channel.sendBinary(buf));
  }
  if (typeof channel.send === "function") {
    channel.send(buf);
    return true;
  }
  return false;
}

/**
 * Backpressure helper supporting both LocalMCP WebRtcDataChannelPeer and standard RTCDataChannel
 * (via bufferedAmountLowThreshold / bufferedamountlow).
 */
export function waitForChannelDrain(
  channel,
  lowWaterBytes = DEFAULT_BUFFERED_LOW_THRESHOLD,
  timeoutMs = DEFAULT_DRAIN_TIMEOUT_MS
) {
  if (!isChannelOpen(channel)) return Promise.resolve(false);
  const threshold = Math.max(0, Number(lowWaterBytes) || DEFAULT_BUFFERED_LOW_THRESHOLD);
  if (readChannelBufferedBytes(channel) <= threshold) return Promise.resolve(true);

  if (typeof channel.waitForDrain === "function") {
    return channel.waitForDrain(threshold, timeoutMs);
  }

  return new Promise((resolve) => {
    try {
      channel.bufferedAmountLowThreshold = threshold;
    } catch {}
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (typeof channel.removeEventListener === "function") {
        channel.removeEventListener("bufferedamountlow", onLow);
        channel.removeEventListener("close", onClosed);
      } else if (typeof channel.off === "function") {
        channel.off("bufferedamountlow", onLow);
        channel.off("close", onClosed);
      }
      resolve(ok);
    };
    const onLow = () => finish(isChannelOpen(channel));
    const onClosed = () => finish(false);
    const timer = setTimeout(() => {
      finish(isChannelOpen(channel) && readChannelBufferedBytes(channel) <= threshold * 2);
    }, Math.max(50, Number(timeoutMs) || DEFAULT_DRAIN_TIMEOUT_MS));
    timer.unref?.();

    if (typeof channel.addEventListener === "function") {
      channel.addEventListener("bufferedamountlow", onLow, { once: true });
      channel.addEventListener("close", onClosed, { once: true });
    } else if (typeof channel.once === "function") {
      channel.once("bufferedamountlow", onLow);
      channel.once("close", onClosed);
    } else {
      const prev = channel.onbufferedamountlow;
      channel.onbufferedamountlow = (...args) => {
        if (typeof prev === "function") prev(...args);
        onLow();
      };
    }
  });
}

/**
 * Stream a local file (from any byte offset, with optional length slice) over a WebRTC DataChannel
 * in 64 KB binary chunks with bufferedAmountLowThreshold backpressure control.
 */
export async function streamFileOverDataChannel({
  filePath,
  size,
  token,
  name,
  mime,
  sha256,
  offset = 0,
  length = null,
  channel,
  chunkBytes = FILE_SHARE_CHUNK_BYTES,
  highWaterBytes = DEFAULT_BUFFERED_HIGH_WATER,
  lowWaterBytes = DEFAULT_BUFFERED_LOW_THRESHOLD,
  drainTimeoutMs = DEFAULT_DRAIN_TIMEOUT_MS,
  signal = null,
  onProgress = null,
} = {}) {
  const totalSize = Math.max(0, Number(size) || 0);
  const startOffset = Math.min(totalSize, Math.max(0, Math.floor(Number(offset) || 0)));
  const maxRemaining = totalSize - startOffset;
  const requestedLen =
    length !== null && length !== undefined && Number.isFinite(Number(length)) && Number(length) >= 0
      ? Math.min(maxRemaining, Math.floor(Number(length)))
      : maxRemaining;
  const chunkSize = Math.max(1024, Math.min(256 * 1024, Math.floor(Number(chunkBytes) || FILE_SHARE_CHUNK_BYTES)));
  const highWater = Math.max(chunkSize, Number(highWaterBytes) || DEFAULT_BUFFERED_HIGH_WATER);
  const lowWater = Math.max(1024, Math.min(highWater, Number(lowWaterBytes) || DEFAULT_BUFFERED_LOW_THRESHOLD));

  if (!isChannelOpen(channel)) {
    throw new Error("DataChannel is not open.");
  }

  try {
    if ("bufferedAmountLowThreshold" in channel) {
      channel.bufferedAmountLowThreshold = lowWater;
    }
  } catch {}

  sendChannelJson(channel, {
    type: "file_meta",
    token,
    name,
    size: totalSize,
    mime,
    sha256,
    offset: startOffset,
    length: requestedLen,
    chunkSize,
  });

  if (requestedLen === 0) {
    sendChannelJson(channel, {
      type: "file_done",
      token,
      offset: startOffset,
      totalSent: 0,
      sha256,
    });
    return { ok: true, offset: startOffset, bytesSent: 0, chunksSent: 0, backpressureWaits: 0 };
  }

  const endInclusive = startOffset + requestedLen - 1;
  let cursor = startOffset;
  let bytesSent = 0;
  let chunksSent = 0;
  let backpressureWaits = 0;

  const rs = createReadStream(filePath, {
    start: startOffset,
    end: endInclusive,
    highWaterMark: chunkSize,
  });

  const onAbort = () => {
    try {
      rs.destroy(new Error("Transfer aborted"));
    } catch {}
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      throw new Error("Transfer aborted");
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    for await (const rawChunk of rs) {
      if (signal?.aborted || !isChannelOpen(channel)) {
        throw new Error(signal?.aborted ? "Transfer aborted" : "DataChannel closed mid-transfer");
      }
      let pos = 0;
      while (pos < rawChunk.length) {
        if (signal?.aborted || !isChannelOpen(channel)) {
          throw new Error(signal?.aborted ? "Transfer aborted" : "DataChannel closed mid-transfer");
        }
        if (readChannelBufferedBytes(channel) >= highWater) {
          backpressureWaits += 1;
          const drained = await waitForChannelDrain(channel, lowWater, drainTimeoutMs);
          if (!drained || signal?.aborted || !isChannelOpen(channel)) {
            throw new Error("DataChannel backpressure drain interrupted");
          }
        }
        const sliceEnd = Math.min(rawChunk.length, pos + chunkSize);
        const slice = rawChunk.subarray(pos, sliceEnd);
        const frame = encodeFileChunkFrame(cursor, slice);
        const ok = sendChannelBinary(channel, frame);
        if (!ok) {
          throw new Error("DataChannel send failed");
        }
        cursor += slice.length;
        bytesSent += slice.length;
        chunksSent += 1;
        pos = sliceEnd;
        onProgress?.({ offset: cursor, bytesSent, totalBytes: requestedLen, chunksSent });
      }
    }

    if (readChannelBufferedBytes(channel) > 0 && isChannelOpen(channel)) {
      await waitForChannelDrain(channel, 0, drainTimeoutMs).catch(() => {});
    }

    if (!isChannelOpen(channel)) {
      throw new Error("DataChannel closed before completion");
    }

    sendChannelJson(channel, {
      type: "file_done",
      token,
      offset: cursor,
      totalSent: bytesSent,
      sha256,
    });

    return { ok: true, offset: cursor, bytesSent, chunksSent, backpressureWaits };
  } finally {
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
    try {
      rs.destroy();
    } catch {}
  }
}

/**
 * Attach capability-token-scoped P2P file transfer handlers to a WebRtcDataChannelPeer.
 * The peer can ONLY pull the single file bound to `token` — no other routes or files are exposed.
 */
export function createScopedFileShareP2pHandler({
  token,
  fileShareStore,
  onTransportUsed = null,
} = {}) {
  let activeAbort = null;

  function abortActive() {
    if (activeAbort) {
      try {
        activeAbort.abort();
      } catch {}
      activeAbort = null;
    }
  }

  async function handleMessage(peer, { data, isBinary }) {
    if (isBinary) return;
    let msg;
    try {
      msg = JSON.parse(String(data || ""));
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "file_abort") {
      abortActive();
      return;
    }

    if (msg.type === "p2p_ping") {
      peer.sendJson({ type: "p2p_pong", seq: msg.seq ?? 0, ts: Date.now() });
      return;
    }

    if (msg.type !== "file_pull") return;

    if (msg.token && String(msg.token) !== String(token)) {
      peer.sendJson({ type: "file_error", code: "TOKEN_MISMATCH", error: "Token scope mismatch." });
      return;
    }

    abortActive();
    const controller = new AbortController();
    activeAbort = controller;

    const dlId = String(msg.dlId || "").trim();
    const offset = Math.max(0, Math.floor(Number(msg.offset) || 0));
    const length = msg.length !== undefined && msg.length !== null ? Math.max(0, Math.floor(Number(msg.length))) : null;

    const opened = await fileShareStore.openForTransfer(token, {
      transport: "p2p",
      dlId,
      countDownload: true,
    });
    if (!opened.ok) {
      peer.sendJson({
        type: "file_error",
        code: opened.reason === "exhausted" ? "FILE_SHARE_EXHAUSTED" : "FILE_SHARE_UNAVAILABLE",
        error: "File share is unavailable, expired, or reached max downloads.",
      });
      return;
    }
    onTransportUsed?.("p2p", opened.meta);

    try {
      await streamFileOverDataChannel({
        filePath: opened.filePath,
        size: opened.meta.size,
        token,
        name: opened.meta.name,
        mime: opened.meta.mime,
        sha256: opened.meta.sha256,
        offset,
        length,
        channel: peer,
        signal: controller.signal,
      });
    } catch (err) {
      if (!controller.signal.aborted && peer.isOpen()) {
        peer.sendJson({
          type: "file_error",
          code: "STREAM_ERROR",
          error: String(err?.message || "Failed to stream file over P2P."),
        });
      }
    } finally {
      if (activeAbort === controller) {
        activeAbort = null;
      }
    }
  }

  return {
    handleMessage,
    abortActive,
  };
}
