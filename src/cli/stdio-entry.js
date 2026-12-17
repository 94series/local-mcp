#!/usr/bin/env node
// Inspired by community Go port x500x/local-mcp-go (https://github.com/ssesweb/local-mcp/issues/32)
import "../core/require-node24.js";
import { installStdioOutputGuard } from "./stdio-guard.js";
import { options, translate } from "./options.js";
import { startStdio } from "./stdio.js";

installStdioOutputGuard();

try {
  const rawArgs = process.argv.slice(2);
  const normalizedArgs = rawArgs[0] === "stdio" ? rawArgs : ["stdio", ...rawArgs];
  const opts = options(normalizedArgs);
  const t = translate(opts.lang);
  await startStdio(opts, opts.lang, t);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
