// Thin child-process helpers. Everything a case measures runs in its own
// process: a fresh process means a fresh jiti instance and a fresh ESM registry,
// which is the state a real startup (pi, nuxt, eslint) sees.
import { spawnSync } from "node:child_process";

const MAX_BUFFER = 64 * 1024 * 1024;

export function run(cmd, args, { cwd, env, timeout = 900_000, input } = {}) {
  const res = spawnSync(cmd, args, {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    encoding: "utf8",
    timeout,
    maxBuffer: MAX_BUFFER,
    input,
  });
  return {
    code: res.status,
    signal: res.signal,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    error: res.error,
  };
}

export function runChecked(cmd, args, options = {}) {
  const res = run(cmd, args, options);
  if (res.code !== 0) {
    const out = `${res.stderr || res.stdout}`.trim().split("\n").slice(-25).join("\n");
    throw new Error(`${cmd} ${args.join(" ")} failed (code ${res.code ?? res.signal})\n${out}`);
  }
  return res;
}

/** Last complete JSON line of stdout, i.e. the child's own report. */
export function parseLastJson(stdout) {
  const lines = stdout.split("\n").filter((l) => l.trim().startsWith("{"));
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(lines[i]);
    } catch {}
  }
  throw new Error(`no JSON output from child:\n${stdout.slice(-2000)}`);
}

export function runJson(cmd, args, options = {}) {
  const res = runChecked(cmd, args, options);
  return parseLastJson(res.stdout);
}

export function nodeJson(script, args, options = {}) {
  return runJson(process.execPath, [script, ...args], options);
}
