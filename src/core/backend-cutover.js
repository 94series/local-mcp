import { createHash } from "node:crypto";
import net from "node:net";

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
        // close() releases the listener synchronously. In-flight requests
        // drain on their existing sockets while the replacement binds.
        server.close();
        socket.end("ok");
        setImmediate(shutdown);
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
  delete process.env.LOCALMCP_CUTOVER_KEY;
  if (process.platform !== "win32" || !process.send || !/^[a-f0-9]{48}$/.test(key || "")) return;
  await new Promise((resolve) => {
    const socket = net.connect(pipeName(key), () => socket.write(key));
    const finish = () => { socket.destroy(); resolve(); };
    socket.setTimeout(3000, finish);
    socket.once("error", finish);
    socket.once("end", finish);
    socket.once("data", finish);
  });
}
