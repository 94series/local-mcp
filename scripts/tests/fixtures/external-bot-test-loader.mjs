import { registerHooks } from "node:module";
import "./external-bot-sandbox-bootstrap.mjs";

const namespace = process.env.LOCALMCP_TEST_BOT_NAMESPACE;
if (!/^[a-f0-9]{32}$/.test(String(namespace || ""))) throw new Error("A private test namespace is required");

registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.endsWith("/src/bots/private-store.js")) return loaded;
    const source = typeof loaded.source === "string" ? loaded.source : Buffer.from(loaded.source).toString("utf8");
    const before = "return openAuthority({ homeDir: options.homeDir });";
    if (!source.includes(before)) throw new Error("Private authority test hook is out of date");
    const existence = "export function hasPrivateBotAuthority() {";
    if (!source.includes(existence)) throw new Error("Private authority existence hook is out of date");
    const sandboxName = JSON.stringify(namespace);
    const rewritten = source.replace(before, `return openPrivateBotAuthorityTestSandbox(${sandboxName});`).replace(existence, `${existence}
      const testProfile = os.userInfo().homedir;
      const testDirectory = process.platform === "win32" ? path.join(testProfile, "AppData", "Local", "LocalMCP-BotAuthority-Test-" + ${sandboxName}) :
        process.platform === "darwin" ? path.join(testProfile, "Library", "Application Support", "LocalMCP-BotAuthority-Test-" + ${sandboxName}) :
        path.join(testProfile, ".localmcp-bot-authority-test-" + ${sandboxName});
      return existsSync(path.join(testDirectory, "authority.sqlite"));`);
    return { ...loaded, source: rewritten };
  },
});
