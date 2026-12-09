// worst-sync-cjs: the control. Same 50 edges, but a CommonJS dependency loaded
// with the sync require path, which never reaches the native-ESM branch the fix
// memoizes. Stock and patched must be indistinguishable; this is the
// no-regression evidence, not a win.
import { runFxCase } from "./lib/fx-case.mjs";

await runFxCase("worst-sync-cjs", { kind: "cjs", importers: 50, mode: "sync" });
