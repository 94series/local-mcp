import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import dgram from "node:dgram";
import { readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";

const PCP_VERSION = 2;
const PCP_OPCODE_MAP = 1;
const PCP_PROTO_UDP = 17;
const PCP_PROTO_TCP = 6;
const NATPMP_VERSION = 0;
const NATPMP_OP_EXTERNAL_ADDR = 0;
const NATPMP_OP_MAP_UDP = 1;
const NATPMP_OP_MAP_TCP = 2;
const NATPMP_PORT = 5351;
const SSDP_ADDR = "239.255.255.250";
const SSDP_PORT = 1900;

const CACHE_TTL_ACTIVE_MS = 10 * 60 * 1000;
const CACHE_TTL_NONE_MS = 5 * 60 * 1000;
const GATEWAY_CACHE_TTL_MS = 30 * 1000;

const VIRTUAL_IFACE_RE =
  /(?:^|\b)(?:utun|tun|tap|clash|mihomo|meta|sing-box|wintun|tailscale|zerotier|easytier|wireguard|wg\d*|docker|vethernet|wsl|hyper-v|vmware|vmnet|vbox|loopback)/i;

let cachedGateway = null;
const cachedCapabilities = new Map();

export function clearPortMapperCache() {
  cachedGateway = null;
  cachedCapabilities.clear();
}

export function isPrivateOrCgnatIpv4(raw) {
  const ip = String(raw || "").trim();
  if (!net.isIPv4(ip)) return true;
  const [a, b] = ip.split(".").map((n) => Number(n));
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // RFC 6598 CGNAT
  if (a === 169 && b === 254) return true; // APIPA
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // RFC 2544 / Clash Fake-IP
  if (a >= 224) return true; // Multicast / reserved
  return false;
}

export function isPrivateLanIpv4Only(raw) {
  const ip = String(raw || "").trim();
  if (!net.isIPv4(ip)) return false;
  const [a, b] = ip.split(".").map((n) => Number(n));
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

export function isPublicRoutableIpv4(raw) {
  const ip = String(raw || "").trim();
  return net.isIPv4(ip) && !isPrivateOrCgnatIpv4(ip);
}

function ipv4ToMapped16(ip) {
  const buf = Buffer.alloc(16);
  if (!net.isIPv4(ip)) return buf;
  buf[10] = 0xff;
  buf[11] = 0xff;
  const parts = ip.split(".").map((n) => Number(n));
  for (let i = 0; i < 4; i += 1) {
    buf[12 + i] = parts[i] & 0xff;
  }
  return buf;
}

function mapped16ToIpv4(buf, offset = 0) {
  if (!Buffer.isBuffer(buf) || buf.length < offset + 16) return "";
  for (let i = 0; i < 10; i += 1) {
    if (buf[offset + i] !== 0) return "";
  }
  if (buf[offset + 10] !== 0xff || buf[offset + 11] !== 0xff) return "";
  return `${buf[offset + 12]}.${buf[offset + 13]}.${buf[offset + 14]}.${buf[offset + 15]}`;
}

export function encodePcpMapRequest({
  clientIp,
  internalPort,
  suggestedExternalPort = 0,
  lifetimeSec = 3600,
  nonce = randomBytes(12),
  protocol = "udp",
}) {
  const pkt = Buffer.alloc(60);
  pkt[0] = PCP_VERSION;
  pkt[1] = PCP_OPCODE_MAP;
  pkt.writeUInt32BE(Math.max(0, Number(lifetimeSec) || 0) >>> 0, 4);
  ipv4ToMapped16(clientIp).copy(pkt, 8);
  const nonceBuf = Buffer.isBuffer(nonce) && nonce.length === 12 ? nonce : randomBytes(12);
  nonceBuf.copy(pkt, 24);
  pkt[36] = String(protocol || "udp").toLowerCase() === "tcp" ? PCP_PROTO_TCP : PCP_PROTO_UDP;
  pkt.writeUInt16BE(Number(internalPort) & 0xffff, 40);
  pkt.writeUInt16BE(Number(suggestedExternalPort || 0) & 0xffff, 42);
  ipv4ToMapped16("0.0.0.0").copy(pkt, 44);
  return { packet: pkt, nonce: nonceBuf };
}

export function parsePcpMapResponse(buf, expectedNonce = null) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  const version = buf[0];
  const rAndOp = buf[1];
  if (version !== PCP_VERSION || (rAndOp & 0x80) === 0) return null;
  const opcode = rAndOp & 0x7f;
  const resultCode = buf[3];
  const lifetimeSec = buf.readUInt32BE(4);
  const epoch = buf.readUInt32BE(8);
  if (resultCode !== 0 || buf.length < 60 || opcode !== PCP_OPCODE_MAP) {
    return { ok: false, version, opcode, resultCode, lifetimeSec, epoch };
  }
  const nonce = buf.subarray(24, 36);
  if (expectedNonce && Buffer.isBuffer(expectedNonce) && !nonce.equals(expectedNonce)) {
    return null;
  }
  const protocol = buf[36];
  const internalPort = buf.readUInt16BE(40);
  const externalPort = buf.readUInt16BE(42);
  const externalIp = mapped16ToIpv4(buf, 44);
  if (!externalIp || externalPort <= 0) {
    return { ok: false, version, opcode, resultCode: 255, lifetimeSec, epoch };
  }
  return {
    ok: true,
    version,
    opcode,
    resultCode: 0,
    lifetimeSec,
    epoch,
    protocol,
    internalPort,
    externalPort,
    externalIp,
    nonce: Buffer.from(nonce),
  };
}

export function encodeNatPmpExternalIpRequest() {
  return Buffer.from([NATPMP_VERSION, NATPMP_OP_EXTERNAL_ADDR]);
}

export function parseNatPmpExternalIpResponse(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] !== NATPMP_VERSION || buf[1] !== (0x80 | NATPMP_OP_EXTERNAL_ADDR)) return null;
  const resultCode = buf.readUInt16BE(2);
  const epoch = buf.readUInt32BE(4);
  const externalIp = `${buf[8]}.${buf[9]}.${buf[10]}.${buf[11]}`;
  return { ok: resultCode === 0 && net.isIPv4(externalIp), resultCode, epoch, externalIp };
}

