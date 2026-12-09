#!/usr/bin/env node
// Benchmark case "nuxt": a realistic Nuxt 4 app whose config and modules are
// loaded through jiti. Measures, per variant (stock / patched jiti), the
// jiti-dominated phases of the CLI:
//   - prepare    : nuxi prepare, cold .nuxt + cold jiti fs cache
//   - dev-ready  : nuxi dev until the server prints "Ready in ..."
// STOCK and PATCHED are installed interleaved (pair i = stock then patched,
// order flipped on odd i) so machine drift hits both, and the loaded build is
// verified by sha256 of node_modules/jiti/dist/jiti.cjs on every swap.
//
// Usage:
//   node bench/nuxt.mjs --stock <jiti pkg dir> --patched <jiti pkg dir> \
//     [--runs 5] [--json out.json] [--case both|prepare|dev-ready] \
//     [--port 3199] [--fixture <dir>] [--keep] [--no-decisions]
//
// It installs its own fixture (npm) into a fresh os.tmpdir() directory and
// depends on nothing outside the given package dirs.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

const MODULES = ["@pinia/nuxt", "@nuxt/image", "@nuxtjs/tailwindcss", "@vueuse/nuxt"];
const NUXT = "^4.7.1";

// ---------- args ----------
function parseArgs(argv) {
  const out = { runs: 5, case: "both", port: 3199, decisions: true, keep: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => argv[++i];
    if (a === "--stock") out.stock = val();
    else if (a === "--patched") out.patched = val();
    else if (a === "--runs") out.runs = Number(val());
    else if (a === "--json") out.json = val();
    else if (a === "--case") out.case = val();
    else if (a === "--port") out.port = Number(val());
    else if (a === "--fixture") out.fixture = val();
    else if (a === "--keep") out.keep = true;
    else if (a === "--no-decisions") out.decisions = false;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error("unknown argument: " + a);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.stock || !args.patched) {
  console.log(
    "usage: node bench/nuxt.mjs --stock <jiti pkg dir> --patched <jiti pkg dir> " +
      "[--runs N] [--json out.json] [--case both|prepare|dev-ready] [--port N] [--fixture dir] [--keep] [--no-decisions]",
  );
  process.exit(args.help ? 0 : 2);
}

const med = (xs) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const readJSON = (file) => JSON.parse(readFileSync(file, "utf8"));
const rmrf = (p) => rmSync(p, { recursive: true, force: true });

function runSync(cmd, cmdArgs, opts) {
  const r = spawnSync(cmd, cmdArgs, { encoding: "utf8", ...opts });
  if (r.status !== 0) {
    throw new Error(
      cmd + " " + cmdArgs.join(" ") + " failed (" + r.status + ")\n" + (r.stdout || "") + (r.stderr || ""),
    );
  }
  return r;
}

// ---------- fixture ----------
const variantDir = (which) => resolve(which === "stock" ? args.stock : args.patched);

function installFixture() {
  const dir = args.fixture ? resolve(args.fixture) : mkdtempSync(join(tmpdir(), "jiti-bench-nuxt-"));
  const fresh = !existsSync(join(dir, "node_modules", "nuxt"));
  if (fresh) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify(
        {
          name: "jiti-bench-nuxt-fixture",
          private: true,
          type: "module",
          dependencies: { nuxt: NUXT, vue: "^3.5.46", "vue-router": "^5.5.3", ...Object.fromEntries(MODULES.map((m) => [m, "latest"])) },
        },
        null,
        2,
      ) + "\n",
    );
    writeFileSync(
      join(dir, "nuxt.config.ts"),
      "// https://nuxt.com/docs/api/configuration/nuxt-config\nexport default defineNuxtConfig({\n" +
        "  compatibilityDate: '2025-07-15',\n" +
        "  devtools: { enabled: true },\n" +
        "  modules: [" + MODULES.map((m) => "'" + m + "'").join(", ") + "],\n" +
        "})\n",
    );
    // app/ layout of Nuxt 4
    mkdirSync(join(dir, "app"), { recursive: true });
    writeFileSync(join(dir, "app", "app.vue"), "<template>\n  <div>hello</div>\n</template>\n");
    process.stderr.write("[nuxt-bench] npm install in " + dir + "\n");
    runSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: "inherit" });
  }
  return { dir, fresh, reused: !fresh };
}

