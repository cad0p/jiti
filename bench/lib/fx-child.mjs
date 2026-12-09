// One measurement: import the fixture's entry through one jiti build, in a
// fresh process, and report the wall time of the import alone.
//
//   node bench/lib/fx-child.mjs --pkg <dir> --fixture <dir> --mode sync|async
//        [--module-cache true|false]
//
// The timed region excludes process startup and jiti's own load, so the sample
// is the per-edge work the fix targets. fs.readFileSync is wrapped to count how
// many times the shared dependency's source and package.json are read.
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import fs from "node:fs";
import { join } from "node:path";
import { parseArgs } from "./cli.mjs";

const args = parseArgs();
const pkgDir = args.pkg;
const fixture = args.fixture;
const mode = args.mode === "sync" ? "sync" : "async";
const moduleCache = args["module-cache"] !== "false";
const entry = join(fixture, "entry.ts");
const depFile = join(fixture, "node_modules", "esm-dep", "index.js");
const cjsDepFile = join(fixture, "node_modules", "cjs-dep", "index.js");

const reads = { depSource: 0, depPackageJson: 0, total: 0 };
const originalReadFileSync = fs.readFileSync;
fs.readFileSync = function (path, ...rest) {
  const str = String(path);
  reads.total++;
  if (str === depFile || str === cjsDepFile) reads.depSource++;
  if (str === join(fixture, "node_modules", "esm-dep", "package.json")) reads.depPackageJson++;
  return originalReadFileSync.call(this, path, ...rest);
};

const createJiti = createRequire(join(pkgDir, "package.json"))(join(pkgDir, "lib/jiti.cjs"));
const jiti = createJiti(entry, { moduleCache });

const start = performance.now();
if (mode === "sync") {
  jiti(entry);
} else {
  await jiti.import(entry);
}
const ms = performance.now() - start;

const out = {
  ms: Number(ms.toFixed(2)),
  depEvaluations: globalThis.__jitiBenchDepEvals,
  depSourceReads: reads.depSource,
  depPackageJsonReads: reads.depPackageJson,
  totalReadFileSync: reads.total,
  rss: process.memoryUsage().rss,
  heapUsed: process.memoryUsage().heapUsed,
  maxRss: process.resourceUsage().maxRSS * (process.platform === "linux" ? 1024 : 1),
};
process.stdout.write(JSON.stringify(out) + "\n");
