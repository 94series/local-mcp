import { realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export function removeUsageFixture(dir, prefixes) {
  const root = realpathSync(os.tmpdir());
  const target = realpathSync(dir);
  if (path.dirname(target) !== root || !prefixes.some((prefix) => path.basename(target).startsWith(prefix))) {
    throw new Error("Refusing to remove a path outside the test fixture root");
  }
  rmSync(target, { recursive: true, force: true });
}
