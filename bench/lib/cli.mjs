// Shared argument parsing and result plumbing for every bench case.
//
// All cases expose one interface:
//
//   node bench/<case>.mjs --stock <pkg dir> --patched <pkg dir> --runs <n> --json <out>
//
// <pkg dir> is a built jiti checkout: package.json + lib/ + dist/, i.e. what
// `pnpm build` leaves in the repo root. A case measures the two builds
// interleaved (pair i: stock then patched, order swapped on odd i) and writes
//
//   { case, runs, stock: number[], patched: number[], unit, meta }
//
// where stock[i] and patched[i] are the two measurements of pair i.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { median } from "./stats.mjs";

export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      out._.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      out[key] = true;
    } else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

export function log(caseName, ...msg) {
  process.stderr.write(`[${caseName}] ${msg.join(" ")}\n`);
}

export function die(msg) {
  process.stderr.write(`error: ${msg}\n`);
  process.exit(1);
}

export function usage(caseName, extra = "") {
  return [
    `usage: node bench/${caseName}.mjs --stock <pkg dir> --patched <pkg dir> [--runs <n>] [--json <out>]`,
    "",
    "  --stock    built jiti checkout WITHOUT the fix (package.json + lib/ + dist/)",
    "  --patched  built jiti checkout WITH the fix",
    "  --runs     interleaved pairs to measure (default 10)",
    "  --json     write the result JSON here",
    extra,
  ]
    .filter(Boolean)
    .join("\n");
}

function assertPackageDir(dir, label) {
  if (!dir || !existsSync(dir)) die(`${label}: no such directory: ${dir || "(missing --" + label + ")"}`);
  for (const rel of ["package.json", "lib/jiti.cjs", "dist/jiti.cjs"]) {
    if (!existsSync(join(dir, rel))) {
      die(`${label}: ${dir} is not a built jiti package (missing ${rel}); run "pnpm build" in it`);
    }
  }
}

export function packageVersion(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
  } catch {
    return undefined;
  }
}

/** Parse + validate the shared CLI, and resolve the two package dirs. */
export function defineCase(caseName, options = {}) {
  const args = parseArgs();
  if (args.help || args.h) {
    console.log(usage(caseName, options.usage));
    process.exit(0);
  }
  const stock = resolve(String(args.stock || ""));
  const patched = resolve(String(args.patched || ""));
  assertPackageDir(stock, "stock");
  assertPackageDir(patched, "patched");
  const runs = Number(args.runs ?? options.runs ?? 10);
  if (!Number.isInteger(runs) || runs < 1) die(`--runs must be a positive integer, got ${args.runs}`);
  const json = args.json ? resolve(String(args.json)) : undefined;
  return { args, case: caseName, stock, patched, runs, json };
}

function ciMeta() {
  const ci = {};
  for (const [key, env] of [
    ["repository", "GITHUB_REPOSITORY"],
    ["runId", "GITHUB_RUN_ID"],
    ["sha", "GITHUB_SHA"],
    ["ref", "GITHUB_REF_NAME"],
    ["serverUrl", "GITHUB_SERVER_URL"],
  ]) {
    if (process.env[env]) ci[key] = process.env[env];
  }
  return ci;
}

/** The metadata every case writes: node, os, versions of both builds. */
export function baseMeta(ctx, extra = {}) {
  const { versions, ...rest } = extra;
  return {
    node: process.version,
    os: `${process.platform}-${process.arch}`,
    versions: {
      stock: packageVersion(ctx.stock),
      patched: packageVersion(ctx.patched),
      node: process.versions.node,
      ...versions,
    },
    runner: {
      leg: process.env.BENCH_LEG || null,
      platform: process.env.BENCH_PLATFORM || null,
    },
    ci: ciMeta(),
    generatedAt: new Date().toISOString(),
    ...rest,
  };
}

/** Write the result JSON and print a one-line summary to stdout. */
export function finish(ctx, { stock, patched, unit, meta }) {
  const result = { case: ctx.case, runs: ctx.runs, stock, patched, unit, meta };
  if (ctx.json) {
    mkdirSync(dirname(ctx.json), { recursive: true });
    writeFileSync(ctx.json, JSON.stringify(result, null, 2) + "\n");
  }
  const fmt = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : "n/a");
  console.log(
    `${ctx.case}: n=${stock.length}/${patched.length} ${unit} stock=${fmt(median(stock))} patched=${fmt(median(patched))}${ctx.json ? " -> " + ctx.json : ""}`,
  );
  return result;
}
