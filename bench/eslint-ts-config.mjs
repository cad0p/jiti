#!/usr/bin/env node
/**
 * Case: ESLint 9 loading a TypeScript flat config (eslint.config.ts) through
 * jiti. Measures `eslint --print-config file.ts` for a stock and a patched
 * jiti build, interleaved in pairs (the order alternates per pair).
 *
 * Usage:
 *   node bench/eslint-ts-config.mjs \
 *     --stock <built-jiti-package-dir> --patched <built-jiti-package-dir> \
 *     --runs <n> [--json <out.json>] [--warmup <n>] [--keep]
 *
 * The fixture (ESLint + @eslint/js + typescript-eslint + eslint-plugin-unicorn)
 * is installed into a fresh temp dir with npm; nothing outside that dir is
 * touched. The two jiti builds are swapped into <fixture>/node_modules/jiti,
 * which is where ESLint's config loader looks the library up, and the build in
 * place is identified by the sha256 of dist/jiti.cjs. A JITI_DEBUG probe
 * confirms that eslint.config.ts is transpiled by jiti and counts jiti's
 * native-ESM import decisions/hits.
 *
 * Runs use JITI_CACHE=0 so neither build can be warmed by a cache directory
 * left behind by the other (or by an earlier run).
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

const CASE = "eslint-ts-config";
const DEPS = [
  "eslint@^9",
  "@eslint/js@^9",
  "typescript-eslint@^8",
  "eslint-plugin-unicorn@^56",
];
const RUN_TIMEOUT_MS = 180_000;

// --- cli -------------------------------------------------------------------

function usage(message) {
  if (message) console.error(`error: ${message}`);
  console.error(
    `usage: node bench/${CASE}.mjs --stock <pkg dir> --patched <pkg dir> --runs <n> [--json <out>] [--warmup <n>] [--keep]`,
  );
  process.exit(2);
}

function parseArgs(argv) {
  const out = { runs: 0, warmup: 1, json: undefined, keep: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) usage(`missing value for ${a}`);
      return v;
    };
    if (a === "--stock") out.stock = next();
    else if (a === "--patched") out.patched = next();
    else if (a === "--runs") out.runs = Number(next());
    else if (a === "--warmup") out.warmup = Number(next());
    else if (a === "--json") out.json = next();
    else if (a === "--keep") out.keep = true;
    else if (a === "--help" || a === "-h") usage();
    else usage(`unknown argument ${a}`);
  }
  if (!out.stock || !out.patched) usage("--stock and --patched are required");
  if (!Number.isInteger(out.runs) || out.runs < 1)
    usage("--runs must be a positive integer");
  if (!Number.isInteger(out.warmup) || out.warmup < 0)
    usage("--warmup must be a non-negative integer");
  return out;
}

const args = parseArgs(process.argv.slice(2));

// --- helpers ---------------------------------------------------------------

const sha256 = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

function assertJitiBuild(dir, label) {
  for (const p of ["dist/jiti.cjs", "lib/jiti.mjs", "package.json"]) {
    if (!existsSync(join(dir, p))) {
      throw new Error(
        `${label} is not a built jiti package: ${join(dir, p)} missing`,
      );
    }
  }
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  return { dir, version: pkg.version, sha256: sha256(join(dir, "dist/jiti.cjs")) };
}

const stockBuild = assertJitiBuild(args.stock, "--stock");
const patchedBuild = assertJitiBuild(args.patched, "--patched");
if (stockBuild.sha256 === patchedBuild.sha256) {
  throw new Error(
    "--stock and --patched have identical dist/jiti.cjs; nothing to compare",
  );
}

function run(cmd, cmdArgs, opts) {
  return new Promise((resolve) => {
    const started = performance.now();
    const child = spawn(cmd, cmdArgs, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), RUN_TIMEOUT_MS);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ ms: performance.now() - started, code, signal, stdout, stderr });
    });
  });
}

const plain = (s) => s.replace(/\u001B\[[0-9;]*m/g, "");
const count = (log, needle) =>
  log.split("\n").filter((l) => l.includes(needle)).length;

const CHILD_ENV = (() => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("JITI_")) delete env[k];
  delete env.NODE_OPTIONS;
  return {
    ...env,
    JITI_CACHE: "0",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    npm_config_update_notifier: "false",
  };
})();

// --- fixture ---------------------------------------------------------------

const fixture = mkdtempSync(join(tmpdir(), "jiti-bench-eslint-"));
writeFileSync(
  join(fixture, "package.json"),
  JSON.stringify({ name: "jiti-light-bench", private: true, type: "module" }, null, 2) + "\n",
);

// The config imports two ESM plugin packages directly and again from a shared
// preset module: that repeated edge is what the fix targets.
writeFileSync(
  join(fixture, "eslint.shared.ts"),
  [
    `import js from "@eslint/js";`,
    `import unicorn from "eslint-plugin-unicorn";`,
    ``,
    `export const shared = [`,
    `  js.configs.recommended,`,
    `  unicorn.configs["flat/recommended"],`,
    `  { rules: { "unicorn/prevent-abbreviations": "off" } },`,
    `];`,
    ``,
  ].join("\n"),
);

writeFileSync(
  join(fixture, "eslint.config.ts"),
  [
    `import js from "@eslint/js";`,
    `import unicorn from "eslint-plugin-unicorn";`,
    `import tseslint from "typescript-eslint";`,
    `import { shared } from "./eslint.shared";`,
    ``,
    `export default tseslint.config(`,
    `  js.configs.recommended,`,
    `  unicorn.configs["flat/recommended"],`,
    `  ...shared,`,
    `  ...tseslint.configs.recommended,`,
    `  { files: ["**/*.ts"], rules: { "@typescript-eslint/no-explicit-any": "warn" } },`,
    `);`,
    ``,
  ].join("\n"),
);

