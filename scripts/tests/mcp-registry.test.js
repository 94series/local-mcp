import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  MCP_NPM_PACKAGE_IDENTIFIER,
  MCP_NPM_REGISTRY_BASE_URL,
  MCP_PUBLISHER_VERSION,
  MCP_REGISTRY_SCHEMA_URL,
  MCP_REGISTRY_SERVER_NAME,
  buildServerManifestForVersion,
  validateServerManifest,
  waitForNpmRegistryPackages,
} from "../mcp-registry.mjs";
import { options } from "../../src/cli/options.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("root server.json satisfies Official MCP Registry 2025-12-11 schema and aligns with package.json", () => {
  const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  const serverJson = JSON.parse(readFileSync(path.join(REPO_ROOT, "server.json"), "utf8"));

  assert.equal(pkg.name, "local-mcp");
  assert.equal(pkg.mcpName, MCP_REGISTRY_SERVER_NAME);
  assert.equal(serverJson.$schema, MCP_REGISTRY_SCHEMA_URL);
  assert.equal(serverJson.name, MCP_REGISTRY_SERVER_NAME);
  assert.equal(serverJson.version, pkg.version);
  assert.ok(serverJson.description.length > 0 && serverJson.description.length <= 100);
  assert.ok(serverJson.title.length > 0 && serverJson.title.length <= 100);
  assert.equal(serverJson.websiteUrl, "https://localmcp.net");
  assert.equal(serverJson.repository?.url, "https://github.com/ssesweb/local-mcp");
  assert.equal(serverJson.repository?.source, "github");
  assert.equal(serverJson.repository?.id, "1481629520");

  const check = validateServerManifest(serverJson, {
    expectedVersion: pkg.version,
    expectedMcpName: pkg.mcpName,
  });
  assert.equal(check.ok, true, `server.json validation failed: ${check.issues.join("; ")}`);

  const npmPkg = serverJson.packages.find((p) => p.registryType === "npm");
  assert.ok(npmPkg, "Expected an npm package entry in server.json");
  assert.equal(npmPkg.registryBaseUrl, MCP_NPM_REGISTRY_BASE_URL);
  assert.equal(npmPkg.identifier, MCP_NPM_PACKAGE_IDENTIFIER);
  assert.equal(npmPkg.version, pkg.version);
  assert.equal(npmPkg.runtimeHint, "npx");
  assert.equal(npmPkg.transport?.type, "stdio");
});

test("server.json packageArguments and environmentVariables align with bin/cli.js stdio parser", () => {
  const serverJson = JSON.parse(readFileSync(path.join(REPO_ROOT, "server.json"), "utf8"));
  const npmPkg = serverJson.packages.find((p) => p.registryType === "npm" && p.identifier === MCP_NPM_PACKAGE_IDENTIFIER);
  assert.ok(npmPkg);

  const positional = npmPkg.packageArguments.filter((a) => a.type === "positional");
  assert.equal(positional.length, 1);
  assert.equal(positional[0].value, "stdio");

  const defaultParsed = options(["stdio"]);
  assert.equal(defaultParsed.command, "stdio");
  assert.equal(defaultParsed.interactive, false);

  const namedArgs = npmPkg.packageArguments.filter((a) => a.type === "named");
  const sampleValues = {
    "--root": REPO_ROOT,
    "--profile": "work_1",
    "--lang": "zh-Hant",
  };
  for (const arg of namedArgs) {
    assert.ok(arg.name in sampleValues, `Unexpected undocumented named argument in server.json: ${arg.name}`);
    const val = sampleValues[arg.name];
    const spaceForm = options(["stdio", arg.name, val]);
    const equalsForm = options(["stdio", `${arg.name}=${val}`]);
    assert.equal(spaceForm.command, "stdio");
    assert.equal(equalsForm.command, "stdio");
    if (arg.name === "--lang" && Array.isArray(arg.choices)) {
      for (const choice of arg.choices) {
        assert.equal(options(["stdio", "--lang", choice]).command, "stdio");
      }
    }
  }

  const profileEnv = npmPkg.environmentVariables.find((e) => e.name === "LOCAL_MCP_PROFILE");
  assert.ok(profileEnv);
  assert.equal(options(["stdio"], { LOCAL_MCP_PROFILE: "team_sync" }).overrides.profile, "team_sync");
});

