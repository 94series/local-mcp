import { spawn } from "node:child_process";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";

const { sab, systemRoot, scriptEncoded, diag = false } = workerData;
const ctrl = new Int32Array(sab, 0, 8);
const payload = new Uint8Array(sab, 32);

Atomics.store(ctrl, 2, 1); // worker booted
const executable = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const child = spawn(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", scriptEncoded], {
  stdio: ["pipe", "pipe", "pipe"],
  windowsHide: true,
  env: { ...process.env, PSModulePath: path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "Modules") },
});
if (child.pid > 0) Atomics.store(ctrl, 4, child.pid);
Atomics.store(ctrl, 2, 2); // ps spawned
let stderrSaw = 0;
let stderrBuf = "";
child.stderr?.on("data", (chunk) => {
  if (!diag) {
    if (!stderrSaw) { stderrSaw = 1; Atomics.store(ctrl, 3, Atomics.load(ctrl, 3) | 0x10000); }
    return;
  }
  stderrBuf += chunk.toString("utf8");
  while (true) {
    const nl = stderrBuf.indexOf("\n");
    if (nl === -1) break;
    const line = stderrBuf.slice(0, nl).replace(/\r$/, "");
    stderrBuf = stderrBuf.slice(nl + 1);
    const match = /^DIAG:(\d+)$/.exec(line);
    if (match) {
      Atomics.store(ctrl, 2, Number(match[1]));
    } else if (line && !stderrSaw) {
      stderrSaw = 1;
      Atomics.store(ctrl, 3, Atomics.load(ctrl, 3) | 0x10000);
    }
  }
});

let buffer = "";
let ready = false;
let pendingMessage = null;
let pendingResolve = null;
let exited = false;

const writeMessage = (message) => {
  child.stdin.write(`${message}\n`, "utf8", (err) => {
    Atomics.store(ctrl, 2, err ? 8 : 4); // 4=stdin written, 8=stdin error
    if (err && pendingResolve) {
      const resolve = pendingResolve;
      pendingResolve = null;
      resolve(null);
    }
  });
};

const finish = (status, text = "") => {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length > payload.byteLength) {
    Atomics.store(ctrl, 1, 0);
    Atomics.store(ctrl, 0, 3);
  } else {
    payload.set(bytes, 0);
    Atomics.store(ctrl, 1, bytes.length);
    Atomics.store(ctrl, 0, status);
  }
  Atomics.notify(ctrl, 0, 1);
};

child.stdout.on("data", (chunk) => {
  Atomics.store(ctrl, 2, 5); // stdout chunk
  buffer += chunk.toString("utf8");
  while (true) {
    const nl = buffer.indexOf("\n");
    if (nl === -1) return;
    const line = buffer.slice(0, nl).replace(/\r$/, "");
    buffer = buffer.slice(nl + 1);
    if (!ready) {
      if (line === "READY") {
        ready = true;
        Atomics.store(ctrl, 2, 9); // ps ready handshake complete
        if (pendingMessage !== null) {
          const queued = pendingMessage;
          pendingMessage = null;
          writeMessage(queued);
        }
      }
      continue;
    }
    Atomics.store(ctrl, 2, 6); // stdout line
    if (pendingResolve) {
      const resolve = pendingResolve;
      pendingResolve = null;
      resolve(line);
    }
  }
});

const failPending = (code = 1) => {
  exited = true;
  pendingMessage = null;
  Atomics.store(ctrl, 3, (Atomics.load(ctrl, 3) & 0x10000) | (Number(code) & 0xffff));
  if (pendingResolve) {
    const resolve = pendingResolve;
    pendingResolve = null;
    resolve(null);
  }
};

child.on("error", () => failPending(999));
child.on("exit", (code) => failPending(code ?? 998));

parentPort.on("message", async (message) => {
  Atomics.store(ctrl, 2, 3); // message received
  if (message === null) {
    exited = true;
    pendingMessage = null;
    try { child.stdin.end(); } catch {}
    try { child.kill(); } catch {}
    parentPort.close();
    return;
  }
  if (exited || child.killed || child.exitCode !== null) {
    finish(3);
    return;
  }
  const line = await new Promise((resolve) => {
    pendingResolve = resolve;
    if (ready) {
      writeMessage(message);
    } else {
      pendingMessage = message;
    }
  });
  if (typeof line === "string" && line.startsWith("OK:")) {
    finish(2, line.slice(3));
  } else {
    finish(3);
  }
});
