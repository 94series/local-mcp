// Loopback only, owned by one Windows fixed tunnel. Keep accepting new TCP
// connections during the brief listen() gap. Never retry after forwarding data.
import net from "node:net";

const target = Number(process.argv[2]);
if (!process.send || !Number.isInteger(target) || target < 1 || target > 65535) process.exit(1);
const host = "127.0.0.1";
let parked = false;
const server = net.createServer({ pauseOnConnect: true }, (client) => {
  let upstream;
  let retry;
  const timeout = setTimeout(() => client.destroy(), 5000);
  client.on("error", () => client.destroy());
  client.once("close", () => {
    clearTimeout(timeout);
    clearTimeout(retry);
    upstream?.destroy();
  });
  function connect() {
    if (client.destroyed) return;
    const socket = upstream = net.connect(target, host);
    let linked = false;
    socket.once("connect", () => {
      linked = true;
      clearTimeout(timeout);
      client.pipe(socket).pipe(client);
    });
    socket.on("error", (err) => {
      if (linked || err.code !== "ECONNREFUSED") return client.destroy();
      retry = setTimeout(connect, 25);
    });
    socket.once("close", () => {
      if (linked && !client.writableEnded) client.end();
    });
  }
  connect();
});
server.listen(0, host, () => process.send({ port: server.address().port }));
process.on("message", (msg) => {
  if (msg === "park") parked = true;
  if (msg === "stop") process.exit(0);
});
process.on("disconnect", () => {
  if (!parked) process.exit(0);
  setTimeout(() => process.exit(0), 120_000);
});
