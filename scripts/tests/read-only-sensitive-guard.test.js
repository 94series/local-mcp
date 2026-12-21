import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRuntimeConfig, isSensitiveReadOnlyPath } from "../../src/core/config.js";
import { createFilesystemTools } from "../../src/tools/filesystem.js";

test("bot authority and bot data remain private when the sensitive path guard is disabled", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "localmcp-bot-guard-"));
  try {
    const config = createRuntimeConfig({ cwd: root, env: { SECRET_KEY: "test", SENSITIVE_PATH_GUARD: "0", LOCAL_MCP_DATA_DIR: root } });
    for (const candidate of [path.join(root, "bots", "other", "MEMORY.md"), path.join(root, "bots.sqlite"), path.join(root, "bot-pending", "item"), path.join(root, "LocalMCP-BotAuthority", "authority.sqlite"), path.join(root, ".localmcp-bot-authority", ".authority.key")]) {
      assert.throws(() => config.assertPublicPath(candidate), /Private runtime path/);
    }
    assert.doesNotThrow(() => config.assertPublicPath(path.join(root, "ordinary.txt")));
    const realData = path.join(root, "real-data");
    const linkedData = path.join(root, "linked-data");
    mkdirSync(realData);
    symlinkSync(realData, linkedData, process.platform === "win32" ? "junction" : "dir");
    const linkedConfig = createRuntimeConfig({ cwd: root, env: { SECRET_KEY: "test", SENSITIVE_PATH_GUARD: "0", LOCAL_MCP_DATA_DIR: linkedData } });
    assert.throws(() => linkedConfig.assertPublicPath(path.join(realData, "bots", "other", "MEMORY.md")), /Private runtime path/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("isSensitiveReadOnlyPath detects sensitive directories, key files, browser stores, and OS keychains", () => {
  const winHome = "C:\\Users\\alice";
  const macHome = "/Users/alice";

  // Sensitive directories
  assert.equal(isSensitiveReadOnlyPath("C:\\Users\\alice\\.ssh\\id_ed25519", { homeDir: winHome }), true);
  assert.equal(isSensitiveReadOnlyPath("/Users/alice/.aws/credentials", { homeDir: macHome }), true);
  assert.equal(isSensitiveReadOnlyPath("/Users/alice/.kube/config", { homeDir: macHome }), true);
  assert.equal(isSensitiveReadOnlyPath("/Users/alice/.gnupg/private-keys-v1.d/foo", { homeDir: macHome }), true);
  assert.equal(isSensitiveReadOnlyPath("/Users/alice/.local-mcp/secret-key.txt", { homeDir: macHome }), true);

  // Sensitive filenames & extensions
  assert.equal(isSensitiveReadOnlyPath("D:\\work\\.npmrc", { homeDir: winHome }), true);
  assert.equal(isSensitiveReadOnlyPath("D:\\work\\.git-credentials", { homeDir: winHome }), true);
  assert.equal(isSensitiveReadOnlyPath("/Users/alice/.docker/config.json", { homeDir: macHome }), true);
  assert.equal(isSensitiveReadOnlyPath("D:\\certs\\server.key", { homeDir: winHome }), true);
  assert.equal(isSensitiveReadOnlyPath("D:\\certs\\client.pem", { homeDir: winHome }), true);
  assert.equal(isSensitiveReadOnlyPath("D:\\vault\\passwords.kdbx", { homeDir: winHome }), true);

  // Browser credential stores
  assert.equal(
    isSensitiveReadOnlyPath(
      "C:\\Users\\alice\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Login Data",
      { homeDir: winHome }
    ),
    true
  );
  assert.equal(
    isSensitiveReadOnlyPath(
      "C:\\Users\\alice\\AppData\\Local\\Microsoft\\Edge\\User Data\\Local State",
      { homeDir: winHome }
    ),
    true
  );
  assert.equal(
    isSensitiveReadOnlyPath("/Users/alice/Library/Application Support/Firefox/Profiles/abc/logins.json", {
      homeDir: macHome,
    }),
    true
  );

  // OS & LocalMCP appdata directories
  assert.equal(
    isSensitiveReadOnlyPath("C:\\Users\\alice\\AppData\\Roaming\\local-mcp\\desktop-settings.json", {
      homeDir: winHome,
    }),
    true
  );
  assert.equal(
    isSensitiveReadOnlyPath("C:\\Users\\alice\\AppData\\Roaming\\Microsoft\\Credentials\\blob", {
      homeDir: winHome,
    }),
    true
  );
  assert.equal(
    isSensitiveReadOnlyPath("/Users/alice/Library/Keychains/login.keychain-db", { homeDir: macHome }),
    true
  );

  // Normal files are not blocked
  assert.equal(isSensitiveReadOnlyPath("D:\\work\\app\\src\\index.js", { homeDir: winHome }), false);
  assert.equal(isSensitiveReadOnlyPath("D:\\work\\app\\config.json", { homeDir: winHome }), false);
  assert.equal(isSensitiveReadOnlyPath("D:\\notes\\cookies-recipe.txt", { homeDir: winHome }), false);
  assert.equal(isSensitiveReadOnlyPath("/Users/alice/Documents/report.md", { homeDir: macHome }), false);
});

test("read-only mode blocks sensitive paths in read_file/list_directory/search_files, while full control leaves them accessible", async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "localmcp-ro-guard-"));
  try {
    mkdirSync(path.join(tempRoot, ".ssh"), { recursive: true });
    writeFileSync(path.join(tempRoot, ".ssh", "id_rsa"), "PRIVATE-KEY-CONTENT", "utf8");
    writeFileSync(path.join(tempRoot, "server.key"), "TLS-KEY-CONTENT", "utf8");
    writeFileSync(path.join(tempRoot, ".npmrc"), "//registry.npmjs.org/:_authToken=secret", "utf8");
    writeFileSync(path.join(tempRoot, ".env"), "SECRET_KEY=abc", "utf8");
    writeFileSync(path.join(tempRoot, "notes.txt"), "hello world", "utf8");

    const dummyAuth = {
      requireCapability() {},
      requireReadAuth() {},
    };

    // 1. Read-only mode (ALLOW_WRITES=0, ALLOW_SHELL=0)
    const roConfig = createRuntimeConfig({
      cwd: tempRoot,
      env: {
        LOCAL_CONTROL_ROOTS: tempRoot,
        ALLOW_WRITES: "0",
        ALLOW_SHELL: "0",
      },
    });
    assert.equal(roConfig.isReadOnlyMode(), true);
    assert.equal(roConfig.getCapabilities().sensitivePathGuard, true);

    const roTools = new Map(createFilesystemTools({ config: roConfig, auth: dummyAuth }).map((t) => [t.name, t]));

    // Normal file readable
    const okRead = await roTools.get("read_file").handler({ path: path.join(tempRoot, "notes.txt") }, {});
    assert.equal(okRead.isError, undefined);
    assert.match(okRead.content[0].text, /hello world/);

    // Sensitive paths blocked
    await assert.rejects(
      () => roTools.get("read_file").handler({ path: path.join(tempRoot, ".ssh", "id_rsa") }, {}),
      /Sensitive path blocked by sensitive path guard/
    );
    await assert.rejects(
      () => roTools.get("read_file").handler({ path: path.join(tempRoot, "server.key") }, {}),
      /Sensitive path blocked by sensitive path guard/
    );
    await assert.rejects(
      () => roTools.get("read_file").handler({ path: path.join(tempRoot, ".npmrc") }, {}),
      /Sensitive path blocked by sensitive path guard/
    );

    // list_directory silently skips sensitive entries without failing
    const listRes = await roTools.get("list_directory").handler({ path: tempRoot, include_hidden: true }, {});
    const listedText = listRes.content[0].text;
    assert.match(listedText, /notes\.txt/);
    assert.doesNotMatch(listedText, /server\.key/);
    assert.doesNotMatch(listedText, /\.npmrc/);
    assert.doesNotMatch(listedText, /\.ssh/);

    // 2. Full control mode defaults to SENSITIVE_PATH_GUARD enabled (soft guard for file tools)
    const fullDefaultConfig = createRuntimeConfig({
      cwd: tempRoot,
      env: {
        LOCAL_CONTROL_ROOTS: tempRoot,
        ALLOW_WRITES: "1",
        ALLOW_SHELL: "1",
      },
    });
    assert.equal(fullDefaultConfig.isReadOnlyMode(), false);
    assert.equal(fullDefaultConfig.getCapabilities().sensitivePathGuard, true);

    const fullDefaultTools = new Map(
      createFilesystemTools({ config: fullDefaultConfig, auth: dummyAuth }).map((t) => [t.name, t])
    );
    await assert.rejects(
      () => fullDefaultTools.get("read_file").handler({ path: path.join(tempRoot, "server.key") }, {}),
      /Sensitive path blocked by sensitive path guard/
    );

    // 3. Full control mode with SENSITIVE_PATH_GUARD=0 allows reading sensitive files, while .env stays protected
    const fullConfig = createRuntimeConfig({
      cwd: tempRoot,
      env: {
        LOCAL_CONTROL_ROOTS: tempRoot,
        ALLOW_WRITES: "1",
        ALLOW_SHELL: "1",
        SENSITIVE_PATH_GUARD: "0",
      },
    });
    assert.equal(fullConfig.isReadOnlyMode(), false);
    assert.equal(fullConfig.getCapabilities().sensitivePathGuard, false);

    const fullTools = new Map(createFilesystemTools({ config: fullConfig, auth: dummyAuth }).map((t) => [t.name, t]));

    const keyRead = await fullTools.get("read_file").handler({ path: path.join(tempRoot, "server.key") }, {});
    assert.match(keyRead.content[0].text, /TLS-KEY-CONTENT/);

    const sshRead = await fullTools.get("read_file").handler({ path: path.join(tempRoot, ".ssh", "id_rsa") }, {});
    assert.match(sshRead.content[0].text, /PRIVATE-KEY-CONTENT/);

    // .env runtime private path still protected
    await assert.rejects(
      () => fullTools.get("read_file").handler({ path: path.join(tempRoot, ".env") }, {}),
      /Private runtime path/
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
