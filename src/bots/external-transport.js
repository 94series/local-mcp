import { createHmac } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import https from "node:https";
import net from "node:net";

// External bot callbacks only reach globally routable IPv4 addresses. IPv6 is
// intentionally rejected until an equivalent full reserved-range policy exists.
export function isPublicWebhookAddress(address) {
  if (!net.isIPv4(address)) return false;
  const [a, b, c] = address.split(".").map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

// Allow Clash/Mihomo TUN fake-ip (198.18.0.0/15) only for HTTPS hostnames
// that resolve via DNS; bare IP literals and HTTP remain blocked.
function isFakeIpAddress(address) {
  const normalized = String(address || "").replace(/^::ffff:/i, "");
  if (!net.isIPv4(normalized)) return false;
  const [a, b] = normalized.split(".").map(Number);
  return a === 198 && (b === 18 || b === 19);
}

function isAllowedWebhookResolvedAddress(address, { protocol, isIpLiteral }) {
  if (isPublicWebhookAddress(address)) return true;
  return protocol === "https:" && !isIpLiteral && isFakeIpAddress(address);
}

export function validateWebhookUrl(raw) {
  const parsed = new URL(String(raw || ""));
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash || !hostname ||
      hostname.includes(":") || !hostname.includes(".") ||
      /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa)$/.test(hostname)) {
    throw new Error("Webhook URL must be a public HTTPS address");
  }
  if (net.isIP(hostname) && !isPublicWebhookAddress(hostname)) throw new Error("Webhook address is not public");
  return parsed;
}

export function validateSignatureHeader(value) {
  const name = String(value || "x-localmcp-signature-256").toLowerCase();
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(name) ||
      /^(?:authorization|cookie|host|content-length|content-type|connection|transfer-encoding|proxy-|x-forwarded-)/.test(name)) {
    throw new Error("Invalid signature header");
  }
  return name;
}

// Stripe-style t=,v1= HMAC over `${timestamp}.${rawBody}`. Bearer auth stays
// independent so existing webhook receivers keep working unchanged.
export function makeWebhookSignature(secret, body, timestamp = Math.floor(Date.now() / 1000)) {
  const digest = createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

export async function postExternalWebhook({ url, signatureHeader, secret, bearer = "", payload, resolve = dnsLookup, timeoutMs = 8000, signal = null, requestImpl = https.request }) {
  if (signal?.aborted) throw new Error("Webhook request cancelled");
  const deadline = Date.now() + Math.max(1, Number(timeoutMs) || 8000);
  const parsed = validateWebhookUrl(url);
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const isIpLiteral = net.isIP(hostname) !== 0;
  let dnsTimer;
  let dnsAbort;
  let results;
  try {
    results = net.isIPv4(hostname) ? [{ address: hostname, family: 4 }] : await Promise.race([
      resolve(hostname, { all: true, family: 4 }),
      new Promise((_, reject) => { dnsTimer = setTimeout(() => reject(new Error("Webhook DNS timeout")), Math.max(1, deadline - Date.now())); dnsTimer.unref?.(); }),
      new Promise((_, reject) => { dnsAbort = () => reject(new Error("Webhook request cancelled")); signal?.addEventListener("abort", dnsAbort, { once: true }); if (signal?.aborted) dnsAbort(); }),
    ]);
  } finally { clearTimeout(dnsTimer); if (dnsAbort) signal?.removeEventListener("abort", dnsAbort); }
  if (signal?.aborted) throw new Error("Webhook request cancelled");
  if (!Array.isArray(results) || !results.length || results.some((item) => item.family !== 4 || !isAllowedWebhookResolvedAddress(item.address, { protocol: parsed.protocol, isIpLiteral }))) {
    throw new Error("Webhook DNS resolves to a non-public address");
  }
  const chosen = results[0].address;
  const body = JSON.stringify(payload);
  const header = secret ? validateSignatureHeader(signatureHeader) : "";
  if (bearer) {
    if (typeof bearer !== "string" || bearer.length > 4096 || !/^[\x21-\x7e]+$/.test(bearer)) throw new Error("Invalid webhook credential");
  }
  if (secret) {
    if (typeof secret !== "string" || secret.length < 32 || secret.length > 1024) throw new Error("Invalid webhook signing secret");
  } else if (!bearer) {
    throw new Error("Invalid webhook signing secret");
  }
  if (deadline <= Date.now()) throw new Error("Webhook timeout");
  return new Promise((resolveResult, reject) => {
    const request = requestImpl(parsed, {
      method: "POST",
      agent: false,
      servername: hostname,
      rejectUnauthorized: true,
      headers: {
        "content-type": "application/json",
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        ...(secret ? { [header]: makeWebhookSignature(secret, body) } : {}),
      },
      lookup: (_host, options, callback) => options?.all ? callback(null, [{ address: chosen, family: 4 }]) : callback(null, chosen, 4),
      timeout: Math.max(1, deadline - Date.now()),
    }, (response) => {
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > 16384) { request.destroy(new Error("Webhook response too large")); return; }
        chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
        resolveResult({ status: Number(response.statusCode || 0), ok: response.statusCode >= 200 && response.statusCode < 300, json });
      });
    });
    request.on("socket", (socket) => socket.once("secureConnect", () => {
      const remote = String(socket.remoteAddress || "").replace(/^::ffff:/i, "");
      if (remote !== chosen || !isAllowedWebhookResolvedAddress(remote, { protocol: parsed.protocol, isIpLiteral })) {
        request.destroy(new Error("Webhook connected to an invalid address"));
      }
    }));
    request.on("timeout", () => request.destroy(new Error("Webhook timeout")));
    request.on("error", reject);
    const onAbort = () => request.destroy(new Error("Webhook request cancelled"));
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
    const absoluteTimer = setTimeout(() => request.destroy(new Error("Webhook timeout")), Math.max(1, deadline - Date.now()));
    absoluteTimer.unref?.();
    request.on("close", () => { clearTimeout(absoluteTimer); signal?.removeEventListener("abort", onAbort); });
    request.end(body);
  });
}
