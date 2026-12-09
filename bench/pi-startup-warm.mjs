// pi-startup-warm: same measurement, but the jiti transpile cache is primed
// once per build and kept, which is the state after the first start.
import { runPiCase } from "./lib/pi-case.mjs";

await runPiCase("pi-startup-warm", { mode: "warm" });
