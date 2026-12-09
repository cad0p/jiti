// Prepare a real pi install for the pi-startup and memo-memory-pi cases.
//
// Two copies of the same fresh npm install, one per jiti build: only
// node_modules/jiti is replaced. pi imports "jiti" at runtime (the unbundled
// dist/cli.js entry), so the build under test is the one that runs.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { log } from "./cli.mjs";
import { runChecked } from "./run.mjs";
import { copyDir } from "./tmp.mjs";

export const PI_PACKAGE = "@earendil-works/pi-coding-agent";

// A startup shape that is identical on both sides: RPC mode, no session, a
// private agent dir with a fixed extension set, no discovered project files.
export const PI_ARGS = [
  "--mode",
  "rpc",
  "--no-session",
  "--no-mcp",
  "--no-skills",
  "--no-prompt-templates",
  "--no-themes",
  "--no-context-files",
];

/**
 * A trivial extension set with the shape of a real agent dir: 12 extensions,
 * each pulling in 3 local helper modules, each helper importing the same 3
 * package entries pi itself loads. The repeated edges are what jiti re-walks
 * per edge without the fix, and what pi's real settings reached 163 times
 * (141 of them repeats) on the maintainer's machine.
 */
const EXTENSION_COUNT = 12;
const HELPERS_PER_EXTENSION = 3;
const PACKAGES = [
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-tui",
  "@earendil-works/pi-ai/compat",
];

const helperSource = `${PACKAGES.map((spec, i) => `import * as dep${i} from "${spec}";`).join("\n")}

export const deps = [${PACKAGES.map((_, i) => `dep${i}`).join(", ")}];
`;

const extensionSource = (i) => `${Array.from({ length: HELPERS_PER_EXTENSION }, (_, j) => `import { deps as deps${j} } from "../bench/bench-helper-${i}-${j}.ts";`).join("\n")}

export default function benchExtension() {
  void deps0;
  void deps1;
  void deps2;
}
`;

function writeAgentDir(dir) {
  // Helpers live outside extensions/: pi loads every .ts file it finds there as
  // an extension, and a helper is not one.
  mkdirSync(join(dir, "extensions"), { recursive: true });
  mkdirSync(join(dir, "bench"), { recursive: true });
  writeFileSync(join(dir, "settings.json"), "{}\n");
  for (let i = 0; i < EXTENSION_COUNT; i++) {
    for (let j = 0; j < HELPERS_PER_EXTENSION; j++) {
      writeFileSync(join(dir, "bench", `bench-helper-${i}-${j}.ts`), helperSource);
    }
    writeFileSync(join(dir, "extensions", `bench-ext-${i}.ts`), extensionSource(i));
  }
}

function swapJiti(piDir, pkgDir) {
  const target = join(piDir, "node_modules", "jiti");
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  for (const file of ["package.json"]) {
    writeFileSync(join(target, file), readFileSync(join(pkgDir, file)));
  }
  for (const dir of ["lib", "dist"]) {
    copyDir(join(pkgDir, dir), join(target, dir));
  }
  const installed = JSON.parse(readFileSync(join(target, "package.json"), "utf8")).version;
  if (installed !== JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")).version) {
    throw new Error(`jiti swap kept version ${installed}`);
  }
}

/**
 * Returns { root, version, sides: { stock, patched }, agentDir, cwd, home, tmp }.
 * Reuses a prepared root when BENCH_PI_ROOT points at one (local iteration);
 * CI always passes a fresh temp root.
 */
export function preparePi({ root, ctx, piVersion = "latest" }) {
  const shared = process.env.BENCH_PI_ROOT && existsSync(join(process.env.BENCH_PI_ROOT, "pi-stock", "node_modules"));
  const base = shared ? process.env.BENCH_PI_ROOT : root;
  const env = {
    agentDir: join(base, "agent"),
    cwd: join(base, "cwd"),
    home: join(base, "home"),
    tmp: join(base, "tmp"),
  };
  for (const dir of Object.values(env)) mkdirSync(dir, { recursive: true });
  for (const dir of ["cache", "config", "data", "state"]) mkdirSync(join(env.home, dir), { recursive: true });

  let version;
  if (shared) {
    version = JSON.parse(readFileSync(join(base, "pi-stock", "node_modules", PI_PACKAGE, "package.json"), "utf8")).version;
    log("pi", `reusing prepared install at ${base} (pi ${version})`);
  } else {
    const install = join(base, "install");
    mkdirSync(install, { recursive: true });
    writeFileSync(join(install, "package.json"), JSON.stringify({ name: "pi-bench", private: true }, null, 2) + "\n");
    log("pi", `npm install ${PI_PACKAGE}@${piVersion} in ${install}`);
    const started = Date.now();
    runChecked(
      "npm",
      ["install", `${PI_PACKAGE}@${piVersion}`, "--no-audit", "--no-fund", "--loglevel=error"],
      { cwd: install, env: { npm_config_update_notifier: "false" } },
    );
    version = JSON.parse(readFileSync(join(install, "node_modules", PI_PACKAGE, "package.json"), "utf8")).version;
    log("pi", `installed pi ${version} in ${Math.round((Date.now() - started) / 1000)}s`);
    for (const side of ["stock", "patched"]) {
      const dir = join(base, `pi-${side}`);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: `pi-bench-${side}`, private: true }, null, 2) + "\n");
      copyDir(join(install, "node_modules"), join(dir, "node_modules"));
      swapJiti(dir, ctx[side]);
    }
    if (!existsSync(join(base, "agent", "extensions"))) writeAgentDir(env.agentDir);
  }

  return {
    root: base,
    version,
    sides: { stock: join(base, "pi-stock"), patched: join(base, "pi-patched") },
    agentDir: env.agentDir,
    cwd: env.cwd,
    home: env.home,
    tmp: env.tmp,
  };
}

/** Environment for a pi run: private HOME/TMPDIR so nothing touches the host. */
export function piEnv(pi, extra = {}) {
  for (const key of Object.keys(extra)) if (extra[key] === undefined) delete extra[key];
  return {
    HOME: pi.home,
    TMPDIR: pi.tmp,
    TEMP: pi.tmp,
    TMP: pi.tmp,
    XDG_CACHE_HOME: join(pi.home, "cache"),
    XDG_CONFIG_HOME: join(pi.home, "config"),
    XDG_DATA_HOME: join(pi.home, "data"),
    XDG_STATE_HOME: join(pi.home, "state"),
    NODE_OPTIONS: "",
    JITI_DEBUG: "",
    ...extra,
  };
}

/** jiti keeps its fs cache in <tmpdir>/jiti for pi (no node_modules above the
 * loader URL), so a pi run's warm cache is exactly this directory. */
export function piCacheDir(pi) {
  return join(pi.tmp, "jiti");
}

export function resetPiCache(pi) {
  rmSync(piCacheDir(pi), { recursive: true, force: true });
}
