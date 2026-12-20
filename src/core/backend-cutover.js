import { createHash } from "node:crypto";
import net from "node:net";
import { requestOriginCutover } from "./origin-cutover.js";

let originBarrierKey = "";

function pipeName(key) {
  return "\\\\.\\pipe\\localmcp-" + createHash("sha256").update(key).digest("hex");
}

// The private IPC channel supplies a one-use key. Never expose a shutdown
// endpoint on the HTTP listener. An abandoned update drains automatically.
export function acceptCutover(server, shutdown) {
  if (process.platform !== "win32" || !process.send) return;
  let cancel;
  process.on("message", (msg) => {
    if (msg?.type !== "prepare-cutover" || !/^[a-f0-9]{48}$/.test(msg.key)) return;
    cancel?.();
    const { key } = msg;
    let valid = true;
    const control = net.createServer((socket) => {
      socket.on("error", () => {});
      socket.setTimeout(2000, () => socket.destroy());
      let data = "";
      socket.on("data", (chunk) => {
        data += chunk.toString("ascii");
        if (data.length < key.length) return;
        if (!valid || data !== key) return socket.destroy();
        cancel();
        let shutStarted = false;
        let listenerClosed = false;
        let replyFlushed = false;
        const runShutdown = () => {
          if (shutStarted) return;
          shutStarted = true;
          try {
            shutdown();
          } catch {}
        };
        // Release the listening socket synchronously without Node's eager
        // http.Server.closeIdleConnections() so connections accepted right before
        // cutover can deliver their first request bytes and drain cleanly.
        const finishWhenSafe = () => {
          if (!listenerClosed || !replyFlushed) return;
          runShutdown();
          setImmediate(() => process.exit(0));
        };
        net.Server.prototype.close.call(server, () => {
          listenerClosed = true;
          finishWhenSafe();
        });
        socket.end("ok", () => { replyFlushed = true; finishWhenSafe(); });
        // Existing direct connections can still be delivering their first
        // request, so do not close idle sockets while they drain.
        const hardTimer = setTimeout(() => {
          try {
            server.closeIdleConnections?.();
          } catch {}
          runShutdown();
          setTimeout(() => process.exit(0), 500).unref?.();
        }, 120_000);
        hardTimer.unref?.();
      });
    });
    const timer = setTimeout(() => {
      cancel();
      if (!process.connected) shutdown();
    }, 120_000);
    timer.unref();
    cancel = () => {
      valid = false;
      clearTimeout(timer);
      control.close();
    };
    control.on("error", cancel);
    control.listen(pipeName(key), () => {
      if (process.connected) process.send({ type: "cutover-armed", key }, () => {});
    });
  });
}

export async function releasePreviousListener() {
  const key = process.env.LOCALMCP_CUTOVER_KEY;
  const useOriginBarrier = process.env.LOCALMCP_ORIGIN_BARRIER === "1";
  delete process.env.LOCALMCP_CUTOVER_KEY;
  delete process.env.LOCALMCP_ORIGIN_BARRIER;
  if (process.platform !== "win32" || !process.send || !/^[a-f0-9]{48}$/.test(key || "")) return;
  if (useOriginBarrier) {
    await requestOriginCutover(key, "pause");
    originBarrierKey = key;
  }
  try {
    await new Promise((resolve, reject) => {
      const socket = net.connect(pipeName(key), () => socket.write(key));
      let settled = false;
      let response = "";
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (!ok && useOriginBarrier) reject(new Error("Previous backend cutover failed"));
        else resolve();
      };
      socket.setTimeout(3000, () => finish(false));
      socket.once("error", () => finish(false));
      socket.once("end", () => finish(false));
      socket.on("data", (data) => {
        response += data.toString("utf8");
        if (response.length >= 2) finish(response === "ok");
      });
    });
  } catch (error) {
    if (originBarrierKey) await requestOriginCutover(originBarrierKey, "resume").catch(() => {});
    originBarrierKey = "";
    throw error;
  }
}

export async function finishOriginCutover() {
  if (!originBarrierKey) return;
  const key = originBarrierKey;
  await requestOriginCutover(key, "resume");
  originBarrierKey = "";
}
