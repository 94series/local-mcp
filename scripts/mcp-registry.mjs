import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export const MCP_REGISTRY_SCHEMA_URL = "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json";
export const MCP_REGISTRY_SERVER_NAME = "io.github.ssesweb/local-mcp";
export const MCP_NPM_PACKAGE_IDENTIFIER = "localmcp-cli";
export const MCP_NPM_REGISTRY_BASE_URL = "https://registry.npmjs.org";
export const MCP_PUBLISHER_VERSION = "v1.8.34";

const MAX_SUBMISSION_BYTES = 131072;
const MAX_FIELD_BYTES = 4096;
const MAX_META_EXTENSION_BYTES = 4096;
const PUBLISHER_META_KEY = "io.modelcontextprotocol.registry/publisher-provided";

const SERVER_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9.-]*[a-zA-Z0-9]\/[a-zA-Z0-9][a-zA-Z0-9._-]*[a-zA-Z0-9]$/;
const SEMVER_EXACT_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const VERSION_RANGE_RE = /(?:^\s*(?:\^|~|>=|<=|>|<|=)|\s-\s|\|\||(?:\.|^)[xX*](?:\.|$))/;
const ICON_SIZE_RE = /^(?:\d+x\d+|any)$/;
const ALLOWED_ICON_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/svg+xml",
  "image/webp",
]);
const ALLOWED_INPUT_FORMATS = new Set(["string", "number", "boolean", "filepath"]);
const ALLOWED_REPO_SOURCES = new Set(["github", "gitlab"]);

function isHttpsUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function collectOversizedStrings(value, trail, issues) {
  if (typeof value === "string") {
    const bytes = Buffer.byteLength(value, "utf8");
    if (bytes > MAX_FIELD_BYTES) {
      issues.push(`${trail}: string exceeds Official Registry 4096-byte limit (${bytes} bytes)`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => collectOversizedStrings(item, `${trail}[${idx}]`, issues));
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (Buffer.byteLength(k, "utf8") > MAX_FIELD_BYTES) {
        issues.push(`${trail}.${k}: key exceeds Official Registry 4096-byte limit`);
      }
      collectOversizedStrings(v, `${trail}.${k}`, issues);
    }
  }
}

export function normalizeTargetVersion(raw) {
  const clean = String(raw || "").trim().replace(/^v(?=\d)/i, "");
  if (!clean) {
    throw new Error("Target version cannot be empty.");
  }
  if (clean.toLowerCase() === "latest" || VERSION_RANGE_RE.test(clean) || !SEMVER_EXACT_RE.test(clean)) {
    throw new Error(`Invalid exact SemVer version for Official MCP Registry: "${raw}"`);
  }
  return clean;
}

function validateInputObject(input, trail, issues) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    issues.push(`${trail}: expected object`);
    return;
  }
  if (input.format !== undefined && !ALLOWED_INPUT_FORMATS.has(input.format)) {
    issues.push(`${trail}.format: unsupported input format "${input.format}"`);
  }
  if (input.isRequired !== undefined && typeof input.isRequired !== "boolean") {
    issues.push(`${trail}.isRequired: must be boolean`);
  }
  if (input.isSecret !== undefined && typeof input.isSecret !== "boolean") {
    issues.push(`${trail}.isSecret: must be boolean`);
  }
  if (input.choices !== undefined) {
    if (!Array.isArray(input.choices) || input.choices.some((c) => typeof c !== "string" || !c)) {
      issues.push(`${trail}.choices: must be an array of non-empty strings`);
    }
  }
}

function validateArgument(arg, trail, issues) {
  validateInputObject(arg, trail, issues);
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) return;
  if (arg.type === "positional") {
    const hasValue = typeof arg.value === "string" && arg.value.length > 0;
    const hasHint = typeof arg.valueHint === "string" && arg.valueHint.length > 0;
    if (!hasValue && !hasHint) {
      issues.push(`${trail}: positional argument must provide "value" or "valueHint"`);
    }
  } else if (arg.type === "named") {
    if (typeof arg.name !== "string" || !arg.name.startsWith("-") || arg.name.includes(" ")) {
      issues.push(`${trail}.name: named argument must be a CLI flag starting with '-' (got "${arg.name}")`);
    } else {
      if (typeof arg.value === "string" && arg.value.startsWith(arg.name)) {
        issues.push(`${trail}.value: named argument value must not start with flag name "${arg.name}"`);
      }
      if (typeof arg.default === "string" && arg.default.startsWith(arg.name)) {
        issues.push(`${trail}.default: named argument default must not start with flag name "${arg.name}"`);
      }
    }
  } else {
    issues.push(`${trail}.type: must be "positional" or "named" (got "${arg.type}")`);
  }
}