writeFileSync(
  join(fixture, "file.ts"),
  `export const add = (a: number, b: number): number => a + b;\n`,
);

console.log(`[${CASE}] fixture ${fixture}`);
const install = await run(
  "npm",
  ["install", "--no-audit", "--no-fund", "--loglevel=error", ...DEPS],
  { cwd: fixture, env: CHILD_ENV },
);
if (install.code !== 0) {
  console.error(plain(install.stdout + install.stderr).slice(-4000));
  throw new Error(`npm install failed with code ${install.code}`);
}

const installed = {};
for (const name of [
  "eslint",
  "@eslint/js",
  "typescript-eslint",
  "eslint-plugin-unicorn",
]) {
  installed[name] = JSON.parse(
    readFileSync(join(fixture, "node_modules", name, "package.json"), "utf8"),
  ).version;
}
const eslintBin = join(fixture, "node_modules/eslint/bin/eslint.js");

// --- build swap + probe ----------------------------------------------------

const dest = join(fixture, "node_modules/jiti");

function useBuild(build) {
  rmSync(dest, { recursive: true, force: true });
  for (const p of ["dist", "lib", "package.json", "README.md", "LICENSE"]) {
    if (existsSync(join(build.dir, p))) {
      cpSync(join(build.dir, p), join(dest, p), { recursive: true });
    }
  }
  rmSync(join(fixture, "node_modules/.cache"), { recursive: true, force: true });
  const loaded = sha256(join(dest, "dist/jiti.cjs"));
  if (loaded !== build.sha256) {
    throw new Error(`wrong jiti build installed in ${dest}`);
  }
}