// jiti packages Nuxt actually loads: the hoisted one plus any nested copy with
// a 2.x version (tailwindcss ships jiti 1.x for its own config loader; patching
// that would swap a bundle it cannot use, so it is reported and skipped).
function jitiTargets(dir) {
  const req = createRequire(join(dir, "package.json"));
  const main = dirname(req.resolve("jiti/package.json"));
  const targets = [{ path: main, version: readJSON(join(main, "package.json")).version }];
  const nested = [];
  const walk = (base, depth) => {
    if (depth > 3) return;
    const nm = join(base, "node_modules");
    if (!existsSync(nm)) return;
    for (const entry of readdirSync(nm, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const d = join(nm, entry.name);
      if (existsSync(join(d, "package.json"))) {
        try {
          const pkg = readJSON(join(d, "package.json"));
          if (pkg.name === "jiti" && resolve(d) !== resolve(main)) nested.push({ path: d, version: pkg.version });
        } catch {}
      }
      if (entry.name.startsWith("@")) walk(join(d, entry.name), depth + 1);
      walk(d, depth + 1);
    }
  };
  walk(dir, 0);
  const skipped = nested.filter((n) => !String(n.version).startsWith("2."));
  for (const n of nested) if (String(n.version).startsWith("2.")) targets.push(n);
  return { targets, skipped };
}

let state; // { dir, jiti: {path, version}[], stockSha, patchedSha }

function swap(which) {
  const distFile = join(variantDir(which), "dist", "jiti.cjs");
  if (!existsSync(distFile)) throw new Error("no dist/jiti.cjs in " + variantDir(which) + " (build it first: pnpm build)");
  const want = sha(distFile);
  for (const t of state.jiti) {
    const target = join(t.path, "dist", "jiti.cjs");
    if (!existsSync(target)) throw new Error("unexpected jiti layout, missing " + target);
    writeFileSync(target, readFileSync(distFile));
    const got = sha(target);
    if (got !== want) throw new Error("swap verification failed for " + target);
  }
  // babel bundle is identical between the two builds; copy when present so a
  // variant always comes from one tree.
  const babel = join(variantDir(which), "dist", "babel.cjs");
  if (existsSync(babel)) {
    for (const t of state.jiti) {
      const target = join(t.path, "dist", "babel.cjs");
      if (existsSync(target)) writeFileSync(target, readFileSync(babel));
    }
  }
  return want;
}

function clearCaches() {
  rmrf(join(state.dir, ".nuxt"));
  rmrf(join(state.dir, "node_modules", ".cache", "jiti"));
}

const nuxiBin = () => join(state.dir, "node_modules", "@nuxt", "cli", "bin", "nuxi.mjs");
const childEnv = () => ({
  ...process.env,
  NUXT_TELEMETRY_DISABLED: "1",
  NO_COLOR: "1",
  FORCE_COLOR: "0",
});

function timePrepare(extraEnv) {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, [nuxiBin(), "prepare"], {
    cwd: state.dir,
    env: { ...childEnv(), ...extraEnv },
    encoding: "utf8",
    timeout: 300_000,
  });
  const ms = Number((performance.now() - t0).toFixed(1));
  if (r.status !== 0) throw new Error("nuxi prepare failed (" + r.status + ")\n" + r.stdout + r.stderr);
  return { ms, out: (r.stdout || "") + (r.stderr || "") };
}

