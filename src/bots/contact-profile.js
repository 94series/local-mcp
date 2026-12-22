export const SIGNAL_POLL_CONTACT_PATH = "/api/external-bots/signal";

const TRANSPORT_TYPES = new Set(["webhook", "email", "signal_poll"]);

export function normalizeContactSource(value) {
  const source = String(value || "").trim();
  if (!source) return "";
  if (source.length > 64 || /[\x00-\x1f\x7f]/.test(source)) throw new Error("Invalid bot source");
  return source;
}

export function publicWakeTransports(settings) {
  if (!Array.isArray(settings)) return [];
  const transports = [];
  for (const item of settings) {
    const type = String(item?.type || "");
    if (!TRANSPORT_TYPES.has(type)) continue;
    if (type === "webhook") {
      const address = String(item.url || item.address || "").trim();
      if (address) transports.push({ type, address });
      continue;
    }
    if (type === "email") {
      const address = String(item.address || "").trim();
      if (address) transports.push({ type, address });
      continue;
    }
    transports.push({ type, address: SIGNAL_POLL_CONTACT_PATH });
  }
  return transports;
}

export function defaultContactSource({ source = "", transports = [] } = {}) {
  const explicit = String(source || "").trim().slice(0, 64);
  if (explicit) return explicit;
  const primary = Array.isArray(transports) ? transports[0] : null;
  if (primary?.type === "webhook") {
    try {
      const host = new URL(String(primary.address || "")).hostname;
      if (host) return host.slice(0, 64);
    } catch {}
  }
  if (primary?.type === "email") {
    const address = String(primary.address || "");
    const at = address.lastIndexOf("@");
    if (at > 0 && at < address.length - 1) return address.slice(at + 1).slice(0, 64);
  }
  return "";
}

export function attachExternalContactProfile(bot, { source = "", transports = [] } = {}) {
  const contactTransports = publicWakeTransports(transports);
  const contactSource = defaultContactSource({ source: source || bot?.source, transports: contactTransports });
  return {
    ...bot,
    ...(contactSource ? { source: contactSource } : {}),
    contactTransports,
  };
}
