// memo-memory-pi: RSS of a real pi process at its first RPC reply, with only
// node_modules/jiti replaced between the two builds.
import { runPiCase } from "./lib/pi-case.mjs";

await runPiCase("memo-memory-pi", { mode: "cold", metric: "rss" });
