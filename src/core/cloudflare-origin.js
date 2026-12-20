// Loopback only, owned by one Windows fixed tunnel. Keep accepting new TCP
// connections during the brief listen() gap. Never retry after forwarding data.
import net from "node:net";
import { originCutoverPipe } from "./origin-cutover.js";

const target = Number(process.argv[2]);
if (!process.send || !Number.isInteger(target) || target < 1 || target > 65535) process.exit(1);
const host = "127.0.0.1";
let parked = false;
let paused = false;
let barrierServer;
let pauseReply;
let pauseWatchdog;
const clients = new Set();
function drainComplete() {
  if (!pauseReply || [...clients].some((item) => item.linked)) return;
  const reply = pauseReply;
  pauseReply = null;
  const armedServer = barrierServer;
  pauseWatchdog = setTimeout(() => {
    resume();
    armedServer?.close();
    if (barrierServer === armedServer) barrierServer = null;
  }, 8000);
  pauseWatchdog.unref?.();
  reply("ok\n");
}
function resume() {
  clearTimeout(pauseWatchdog);
  pauseWatchdog = null;
  paused = false;
  for (const item of clients) {
    if (!item.linked && !item.client.destroyed) {
      item.startTimeout();
      item.connect();
    }
  }
}
const server = net.createServer({ pauseOnConnect: true }, (client) => {
  const item = { client, upstream: null, linked: false, connect, startTimeout, stopTimeout };
  clients.add(item);
  let retry;
  let timeout;
  function startTimeout() {
    clearTimeout(timeout);
    timeout = setTimeout(() => client.destroy(), 5000);
  }
  function stopTimeout() { clearTimeout(timeout); }
  if (!paused) startTimeout();
  client.on("error", () => client.destroy());
  client.once("close", () => {
    clearTimeout(timeout);
    clearTimeout(retry);
    item.upstream?.destroy();
    clients.delete(item);
    drainComplete();
  });
  function connect() {
    clearTimeout(retry);
    if (client.destroyed || paused || item.upstream) return;
    const socket = item.upstream = net.connect(target, host);
    socket.once("connect", () => {
      if (paused) return socket.destroy();
      item.linked = true;
      clearTimeout(timeout);
      client.pipe(socket).pipe(client);
    });
    socket.on("error", (err) => {
      if (item.linked || (!paused && err.code !== "ECONNREFUSED")) return client.destroy();
      if (!paused) retry = setTimeout(connect, 25);
    });
    socket.once("close", () => {
      if (item.upstream === socket) item.upstream = null;
      if (item.linked && !client.writableEnded) client.end();
      const wasLinked = item.linked;
      item.linked = false;
      drainComplete();
      if (!wasLinked && !paused && !client.destroyed) retry = setTimeout(connect, 25);
    });
  }
  connect();
});
server.listen(0, host, () => process.send({ port: server.address().port }));
process.on("message", (msg) => {
  if (msg?.type === "arm-origin-cutover" && /^[a-f0-9]{48}$/.test(msg.key || "") && !paused) {
    if (barrierServer) barrierServer.close();
    const key = msg.key;
    const armedServer = barrierServer = net.createServer((socket) => {
      let input = "";
      let thisPauseReply;
      socket.setTimeout(4000, () => { if (pauseReply && pauseReply === thisPauseReply) { pauseReply = null; resume(); } socket.destroy(); });
      socket.on("error", () => {});
      socket.once("close", () => {
        if (pauseReply && pauseReply === thisPauseReply) { pauseReply = null; resume(); }
      });
      socket.on("data", (chunk) => {
        input += chunk.toString("utf8");
        if (input.length > 80) return socket.destroy();
        if (!input.endsWith("\n")) return;
        if (input === `${key}:pause\n` && !paused) {
          paused = true;
          pauseReply = thisPauseReply = (reply) => socket.end(reply);
          for (const item of clients) if (!item.linked) {
            item.stopTimeout();
            item.upstream?.destroy();
          }
          drainComplete();
        } else if (input === `${key}:resume\n` && paused && !pauseReply) {
          resume();
          socket.end("ok\n");
          armedServer.close();
          if (barrierServer === armedServer) barrierServer = null;
        } else socket.end("error\n");
      });
    });
    armedServer.once("error", () => { if (barrierServer === armedServer) barrierServer = null; });
    armedServer.listen(originCutoverPipe(key), () => process.send?.({ type: "origin-cutover-armed", key }));
  }
  if (msg === "park") parked = true;
  if (msg === "stop") process.exit(0);
});
process.on("disconnect", () => {
  if (!parked) process.exit(0);
  setTimeout(() => process.exit(0), 120_000);
});