function timeDevReady(extraEnv) {
  return new Promise((resolvePromise, reject) => {
    const t0 = performance.now();
    const child = spawn(process.execPath, [nuxiBin(), "dev", "--port", String(args.port)], {
      cwd: state.dir,
      env: { ...childEnv(), ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let out = "";
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
      const ms = Number((performance.now() - t0).toFixed(1));
      if (err) reject(err);
      else resolvePromise({ ms, out: out.slice(-4000) });
    };
    const onData = (d) => {
      out += d.toString();
      if (/Ready in \d+(\.\d+)?m?s/.test(out)) finish();
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => {
      if (!done) finish(new Error("nuxi dev exited early (" + code + ")\n" + out.slice(-2000)));
    });
    setTimeout(() => finish(new Error("nuxi dev not ready within 300s")), 300_000).unref();
  });
}

// Counts jiti's native-ESM decisions for one variant (JITI_DEBUG). A patched
// build converts repeated decisions into "[hit]" lines, so the pair of counts
// doubles as proof of which bundle was loaded.
function countDecisions(which) {
  swap(which);
  clearCaches();
  const r = timePrepare({ JITI_DEBUG: "1" });
  const clean = r.out.replace(/\x1b\[[0-9;]*m/g, "");
  const lines = clean.split("\n").filter((l) => l.includes("[jiti]"));
  return {
    nativeImportDecisions: lines.filter((l) => l.includes("[native] [import]") && !l.includes("[hit]")).length,
    nativeImportHits: lines.filter((l) => l.includes("[native] [import] [hit]")).length,
    transpiles: lines.filter((l) => l.includes("[transpile]")).length,
    jitiInstances: lines.filter((l) => l.includes("[init]")).length,
  };
}

// Positive control for the swap itself: Nuxt may not touch jiti's async
// native-ESM path at all, so a tiny probe in the same node_modules proves the
// installed bundle is the one that was copied, and that the fix's fast path is
// observable in this tree (stock re-decides per edge, patched reports a hit).
function swapProbe() {
  const dir = join(state.dir, "jiti-swap-probe");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "dep.mjs"), "export default 42;\n");
  writeFileSync(
    join(state.dir, "jiti-swap-probe.mjs"),
    'import { createJiti } from "jiti";\n' +
      "const jiti = createJiti(import.meta.url, { fsCache: false, moduleCache: false });\n" +
      "// three edges to the same native-ESM file: stock re-decides each time,\n" +
      "// the patched build imports once and reports hits for the rest.\n" +
      'await jiti.import("./jiti-swap-probe/dep.mjs");\n' +
      'await jiti.import("./jiti-swap-probe/dep.mjs");\n' +
      'await jiti.import("./jiti-swap-probe/dep.mjs");\n',
  );
  const r = spawnSync(process.execPath, [join(state.dir, "jiti-swap-probe.mjs")], {
    cwd: state.dir,
    env: { ...childEnv(), JITI_DEBUG: "1" },
    encoding: "utf8",
    timeout: 60_000,
  });
  if (r.status !== 0) throw new Error("swap probe failed\n" + r.stdout + r.stderr);
  const lines = (r.stdout + r.stderr).replace(/\x1b\[[0-9;]*m/g, "").split("\n");
  return {
    nativeImportDecisions: lines.filter((l) => l.includes("[native] [import]") && !l.includes("[hit]")).length,
    nativeImportHits: lines.filter((l) => l.includes("[native] [import] [hit]")).length,
  };
}

function verifySwap() {
  swap("stock");
  const stock = swapProbe();
  swap("patched");
  const patched = swapProbe();
  return { stock, patched, verified: patched.nativeImportHits > 0 && stock.nativeImportHits === 0 };
}

// ---------- main ----------
const fixture = installFixture();
const { targets, skipped } = jitiTargets(fixture.dir);
state = { dir: fixture.dir, jiti: targets, skipped };
const stockSha = sha(join(variantDir("stock"), "dist", "jiti.cjs"));
const patchedSha = sha(join(variantDir("patched"), "dist", "jiti.cjs"));
if (stockSha === patchedSha) throw new Error("stock and patched dist/jiti.cjs are identical; nothing to compare");

process.stderr.write(
  "[nuxt-bench] fixture=" + fixture.dir + " jiti=" + targets.map((t) => t.path + "@" + t.version).join(",") +
    (skipped.length ? " skipped=" + skipped.map((s) => s.path + "@" + s.version).join(",") : "") + "\n",
);

const swapCheck = verifySwap();
process.stderr.write(
  "[nuxt-bench] swap probe: stock " + swapCheck.stock.nativeImportDecisions + " decisions/" +
    swapCheck.stock.nativeImportHits + " hits, patched " + swapCheck.patched.nativeImportDecisions +
    " decisions/" + swapCheck.patched.nativeImportHits + " hits\n",
);

const cases = args.case === "both" ? ["prepare", "dev-ready"] : [args.case];
const results = { prepare: { stock: [], patched: [] }, "dev-ready": { stock: [], patched: [] } };

for (let i = 0; i < args.runs; i++) {
  const order = i % 2 === 1 ? ["patched", "stock"] : ["stock", "patched"];
  for (const which of order) {
    swap(which);
    if (cases.includes("prepare")) {
      clearCaches();
      const { ms } = timePrepare();
      results.prepare[which].push(ms);
    }
    if (cases.includes("dev-ready")) {
      clearCaches();
      const { ms } = await timeDevReady();
      results["dev-ready"][which].push(ms);
    }
    process.stderr.write("[nuxt-bench] run " + (i + 1) + "/" + args.runs + " " + which + " done\n");
  }
}

let decisions;
if (args.decisions) {
  decisions = { stock: countDecisions("stock"), patched: countDecisions("patched") };
}

const fixturePkg = (name) => {
  try {
    return readJSON(join(fixture.dir, "node_modules", name, "package.json")).version;
  } catch {
    return null;
  }
};
const meta = {
  node: process.version,
  os: process.platform + " " + process.arch,
  runs: args.runs,
  fixture: fixture.reused ? "reused:" + fixture.dir : "fresh:" + fixture.dir,
  nuxt: fixturePkg("nuxt"),
  modules: Object.fromEntries(MODULES.map((m) => [m, fixturePkg(m)])),
  jiti: targets.map((t) => ({ path: t.path, version: t.version })),
  jitiSkipped: skipped.map((s) => ({ path: s.path, version: s.version })),
  stockDistSha: stockSha,
  patchedDistSha: patchedSha,
  decisions,
  swapProbe: swapCheck,
  swapVerified: swapCheck.verified,
  nativePathExercised: Boolean(decisions && decisions.stock.nativeImportDecisions > 0),
};
const key = { stock: results.prepare.stock, patched: results.prepare.patched };
const payload = {
  case: "nuxt",
  runs: args.runs,
  stock: key.stock,
  patched: key.patched,
  unit: "ms",
  meta,
  cases: Object.fromEntries(
    cases.map((c) => [
      "nuxt-" + c,
      {
        stock: results[c].stock,
        patched: results[c].patched,
        median: { stock: med(results[c].stock), patched: med(results[c].patched) },
      },
    ]),
  ),
};

if (args.json) writeFileSync(resolve(args.json), JSON.stringify(payload, null, 2) + "\n");
for (const c of cases) {
  const r = results[c];
  const m = (xs) => (med(xs) == null ? "n/a" : med(xs).toFixed(1) + " ms");
  console.log("nuxt-" + c + ": stock median " + m(r.stock) + ", patched median " + m(r.patched) + ", n=" + r.stock.length);
}
if (decisions) {
  console.log(
    "native-import decisions: stock " + decisions.stock.nativeImportDecisions + " (hits " +
      decisions.stock.nativeImportHits + "), patched " + decisions.patched.nativeImportDecisions +
      " (hits " + decisions.patched.nativeImportHits + ")",
  );
}

if (!args.keep && !args.fixture) rmrf(state.dir);
