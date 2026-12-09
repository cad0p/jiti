// Descriptive stats and the two paired tests the report prints. No deps.
export function median(xs) {
  if (!xs.length) return Number.NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function quantile(xs, q) {
  if (!xs.length) return Number.NaN;
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 1) return s[0];
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

export function round(x, digits = 1) {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}

/** Percent change of the patched median against the stock median. */
export function deltaPct(stock, patched) {
  const a = median(stock);
  const b = median(patched);
  if (!Number.isFinite(a) || a === 0) return Number.NaN;
  return ((b - a) / a) * 100;
}

/** Paired differences patched - stock, one per interleaved pair. */
export function pairedDiffs(stock, patched) {
  const n = Math.min(stock.length, patched.length);
  const out = [];
  for (let i = 0; i < n; i++) out.push(patched[i] - stock[i]);
  return out;
}

/** Relative paired differences, so legs on different machines can be pooled. */
export function pairedRelativeDiffs(stock, patched) {
  return pairedDiffs(stock, patched).map((d, i) => (stock[i] === 0 ? 0 : d / stock[i]));
}

const LOG_FACT = [0];

function logFactorial(n) {
  while (LOG_FACT.length <= n) {
    LOG_FACT.push(LOG_FACT[LOG_FACT.length - 1] + Math.log(LOG_FACT.length));
  }
  return LOG_FACT[n];
}

/**
 * Two-sided exact sign test. With no ties it is the binomial test on the signs
 * of the paired differences; dropped (zero) pairs are reported back as `ties`.
 */
export function signTest(diffs) {
  const nonZero = diffs.filter((d) => d !== 0);
  const n = nonZero.length;
  const ties = diffs.length - n;
  if (n === 0) return { n: 0, ties, positive: 0, p: 1 };
  const positive = nonZero.filter((d) => d > 0).length;
  const k = Math.min(positive, n - positive);
  let tail = 0;
  for (let i = 0; i <= k; i++) {
    tail += Math.exp(logFactorial(n) - logFactorial(i) - logFactorial(n - i) - n * Math.LN2);
  }
  return { n, ties, positive, p: Math.min(1, 2 * tail) };
}

// Numerical Recipes erfc approximation, |error| < 1.2e-7.
function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + z / 2);
  const r =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? r : 2 - r;
}

export function normalCdf(x) {
  return 0.5 * erfc(-x / Math.SQRT2);
}

/**
 * Two-sided Wilcoxon signed-rank test, normal approximation with tie and
 * continuity correction (the standard form for n >= 10 and ties). `w` is W+.
 */
export function wilcoxonSignedRank(diffs) {
  const d = diffs.filter((x) => x !== 0);
  const n = d.length;
  if (n === 0) return { n: 0, w: 0, z: 0, p: 1 };
  const order = d
    .map((x) => ({ abs: Math.abs(x), sign: Math.sign(x) }))
    .sort((a, b) => a.abs - b.abs);
  const ranks = new Array(n);
  let tieSum = 0;
  for (let i = 0; i < n; ) {
    let j = i;
    while (j + 1 < n && order[j + 1].abs === order[i].abs) j++;
    const rank = (i + j + 2) / 2;
    for (let k = i; k <= j; k++) ranks[k] = rank;
    const t = j - i + 1;
    if (t > 1) tieSum += t ** 3 - t;
    i = j + 1;
  }
  let w = 0;
  for (let k = 0; k < n; k++) if (order[k].sign > 0) w += ranks[k];
  const mu = (n * (n + 1)) / 4;
  const sigma = Math.sqrt((n * (n + 1) * (2 * n + 1)) / 24 - tieSum / 48);
  if (!(sigma > 0)) return { n, w, z: 0, p: 1 };
  const z = (Math.abs(w - mu) - 0.5) / sigma;
  const p = Math.min(1, 2 * (1 - normalCdf(Math.max(0, z))));
  return { n, w, z: round(z, 3), p };
}
