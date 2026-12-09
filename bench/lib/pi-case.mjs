// Shared body of the pi cases: prepare a real pi install per jiti build, then
// time `pi --mode rpc` until its first get_state reply, interleaved.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { baseMeta, defineCase, finish, log } from "./cli.mjs";
import { measurePairs } from "./pairs.mjs";
import { median } from "./stats.mjs";
import { runJson } from "./run.mjs";
import { makeTempRoot, removeDir } from "./tmp.mjs";
import { piEnv, piCacheDir, preparePi, resetPiCache } from "./pi.mjs";

const CHILD = fileURLToPath(new URL("./pi-child.mjs", import.meta.url));
const ANSI = /[\u001B\u009B][[\]()#;?]*(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PRZcf-ntqry=><~]/g;

function piChild(pi, side, extra = []) {
  return [
    "--pi",
    pi.sides[side],
    "--cwd",
    pi.cwd,
    "--agent",
    pi.agentDir,
    "--home",
    pi.home,
    "--tmp",
    pi.tmp,
    ...extra,
  ];
}

function timeStartup(caseName, pi, side) {
  const attempt = () => {
    const res = runJson(process.execPath, [CHILD, ...piChild(pi, side)], {
      env: piEnv(pi),
      timeout: 300_000,
    });
    if (!res.ok) throw new Error(`pi ${side} did not answer get_state: ${res.reason || res.code}\n${res.stderr || ""}`);
    return res;
  };
  try {
    return attempt();
  } catch (error) {
    log(caseName, "pi run failed, retrying once:", String(error.message).split("\n")[0]);
    return attempt();
  }
}

/** One unmeasured startup per side with JITI_DEBUG=1: the 163->83 evidence. */
function countNativeDecisions(pi, side) {
  const capture = join(pi.root, `debug-${side}.log`);
  runJson(process.execPath, [CHILD, ...piChild(pi, side, ["--count", "--capture", capture])], {
    env: piEnv(pi),
    timeout: 300_000,
  });
  const log = readFileSync(capture, "utf8").replace(ANSI, "");
  let decisions = 0;
  let hits = 0;
  for (const line of log.split("\n")) {
    if (!line.includes("[native] [import]")) continue;
    decisions++;
    if (line.includes("[hit]")) hits++;
  }
  return { decisions, hits, imports: decisions - hits };
}

function memorySample(caseName, pi, side) {
  const memOut = join(pi.root, `mem-${side}-${Date.now()}.json`);
  const attempt = () => {
    const res = runJson(process.execPath, [CHILD, ...piChild(pi, side, ["--mem-out", memOut])], {
      env: piEnv(pi),
      timeout: 300_000,
    });
    if (!res.ok) throw new Error(`pi ${side} did not answer get_state: ${res.reason || res.code}\n${res.stderr || ""}`);
    if (!res.memory) throw new Error(`pi ${side} wrote no memory snapshot`);
    return res.memory;
  };
  try {
    return attempt();
  } catch (error) {
    log(caseName, "pi memory run failed, retrying once:", String(error.message).split("\n")[0]);
    return attempt();
  }
}

/**
 * @param mode    "cold": pi's jiti fs cache is empty before every measured run;
 *                "warm": primed once per side and kept.
 * @param metric  "ms" for startup time, "rss" for the heap at first reply.
 */
export async function runPiCase(caseName, { mode, metric = "ms", runs, piVersion }) {
  const ctx = defineCase(caseName, {
    runs,
    usage: `pi ${mode} start: two npm installs of ${"@earendil-works/pi-coding-agent"}, node_modules/jiti replaced per build`,
  });
  const root = makeTempRoot(caseName);
  try {
    const pi = preparePi({
      root,
      ctx,
      piVersion: piVersion ?? ctx.args["pi-version"] ?? process.env.BENCH_PI_VERSION ?? "latest",
    });
    log(caseName, `pi ${pi.version} prepared, cache dir ${piCacheDir(pi)}`);

    // Evidence, unmeasured: how many native-ESM decisions a startup makes.
    const native = {};
    for (const side of ["stock", "patched"]) {
      resetPiCache(pi);
      native[side] = countNativeDecisions(pi, side);
      log(caseName, `${side}: native import decisions ${native[side].decisions} (${native[side].hits} memo hits)`);
    }

    resetPiCache(pi);
    if (mode === "warm") {
      for (const side of ["stock", "patched"]) timeStartup(caseName, pi, side);
      log(caseName, "fs transpile cache primed for both builds");
    }

    const samples = await measurePairs({
      caseName,
      runs: ctx.runs,
      measure: (side) => {
        if (mode === "cold") resetPiCache(pi);
        return metric === "rss" ? memorySample(caseName, pi, side).rss : timeStartup(caseName, pi, side).ms;
      },
    });

    finish(ctx, {
      stock: samples.stock,
      patched: samples.patched,
      unit: metric === "rss" ? "bytes" : "ms",
      meta: baseMeta(ctx, {
        versions: { pi: pi.version },
        pi: {
          package: "@earendil-works/pi-coding-agent",
          version: pi.version,
          mode,
          extensions: 8,
          args: ["--mode", "rpc", "--no-session", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files"],
          firstResponse: "get_state",
          cache: mode === "cold" ? "empty before every run" : "primed once per build",
        },
        native,
        memory:
          metric === "rss"
            ? { stock: memorySampleStats(samples.stock), patched: memorySampleStats(samples.patched) }
            : undefined,
      }),
    });
  } finally {
    removeDir(root);
  }
}

function memorySampleStats(samples) {
  return { median: median(samples), min: Math.min(...samples), max: Math.max(...samples) };
}
