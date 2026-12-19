"use strict";

const zlib = require("node:zlib");

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([lenBuf, combined, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function blendPixel(buf, idx, r, g, b, alpha) {
  const a = clamp01(alpha);
  if (a <= 0) return;
  const dstA = buf[idx + 3] / 255;
  const outA = a + dstA * (1 - a);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * a + buf[idx] * dstA * (1 - a)) / outA);
  buf[idx + 1] = Math.round((g * a + buf[idx + 1] * dstA * (1 - a)) / outA);
  buf[idx + 2] = Math.round((b * a + buf[idx + 2] * dstA * (1 - a)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function sdRoundedBox(px, py, cx, cy, halfW, halfH, radius) {
  const dx = Math.abs(px - cx) - (halfW - radius);
  const dy = Math.abs(py - cy) - (halfH - radius);
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - radius;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  const t = lenSq > 0 ? clamp01((wx * vx + wy * vy) / lenSq) : 0;
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

const STATUS_COLORS = {
  healthy: [16, 185, 129],
  partial: [245, 158, 11],
  error: [239, 68, 68],
  stopped: [148, 163, 184],
};

// Android adaptive icon, cropped to its visible 72 x 72 viewport.
const GOLD = [[232, 191, 104], [223, 176, 83], [206, 155, 57]];
const INK = [22, 19, 13];
const STROKE = 5.8;
const SEGMENTS = [[36, 39, 50, 53], [50, 53, 36, 67], [55, 70, 72, 70]];
const hex = (rgb) => "#" + Buffer.from(rgb).toString("hex");

function createAppIconSvg() {
  const lines = SEGMENTS.map(([x, y, u, v]) => `M${x} ${y}L${u} ${v}`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="18 18 72 72">
  <defs>
    <linearGradient id="gold" gradientUnits="userSpaceOnUse" x1="12" y1="6" x2="96" y2="102">
      <stop stop-color="${hex(GOLD[0])}"/>
      <stop offset=".52" stop-color="${hex(GOLD[1])}"/>
      <stop offset="1" stop-color="${hex(GOLD[2])}"/>
    </linearGradient>
  </defs>
  <rect x="18" y="18" width="72" height="72" rx="16" fill="url(#gold)"/>
  <path d="${lines}" fill="none" stroke="${hex(INK)}" stroke-width="${STROKE}" stroke-linecap="round"/>
</svg>
`;
}

function createAppIconRgba(size, status = null) {
  const rgba = Buffer.alloc(size * size * 4);
  const scale = size / 72;
  for (let y = 0; y < size; y += 1) {
    const py = 18 + (y + 0.5) / scale;
    for (let x = 0; x < size; x += 1) {
      const px = 18 + (x + 0.5) / scale;
      const alpha = clamp01(0.5 - sdRoundedBox(px, py, 54, 54, 36, 36, 16) * scale);
      if (!alpha) continue;
      const idx = (y * size + x) * 4;
      const t = clamp01(((px - 12) * 84 + (py - 6) * 96) / (84 * 84 + 96 * 96));
      const stop = t < 0.52 ? 0 : 1;
      const mix = stop ? (t - 0.52) / 0.48 : t / 0.52;
      let dist = Infinity;
      for (const segment of SEGMENTS) dist = Math.min(dist, sdSegment(px, py, ...segment));
      const ink = clamp01(0.5 - (dist - STROKE / 2) * scale);
      for (let c = 0; c < 3; c += 1) {
        const gold = GOLD[stop][c] * (1 - mix) + GOLD[stop + 1][c] * mix;
        rgba[idx + c] = Math.round(gold * (1 - ink) + INK[c] * ink);
      }
      rgba[idx + 3] = Math.round(alpha * 255);
    }
  }

  if (status && STATUS_COLORS[status]) {
    const [sr, sg, sb] = STATUS_COLORS[status];
    const dotCx = size * 0.85;
    const dotCy = size * 0.85;
    const dotR = Math.max(2, size * 0.12);
    const ringR = dotR + Math.max(1.1, size * 0.04);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const idx = (y * size + x) * 4;
        const dist = Math.hypot(x - dotCx, y - dotCy);
        const ringAlpha = clamp01(0.6 - (dist - ringR));
        if (ringAlpha > 0) {
          blendPixel(rgba, idx, 15, 23, 42, ringAlpha);
        }
        const dotAlpha = clamp01(0.6 - (dist - dotR));
        if (dotAlpha > 0) {
          blendPixel(rgba, idx, sr, sg, sb, dotAlpha);
        }
      }
    }
  }

  return rgba;
}

function createAppIconPng(size = 64, status = null) {
  return encodePngRgba(size, size, createAppIconRgba(size, status));
}

module.exports = { createAppIconPng, createAppIconRgba, createAppIconSvg };