/**
 * Validate a server.json object against Official MCP Registry 2025-12-11 schema
 * and LocalMCP package invariants.
 */
export function validateServerManifest(
  manifest,
  {
    expectedVersion = "",
    expectedMcpName = "",
    expectedIdentifier = MCP_NPM_PACKAGE_IDENTIFIER,
  } = {}
) {
  const issues = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return { ok: false, issues: ["server.json root must be a JSON object"] };
  }

  const compactBytes = Buffer.byteLength(JSON.stringify(manifest), "utf8");
  if (compactBytes > MAX_SUBMISSION_BYTES) {
    issues.push(`submission size ${compactBytes} bytes exceeds Official Registry limit of ${MAX_SUBMISSION_BYTES} bytes`);
  }

  if (manifest.$schema !== MCP_REGISTRY_SCHEMA_URL) {
    issues.push(`$schema must be "${MCP_REGISTRY_SCHEMA_URL}" (got "${manifest.$schema}")`);
  }

  const name = String(manifest.name || "");
  if (name.length < 3 || name.length > 200 || !SERVER_NAME_RE.test(name) || name.split("/").length !== 2) {
    issues.push(`name "${name}" must match reverse-DNS "namespace/server-name" format`);
  }
  if (expectedMcpName && name !== expectedMcpName) {
    issues.push(`name "${name}" does not match expected mcpName "${expectedMcpName}"`);
  }

  if (manifest.title !== undefined) {
    if (typeof manifest.title !== "string" || manifest.title.length < 1 || manifest.title.length > 100) {
      issues.push(`title must be a string between 1 and 100 chars (got length ${String(manifest.title || "").length})`);
    }
  }

  const description = manifest.description;
  if (typeof description !== "string" || description.length < 1 || description.length > 100) {
    issues.push(`description must be a string between 1 and 100 chars (got length ${String(description || "").length})`);
  }

  const version = String(manifest.version || "");
  if (
    !version ||
    version.length > 255 ||
    version.toLowerCase() === "latest" ||
    VERSION_RANGE_RE.test(version) ||
    !SEMVER_EXACT_RE.test(version)
  ) {
    issues.push(`version "${version}" must be a specific SemVer string (not a range or "latest")`);
  }
  if (expectedVersion && version !== expectedVersion) {
    issues.push(`version "${version}" does not match expected version "${expectedVersion}"`);
  }

  if (manifest.websiteUrl !== undefined && !isHttpsUrl(manifest.websiteUrl)) {
    issues.push(`websiteUrl must be a valid https:// URL (got "${manifest.websiteUrl}")`);
  }

  if (manifest.repository !== undefined) {
    const repo = manifest.repository;
    if (!repo || typeof repo !== "object" || Array.isArray(repo)) {
      issues.push("repository must be an object");
    } else {
      if (!isHttpsUrl(repo.url)) {
        issues.push(`repository.url must be a valid https:// URL (got "${repo.url}")`);
      }
      if (!ALLOWED_REPO_SOURCES.has(repo.source)) {
        issues.push(`repository.source must be "github" or "gitlab" (got "${repo.source}")`);
      }
      if (repo.id !== undefined && (typeof repo.id !== "string" || !repo.id.trim())) {
        issues.push("repository.id must be a non-empty string when provided");
      }
    }
  }

  if (manifest.icons !== undefined) {
    if (!Array.isArray(manifest.icons)) {
      issues.push("icons must be an array");
    } else {
      manifest.icons.forEach((icon, idx) => {
        const trail = `icons[${idx}]`;
        if (!icon || typeof icon !== "object" || Array.isArray(icon)) {
          issues.push(`${trail} must be an object`);
          return;
        }
        if (!isHttpsUrl(icon.src) || icon.src.length > 255) {
          issues.push(`${trail}.src must be an https:// URL <= 255 chars`);
        }
        if (icon.mimeType !== undefined && !ALLOWED_ICON_MIME_TYPES.has(icon.mimeType)) {
          issues.push(`${trail}.mimeType "${icon.mimeType}" is not in Official Registry allowed MIME types`);
        }
        if (icon.sizes !== undefined) {
          if (!Array.isArray(icon.sizes) || icon.sizes.some((s) => typeof s !== "string" || !ICON_SIZE_RE.test(s))) {
            issues.push(`${trail}.sizes entries must match WxH or "any"`);
          }
        }
        if (icon.theme !== undefined && icon.theme !== "light" && icon.theme !== "dark") {
          issues.push(`${trail}.theme must be "light" or "dark"`);
        }
      });
    }
  }

  if (manifest._meta !== undefined) {
    if (!manifest._meta || typeof manifest._meta !== "object" || Array.isArray(manifest._meta)) {
      issues.push("_meta must be an object");
    } else {
      for (const key of Object.keys(manifest._meta)) {
        if (key !== PUBLISHER_META_KEY) {
          issues.push(`_meta.${key}: Official Registry preserves only "${PUBLISHER_META_KEY}"`);
        }
      }
      if (PUBLISHER_META_KEY in manifest._meta) {
        const extBytes = Buffer.byteLength(JSON.stringify(manifest._meta[PUBLISHER_META_KEY]), "utf8");
        if (extBytes > MAX_META_EXTENSION_BYTES) {
          issues.push(`_meta publisher-provided extension exceeds ${MAX_META_EXTENSION_BYTES} bytes (${extBytes} bytes)`);
        }
      }
    }
  }

  if (!Array.isArray(manifest.packages) || manifest.packages.length === 0) {
    issues.push("packages must be a non-empty array");
  } else {
    collectOversizedStrings(manifest.packages, "packages", issues);
    let foundPrimaryNpm = false;
    manifest.packages.forEach((pkg, idx) => {
      const trail = `packages[${idx}]`;
      if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) {
        issues.push(`${trail} must be an object`);
        return;
      }
      if (!pkg.registryType || typeof pkg.registryType !== "string") {
        issues.push(`${trail}.registryType is required`);
      }
      if (!pkg.identifier || typeof pkg.identifier !== "string" || /\s/.test(pkg.identifier) || pkg.identifier === "." || pkg.identifier === "..") {
        issues.push(`${trail}.identifier "${pkg.identifier}" is invalid`);
      }
      if (!pkg.transport || typeof pkg.transport !== "object") {
        issues.push(`${trail}.transport is required`);
      }
      if (pkg.registryType === "npm") {
        if (pkg.registryBaseUrl && pkg.registryBaseUrl !== MCP_NPM_REGISTRY_BASE_URL) {
          issues.push(`${trail}.registryBaseUrl must be "${MCP_NPM_REGISTRY_BASE_URL}" for npm packages`);
        }
        if (pkg.fileSha256 !== undefined) {
          issues.push(`${trail}.fileSha256 is forbidden for npm packages`);
        }
        const pkgVer = String(pkg.version || "");
        if (!pkgVer || pkgVer.toLowerCase() === "latest" || VERSION_RANGE_RE.test(pkgVer) || !SEMVER_EXACT_RE.test(pkgVer)) {
          issues.push(`${trail}.version "${pkgVer}" must be an exact SemVer version`);
        }
        if (version && pkgVer !== version) {
          issues.push(`${trail}.version "${pkgVer}" must match top-level version "${version}"`);
        }
        if (pkg.identifier === expectedIdentifier) {
          foundPrimaryNpm = true;
          if (pkg.transport?.type !== "stdio") {
            issues.push(`${trail}.transport.type must be "stdio" for ${expectedIdentifier}`);
          }
          if (pkg.runtimeHint !== "npx") {
            issues.push(`${trail}.runtimeHint should be "npx" for ${expectedIdentifier}`);
          }
          if (!Array.isArray(pkg.packageArguments) || pkg.packageArguments.length === 0) {
            issues.push(`${trail}.packageArguments must include positional "stdio" subcommand`);
          } else {
            const first = pkg.packageArguments[0];
            if (first?.type !== "positional" || first?.value !== "stdio") {
              issues.push(`${trail}.packageArguments[0] must be { type: "positional", value: "stdio" }`);
            }
          }
        }
      }
      if (pkg.packageArguments !== undefined) {
        if (!Array.isArray(pkg.packageArguments)) {
          issues.push(`${trail}.packageArguments must be an array`);
        } else {
          pkg.packageArguments.forEach((arg, aIdx) => validateArgument(arg, `${trail}.packageArguments[${aIdx}]`, issues));
        }
      }
      if (pkg.runtimeArguments !== undefined) {
        if (!Array.isArray(pkg.runtimeArguments)) {
          issues.push(`${trail}.runtimeArguments must be an array`);
        } else {
          pkg.runtimeArguments.forEach((arg, aIdx) => validateArgument(arg, `${trail}.runtimeArguments[${aIdx}]`, issues));
        }
      }
      if (pkg.environmentVariables !== undefined) {
        if (!Array.isArray(pkg.environmentVariables)) {
          issues.push(`${trail}.environmentVariables must be an array`);
        } else {
          pkg.environmentVariables.forEach((envVar, eIdx) => {
            const eTrail = `${trail}.environmentVariables[${eIdx}]`;
            validateInputObject(envVar, eTrail, issues);
            if (!envVar || typeof envVar.name !== "string" || !envVar.name.trim()) {
              issues.push(`${eTrail}.name must be a non-empty string`);
            }
          });
        }
      }
    });
    if (expectedIdentifier && !foundPrimaryNpm) {
      issues.push(`packages must contain an npm entry with identifier "${expectedIdentifier}"`);
    }
  }

  if (manifest.remotes !== undefined) {
    collectOversizedStrings(manifest.remotes, "remotes", issues);
  }

  return { ok: issues.length === 0, issues };
}

