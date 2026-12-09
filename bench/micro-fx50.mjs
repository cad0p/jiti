// micro-fx50: 50 import edges to one native-ESM module (see micro-fx7).
import { runFxCase } from "./lib/fx-case.mjs";

await runFxCase("micro-fx50", { kind: "esm", importers: 50, mode: "async" });