export function encodeNatPmpMapRequest({
  internalPort,
  suggestedExternalPort = 0,
  lifetimeSec = 3600,
  protocol = "udp",
}) {
  const pkt = Buffer.alloc(12);
  pkt[0] = NATPMP_VERSION;
  pkt[1] = String(protocol || "udp").toLowerCase() === "tcp" ? NATPMP_OP_MAP_TCP : NATPMP_OP_MAP_UDP;
  pkt.writeUInt16BE(Number(internalPort) & 0xffff, 4);
  pkt.writeUInt16BE(Number(suggestedExternalPort || 0) & 0xffff, 6);
  pkt.writeUInt32BE(Math.max(0, Number(lifetimeSec) || 0) >>> 0, 8);
  return pkt;
}

export function parseNatPmpMapResponse(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return null;
  if (buf[0] !== NATPMP_VERSION) return null;
  if (buf[1] !== (0x80 | NATPMP_OP_MAP_UDP) && buf[1] !== (0x80 | NATPMP_OP_MAP_TCP)) return null;
  const resultCode = buf.readUInt16BE(2);
  const epoch = buf.readUInt32BE(4);
  const internalPort = buf.readUInt16BE(8);
  const externalPort = buf.readUInt16BE(10);
  const lifetimeSec = buf.readUInt32BE(12);
  return {
    ok: resultCode === 0 && externalPort > 0,
    resultCode,
    epoch,
    internalPort,
    externalPort,
    lifetimeSec,
  };
}

function getLocalPhysicalIpv4List() {
  const out = [];
  const seen = new Set();
  try {
    const ifaces = os.networkInterfaces();
    for (const [name, entries] of Object.entries(ifaces)) {
      if (!Array.isArray(entries) || VIRTUAL_IFACE_RE.test(String(name || ""))) continue;
      for (const info of entries) {
        if (!info || info.internal) continue;
        if (info.family !== "IPv4" && info.family !== 4) continue;
        const ip = String(info.address || "").trim();
        if (!net.isIPv4(ip) || seen.has(ip)) continue;
        if (ip.startsWith("127.") || ip.startsWith("169.254.") || ip.startsWith("198.18.") || ip.startsWith("198.19.")) {
          continue;
        }
        seen.add(ip);
        out.push({ name, ip });
      }
    }
  } catch {}
  return out;
}

