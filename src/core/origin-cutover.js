import { createHash } from "node:crypto";
import net from "node:net";

export const ORIGIN_CUTOVER_PROTOCOL = "localmcp-origin-cutover-v1";

export function originCutoverPipe(key) {
  return "\\\\.\\pipe\\localmcp-origin-" + createHash("sha256").update(key).digest("hex");
}

export function requestOriginCutover(key, operation, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(originCutoverPipe(key));
    let result = "";
    let finished = false;
    const done = (error) => {
      if (finished) return;
      finished = true;
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };
    socket.setTimeout(timeoutMs, () => done(new Error("Origin cutover timed out")));
    socket.once("connect", () => socket.write(`${key}:${operation}\n`));
    socket.on("data", (chunk) => {
      result += chunk.toString("utf8");
      if (result.includes("\n")) done(result === "ok\n" ? null : new Error("Origin cutover rejected"));
    });
    socket.once("error", done);
    socket.once("end", () => done(new Error("Origin cutover ended early")));
  });
}