test("scripts/pack-npm.js embeds matching mcpName, version, description, and bin into localmcp-cli/package.json", () => {
  const repoPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  const serverJson = JSON.parse(readFileSync(path.join(REPO_ROOT, "server.json"), "utf8"));

  for (const overrideVer of ["", "0.3.0-beta.29"]) {
    const outDir = execFileSync(process.execPath, [path.join(REPO_ROOT, "scripts", "pack-npm.js")], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      windowsHide: true,
      env: {
        ...process.env,
        ...(overrideVer ? { LOCALMCP_BUILD_VERSION: overrideVer } : {}),
      },
    }).trim();
    try {
      assert.ok(outDir && existsSync(path.join(outDir, "package.json")));
      const packedPkg = JSON.parse(readFileSync(path.join(outDir, "package.json"), "utf8"));
      assert.equal(packedPkg.name, MCP_NPM_PACKAGE_IDENTIFIER);
      assert.equal(packedPkg.mcpName, serverJson.name);
      assert.equal(packedPkg.version, overrideVer || repoPkg.version);
      assert.deepEqual(packedPkg.bin, { localmcp: "bin/cli.js", "localmcp-cli": "bin/cli.js" });
      assert.equal(packedPkg.description, repoPkg.description);
      assert.ok(!packedPkg.description.startsWith("<div"), "npm description must not fall back to README HTML");
      assert.deepEqual(packedPkg.keywords, repoPkg.keywords);
    } finally {
      if (outDir && existsSync(outDir)) {
        rmSync(outDir, { recursive: true, force: true });
      }
    }
  }

  const serverJsonAfter = JSON.parse(readFileSync(path.join(REPO_ROOT, "server.json"), "utf8"));
  assert.equal(serverJsonAfter.version, repoPkg.version);
});

test("buildServerManifestForVersion and validateServerManifest enforce SemVer, size, and Official Registry constraints", () => {
  const base = JSON.parse(readFileSync(path.join(REPO_ROOT, "server.json"), "utf8"));

  const betaManifest = buildServerManifestForVersion(base, "v0.3.0-beta.29");
  assert.equal(betaManifest.version, "0.3.0-beta.29");
  assert.equal(betaManifest.packages[0].version, "0.3.0-beta.29");
  assert.notEqual(base.version, "0.3.0-beta.29", "Source manifest must not be mutated");

  const stableManifest = buildServerManifestForVersion(base, "0.2.12");
  assert.equal(stableManifest.version, "0.2.12");
  assert.equal(stableManifest.packages[0].version, "0.2.12");

  for (const badVer of ["latest", "^0.2.11", "~0.2.11", ">=0.2.11", "0.2.x", "0.2.*", ""]) {
    assert.throws(() => buildServerManifestForVersion(base, badVer));
  }

  const badDesc = { ...JSON.parse(JSON.stringify(base)), description: "x".repeat(101) };
  assert.equal(validateServerManifest(badDesc).ok, false);

  const badBaseUrl = JSON.parse(JSON.stringify(base));
  badBaseUrl.packages[0].registryBaseUrl = "https://npm.example.com";
  assert.equal(validateServerManifest(badBaseUrl).ok, false);

  const badSha = JSON.parse(JSON.stringify(base));
  badSha.packages[0].fileSha256 = "a".repeat(64);
  assert.equal(validateServerManifest(badSha).ok, false);

  const badStdioArg = JSON.parse(JSON.stringify(base));
  badStdioArg.packages[0].packageArguments = [];
  assert.equal(validateServerManifest(badStdioArg).ok, false);

  const badMeta = { ...JSON.parse(JSON.stringify(base)), _meta: { "custom.key": { a: 1 } } };
  assert.equal(validateServerManifest(badMeta).ok, false);
});

test("waitForNpmRegistryPackages retries 404 propagation and fails fast when published npm version lacks mcpName", async () => {
  const base = JSON.parse(readFileSync(path.join(REPO_ROOT, "server.json"), "utf8"));
  const beta = buildServerManifestForVersion(base, "0.3.0-beta.29");
  const quietLogger = { log: () => {} };

  let attempts = 0;
  const okResults = await waitForNpmRegistryPackages(beta, {
    timeoutMs: 5000,
    pollIntervalMs: 10,
    logger: quietLogger,
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) {
        return { status: 404, ok: false, body: { cancel: async () => {} } };
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({
          name: MCP_NPM_PACKAGE_IDENTIFIER,
          version: "0.3.0-beta.29",
          mcpName: MCP_REGISTRY_SERVER_NAME,
        }),
      };
    },
  });
  assert.equal(attempts, 2);
  assert.equal(okResults.length, 1);
  assert.equal(okResults[0].mcpName, MCP_REGISTRY_SERVER_NAME);

  let missingMcpAttempts = 0;
  await assert.rejects(
    () =>
      waitForNpmRegistryPackages(base, {
        timeoutMs: 5000,
        pollIntervalMs: 10,
        logger: quietLogger,
        fetchImpl: async () => {
          missingMcpAttempts += 1;
          return {
            status: 200,
            ok: true,
            json: async () => ({
              name: MCP_NPM_PACKAGE_IDENTIFIER,
              version: base.version,
            }),
          };
        },
      }),
    /without matching mcpName/
  );
  assert.equal(missingMcpAttempts, 1, "Must fail fast when immutable npm version lacks mcpName");
});