async function probe(build, label) {
  useBuild(build);
  const res = await run(process.execPath, [eslintBin, "--print-config", "file.ts"], {
    cwd: fixture,
    env: {
      ...CHILD_ENV,
      JITI_DEBUG: "1",
      NODE_OPTIONS: `--import ${new URL("./_console-json.mjs", import.meta.url).pathname}`,
    },
  });
  const log = plain(res.stderr);
  if (res.code !== 0) {
    throw new Error(`probe failed for ${label}: ${log.slice(-3000)}`);
  }
  if (!log.includes("eslint.config.ts") || !log.includes("[transpile]")) {
    throw new Error(`jiti did not transpile eslint.config.ts for ${label}`);
  }
  // ESLint prints the printed config with console.log, which the probe's
  // preload redirects to stderr together with jiti's debug lines.
  const printedConfig = log.slice(log.indexOf("{"), log.lastIndexOf("}") + 1);
  let printedRules = 0;
  try {
    printedRules = Object.keys(JSON.parse(printedConfig).rules || {}).length;
  } catch {
    throw new Error(`eslint --print-config did not print JSON for ${label}`);
  }
  if (printedRules === 0) {
    throw new Error(`eslint --print-config printed no rules for ${label}`);
  }
  const counts = {
    nativeImportDecisions: count(log, "[native] [import]"),
    nativeImportMemoHits: count(log, "[native] [import] [hit]"),
    transpiles: count(log, "[transpile]"),
    printedRules,
  };
  if (counts.nativeImportDecisions === 0) {
    throw new Error(
      `jiti made no native-ESM import decision for ${label}; the fix cannot be exercised`,
    );
  }
  return counts;
}

const counts = {
  stock: await probe(stockBuild, "stock"),
  patched: await probe(patchedBuild, "patched"),
};
console.log(
  `[${CASE}] counts stock=${JSON.stringify(counts.stock)} patched=${JSON.stringify(counts.patched)}`,
);

// --- timed runs ------------------------------------------------------------

async function timed(label, build) {
  useBuild(build);
  const res = await run(process.execPath, [eslintBin, "--print-config", "file.ts"], {
    cwd: fixture,
    env: CHILD_ENV,
  });
  if (res.code !== 0) {
    throw new Error(
      `${label} run failed (code ${res.code}): ${plain(res.stdout + res.stderr).slice(-3000)}`,
    );
  }
  JSON.parse(res.stdout);
  return Math.round(res.ms * 10) / 10;
}

for (let i = 0; i < args.warmup; i++) {
  await timed("stock", stockBuild);
  await timed("patched", patchedBuild);
}

const series = { stock: [], patched: [] };
for (let i = 1; i <= args.runs; i++) {
  // Alternate the order inside the pair so drift hits both builds.
  const order = i % 2 ? ["stock", "patched"] : ["patched", "stock"];
  for (const label of order) {
    const build = label === "stock" ? stockBuild : patchedBuild;
    const ms = await timed(label, build);
    series[label].push(ms);
    console.log(`[${CASE}] run ${i}/${args.runs} ${label} ${ms} ms`);
  }
}

// --- report ----------------------------------------------------------------

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (x) => Math.round(x * 100) / 100;
const deltas = series.stock.map((v, i) => v - series.patched[i]);
const pct = series.stock.map((v, i) => (100 * (v - series.patched[i])) / v);

const result = {
  case: CASE,
  runs: args.runs,
  stock: series.stock,
  patched: series.patched,
  unit: "ms",
  meta: {
    node: process.version,
    os: `${process.platform} ${process.arch}`,
    versions: {
      ...installed,
      jitiStock: stockBuild.version,
      jitiPatched: patchedBuild.version,
    },
    builds: { stock: stockBuild.sha256, patched: patchedBuild.sha256 },
    env: { JITI_CACHE: "0", warmupRuns: args.warmup },
    counts,
    medians: {
      stock: round(median(series.stock)),
      patched: round(median(series.patched)),
    },
    pairedDeltaMs: {
      median: round(median(deltas)),
      min: round(Math.min(...deltas)),
      max: round(Math.max(...deltas)),
    },
    pairedDeltaPct: {
      median: round(median(pct)),
      min: round(Math.min(...pct)),
      max: round(Math.max(...pct)),
    },
    fixture: args.keep ? fixture : undefined,
  },
};

if (args.json) writeFileSync(args.json, JSON.stringify(result, null, 2) + "\n");
if (!args.keep) rmSync(fixture, { recursive: true, force: true });

console.log(
  `[${CASE}] n=${args.runs} stock median=${result.meta.medians.stock}ms ` +
    `patched median=${result.meta.medians.patched}ms ` +
    `paired delta median=${result.meta.pairedDeltaMs.median}ms ` +
    `(${result.meta.pairedDeltaPct.median}%)`,
);
