import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { parseCodexRolloutFile } from "../../src/ui/sessions/codex.js";
import { getUiCopy } from "../../src/ui/copy.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, "fixtures");

const GOLDEN_FILES = [
  "golden-markdown-stress.jsonl",
  "golden-nested-tools-errors.jsonl",
  "golden-multimodal-steer-bilingual.jsonl",
];

const FORBIDDEN_PII_PATTERNS = [
  { name: "real-email", re: /[a-zA-Z0-9._%+-]+@(?!example\.invalid\b)[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/ },
  { name: "openai-sk-key", re: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: "github-token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: "aws-key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "real-user-profile-path", re: /Users[\\/]+(?!demo|sample|ci)[A-Za-z0-9._-]{3,}/i },
];

test("Golden session fixtures contain zero secrets or real PII", () => {
  for (const name of GOLDEN_FILES) {
    const filePath = path.join(FIXTURES_DIR, name);
    const raw = readFileSync(filePath, "utf8");
    const lines = raw.trim().split(/\r?\n/).filter(Boolean);
    assert.ok(lines.length >= 4, `${name} should have multiple JSONL lines`);
    for (const line of lines) {
      assert.doesNotThrow(() => JSON.parse(line), `${name} contains invalid JSON line`);
    }
    for (const rule of FORBIDDEN_PII_PATTERNS) {
      assert.equal(rule.re.test(raw), false, `${name} matched forbidden pattern: ${rule.name}`);
    }
  }
});

test("Golden session fixtures parse cleanly through Codex rollout parser", () => {
  const loadFixture = (fileName, sessionId) => {
    const full = path.join(FIXTURES_DIR, fileName);
    const st = statSync(full);
    return parseCodexRolloutFile(
      { full, name: fileName, mtimeMs: st.mtimeMs, size: st.size },
      { sessionId, needFull: true }
    );
  };

  const mdParsed = loadFixture("golden-markdown-stress.jsonl", "fixture-md-stress-001");
  assert.ok(mdParsed, "markdown stress fixture should parse");
  assert.equal(mdParsed.sessionId, "fixture-md-stress-001");
  const mdAll = JSON.stringify(mdParsed.timeline || []);
  assert.match(mdAll, /# Architecture Stress Report/);
  assert.match(mdAll, /\| Module \| OwnerRole \|/);
  assert.match(mdAll, /```bash/);
  assert.match(mdAll, /#### Long Command & Code Stress/);

  const toolParsed = loadFixture("golden-nested-tools-errors.jsonl", "fixture-tools-err-002");
  assert.ok(toolParsed, "nested tools fixture should parse");
  assert.equal(toolParsed.sessionId, "fixture-tools-err-002");
  const toolAll = JSON.stringify(toolParsed.timeline || []);
  assert.match(toolAll, /call_synth_001|read_file/);
  assert.match(toolAll, /TypeError: Cannot read properties of undefined/);
  assert.match(toolAll, /resolveThresholds/);

  const mmParsed = loadFixture("golden-multimodal-steer-bilingual.jsonl", "fixture-multimodal-steer-003");
  assert.ok(mmParsed, "multimodal steer fixture should parse");
  assert.equal(mmParsed.sessionId, "fixture-multimodal-steer-003");
  const mmAll = JSON.stringify(mmParsed.timeline || []);
  assert.match(mmAll, /\[steer\]/, "steer message should be preserved");
  assert.match(mmAll, /Summary/, "bilingual final reply should be preserved");
  assert.match(mmAll, /attachments/, "multimodal attachment placeholder should be parsed");

  // Verify en/zh UI copy lookup stays clean for session rendering keys
  for (const loc of ["en", "zh"]) {
    const copy = getUiCopy(loc);
    assert.ok(copy && typeof copy === "object", `getUiCopy(${loc}) should return object`);
    assert.equal(copy.langCode, loc, `getUiCopy(${loc}).langCode should match`);
    assert.ok(copy.session && typeof copy.session === "object", `getUiCopy(${loc}).session should exist`);
  }
});