export function detectDefaultGatewaySync({ force = false } = {}) {
  const now = Date.now();
  if (!force && cachedGateway && now - cachedGateway.at < GATEWAY_CACHE_TTL_MS) {
    return cachedGateway.value;
  }
  const localNics = getLocalPhysicalIpv4List();
  const localIpSet = new Set(localNics.map((n) => n.ip));
  let value = null;

  try {
    if (process.platform === "win32") {
      const out = execFileSync("route", ["print", "0.0.0.0"], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 1500,
      });
      const candidates = [];
      for (const line of String(out || "").split(/\r?\n/)) {
        const m = line.trim().match(/^0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+)/);
        if (!m) continue;
        const gw = m[1];
        const ifaceIp = m[2];
        const metric = Number(m[3]) || 9999;
        if (!net.isIPv4(gw) || !net.isIPv4(ifaceIp)) continue;
        if (ifaceIp.startsWith("198.18.") || ifaceIp.startsWith("198.19.") || gw.startsWith("198.18.")) continue;
        if (!localIpSet.has(ifaceIp)) continue;
        candidates.push({ gatewayIp: gw, localIp: ifaceIp, metric });
      }
      candidates.sort((a, b) => a.metric - b.metric);
      if (candidates.length > 0) {
        value = { gatewayIp: candidates[0].gatewayIp, localIp: candidates[0].localIp };
      }
    } else if (process.platform === "linux") {
      const text = readFileSync("/proc/net/route", "utf8");
      const candidates = [];
      for (const line of text.split(/\r?\n/).slice(1)) {
        const cols = line.trim().split(/\s+/);
        if (cols.length < 8) continue;
        const [iface, destHex, gwHex, flagsHex, , , metricStr] = cols;
        if (destHex !== "00000000" || VIRTUAL_IFACE_RE.test(iface)) continue;
        const flags = parseInt(flagsHex, 16);
        if ((flags & 0x3) !== 0x3) continue; // UP + GATEWAY
        const gwBytes = Buffer.from(gwHex.padStart(8, "0"), "hex");
        if (gwBytes.length !== 4) continue;
        const gw = `${gwBytes[3]}.${gwBytes[2]}.${gwBytes[1]}.${gwBytes[0]}`;
        const nic = localNics.find((n) => n.name === iface);
        if (!nic) continue;
        candidates.push({ gatewayIp: gw, localIp: nic.ip, metric: Number(metricStr) || 0 });
      }
      candidates.sort((a, b) => a.metric - b.metric);
      if (candidates.length > 0) {
        value = { gatewayIp: candidates[0].gatewayIp, localIp: candidates[0].localIp };
      }
    } else if (process.platform === "darwin") {
      const out = execFileSync("route", ["-n", "get", "default"], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 1500,
      });
      const gw = (String(out).match(/^\s*gateway:\s*(\d+\.\d+\.\d+\.\d+)/m) || [])[1] || "";
      const iface = (String(out).match(/^\s*interface:\s*(\S+)/m) || [])[1] || "";
      const nic = localNics.find((n) => n.name === iface) || localNics[0];
      if (net.isIPv4(gw) && nic && !VIRTUAL_IFACE_RE.test(iface)) {
        value = { gatewayIp: gw, localIp: nic.ip };
      }
    }
  } catch {
    value = null;
  }

  cachedGateway = { at: now, value };
  return value;
}

