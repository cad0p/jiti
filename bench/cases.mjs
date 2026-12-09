#!/usr/bin/env node
// The case registry: one place that knows every case, its unit, and whether it
// is expected to show a win, no change (control), or is a memory measurement.
//
//   node bench/cases.mjs --list
//   node bench/cases.mjs --resolve "micro-fx7,pi-startup,memo-memory"
//   node bench/cases.mjs --resolve all
//
// --resolve expands the group names and returns a JSON array, which is what the
// workflow's plan job feeds the matrix.
export const CASES = {
  "micro-fx7": { unit: "ms", expectation: "win", note: "7 import edges to one native-ESM module" },
  "micro-fx50": { unit: "ms", expectation: "win", note: "50 import edges to one native-ESM module" },
  "micro-fx200": { unit: "ms", expectation: "win", note: "200 import edges to one native-ESM module" },
  "worst-sync-cjs": { unit: "ms", expectation: "control", note: "50 edges, CommonJS dep, sync require: memo cannot apply" },
  "worst-async-cjs": { unit: "ms", expectation: "win", note: "50 edges, CommonJS dep, async import: same native branch" },
  "memo-memory-fx200": { unit: "bytes", expectation: "memory", note: "RSS after a 200-edge import" },
  "memo-memory-pi": { unit: "bytes", expectation: "memory", note: "RSS of a real pi startup at first reply" },
  "pi-startup-cold": { unit: "ms", expectation: "win", note: "pi RPC first reply, cold transpile cache" },
  "pi-startup-warm": { unit: "ms", expectation: "win", note: "pi RPC first reply, warm transpile cache" },
  nuxt: { unit: "ms", expectation: "control", note: "nuxi prepare + dev ready (nuxt never reaches the native path)" },
  "eslint-ts-config": { unit: "ms", expectation: "win", note: "eslint --print-config of a TS config" },
  "c12-loadconfig": { unit: "ms", expectation: "win", note: "c12 loadConfig of a TS config" },
};

export const GROUPS = {
  all: Object.keys(CASES),
  micro: ["micro-fx7", "micro-fx50", "micro-fx200"],
  "memo-memory": ["memo-memory-fx200", "memo-memory-pi"],
  "pi-startup": ["pi-startup-cold", "pi-startup-warm"],
  control: ["worst-sync-cjs", "nuxt"],
};

/** Expand a comma-separated list of case and group names; unknown names throw. */
export function resolveCases(input) {
  if (input === undefined || input === null || String(input).trim() === "") return [...GROUPS.all];
  const out = [];
  for (const raw of String(input).split(",")) {
    const name = raw.trim();
    if (!name) continue;
    if (GROUPS[name]) out.push(...GROUPS[name]);
    else if (CASES[name]) out.push(name);
    else throw new Error(`unknown case or group: "${name}" (known cases: ${Object.keys(CASES).join(", ")})`);
  }
  return [...new Set(out)];
}

// Run as a script (the workflow's plan job does): the path check is a suffix
// test so it survives spaces and symlinks in the checkout path.
if (process.argv[1] && process.argv[1].endsWith("cases.mjs")) {
  const args = process.argv.slice(2);
  const flag = args.indexOf("--resolve");
  if (args.includes("--list")) {
    for (const [name, info] of Object.entries(CASES)) console.log(`${name}\t${info.unit}\t${info.expectation}\t${info.note}`);
  } else if (flag !== -1) {
    console.log(JSON.stringify(resolveCases(args[flag + 1])));
  } else {
    console.log("usage: node bench/cases.mjs [--list | --resolve <names>]");
    process.exit(1);
  }
}
