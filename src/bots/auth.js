import net from "node:net";

export function isSecureBotTransport(req) {
  const remote = String(req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
  return Boolean(req.socket?.encrypted || remote === "::1" || (net.isIPv4(remote) && remote.startsWith("127.")));
}

export async function authenticateExternalBotBearer(bearer, getAuthority) {
  if (typeof bearer !== "string" || !bearer.startsWith("lmb_")) return { handled: false, authContext: null };
  try {
    const bot = (await getAuthority()).resolveBotToken(bearer);
    return { handled: true, authContext: bot ? { kind: "external-bot", ...bot } : null };
  } catch {
    return { handled: true, authContext: null };
  }
}