function isSafeLanControlUrl(rawUrl, allowedGatewayIp = "") {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:") return false;
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (!net.isIPv4(host)) return false;
    if (!isPrivateLanIpv4Only(host)) return false;
    if (allowedGatewayIp && net.isIPv4(allowedGatewayIp)) {
      const gwPrefix = allowedGatewayIp.split(".").slice(0, 3).join(".");
      const hostPrefix = host.split(".").slice(0, 3).join(".");
      if (host !== allowedGatewayIp && hostPrefix !== gwPrefix) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function parseUpnpDeviceDescription(xmlText, locationUrl, { allowedGatewayIp = "" } = {}) {
  const xml = String(xmlText || "");
  if (!xml || !isSafeLanControlUrl(locationUrl, allowedGatewayIp)) return null;
  const urlBaseMatch = xml.match(/<URLBase[^>]*>([^<]+)<\/URLBase>/i);
  const baseUrl = urlBaseMatch ? urlBaseMatch[1].trim() : locationUrl;

  const preferredTypes = [
    "urn:schemas-upnp-org:service:WANIPConnection:2",
    "urn:schemas-upnp-org:service:WANIPConnection:1",
    "urn:schemas-upnp-org:service:WANPPPConnection:1",
  ];
  const services = [];
  const serviceRegex = /<service\b[^>]*>([\s\S]*?)<\/service>/gi;
  let match;
  while ((match = serviceRegex.exec(xml)) !== null) {
    const block = match[1];
    const typeMatch = block.match(/<serviceType[^>]*>([^<]+)<\/serviceType>/i);
    const ctrlMatch = block.match(/<controlURL[^>]*>([^<]+)<\/controlURL>/i);
    if (!typeMatch || !ctrlMatch) continue;
    const serviceType = typeMatch[1].trim();
    const controlPath = ctrlMatch[1].trim();
    const rank = preferredTypes.indexOf(serviceType);
    if (rank === -1) continue;
    try {
      const controlUrl = new URL(controlPath, baseUrl).toString();
      if (!isSafeLanControlUrl(controlUrl, allowedGatewayIp)) continue;
      services.push({ rank, serviceType, controlUrl });
    } catch {}
  }
  services.sort((a, b) => a.rank - b.rank);
  return services[0] ? { serviceType: services[0].serviceType, controlUrl: services[0].controlUrl } : null;
}

function httpRequestText(urlStr, { method = "GET", headers = {}, body = "", timeoutMs = 1200 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (res) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      done({ ok: false, status: 0, body: "" });
      return;
    }
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port) || 80,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers,
        timeout: Math.max(250, timeoutMs),
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400) {
          res.resume();
          done({ ok: false, status: res.statusCode, body: "" });
          return;
        }
        const chunks = [];
        let total = 0;
        res.on("data", (chunk) => {
          total += chunk.length;
          if (total <= 256 * 1024) chunks.push(chunk);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          done({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode || 0, body: text });
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      done({ ok: false, status: 0, body: "" });
    });
    req.on("error", () => {
      done({ ok: false, status: 0, body: "" });
    });
    if (body) req.write(body);
    req.end();
  });
}

async function callUpnpSoap(controlUrl, serviceType, action, innerXml, timeoutMs = 1200) {
  const envelope =
    `<?xml version="1.0"?>` +
    `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">` +
    `<s:Body><u:${action} xmlns:u="${serviceType}">${innerXml}</u:${action}></s:Body></s:Envelope>`;
  const res = await httpRequestText(controlUrl, {
    method: "POST",
    headers: {
      "Content-Type": 'text/xml; charset="utf-8"',
      SOAPAction: `"${serviceType}#${action}"`,
      "Content-Length": String(Buffer.byteLength(envelope, "utf8")),
      Connection: "close",
    },
    body: envelope,
    timeoutMs,
  });
  const errCodeMatch = res.body.match(/<errorCode[^>]*>(\d+)<\/errorCode>/i);
  const errorCode = errCodeMatch ? Number(errCodeMatch[1]) : 0;
  return { ...res, errorCode };
}

function xmlEscape(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function discoverUpnpService({ localIp, gatewayIp, timeoutMs = 900 }) {
  const locations = await new Promise((resolve) => {
    const found = new Set();
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    let timer = null;
    const finish = () => {
      if (timer) clearTimeout(timer);
      try { sock.close(); } catch {}
      resolve(Array.from(found));
    };
    sock.on("error", () => finish());
    sock.on("message", (msg) => {
      const text = msg.toString("utf8");
      const m = text.match(/^LOCATION:\s*(\S+)/im);
      if (m && isSafeLanControlUrl(m[1].trim(), gatewayIp)) {
        found.add(m[1].trim());
      }
    });
    sock.bind(0, localIp, () => {
      try { sock.setMulticastInterface(localIp); } catch {}
      try { sock.setMulticastTTL(2); } catch {}
      const targets = [
        "urn:schemas-upnp-org:service:WANIPConnection:2",
        "urn:schemas-upnp-org:service:WANIPConnection:1",
        "urn:schemas-upnp-org:service:WANPPPConnection:1",
        "urn:schemas-upnp-org:device:InternetGatewayDevice:1",
      ];
      for (const st of targets) {
        const req = Buffer.from(
          `M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP_ADDR}:${SSDP_PORT}\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ${st}\r\n\r\n`
        );
        try {
          sock.send(req, SSDP_PORT, SSDP_ADDR);
        } catch {}
      }
      timer = setTimeout(finish, Math.max(250, timeoutMs));
      timer.unref?.();
    });
  });

  for (const loc of locations.slice(0, 4)) {
    const desc = await httpRequestText(loc, { timeoutMs: Math.max(400, timeoutMs) });
    if (!desc.ok || !desc.body) continue;
    const parsed = parseUpnpDeviceDescription(desc.body, loc, { allowedGatewayIp: gatewayIp });
    if (parsed) return parsed;
  }
  return null;
}

async function udpExchangeOnce({ localIp, targetIp, targetPort, packet, timeoutMs = 450, matchResponse }) {
  return await new Promise((resolve) => {
    const sock = dgram.createSocket("udp4");
    let timer = null;
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { sock.close(); } catch {}
      resolve(val);
    };
    sock.on("error", () => finish(null));
    sock.on("message", (msg, rinfo) => {
      if (rinfo.address !== targetIp) return;
      const parsed = matchResponse(msg);
      if (parsed) finish(parsed);
    });
    sock.bind(0, localIp, () => {
      try {
        sock.send(packet, targetPort, targetIp);
      } catch {
        finish(null);
        return;
      }
      timer = setTimeout(() => finish(null), Math.max(150, timeoutMs));
      timer.unref?.();
    });
  });
}