/**
 * Return a deep-cloned server.json with top-level version and localmcp-cli npm
 * package versions updated to targetVersion without mutating the source object.
 */
export function buildServerManifestForVersion(baseManifest, targetVersion) {
  const version = normalizeTargetVersion(targetVersion);
  const cloned = JSON.parse(JSON.stringify(baseManifest));
  cloned.version = version;
  if (Array.isArray(cloned.packages)) {
    for (const pkg of cloned.packages) {
      if (pkg && pkg.registryType === "npm" && pkg.identifier === MCP_NPM_PACKAGE_IDENTIFIER) {
        pkg.version = version;
      }
    }
  }
  const check = validateServerManifest(cloned, {
    expectedVersion: version,
    expectedMcpName: cloned.name,
  });
  if (!check.ok) {
    throw new Error(`Rendered server.json failed validation:\n  - ${check.issues.join("\n  - ")}`);
  }
  return cloned;
}

/**
 * Verify that every npm package declared in server.json is publicly propagated
 * on registry.npmjs.org and carries the exact matching mcpName field required
 * by Official MCP Registry ownership verification.
 */
export async function waitForNpmRegistryPackages(
  manifest,
  {
    timeoutMs = 10 * 60 * 1000,
    pollIntervalMs = 15 * 1000,
    once = false,
    fetchImpl = fetch,
    logger = console,
  } = {}
) {
  const npmPackages = (manifest?.packages || []).filter((p) => p?.registryType === "npm");
  if (npmPackages.length === 0) {
    throw new Error("server.json contains no npm packages to verify.");
  }
  const expectedMcpName = String(manifest.name || "").trim();
  const deadline = Date.now() + timeoutMs;
  const results = [];

  for (const pkg of npmPackages) {
    const baseUrl = String(pkg.registryBaseUrl || MCP_NPM_REGISTRY_BASE_URL).replace(/\/+$/, "");
    if (baseUrl !== MCP_NPM_REGISTRY_BASE_URL) {
      throw new Error(`Unsupported npm registryBaseUrl "${baseUrl}" (expected "${MCP_NPM_REGISTRY_BASE_URL}")`);
    }
    const identifier = String(pkg.identifier || "").trim();
    const version = String(pkg.version || "").trim();
    if (!identifier || !version) {
      throw new Error("Missing npm package identifier or version in server.json");
    }
    const url = `${baseUrl}/${encodeURIComponent(identifier)}/${encodeURIComponent(version)}`;

    while (true) {
      logger.log(`Checking npm package metadata: ${url}`);
      const res = await fetchImpl(url, {
        redirect: "error",
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 404) {
        await res.body?.cancel?.().catch(() => {});
        if (once || Date.now() >= deadline) {
          throw new Error(
            `npm package ${identifier}@${version} is not published on ${baseUrl} (HTTP 404). Publish to npm before registering on Official MCP Registry.`
          );
        }
        logger.log(`${identifier}@${version} not yet visible (HTTP 404); retrying in ${Math.round(pollIntervalMs / 1000)}s...`);
        await sleep(pollIntervalMs);
        continue;
      }
      if (!res.ok) {
        const status = res.status;
        await res.body?.cancel?.().catch(() => {});
        if (!once && (status === 429 || status >= 500) && Date.now() < deadline) {
          logger.log(`Transient npm HTTP ${status} for ${identifier}@${version}; retrying in ${Math.round(pollIntervalMs / 1000)}s...`);
          await sleep(pollIntervalMs);
          continue;
        }
        throw new Error(`npm registry returned HTTP ${status} for ${url}`);
      }
      const meta = await res.json();
      if (meta.name !== identifier || meta.version !== version) {
        throw new Error(`Unexpected npm metadata for ${url}: got ${meta.name}@${meta.version}`);
      }
      if (String(meta.mcpName || "").trim() !== expectedMcpName) {
        throw new Error(
          `npm package ${identifier}@${version} is published without matching mcpName "${expectedMcpName}" (got ${JSON.stringify(meta.mcpName ?? null)}). npm versions are immutable; publish a newer version built by scripts/pack-npm.js.`
        );
      }
      results.push({ identifier, version, mcpName: meta.mcpName, url });
      logger.log(`Verified npm package ownership: ${identifier}@${version} (mcpName=${meta.mcpName})`);
      break;
    }
  }
  return results;
}

function parseCliArgs(argv) {
  const cmd = argv[0] || "validate";
  const opts = {};
  for (let i = 1; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === "--once") {
      opts.once = true;
    } else if (tok.startsWith("--")) {
      const key = tok.slice(2);
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("--")) {
        throw new Error(`Missing value for flag ${tok}`);
      }
      opts[key] = val;
      i += 1;
    } else if (!opts.file) {
      opts.file = tok;
    } else {
      throw new Error(`Unexpected positional argument: ${tok}`);
    }
  }
  return { cmd, opts };
}

