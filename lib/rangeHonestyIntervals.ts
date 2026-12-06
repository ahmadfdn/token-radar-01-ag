import type { ValuationModelResult } from './heldOutModelSelection.ts';

export interface RangeHonestyAudit {
  nominal_coverage: number;
  loo_empirical_coverage: number;
  wf_empirical_coverage: number;
  loo_80_coverage: number;
  wf_80_coverage: number;
  residual_q05_dex: number;
  residual_q10_dex: number;
  residual_q90_dex: number;
  residual_q95_dex: number;
  std_residuals_sorted: number[];
  median_abs_error_factor: number;
  p90_band_multiple: number;
  p80_band_multiple: number;
  statement: string;
}

export interface HonestValuationInterval {
  p05_usd: number;
  p10_usd: number;
  p50_usd: number;
  p90_usd: number;
  p95_usd: number;
  spread_multiple: number;
  band80_multiple: number;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function sortedQuantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, Math.ceil(pos));
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (pos - lo) * (sorted[hi]! - sorted[lo]!);
}

export function buildRangeHonestyAudit(model: ValuationModelResult): RangeHonestyAudit {
  const stdLoo = model.loo_residuals.map(
    (r, i) => r / Math.sqrt(1 + (model.loo_leverages[i] ?? 0)),
  );
  const sortedStd = [...stdLoo].sort((a, b) => a - b);
  const q05 = sortedQuantile(sortedStd, 0.05);
  const q10 = sortedQuantile(sortedStd, 0.1);
  const q90 = sortedQuantile(sortedStd, 0.9);
  const q95 = sortedQuantile(sortedStd, 0.95);

  let looHits90 = 0;
  let looHits80 = 0;
  for (let i = 0; i < model.loo_residuals.length; i++) {
    const scale = Math.sqrt(1 + (model.loo_leverages[i] ?? 0));
    const r = model.loo_residuals[i]!;
    if (r >= q05 * scale && r <= q95 * scale) looHits90++;
    if (r >= q10 * scale && r <= q90 * scale) looHits80++;
  }

  let wfHits90 = 0;
  let wfHits80 = 0;
  for (let i = 0; i < model.wf_residuals.length; i++) {
    const scale = Math.sqrt(1 + (model.wf_leverages[i] ?? 0));
    const r = model.wf_residuals[i]!;
    if (r >= q05 * scale && r <= q95 * scale) wfHits90++;
    if (r >= q10 * scale && r <= q90 * scale) wfHits80++;
  }

  const looCov90 = looHits90 / Math.max(1, model.loo_residuals.length);
  const wfCov90 = wfHits90 / Math.max(1, model.wf_residuals.length);
  const looCov80 = looHits80 / Math.max(1, model.loo_residuals.length);
  const wfCov80 = wfHits80 / Math.max(1, model.wf_residuals.length);
  const maeFactor = Math.pow(10, model.final_loo_mae);
  const band90 = Math.pow(10, q95 - q05);
  const band80 = Math.pow(10, q90 - q10);

  const statement = `Empirical 80% [${q10.toFixed(2)}, +${q90.toFixed(2)}] dex (${band80.toFixed(1)}x) & 90% [${q05.toFixed(2)}, +${q95.toFixed(2)}] dex (${band90.toFixed(1)}x) bands; realized coverage ${(looCov90 * 100).toFixed(1)}% LOO / ${(wfCov90 * 100).toFixed(1)}% WF.`;

  return {
    nominal_coverage: 0.9,
    loo_empirical_coverage: round3(looCov90),
    wf_empirical_coverage: round3(wfCov90),
    loo_80_coverage: round3(looCov80),
    wf_80_coverage: round3(wfCov80),
    residual_q05_dex: round3(q05),
    residual_q10_dex: round3(q10),
    residual_q90_dex: round3(q90),
    residual_q95_dex: round3(q95),
    std_residuals_sorted: sortedStd.map((v) => round3(v)),
    median_abs_error_factor: Math.round(maeFactor * 100) / 100,
    p90_band_multiple: Math.round(band90 * 10) / 10,
    p80_band_multiple: Math.round(band80 * 10) / 10,
    statement,
  };
}

const MAX_IMPLIED_USD = 100_000_000_000_000;

export function computeHonestInterval(
  log10Pred: number,
  leverage: number,
  audit: RangeHonestyAudit,
): HonestValuationInterval {
  const scale = Math.sqrt(1 + Math.max(0, leverage));
  const clampUsd = (val: number): number =>
    Math.max(1, Math.min(MAX_IMPLIED_USD, Math.round(val)));

  const p50 = clampUsd(Math.pow(10, log10Pred));
  const p05 = Math.min(p50, clampUsd(Math.pow(10, log10Pred + audit.residual_q05_dex * scale)));
  const p10 = Math.min(p50, clampUsd(Math.pow(10, log10Pred + audit.residual_q10_dex * scale)));
  const p90 = Math.max(p50, clampUsd(Math.pow(10, log10Pred + audit.residual_q90_dex * scale)));
  const p95 = Math.max(p50, clampUsd(Math.pow(10, log10Pred + audit.residual_q95_dex * scale)));
  const spread = Math.round((p95 / Math.max(1, p05)) * 10) / 10;
  const band80 = Math.round((p90 / Math.max(1, p10)) * 10) / 10;

  return {
    p05_usd: p05,
    p10_usd: p10,
    p50_usd: p50,
    p90_usd: p90,
    p95_usd: p95,
    spread_multiple: spread,
    band80_multiple: band80,
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic seeded residual bootstrap (200 draws) giving 10th-90th percentile rank intervals. */
export function computeBootstrapRankRanges(
  items: ReadonlyArray<{ log10_pred: number; leverage: number }>,
  audit: RangeHonestyAudit,
  draws = 200,
  seed = 20261114,
): Array<{ low: number; high: number }> {
  const n = items.length;
  const pool = audit.std_residuals_sorted;
  if (n === 0 || pool.length === 0) {
    return items.map((_, i) => ({ low: i + 1, high: i + 1 }));
  }

  const rng = mulberry32(seed);
  const rankSamples: number[][] = Array.from({ length: n }, () => new Array<number>(draws));
  // Epistemic rank uncertainty scales by sqrt(leverage) = model standard error at x
  const scales = items.map((it) => Math.sqrt(Math.max(0.015, it.leverage)));
  const simIdx = new Array<number>(n);
  const simVal = new Array<number>(n);

  for (let d = 0; d < draws; d++) {
    for (let i = 0; i < n; i++) {
      const r = pool[Math.floor(rng() * pool.length)]!;
      simVal[i] = items[i]!.log10_pred + r * scales[i]!;
      simIdx[i] = i;
    }
    simIdx.sort((a, b) => simVal[b]! - simVal[a]! || a - b);
    for (let pos = 0; pos < n; pos++) {
      rankSamples[simIdx[pos]!]![d] = pos + 1;
    }
  }

  return rankSamples.map((arr, idx) => {
    const s = [...arr].sort((a, b) => a - b);
    const pointRank = idx + 1;
    return {
      low: Math.min(pointRank, Math.round(sortedQuantile(s, 0.1))),
      high: Math.max(pointRank, Math.round(sortedQuantile(s, 0.9))),
    };
  });
}