async function tryPcpMap({ localIp, gatewayIp, internalPort, leaseSec, timeoutMs }) {
  const { packet, nonce } = encodePcpMapRequest({
    clientIp: localIp,
    internalPort,
    suggestedExternalPort: internalPort,
    lifetimeSec: leaseSec,
    protocol: "udp",
  });
  const reply = await udpExchangeOnce({
    localIp,
    targetIp: gatewayIp,
    targetPort: NATPMP_PORT,
    packet,
    timeoutMs,
    matchResponse: (msg) => {
      if (msg.length >= 2 && msg[0] === NATPMP_VERSION) {
        return { unsupportedVersion: true };
      }
      return parsePcpMapResponse(msg, nonce);
    },
  });
  if (!reply || reply.unsupportedVersion || !reply.ok) {
    return { ok: false, fallbackNatPmp: Boolean(reply?.unsupportedVersion || reply?.resultCode === 1) };
  }
  let unmapped = false;
  return {
    ok: true,
    protocol: "pcp",
    externalIp: reply.externalIp,
    externalPort: reply.externalPort,
    internalPort: reply.internalPort || internalPort,
    leaseSec: reply.lifetimeSec,
    publicRoutable: isPublicRoutableIpv4(reply.externalIp),
    unmap: async () => {
      if (unmapped) return;
      unmapped = true;
      const del = encodePcpMapRequest({
        clientIp: localIp,
        internalPort,
        suggestedExternalPort: reply.externalPort,
        lifetimeSec: 0,
        nonce,
        protocol: "udp",
      });
      await udpExchangeOnce({
        localIp,
        targetIp: gatewayIp,
        targetPort: NATPMP_PORT,
        packet: del.packet,
        timeoutMs: 300,
        matchResponse: (msg) => parsePcpMapResponse(msg, nonce),
      });
    },
  };
}

async function tryNatPmpMap({ localIp, gatewayIp, internalPort, leaseSec, timeoutMs }) {
  const extReply = await udpExchangeOnce({
    localIp,
    targetIp: gatewayIp,
    targetPort: NATPMP_PORT,
    packet: encodeNatPmpExternalIpRequest(),
    timeoutMs: Math.min(400, timeoutMs),
    matchResponse: (msg) => parseNatPmpExternalIpResponse(msg),
  });
  if (!extReply || !extReply.ok) return { ok: false };

  const mapReply = await udpExchangeOnce({
    localIp,
    targetIp: gatewayIp,
    targetPort: NATPMP_PORT,
    packet: encodeNatPmpMapRequest({
      internalPort,
      suggestedExternalPort: internalPort,
      lifetimeSec: leaseSec,
      protocol: "udp",
    }),
    timeoutMs,
    matchResponse: (msg) => parseNatPmpMapResponse(msg),
  });
  if (!mapReply || !mapReply.ok) return { ok: false };

  let unmapped = false;
  return {
    ok: true,
    protocol: "natpmp",
    externalIp: extReply.externalIp,
    externalPort: mapReply.externalPort,
    internalPort: mapReply.internalPort || internalPort,
    leaseSec: mapReply.lifetimeSec,
    publicRoutable: isPublicRoutableIpv4(extReply.externalIp),
    unmap: async () => {
      if (unmapped) return;
      unmapped = true;
      await udpExchangeOnce({
        localIp,
        targetIp: gatewayIp,
        targetPort: NATPMP_PORT,
        packet: encodeNatPmpMapRequest({
          internalPort,
          suggestedExternalPort: 0,
          lifetimeSec: 0,
          protocol: "udp",
        }),
        timeoutMs: 300,
        matchResponse: (msg) => parseNatPmpMapResponse(msg),
      });
    },
  };
}

