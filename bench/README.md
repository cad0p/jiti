# bench

Measurement harness for the native-ESM import memo (`fix/native-esm-cache`, base
`fd3bb28` = jiti 2.7.0). Every case has one interface:

```
node bench/<case>.mjs --stock <pkg dir> --patched <pkg dir> --runs <n> --json <out>
```

`<pkg dir>` is a built jiti checkout (`package.json` + `lib/` + `dist/`, what
`pnpm build` leaves). A case measures both builds interleaved: pair i runs stock
then patched, the order swaps on odd i, and every sample comes from a fresh
process with a fresh jiti instance. The result is

```json
{ "case": "...", "runs": 20, "stock": [], "patched": [], "unit": "ms", "meta": { "node": "...", "os": "...", "versions": {} } }
```

with one sample per side per pair, so `stock[i]` and `patched[i]` are a pair.

- `micro-fx7|50|200`: one native-ESM module imported through 7 / 50 / 200 edges.
- `worst-sync-cjs`: the control, a CommonJS graph on the sync require path.
- `worst-async-cjs`: the same CommonJS graph through `jiti.import` (async).
- `memo-memory-fx200`, `memo-memory-pi`: RSS of the memo (unit `bytes`).
- `pi-startup-cold|warm`: `pi --mode rpc` until the first `get_state` reply, on a
  fresh npm install of `@earendil-works/pi-coding-agent` with only
  `node_modules/jiti` replaced.
- `nuxt`, `eslint-ts-config`, `c12-loadconfig`: real consumers loading a TS
  config through jiti.

`bench/cases.mjs` is the registry (`--list`, `--resolve all|micro|memo-memory|pi-startup|control`),
and `bench/report.mjs --dir <artifacts>` merges the JSON into one markdown table
with medians, p90, delta and paired sign / Wilcoxon p-values.

The workflow `.github/workflows/bench-native-esm-cache.yml` builds both refs and
runs the cases on ubuntu-latest (node 22 and 24) and macos-latest (node 24).
Fixtures are installed under `os.tmpdir()` and removed by the case.
