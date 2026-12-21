import { spawn } from "node:child_process";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";

const { sab, systemRoot, scriptEncoded } = workerData;
const ctrl = new Int32Array(sab, 0, 4);
const payload = new Uint8Array(sab, 16);

Atomics.store(ctrl, 2, 1); // worker booted
const executable = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const child = spawn(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", scriptEncoded], {
  stdio: ["pipe", "pipe", "pipe"],
  windowsHide: true,
  env: { ...process.env, PSModulePath: path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "Modules") },
});
Atomics.store(ctrl, 2, 2); // ps spawned
let stderrSaw = 0;
child.stderr?.on("data", () => { if (!stderrSaw) { stderrSaw = 1; Atomics.store(ctrl, 3, Atomics.load(ctrl, 3) | 0x10000); } });

let buffer = "";
let pendingResolve = null;
let exited = false;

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
  const nl = buffer.indexOf("\n");
  if (nl === -1) return;
  Atomics.store(ctrl, 2, 6); // stdout line
  const line = buffer.slice(0, nl).replace(/\r$/, "");
  buffer = buffer.slice(nl + 1);
  if (pendingResolve) {
    const resolve = pendingResolve;
    pendingResolve = null;
    resolve(line);
  }
});

const failPending = (code = 1) => {
  exited = true;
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
    child.stdin.write(`${message}\n`, (err) => {
      Atomics.store(ctrl, 2, err ? 8 : 4); // 4=stdin written, 8=stdin error
      if (err && pendingResolve === resolve) {
        pendingResolve = null;
        resolve(null);
      }
    });
  });
  if (typeof line === "string" && line.startsWith("OK:")) {
    finish(2, line.slice(3));
  } else {
    finish(3);
  }
});
