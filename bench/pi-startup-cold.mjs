// pi-startup-cold: time from spawn to the first "get_state" reply of
// `pi --mode rpc`, with pi's jiti transpile cache empty before every run.
// Both installs are fresh npm installs of the same pi version; only
// node_modules/jiti differs.
import { runPiCase } from "./lib/pi-case.mjs";

await runPiCase("pi-startup-cold", { mode: "cold" });
