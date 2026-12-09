import { log } from "./cli.mjs";

/**
 * The interleaved measurement loop, shared by every case.
 *
 * Pair i runs stock then patched; on odd i the order is swapped, so machine
 * drift (thermal, CI neighbour noise) lands on both series instead of one.
 * `measure(side, i)` returns a sample, normally a number.
 */
export async function measurePairs({ caseName, runs, measure }) {
  const samples = { stock: [], patched: [] };
  for (let i = 0; i < runs; i++) {
    const order = i % 2 === 0 ? ["stock", "patched"] : ["patched", "stock"];
    for (const side of order) samples[side].push(await measure(side, i));
    const s = samples.stock[i];
    const p = samples.patched[i];
    const fmt = (v) => (typeof v === "number" ? Math.round(v * 10) / 10 : JSON.stringify(v));
    log(caseName, `pair ${i + 1}/${runs} ${order[0]}-first stock=${fmt(s)} patched=${fmt(p)}`);
  }
  return samples;
}
