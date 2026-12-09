// micro-fx200: 200 import edges to one native-ESM module, the size of a large
// extension graph (pi's real startup reaches 163 native-ESM decisions).
import { runFxCase } from "./lib/fx-case.mjs";

await runFxCase("micro-fx200", { kind: "esm", importers: 200, mode: "async" });