async function tryUpnpMap({ localIp, service, internalPort, leaseSec, description, timeoutMs }) {
  const ipRes = await callUpnpSoap(service.controlUrl, service.serviceType, "GetExternalIPAddress", "", timeoutMs);
  if (!ipRes.ok) return { ok: false };
  const ipMatch = ipRes.body.match(/<NewExternalIPAddress[^>]*>([^<]+)<\/NewExternalIPAddress>/i);
  const externalIp = ipMatch ? ipMatch[1].trim() : "";
  if (!net.isIPv4(externalIp)) return { ok: false };

  const buildAddArgs = (extPort, lease) =>
    `<NewRemoteHost></NewRemoteHost>` +
    `<NewExternalPort>${extPort}</NewExternalPort>` +
    `<NewProtocol>UDP</NewProtocol>` +
    `<NewInternalPort>${internalPort}</NewInternalPort>` +
    `<NewInternalClient>${xmlEscape(localIp)}</NewInternalClient>` +
    `<NewEnabled>1</NewEnabled>` +
    `<NewPortMappingDescription>${xmlEscape(description)}</NewPortMappingDescription>` +
    `<NewLeaseDuration>${lease}</NewLeaseDuration>`;

  let assignedExtPort = internalPort;
  let usedLease = leaseSec;
  let addRes = await callUpnpSoap(
    service.controlUrl,
    service.serviceType,
    "AddPortMapping",
    buildAddArgs(assignedExtPort, usedLease),
    timeoutMs
  );

  // UPnP 725: OnlyPermanentLeasesSupported -> retry with lease 0
  if (!addRes.ok && addRes.errorCode === 725 && usedLease !== 0) {
    usedLease = 0;
    addRes = await callUpnpSoap(
      service.controlUrl,
      service.serviceType,
      "AddPortMapping",
      buildAddArgs(assignedExtPort, 0),
      timeoutMs
    );
  }

  // UPnP 718: ConflictInMappingEntry -> try AddAnyPortMapping on IGDv2 or fallback external port
  if (!addRes.ok && addRes.errorCode === 718) {
    if (service.serviceType.endsWith(":2")) {
      const anyRes = await callUpnpSoap(
        service.controlUrl,
        service.serviceType,
        "AddAnyPortMapping",
        buildAddArgs(assignedExtPort, usedLease),
        timeoutMs
      );
      const reservedMatch = anyRes.body.match(/<NewReservedPort[^>]*>(\d+)<\/NewReservedPort>/i);
      if (anyRes.ok && reservedMatch) {
        addRes = anyRes;
        assignedExtPort = Number(reservedMatch[1]);
      }
    }
    if (!addRes.ok) {
      assignedExtPort = internalPort < 65000 ? internalPort + 17 : internalPort - 17;
      addRes = await callUpnpSoap(
        service.controlUrl,
        service.serviceType,
        "AddPortMapping",
        buildAddArgs(assignedExtPort, usedLease),
        timeoutMs
      );
    }
  }

  if (!addRes.ok) return { ok: false };

  let unmapped = false;
  return {
    ok: true,
    protocol: "upnp",
    externalIp,
    externalPort: assignedExtPort,
    internalPort,
    leaseSec: usedLease,
    publicRoutable: isPublicRoutableIpv4(externalIp),
    unmap: async () => {
      if (unmapped) return;
      unmapped = true;
      const delArgs =
        `<NewRemoteHost></NewRemoteHost>` +
        `<NewExternalPort>${assignedExtPort}</NewExternalPort>` +
        `<NewProtocol>UDP</NewProtocol>`;
      await callUpnpSoap(service.controlUrl, service.serviceType, "DeletePortMapping", delArgs, 500);
    },
  };
}

