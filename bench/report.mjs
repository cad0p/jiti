#!/usr/bin/env node
// Merge the JSON every case wrote into one markdown table (plus a merged JSON).
//
//   node bench/report.mjs --dir <artifacts dir> [--out summary.md] [--json merged.json]
//
// The directory is scanned recursively; each artifact directory name is used as
// the platform label (the workflow downloads one artifact per case per leg). A
// result may carry extra sub-cases in `cases` (nuxt: prepare + dev-ready), which
// are reported as separate rows instead of the top-level arrays.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  deltaPct,
  median,
  pairedDiffs,
  pairedRelativeDiffs,
  quantile,
  round,
  signTest,
  wilcoxonSignedRank,
} from "./lib/stats.mjs";
import { CASES } from "./cases.mjs";

const args = (() => {
  const out = { dir: "." };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, "");
    out[key] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
  }
  return out;
})();

function walk(dir) {
  const entries = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) entries.push(...walk(path));
    else if (name.endsWith(".json")) entries.push(path);
  }
  return entries;
}

function legOf(meta, path) {
  if (meta?.runner?.platform) return `${meta.runner.platform}`;
  const dir = path.split("/").slice(-2, -1)[0] || "";
  // bench-ubuntu-latest-node22-micro-fx7 -> ubuntu-latest node 22
  const match = dir.match(/^bench-(.+)-node(\d+)-/);
  if (match) return `${match[1]} node ${match[2]}`;
  return `${meta?.os ?? "unknown"} ${meta?.node ?? ""}`.trim();
}

function evidence(result, meta) {
  if (meta?.nativePathExercised === false) return "native path not exercised";
  if (meta?.native && typeof meta.native.stock?.decisions === "number") {
    const hits = meta.native.patched?.hits ?? 0;
    return `${meta.native.stock.decisions} -> ${meta.native.patched.decisions} native decisions, ${hits} hits`;
  }
  if (meta?.counters) {
    return `${meta.counters.stock?.depSourceReads} -> ${meta.counters.patched?.depSourceReads} dep reads`;
  }
  if (meta?.decisions && typeof meta.decisions.stock?.nativeImportDecisions === "number") {
    return `${meta.decisions.stock.nativeImportDecisions} -> ${meta.decisions.patched.nativeImportDecisions} decisions`;
  }
  if (meta?.counts && typeof meta.counts.stock?.nativeImportDecisions === "number") {
    const hits = meta.counts.patched?.nativeImportMemoHits ?? 0;
    return `${meta.counts.stock.nativeImportDecisions} -> ${meta.counts.patched.nativeImportDecisions} decisions, ${hits} hits`;
  }
  return "";
}

function fmt(value, unit) {
  if (!Number.isFinite(value)) return "n/a";
  if (unit === "bytes") return `${round(value / 1048576, 1)} MiB`;
  return `${round(value, 1)} ms`;
}

function fmtP(p) {
  if (!Number.isFinite(p)) return "n/a";
  if (p < 0.001) return "<0.001";
  return round(p, 3).toFixed(3);
}

function fmtDelta(pct) {
  if (!Number.isFinite(pct)) return "n/a";
  const sign = pct > 0 ? "+" : "";
  return `${sign}${round(pct, 1)}%`;
}

const results = [];
for (const path of walk(args.dir)) {
  let data;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    continue;
  }
  if (!data || typeof data.case !== "string" || !Array.isArray(data.stock)) continue;
  const meta = data.meta ?? {};
  const leg = legOf(meta, path);
  const subCases = data.cases && typeof data.cases === "object" ? data.cases : null;
  if (subCases) {
    for (const [name, series] of Object.entries(subCases)) {
      if (!Array.isArray(series?.stock)) continue;
      results.push({ case: name, leg, unit: data.unit, stock: series.stock, patched: series.patched, meta });
    }
  } else {
    results.push({ case: data.case, leg, unit: data.unit, stock: data.stock, patched: data.patched, meta });
  }
}

if (!results.length) {
  console.log("no bench results found under " + args.dir);
  process.exit(args.require ? 1 : 0);
}

const byCase = new Map();
for (const row of results) {
  if (!byCase.has(row.case)) byCase.set(row.case, []);
  byCase.get(row.case).push(row);
}

function rowStats(stock, patched) {
  const diffs = pairedDiffs(stock, patched);
  return {
    n: diffs.length,
    stockMedian: median(stock),
    patchedMedian: median(patched),
    stockP90: quantile(stock, 0.9),
    patchedP90: quantile(patched, 0.9),
    deltaPct: deltaPct(stock, patched),
    sign: signTest(diffs),
    wilcoxon: wilcoxonSignedRank(diffs),
  };
}

