// memo-memory-fx200: RSS after a 200-edge fixture import, one sample per side.
// The memo is a Map of filename -> promise (83 entries on a real pi startup), so
// the expected answer is "no measurable growth". A negative delta is the fix
// reading less.
import { runFxCase } from "./lib/fx-case.mjs";

await runFxCase("memo-memory-fx200", {
  kind: "esm",
  importers: 200,
  mode: "async",
  metric: "rss",
  exposeGc: true,
});
