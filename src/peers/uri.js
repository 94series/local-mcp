// Canonical LocalMCP peer pairing URI codec shared across backend, desktop, and UI layers.
export {
  buildLocalMcpJoinUri,
  extractLocalMcpMatchesFromText,
  extractLocalMcpUriFromText,
  isSafeLocalMcpOrigin,
  LOCALMCP_PROTOCOL_SCHEME,
  parseLocalMcpUri,
  toLocalMcpProtocolUri,
  toLocalMcpWebUrl,
} from "../ui/public/peer-uri.js";
