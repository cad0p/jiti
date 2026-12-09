// micro-fx7: one native-ESM module imported through 7 import edges.
// The smallest shape of the regression jiti 2.7.0 has in evalModule: a .js file
// in a "type": "module" package is handed to Node ESM and never cached, so every
// edge re-reads and re-decides it.
import { runFxCase } from "./lib/fx-case.mjs";

await runFxCase("micro-fx7", { kind: "esm", importers: 7, mode: "async" });
