import assert from "node:assert/strict";
import { lstat, mkdtemp, mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createFilesystemTools } from "../../src/tools/filesystem.js";

test("batch read preserves individual authorization and bounds the whole response", async (t) => {
  const tempRoot = await realpath(os.tmpdir());
  const dir = await mkdtemp(path.join(tempRoot, "localmcp-batch-read-"));
  const entry = await lstat(dir);
  const resolved = await realpath(dir);
  const normalize = (value) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
  assert.ok(entry.isDirectory() && !entry.isSymbolicLink(), "fixture root must be a real directory");
  assert.match(path.basename(dir), /^localmcp-batch-read-[a-zA-Z0-9]{6}$/);
  assert.equal(normalize(path.dirname(resolved)), normalize(tempRoot), "fixture root must be a direct child of the real temporary root");
  assert.equal(normalize(resolved), normalize(dir), "fixture root must not be redirected");
  t.diagnostic(`batch fixture retained: ${path.basename(dir)}`);
  const allowed = path.join(dir, "allowed");
  const outside = path.join(dir, "outside");
  await mkdir(allowed);
  await mkdir(outside);
  await writeFile(path.join(allowed, "first.txt"), "first\nsecond\n");
  await writeFile(path.join(allowed, "binary.bin"), Buffer.from([0, 255, 7]));
  await writeFile(path.join(allowed, ".env"), "synthetic private data");
  await writeFile(path.join(outside, "private.txt"), "synthetic outside data");
  await symlink(outside, path.join(allowed, "link"), process.platform === "win32" ? "junction" : "dir");
  let checks = 0;
  const config = {
    state: { maxReadBytes: 1048576 },
    async resolveAllowedPath(input, options) {
      checks += 1;
      assert.equal(options.accessMode, "read");
      const resolved = await realpath(path.resolve(allowed, input));
      const relative = path.relative(await realpath(allowed), resolved);
      if (relative.startsWith("..") || path.isAbsolute(relative) || path.basename(resolved) === ".env") throw new Error("blocked");
      return resolved;
    },
  };
  const auth = { requireReadAuth(context) { if (!context?.allowed) throw new Error("denied"); } };
  const tool = createFilesystemTools({ config, auth }).find((entry) => entry.name === "read_file");
  const call = (args, allowedRead = true) => tool.handler(args, { authContext: { allowed: allowedRead } });

  const single = await call({ path: "first.txt", startLine: 2, endLine: 2 });
  assert.equal(single.structuredContent.content, "second");
  const batch = await call({ paths: ["first.txt", ".env", "link/private.txt", "missing.txt", "binary.bin"], encoding: "base64" });
  assert.deepEqual(batch.structuredContent.results.map((entry) => entry.ok), [true, false, false, false, true]);
  assert.equal(batch.structuredContent.results[4].file.content, Buffer.from([0, 255, 7]).toString("base64"));
  assert.equal(JSON.stringify(batch).includes("synthetic private data"), false);
  assert.equal(JSON.stringify(batch).includes("synthetic outside data"), false);
  assert.equal(checks, 6);
  const lines = await call({ paths: ["first.txt", "first.txt"], startLine: 2, endLine: 2 });
  assert.deepEqual(lines.structuredContent.results.map((entry) => entry.file.content), ["second", "second"]);
  const maxItems = await call({ paths: Array(20).fill("first.txt"), maxBytes: 2 });
  assert.equal(maxItems.structuredContent.results.length, 20);
  assert.ok(maxItems.structuredContent.results.every((entry) => entry.ok && entry.file.content === "fi" && entry.file.truncated && !entry.limitedByBatchBudget));
  const lineRange = await call({ paths: ["first.txt"], startLine: 1, endLine: 1 });
  assert.equal(lineRange.structuredContent.results[0].file.truncated, true);
  assert.equal(lineRange.structuredContent.results[0].limitedByBatchBudget, false);
  await writeFile(path.join(allowed, "lines.txt"), "\u7532\r\n\u4e59\r\n");
  const numbered = await call({ paths: ["lines.txt"], startLine: 1, endLine: 1, withLineNumbers: true });
  assert.equal(numbered.structuredContent.results[0].file.content, "1: \u7532");
  assert.equal(numbered.structuredContent.results[0].file.nextLine, 2);
  assert.equal(numbered.structuredContent.results[0].limitedByBatchBudget, false);
  await assert.rejects(call({ path: "first.txt", paths: ["first.txt"] }), /exactly one/);
  await assert.rejects(call({}), /exactly one/);
  await assert.rejects(call({ paths: [] }), /1 to 20/);
  await assert.rejects(call({ paths: Array(21).fill("first.txt") }), /1 to 20/);
  await assert.rejects(call({ paths: ["first.txt"] }, false), /denied/);

  await writeFile(path.join(allowed, "medium.txt"), "a".repeat(128 * 1024));
  const medium = await call({ paths: ["medium.txt"] });
  assert.equal(medium.structuredContent.results[0].file.bytesRead, 128 * 1024);
  assert.equal(medium.structuredContent.results[0].file.eof, true);
  assert.equal(medium.structuredContent.results[0].limitedByBatchBudget, false);

  await writeFile(path.join(allowed, "long-line.txt"), `${"\u4e2d".repeat(200 * 1024)}\r\nend`);
  const longLine = await call({ paths: ["long-line.txt"], startLine: 1, endLine: 1, withLineNumbers: true });
  const longLineResult = longLine.structuredContent.results[0];
  assert.equal(longLineResult.code, "BATCH_LIMIT");
  assert.equal(longLineResult.reason, "USE_SMALLER_RANGE_OR_BYTE_OFFSET");
  assert.equal(Object.hasOwn(longLineResult, "file"), false);
  assert.ok(Buffer.byteLength(JSON.stringify(longLine), "utf8") <= 1048576);
  const shorterLine = await call({ paths: ["long-line.txt"], startLine: 1, endLine: 1, withLineNumbers: true, maxBytes: 12 });
  assert.equal(shorterLine.structuredContent.results[0].file.lineTruncated, true);
  assert.equal(shorterLine.structuredContent.results[0].file.nextLine, 1);
  assert.equal(shorterLine.structuredContent.results[0].limitedByBatchBudget, false);
  const lineBytes = await call({ path: "long-line.txt", byteOffset: 0, maxBytes: 3, encoding: "base64" });
  assert.equal(lineBytes.structuredContent.content, Buffer.from("\u4e2d").toString("base64"));

  await writeFile(path.join(allowed, "multibyte.txt"), "\u4e2d\u6587");
  const halfCharacter = await call({ paths: ["multibyte.txt"], byteOffset: 0, maxBytes: 1 });
  assert.equal(halfCharacter.structuredContent.results[0].code, "UTF8_BYTES_INVALID");
  assert.equal(halfCharacter.structuredContent.results[0].retryEncoding, "base64");
  assert.equal(halfCharacter.structuredContent.results[0].byteOffset, 0);
  const halfRaw = await call({ paths: ["multibyte.txt"], byteOffset: 0, maxBytes: 1, encoding: "base64" });
  assert.equal(halfRaw.structuredContent.results[0].file.content, Buffer.from("\u4e2d").subarray(0, 1).toString("base64"));
  assert.equal(halfRaw.structuredContent.results[0].file.nextOffset, 1);
  const originalSingle = await call({ path: "multibyte.txt", byteOffset: 0, maxBytes: 1 });
  assert.equal(originalSingle.structuredContent.content, "\ufffd");
  assert.equal(originalSingle.structuredContent.nextOffset, 1);

  await writeFile(path.join(allowed, "invalid-utf8.bin"), Buffer.from([0x61, 0xff, 0x62]));
  const invalid = await call({ paths: ["invalid-utf8.bin"], byteOffset: 0 });
  assert.equal(invalid.structuredContent.results[0].code, "UTF8_BYTES_INVALID");
  const invalidLine = await call({ paths: ["invalid-utf8.bin"], startLine: 1 });
  assert.equal(invalidLine.structuredContent.results[0].code, "UTF8_BYTES_INVALID");
  assert.equal(invalidLine.structuredContent.results[0].byteOffset, 0);
  const invalidRaw = await call({ paths: ["invalid-utf8.bin"], encoding: "base64" });
  assert.equal(invalidRaw.structuredContent.results[0].file.content, Buffer.from([0x61, 0xff, 0x62]).toString("base64"));

  const outsideRangeBytes = Buffer.concat([Buffer.from("valid\r\n"), Buffer.from([0xff]), Buffer.from("\r\n")]);
  await writeFile(path.join(allowed, "invalid-outside-range.txt"), outsideRangeBytes);
  const outsideRange = await call({ paths: ["invalid-outside-range.txt"], startLine: 1, endLine: 1, withLineNumbers: true });
  assert.equal(outsideRange.structuredContent.results[0].code, "UTF8_BYTES_INVALID");
  assert.equal(outsideRange.structuredContent.results[0].byteOffset, 0);
  const bytesNotLines = await call({ paths: ["invalid-outside-range.txt"], startLine: 1, endLine: 1, encoding: "base64" });
  assert.equal(bytesNotLines.structuredContent.results[0].file.content, outsideRangeBytes.toString("base64"));
  assert.equal(bytesNotLines.structuredContent.results[0].file.byteOffset, 0);
  assert.equal(Object.hasOwn(bytesNotLines.structuredContent.results[0].file, "startLine"), false);

  await writeFile(path.join(allowed, "incomplete-tail.txt"), "\u4e2d".repeat(349526));
  const incompleteTail = await call({ paths: ["incomplete-tail.txt"] });
  assert.equal(incompleteTail.structuredContent.results[0].code, "UTF8_BYTES_INVALID");
  assert.equal(incompleteTail.structuredContent.results[0].byteOffset, 0);
  assert.equal(incompleteTail.structuredContent.results[0].retryEncoding, "base64");
  const incompleteRaw = await call({ paths: ["incomplete-tail.txt"], encoding: "base64" });
  const incompletePart = incompleteRaw.structuredContent.results[0].file;
  const incompleteRest = await call({ path: "incomplete-tail.txt", byteOffset: incompletePart.nextOffset, encoding: "base64" });
  assert.deepEqual(Buffer.concat([Buffer.from(incompletePart.content, "base64"), Buffer.from(incompleteRest.structuredContent.content, "base64")]), Buffer.from("\u4e2d".repeat(349526)));

  await writeFile(path.join(allowed, "large.txt"), Buffer.alloc(1048576, 0));
  const limited = await call({ paths: Array(20).fill("large.txt") });
  assert.ok(Buffer.byteLength(JSON.stringify(limited), "utf8") <= 1048576);
  assert.equal(limited.structuredContent.results.length, 20);
  assert.ok(limited.structuredContent.results.some((entry) => entry.limitedByBatchBudget || entry.code === "BATCH_LIMIT"));
  assert.ok(limited.structuredContent.results.filter((entry) => entry.ok).every((entry) => entry.file.truncated));
  const firstLimited = limited.structuredContent.results.find((entry) => entry.limitedByBatchBudget);
  assert.ok(firstLimited);
  assert.equal(firstLimited.file.nextOffset, firstLimited.file.bytesRead);
  const resumed = await call({ path: "large.txt", byteOffset: firstLimited.file.nextOffset, maxBytes: 4, encoding: "base64" });
  assert.equal(resumed.structuredContent.byteOffset, firstLimited.file.nextOffset);
  assert.equal(resumed.structuredContent.content, Buffer.alloc(4).toString("base64"));

  await writeFile(path.join(allowed, "unicode.txt"), ("\u0000\u0001\u4e2d\ud83d\ude00").repeat(100000));
  const unicode = await call({ paths: ["unicode.txt"] });
  assert.ok(Buffer.byteLength(JSON.stringify(unicode), "utf8") <= 1048576);
  assert.equal(unicode.structuredContent.results[0].limitedByBatchBudget, true);
  const unicodePart = unicode.structuredContent.results[0].file;
  const unicodeTail = await call({ path: "unicode.txt", byteOffset: unicodePart.nextOffset, encoding: "base64" });
  assert.deepEqual(Buffer.concat([Buffer.from(unicodePart.content, "utf8"), Buffer.from(unicodeTail.structuredContent.content, "base64")]), Buffer.from(("\u0000\u0001\u4e2d\ud83d\ude00").repeat(100000)));
  const binary = await call({ paths: ["large.txt"], encoding: "base64" });
  assert.ok(Buffer.byteLength(JSON.stringify(binary), "utf8") <= 1048576);
  assert.equal(binary.structuredContent.results[0].limitedByBatchBudget, true);

  let resolves = 0;
  const originalResolve = config.resolveAllowedPath;
  config.resolveAllowedPath = async (...params) => {
    resolves += 1;
    if (resolves === 2) throw new Error("permission changed");
    return originalResolve(...params);
  };
  const changingPermission = await call({ paths: ["large.txt", "large.txt"], encoding: "base64" });
  assert.equal(resolves, 2);
  assert.equal(changingPermission.structuredContent.results[0].ok, true);
  assert.equal(changingPermission.structuredContent.results[1].code, "READ_FAILED");

  resolves = 0;
  await writeFile(path.join(allowed, "changing.txt"), "before");
  config.resolveAllowedPath = async (...params) => {
    resolves += 1;
    if (resolves === 2) await writeFile(path.join(allowed, "changing.txt"), "after");
    return originalResolve(...params);
  };
  const changingFile = await call({ paths: ["changing.txt", "changing.txt"] });
  assert.deepEqual(changingFile.structuredContent.results.map((entry) => entry.file.content), ["before", "after"]);
  assert.equal(resolves, 2);
});

