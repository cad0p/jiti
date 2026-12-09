// Shared body of the micro cases: build the fixture, prime the transpile cache
// once per side, then measure interleaved pairs in fresh processes.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { baseMeta, defineCase, finish, log } from "./cli.mjs";
import { installFx } from "./fixtures.mjs";
import { measurePairs } from "./pairs.mjs";
import { runJson } from "./run.mjs";
import { makeTempRoot, removeDir } from "./tmp.mjs";

const CHILD = fileURLToPath(new URL("./fx-child.mjs", import.meta.url));

function sample(ctx, pkgDir, fixture, { mode, moduleCache, exposeGc }) {
  const args = [
    "--pkg",
    pkgDir,
    "--fixture",
    fixture.dir,
    "--mode",
    mode,
    "--module-cache",
    String(moduleCache),
  ];
  return runJson(process.execPath, [...(exposeGc ? ["--expose-gc"] : []), CHILD, ...args], {
    env: { NODE_OPTIONS: "", JITI_DEBUG: "" },
    timeout: 300_000,
  });
}

// A sample that dies (OOM on a loaded runner) is retried once: the pair count is
// what makes the test meaningful, a single lost spawn is not a finding.
function sampleOrRetry(caseName, ...rest) {
  try {
    return sample(...rest);
  } catch (error) {
    log(caseName, "sample failed, retrying once:", String(error.message).split("\n")[0]);
    return sample(...rest);
  }
}

/**
 * @param kind      "esm" (native-ESM dependency, the regression) or "cjs"
 * @param importers number of import edges to the shared dependency
 * @param mode      "async" (jiti.import, what pi uses) or "sync" (jiti(...))
 * @param metric    "ms" for wall time, "rss" for the retained heap footprint
 */
export async function runFxCase(caseName, { kind, importers, mode, moduleCache = false, runs, exposeGc = false, metric = "ms" }) {
  const ctx = defineCase(caseName, {
    runs,
    usage: `fixture: ${importers} importers of one ${kind} dependency, ${mode} load`,
  });
  const root = makeTempRoot(caseName);
  try {
    const fixture = {};
    const pkgDir = { stock: ctx.stock, patched: ctx.patched };
    for (const side of ["stock", "patched"]) {
      fixture[side] = installFx(join(root, side), { kind, importers });
    }
    const options = { mode, moduleCache, exposeGc };
    // Prime the transpile cache (unmeasured) so every measured run reads the
    // same warm fs cache: the sample isolates jiti's per-edge module work.
    const prime = {};
    for (const side of ["stock", "patched"]) {
      prime[side] = sampleOrRetry(caseName, ctx, pkgDir[side], fixture[side], options);
    }
    log(caseName, `fixture ready: ${importers} importers, ${kind} dep, prime stock=${prime.stock.ms}ms patched=${prime.patched.ms}ms`);

    const samples = await measurePairs({
      caseName,
      runs: ctx.runs,
      measure: (side) => {
        const result = sampleOrRetry(caseName, ctx, pkgDir[side], fixture[side], options);
        return metric === "rss" ? result.rss : result.ms;
      },
    });

    finish(ctx, {
      stock: samples.stock,
      patched: samples.patched,
      unit: metric === "rss" ? "bytes" : "ms",
      meta: baseMeta(ctx, {
        fixture: { kind, importers, mode, moduleCache, entry: "entry.ts" },
        // Counters from the primed run: how many times the shared dependency's
        // source and package.json were read, and how often Node evaluated it.
        counters: {
          stock: {
            depSourceReads: prime.stock.depSourceReads,
            depPackageJsonReads: prime.stock.depPackageJsonReads,
            depEvaluations: prime.stock.depEvaluations,
          },
          patched: {
            depSourceReads: prime.patched.depSourceReads,
            depPackageJsonReads: prime.patched.depPackageJsonReads,
            depEvaluations: prime.patched.depEvaluations,
          },
        },
        memory: {
          stock: { rss: prime.stock.rss, heapUsed: prime.stock.heapUsed, maxRss: prime.stock.maxRss },
          patched: { rss: prime.patched.rss, heapUsed: prime.patched.heapUsed, maxRss: prime.patched.maxRss },
        },
      }),
    });
  } finally {
    removeDir(root);
  }
}