const header = ["Case", "Platform", "n", "stock (median / p90)", "patched (median / p90)", "delta", "sign p", "wilcoxon p", "evidence"];
const lines = [];
const merged = [];

lines.push(`| ${header.join(" | ")} |`);
lines.push(`| ${header.map(() => "---").join(" | ")} |`);

for (const [caseName, rows] of [...byCase.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  const unit = rows[0].unit;
  // A control is a case where the fix cannot apply: it is the no-regression
  // evidence, so it is labelled rather than read as a missed win.
  const tag = CASES[caseName]?.expectation === "control" ? " (control, no change expected)" : "";
  const perLeg = [];
  for (const row of rows.sort((a, b) => a.leg.localeCompare(b.leg))) {
    const stats = rowStats(row.stock, row.patched);
    perLeg.push({ leg: row.leg, unit, stock: row.stock, patched: row.patched, meta: row.meta, stats });
    lines.push(
      `| ${caseName}${tag} | ${row.leg} | ${stats.n} | ${fmt(stats.stockMedian, unit)} / ${fmt(stats.stockP90, unit)} | ${fmt(stats.patchedMedian, unit)} / ${fmt(stats.patchedP90, unit)} | ${fmtDelta(stats.deltaPct)} | ${fmtP(stats.sign.p)} | ${fmtP(stats.wilcoxon.p)} | ${evidence(row.stock, row.meta)} |`,
    );
  }

  // Merged row: medians of the leg medians for display, pairs pooled for tests.
  const pooledSigns = perLeg.flatMap((leg) => pairedDiffs(leg.stock, leg.patched));
  const pooledRelative = perLeg.flatMap((leg) => pairedRelativeDiffs(leg.stock, leg.patched));
  const sign = signTest(pooledSigns);
  const wilcoxon = wilcoxonSignedRank(pooledRelative);
  const stockMedian = median(perLeg.map((leg) => leg.stats.stockMedian));
  const patchedMedian = median(perLeg.map((leg) => leg.stats.patchedMedian));
  const mergedRow = {
    case: caseName,
    unit,
    legs: perLeg.map((leg) => leg.leg),
    n: pooledSigns.length,
    stockMedian,
    patchedMedian,
    stockP90: median(perLeg.map((leg) => leg.stats.stockP90)),
    patchedP90: median(perLeg.map((leg) => leg.stats.patchedP90)),
    deltaPct: ((patchedMedian - stockMedian) / stockMedian) * 100,
    sign,
    wilcoxon,
    perLeg: perLeg.map((leg) => ({ leg: leg.leg, ...leg.stats, stock: leg.stock, patched: leg.patched })),
  };
  merged.push(mergedRow);
  lines.push(
    `| **${caseName}**${tag} | **all legs (${perLeg.length})** | ${sign.n} | ${fmt(stockMedian, unit)} / ${fmt(mergedRow.stockP90, unit)} | ${fmt(patchedMedian, unit)} / ${fmt(mergedRow.patchedP90, unit)} | ${fmtDelta(mergedRow.deltaPct)} | ${fmtP(sign.p)} | ${fmtP(wilcoxon.p)} | |`,
  );
}

const footnotes = [
  "",
  "- Pairs: pair i runs stock then patched, order swapped on odd i, in a fresh process each; one jiti instance per process.",
  "- delta = (patched median - stock median) / stock median. Negative is faster or smaller.",
  "- sign p: two-sided exact binomial test on the signs of the paired differences (zero pairs dropped).",
  "- wilcoxon p: two-sided signed-rank test, normal approximation with tie and continuity correction; the merged row pools each leg's relative pair deltas so machines are comparable.",
  "- p90 is over the individual samples of that row.",
  "- A row marked (control) is a case the fix cannot reach; it exists to show the patch does not regress. nuxt never takes jiti's native-ESM branch in the phases measured here.",
];

const title = args.title ? `# ${args.title}\n\n` : "";
const markdown = title + lines.join("\n") + "\n" + footnotes.join("\n") + "\n";
if (args.out) {
  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, markdown);
}
if (args.json) {
  mkdirSync(dirname(args.json), { recursive: true });
  writeFileSync(args.json, JSON.stringify({ cases: merged }, null, 2) + "\n");
}
process.stdout.write(markdown);
