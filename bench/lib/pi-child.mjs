// One pi startup in a fresh process: spawn `pi --mode rpc`, send get_state,
// and report the time until the first reply line. That includes node startup,
// jiti setup and extension loading, which is what a user waits for.
//
//   node bench/lib/pi-child.mjs --pi <dir> --cwd <dir> --agent <dir> --home <dir>
//        --tmp <dir> [--mem-out <file>] [--capture <file>] [--count] [--timeout <ms>]
import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { parseArgs } from "./cli.mjs";
import { PI_ARGS } from "./pi.mjs";

const args = parseArgs();
const piDir = args.pi;
const cli = join(piDir, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");
const timeout = Number(args.timeout ?? 120_000);
const requested = args.type + ""; // "get_state" always, kept explicit for readers
const REQUEST = JSON.stringify({ id: "1", type: "get_state" }) + "\n";

const env = {
  ...process.env,
  HOME: args.home,
  TMPDIR: args.tmp,
  TEMP: args.tmp,
  TMP: args.tmp,
  XDG_CACHE_HOME: join(args.home, "cache"),
  XDG_CONFIG_HOME: join(args.home, "config"),
  XDG_DATA_HOME: join(args.home, "data"),
  XDG_STATE_HOME: join(args.home, "state"),
  NODE_OPTIONS: "",
  JITI_DEBUG: "",
};
if (args["mem-out"]) {
  env.PI_MEM_OUT = args["mem-out"];
  env.NODE_OPTIONS = `--import ${fileURLToPath(new URL("./preload-pi.mjs", import.meta.url))}`;
}
if (args.count) {
  env.JITI_DEBUG = "1";
}

const capture = args.capture ? openSync(args.capture, "w") : -1;
const started = performance.now();
const child = spawn(process.execPath, [cli, ...PI_ARGS, "--agent-dir", args.agent], {
  cwd: args.cwd,
  env,
  stdio: ["pipe", "pipe", capture === -1 ? "pipe" : capture],
});

let buffer = "";
let stderr = "";
let done = false;
let timer;

function finish(result) {
  if (done) return;
  done = true;
  clearTimeout(timer);
  const out = { ok: true, ms: Number((performance.now() - started).toFixed(1)), request: requested, ...result };
  if (args["mem-out"]) {
    try {
      out.memory = JSON.parse(readFileSync(args["mem-out"], "utf8"));
    } catch {}
  }
  process.stdout.write(JSON.stringify(out) + "\n");
  try {
    child.kill("SIGKILL");
  } catch {}
  setTimeout(() => {
    if (capture !== -1) {
      try {
        closeSync(capture);
      } catch {}
    }
    process.exit(0);
  }, 50).unref();
}

child.stdout.on("data", (chunk) => {
  buffer += chunk.toString();
  let index;
  while ((index = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (line.includes('"command":"get_state"')) return finish({});
  }
});
if (capture === -1) {
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-2000);
  });
}
child.on("exit", (code) => finish({ ok: false, code, stderr: stderr.slice(-500) }));
child.stdin.write(REQUEST);
child.stdin.end();
timer = setTimeout(() => finish({ ok: false, reason: "timeout" }), timeout);
timer.unref();
