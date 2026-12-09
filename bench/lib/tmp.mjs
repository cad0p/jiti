// Temporary roots for fixtures. os.tmpdir() (honours TMPDIR) so CI runners and a
// local box behave the same; every case removes its root when it is done.
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export function makeTempRoot(prefix) {
  const base = process.env.BENCH_TMP || tmpdir();
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, `jiti-bench-${prefix}-`));
}

export function copyDir(src, dst) {
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst, { recursive: true, force: true, dereference: false });
}

export function removeDir(dir) {
  if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}
