// worst-async-cjs: the same CommonJS graph loaded through jiti.import(), i.e.
// async like pi. No native ESM is involved, but a file that needs no transform
// takes the same "hand it to native" branch, so this case shows the fix is not
// limited to "type": "module" packages. Included as evidence, not as a claim of
// intent.
import { runFxCase } from "./lib/fx-case.mjs";

await runFxCase("worst-async-cjs", { kind: "cjs", importers: 50, mode: "async" });
