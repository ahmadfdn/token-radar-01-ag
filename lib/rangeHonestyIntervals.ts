import type { ValuationModelResult } from './heldOutModelSelection.ts';

export interface RangeHonestyAudit {
  nominal_coverage: number;
  loo_empirical_coverage: number;
  wf_empirical_coverage: number;
  residual_q05_dex: number;
  residual_q95_dex: number;
  median_abs_error_factor: number;
  p90_band_multiple: number;
  statement: string;
}

export interface HonestValuationInterval {
  p05_usd: number;
  p50_usd: number;
  p95_usd: number;
  spread_multiple: number;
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
  // Standardize LOO residuals by sqrt(1 + h_i) so prediction intervals reflect leverage
  const stdLoo = model.loo_residuals.map(
    (r, i) => r / Math.sqrt(1 + (model.loo_leverages[i] ?? 0)),
  );
  const sortedStd = [...stdLoo].sort((a, b) => a - b);
  const q05 = sortedQuantile(sortedStd, 0.05);
  const q95 = sortedQuantile(sortedStd, 0.95);

  let looHits = 0;
  for (let i = 0; i < model.loo_residuals.length; i++) {
    const scale = Math.sqrt(1 + (model.loo_leverages[i] ?? 0));
    const r = model.loo_residuals[i]!;
    if (r >= q05 * scale && r <= q95 * scale) looHits++;
  }

  let wfHits = 0;
  for (let i = 0; i < model.wf_residuals.length; i++) {
    const scale = Math.sqrt(1 + (model.wf_leverages[i] ?? 0));
    const r = model.wf_residuals[i]!;
    if (r >= q05 * scale && r <= q95 * scale) wfHits++;
  }

  const looCov = looHits / Math.max(1, model.loo_residuals.length);
  const wfCov = wfHits / Math.max(1, model.wf_residuals.length);
  const maeFactor = Math.pow(10, model.final_loo_mae);
  const bandMult = Math.pow(10, q95 - q05);

  const statement = `Empirical 90% prediction band spans [${q05.toFixed(2)}, +${q95.toFixed(2)}] dex (${bandMult.toFixed(1)}x P95/P05 width); realized held-out coverage is ${(looCov * 100).toFixed(1)}% LOO and ${(wfCov * 100).toFixed(1)}% walk-forward.`;

  return {
    nominal_coverage: 0.9,
    loo_empirical_coverage: round3(looCov),
    wf_empirical_coverage: round3(wfCov),
    residual_q05_dex: round3(q05),
    residual_q95_dex: round3(q95),
    median_abs_error_factor: Math.round(maeFactor * 100) / 100,
    p90_band_multiple: Math.round(bandMult * 10) / 10,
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
  const p95 = Math.max(p50, clampUsd(Math.pow(10, log10Pred + audit.residual_q95_dex * scale)));
  const spread = Math.round((p95 / Math.max(1, p05)) * 10) / 10;

  return {
    p05_usd: p05,
    p50_usd: p50,
    p95_usd: p95,
    spread_multiple: spread,
  };
}
