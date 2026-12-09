// Redirect console.log to stderr so jiti debug output cannot corrupt the
// stdout payload of the CLI under test (ESLint --print-config prints JSON on
// stdout). Loaded via NODE_OPTIONS=--import only for the counting probe.
console.log = (...args) => {
  process.stderr.write(
    args.map((a) => (typeof a === "string" ? a : String(a))).join(" ") + "\n",
  );
};