async function runCli() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const { cmd, opts } = parseCliArgs(process.argv.slice(2));
  const filePath = path.resolve(opts.file || path.join(repoRoot, "server.json"));
  const manifest = JSON.parse(readFileSync(filePath, "utf8"));

  if (cmd === "validate") {
    const pkgPath = path.join(repoRoot, "package.json");
    const expectedMcpName = opts["mcp-name"] || manifest.name;
    let expectedVersion = opts.version ? normalizeTargetVersion(opts.version) : "";
    if (!expectedVersion && filePath === path.join(repoRoot, "server.json")) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
        expectedVersion = String(pkg.version || "").trim();
      } catch {}
    }
    const res = validateServerManifest(manifest, { expectedVersion, expectedMcpName });
    if (!res.ok) {
      console.error(`server.json validation failed (${res.issues.length} issue(s)):\n  - ${res.issues.join("\n  - ")}`);
      process.exit(1);
    }
    console.log(`server.json OK: ${manifest.name}@${manifest.version} (${filePath})`);
    return;
  }

  if (cmd === "render") {
    if (!opts.version) {
      throw new Error("render requires --version <semver>");
    }
    if (!opts.out) {
      throw new Error("render requires --out <path>");
    }
    const rendered = buildServerManifestForVersion(manifest, opts.version);
    const outPath = path.resolve(opts.out);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(rendered, null, 2) + "\n", "utf8");
    console.log(`Rendered ${rendered.name}@${rendered.version} -> ${outPath}`);
    return;
  }

  if (cmd === "wait-npm") {
    const timeoutMs = Number(opts["timeout-sec"] || 600) * 1000;
    const pollIntervalMs = Number(opts["poll-sec"] || 15) * 1000;
    await waitForNpmRegistryPackages(manifest, {
      timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 600000,
      pollIntervalMs: Number.isFinite(pollIntervalMs) && pollIntervalMs > 0 ? pollIntervalMs : 15000,
      once: Boolean(opts.once),
    });
    return;
  }

  throw new Error(`Unknown command "${cmd}". Expected: validate | render | wait-npm`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  runCli().catch((err) => {
    console.error(err?.message || String(err));
    process.exit(1);
  });
}