test("scripts/mcp-registry.mjs CLI render and validate work end-to-end without mutating repo server.json", () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "localmcp-registry-cli-"));
  try {
    const renderedPath = path.join(tmpDir, "server-beta.json");
    execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, "scripts", "mcp-registry.mjs"), "render", "--version", "0.3.0-beta.29", "--out", renderedPath],
      { cwd: REPO_ROOT, encoding: "utf8", windowsHide: true }
    );
    execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, "scripts", "mcp-registry.mjs"), "validate", "--file", renderedPath, "--version", "0.3.0-beta.29"],
      { cwd: REPO_ROOT, encoding: "utf8", windowsHide: true }
    );
    const rendered = JSON.parse(readFileSync(renderedPath, "utf8"));
    assert.equal(rendered.version, "0.3.0-beta.29");
    assert.equal(rendered.packages[0].version, "0.3.0-beta.29");

    const invalidPath = path.join(tmpDir, "invalid.json");
    writeFileSync(invalidPath, JSON.stringify({ ...rendered, description: "x".repeat(120) }), "utf8");
    assert.throws(() =>
      execFileSync(
        process.execPath,
        [path.join(REPO_ROOT, "scripts", "mcp-registry.mjs"), "validate", "--file", invalidPath],
        { cwd: REPO_ROOT, encoding: "utf8", windowsHide: true, stdio: "pipe" }
      )
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("release.yml, mcp-registry.yml, and sync-version.js enforce pinned cosign-verified OIDC publishing", () => {
  const releaseWf = readFileSync(path.join(REPO_ROOT, ".github", "workflows", "release.yml"), "utf8");
  const registryWf = readFileSync(path.join(REPO_ROOT, ".github", "workflows", "mcp-registry.yml"), "utf8");
  const syncVersionSrc = readFileSync(path.join(REPO_ROOT, "scripts", "sync-version.js"), "utf8");

  assert.match(releaseWf, /node scripts\/mcp-registry\.mjs validate --file server\.json --version "\$PKG_VER"/);
  assert.match(releaseWf, /publish-mcp-registry:/);
  assert.match(releaseWf, /needs:\s*\[publish-release\]/);
  assert.match(releaseWf, /uses:\s*\.\/\.github\/workflows\/mcp-registry\.yml/);

  assert.match(registryWf, /^  workflow_call:/m);
  assert.match(registryWf, /^  workflow_dispatch:/m);
  assert.match(registryWf, new RegExp(`MCP_PUBLISHER_VERSION:\\s*"${MCP_PUBLISHER_VERSION.replace(/\./g, "\\.")}"`));
  assert.doesNotMatch(registryWf, /releases\/latest\/download\/mcp-publisher/);
  assert.match(registryWf, /cosign verify-blob/);
  assert.match(registryWf, /id-token:\s*write/);
  assert.match(registryWf, /mcp-publisher" validate "\$MANIFEST_PATH"/);
  assert.match(registryWf, /node scripts\/mcp-registry\.mjs wait-npm --file "\$MANIFEST_PATH"/);
  assert.match(registryWf, /mcp-publisher" login github-oidc/);
  assert.match(registryWf, /mcp-publisher" publish --skip-existing "\$MANIFEST_PATH"/);

  const waitIdx = registryWf.indexOf("wait-npm");
  const loginIdx = registryWf.indexOf("login github-oidc");
  const publishIdx = registryWf.indexOf("publish --skip-existing");
  assert.ok(waitIdx > 0 && loginIdx > waitIdx && publishIdx > loginIdx, "Must wait for npm propagation before OIDC login and publish");

  assert.match(syncVersionSrc, /buildServerManifestForVersion/);
  assert.match(syncVersionSrc, /server\.json/);
});
