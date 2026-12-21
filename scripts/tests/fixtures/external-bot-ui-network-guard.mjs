import net from "node:net";

const allowedPort = Number(process.env.LOCALMCP_TEST_ALLOWED_PORT);
if (!Number.isInteger(allowedPort) || allowedPort < 40000 || allowedPort > 59999) throw new Error("Invalid isolated test port");
const originalConnect = net.Socket.prototype.connect;
const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"]);

net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = first && typeof first === "object" ? first : { port: first, host: typeof args[1] === "string" ? args[1] : "localhost" };
  const host = String(options.host || options.hostname || "localhost").toLowerCase();
  if (options.path || Number(options.port) !== allowedPort || !loopback.has(host)) {
    process.nextTick(() => this.emit("error", new Error("Network access outside the isolated test port is disabled")));
    return this;
  }
  return originalConnect.apply(this, args);
};
