// Inspired by community Go port x500x/local-mcp-go (https://github.com/ssesweb/local-mcp/issues/32)
import { Console } from "node:console";

const STDIO_GUARD_SYM = Symbol.for("localmcp.stdioOutputGuard");
const REDIRECTED_CONSOLE_METHODS = [
  "log",
  "info",
  "warn",
  "debug",
  "dir",
  "table",
  "timeLog",
  "timeEnd",
  "count",
  "countReset",
  "group",
  "groupEnd",
];

/**
 * Redirect console.* and stray direct stdout.write calls to stderr while preserving a private raw stdout channel for MCP JSON-RPC frames.
 */
export function installStdioOutputGuard({ stdout = process.stdout, stderr = process.stderr } = {}) {
  if (stdout && stdout[STDIO_GUARD_SYM]) {
    return stdout[STDIO_GUARD_SYM];
  }

  const rawStdoutWrite = stdout.write.bind(stdout);
  const protocolStdout = {
    write(chunk, encoding, callback) {
      return rawStdoutWrite(chunk, encoding, callback);
    },
    once(event, listener) {
      stdout.once(event, listener);
      return protocolStdout;
    },
    off(event, listener) {
      stdout.off(event, listener);
      return protocolStdout;
    },
    on(event, listener) {
      stdout.on(event, listener);
      return protocolStdout;
    },
    removeListener(event, listener) {
      stdout.removeListener(event, listener);
      return protocolStdout;
    },
  };

  const errConsole = new Console({ stdout: stderr, stderr });
  const savedConsole = new Map();
  for (const method of REDIRECTED_CONSOLE_METHODS) {
    if (typeof console[method] === "function" && typeof errConsole[method] === "function") {
      savedConsole.set(method, console[method]);
      console[method] = errConsole[method].bind(errConsole);
    }
  }

  const prevStdoutWrite = stdout.write;
  stdout.write = (chunk, encoding, callback) => stderr.write(chunk, encoding, callback);

  let restored = false;
  const guard = {
    protocolStdout,
    restore() {
      if (restored) return;
      restored = true;
      stdout.write = prevStdoutWrite;
      for (const [method, orig] of savedConsole.entries()) {
        console[method] = orig;
      }
      if (stdout[STDIO_GUARD_SYM] === guard) {
        delete stdout[STDIO_GUARD_SYM];
      }
    },
  };

  stdout[STDIO_GUARD_SYM] = guard;
  return guard;
}