/**
 * Attempt router-layer UDP port mapping (PCP -> NAT-PMP -> UPnP IGD) for an owned ephemeral port.
 * Uses a short-TTL capability cache so unsupported routers cost 0ms on subsequent sessions.
 */
export async function mapRouterUdpPort({
  internalPort,
  localIp = "",
  gatewayIp = "",
  leaseSec = 3600,
  timeoutMs = 800,
  description = "LocalMCP P2P",
  forceDiscover = false,
} = {}) {
  const port = Number(internalPort);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return { ok: false, reason: "invalid_port" };
  }

  let resolvedLocal = String(localIp || "").trim();
  let resolvedGateway = String(gatewayIp || "").trim();
  if (!net.isIPv4(resolvedLocal) || !net.isIPv4(resolvedGateway)) {
    const detected = detectDefaultGatewaySync({ force: forceDiscover });
    if (!detected) return { ok: false, reason: "no_gateway" };
    if (!net.isIPv4(resolvedLocal)) resolvedLocal = detected.localIp;
    if (!net.isIPv4(resolvedGateway)) resolvedGateway = detected.gatewayIp;
  }

  const cacheKey = `${resolvedLocal}->${resolvedGateway}`;
  const now = Date.now();
  const cached = !forceDiscover ? cachedCapabilities.get(cacheKey) : null;
  if (cached) {
    const ttl = cached.protocol === "none" ? CACHE_TTL_NONE_MS : CACHE_TTL_ACTIVE_MS;
    if (now - cached.at < ttl) {
      if (cached.protocol === "none") {
        return { ok: false, reason: "router_unsupported_cached" };
      }
      if (cached.protocol === "pcp") {
        const res = await tryPcpMap({ localIp: resolvedLocal, gatewayIp: resolvedGateway, internalPort: port, leaseSec, timeoutMs });
        if (res.ok) return res;
      } else if (cached.protocol === "natpmp") {
        const res = await tryNatPmpMap({ localIp: resolvedLocal, gatewayIp: resolvedGateway, internalPort: port, leaseSec, timeoutMs });
        if (res.ok) return res;
      } else if (cached.protocol === "upnp" && cached.service) {
        const res = await tryUpnpMap({ localIp: resolvedLocal, service: cached.service, internalPort: port, leaseSec, description, timeoutMs });
        if (res.ok) return res;
      }
    }
  }

  // Race PCP/NAT-PMP (UDP 5351) and UPnP IGD (SSDP) concurrently within a tight local budget
  const pcpOrPmpPromise = (async () => {
    const pcp = await tryPcpMap({
      localIp: resolvedLocal,
      gatewayIp: resolvedGateway,
      internalPort: port,
      leaseSec,
      timeoutMs: Math.min(450, timeoutMs),
    });
    if (pcp.ok) return pcp;
    const pmp = await tryNatPmpMap({
      localIp: resolvedLocal,
      gatewayIp: resolvedGateway,
      internalPort: port,
      leaseSec,
      timeoutMs: Math.min(450, timeoutMs),
    });
    return pmp.ok ? pmp : null;
  })();

  const upnpPromise = (async () => {
    const service = await discoverUpnpService({
      localIp: resolvedLocal,
      gatewayIp: resolvedGateway,
      timeoutMs: Math.min(700, timeoutMs),
    });
    if (!service) return null;
    const mapped = await tryUpnpMap({
      localIp: resolvedLocal,
      service,
      internalPort: port,
      leaseSec,
      description,
      timeoutMs: Math.min(900, timeoutMs),
    });
    return mapped.ok ? { ...mapped, _service: service } : null;
  })();

  const [pmpRes, upnpRes] = await Promise.all([pcpOrPmpPromise, upnpPromise]);
  if (pmpRes && pmpRes.ok) {
    if (upnpRes && upnpRes.ok) {
      void upnpRes.unmap?.().catch(() => {});
    }
    cachedCapabilities.set(cacheKey, { at: Date.now(), protocol: pmpRes.protocol });
    return pmpRes;
  }
  if (upnpRes && upnpRes.ok) {
    const { _service, ...clean } = upnpRes;
    cachedCapabilities.set(cacheKey, { at: Date.now(), protocol: "upnp", service: _service });
    return clean;
  }

  cachedCapabilities.set(cacheKey, { at: Date.now(), protocol: "none" });
  return { ok: false, reason: "no_portmapper" };
}
