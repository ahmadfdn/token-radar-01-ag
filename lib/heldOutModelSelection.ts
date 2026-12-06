import type { SnapshotProtocol } from './snapshotAccounting.ts';
import { hasRecordedToken } from './snapshotAccounting.ts';

export interface TermAudit {
  term: string;
  label: string;
  formula: string;
  kept: boolean;
  loo_before: number;
  loo_after: number;
  delta_loo: number;
  wf_before: number;
  wf_after: number;
  delta_wf: number;
  decision_reason: string;
}

export interface PeerComp {
  slug: string;
  name: string;
  symbol: string | null;
  category: string;
  tvl_usd: number;
  mcap_usd: number;
  mcap_to_tvl: number;
  same_category: boolean;
}

export interface PeerScatterPoint {
  slug: string;
  name: string;
  symbol: string | null;
  category: string;
  tvl_usd: number;
  mcap_usd: number;
  log_tvl: number;
  log_mcap: number;
  pred_log_mcap: number;
}

export interface ValuationTermContribution {
  term: string;
  label: string;
  kept: boolean;
  raw_value: string;
  coefficient: number | null;
  log10_contribution: number;
}

export interface ValuationModelResult {
  peer_count: number;
  dated_wf_eval_count: number;
  wf_min_train: number;
  ridge_lambda: number;
  huber_delta: number;
  baseline_loo_rmse: number;
  baseline_wf_rmse: number;
  starter_loo_rmse: number;
  starter_wf_rmse: number;
  starter_loo_mae_factor: number;
  starter_wf_mae_factor: number;
  starter_loo_med_factor: number;
  starter_wf_med_factor: number;
  final_loo_rmse: number;
  final_loo_mae: number;
  final_loo_mae_factor: number;
  final_loo_med_factor: number;
  final_wf_rmse: number;
  final_wf_mae: number;
  final_wf_mae_factor: number;
  final_wf_med_factor: number;
  final_loo_huber: number;
  final_wf_huber: number;
  spearman_rho: number;
  kept_terms: string[];
  dropped_terms: string[];
  term_audits: TermAudit[];
  intercept: number;
  coefficients: Record<string, number>;
  feature_means: Record<string, number>;
  feature_stds: Record<string, number>;
  median_log_age: number;
  xtx_inv: number[][];
  loo_residuals: number[];
  wf_residuals: number[];
  loo_leverages: number[];
  wf_leverages: number[];
  category_residual_means: Record<string, { mean: number; n: number }>;
  category_shrink_k: number;
  use_category_shrink: boolean;
  peer_scatter: PeerScatterPoint[];
}

export interface LaunchOddsModelResult {
  dated_protocol_count: number;
  wf_eval_count: number;
  baseline_loo_brier: number;
  baseline_wf_brier: number;
  final_loo_brier: number;
  final_loo_logloss: number;
  final_loo_auc: number;
  final_wf_brier: number;
  final_wf_logloss: number;
  final_wf_auc: number;
  kept_terms: string[];
  dropped_terms: string[];
  term_audits: TermAudit[];
  intercept: number;
  coefficients: Record<string, number>;
  category_residual_means: Record<string, { mean: number; n: number }>;
  category_shrink_k: number;
  use_category_shrink: boolean;
}

export interface ProtocolFeatureRow {
  slug: string;
  listed_at: string | null;
  category: string;
  y: number;
  log_tvl: number;
  growth_7d: number;
  log_age: number;
  log_chains: number;
  age_days: number | null;
  raw_change_7d: number | null;
  chain_count: number;
}

const RIDGE_GRID = [4, 12, 24] as const;
const HUBER_DELTA = 0.75;
const CATEGORY_SHRINK_K = 12;
const WF_MIN_TRAIN_VAL = 25;
const WF_MIN_TRAIN_ODDS = 150;
const IMPROVE_EPS = 1e-4;

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function huberLoss(e: number, delta = HUBER_DELTA): number {
  const a = Math.abs(e);
  return a <= delta ? 0.5 * a * a : delta * (a - 0.5 * delta);
}

function medianOf(arr: readonly number[]): number {
  if (arr.length === 0) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

function spearmanCorr(xs: readonly number[], ys: readonly number[]): number {
  const n = xs.length;
  if (n < 3) return 0;
  const rank = (arr: readonly number[]): number[] => {
    const idx = arr.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
    const out = new Array<number>(n);
    let i = 0;
    while (i < n) {
      let j = i;
      while (j + 1 < n && idx[j + 1]!.v === idx[i]!.v) j++;
      const avg = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) out[idx[k]!.i] = avg;
      i = j + 1;
    }
    return out;
  };
  const rx = rank(xs);
  const ry = rank(ys);
  const mx = (n + 1) / 2;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    const a = rx[i]! - mx;
    const b = ry[i]! - mx;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  return dx > 0 && dy > 0 ? round4(num / Math.sqrt(dx * dy)) : 0;
}

export function ageDaysFromAsOf(listedAt: string | null, asOfMs: number): number | null {
  if (!listedAt) return null;
  const ms = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return Math.max(1, Math.round((asOfMs - ms) / 86_400_000));
}

function solveLinearSystem(matrix: number[][], rhs: number[]): number[] {
  const n = rhs.length;
  const aug = matrix.map((row, i) => [...row, rhs[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(aug[r]![col]!) > Math.abs(aug[pivot]![col]!)) pivot = r;
    }
    if (pivot !== col) {
      const tmp = aug[col]!;
      aug[col] = aug[pivot]!;
      aug[pivot] = tmp;
    }
    const diag = aug[col]![col]!;
    const safeDiag = Math.abs(diag) < 1e-12 ? 1e-12 : diag;
    for (let j = col; j <= n; j++) aug[col]![j] = aug[col]![j]! / safeDiag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = aug[r]![col]!;
      for (let j = col; j <= n; j++) aug[r]![j] = aug[r]![j]! - factor * aug[col]![j]!;
    }
  }
  return aug.map((row) => row[n]!);
}

function invertMatrix(matrix: number[][]): number[][] {
  const n = matrix.length;
  const inv: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let col = 0; col < n; col++) {
    const e = new Array<number>(n).fill(0);
    e[col] = 1;
    const sol = solveLinearSystem(matrix, e);
    for (let r = 0; r < n; r++) inv[r]![col] = sol[r]!;
  }
  return inv;
}

function rawFeatureVal(row: ProtocolFeatureRow, col: string): number {
  if (col === 'log_tvl') return row.log_tvl;
  if (col === 'growth_7d') return row.growth_7d;
  if (col === 'log_age') return row.log_age;
  if (col === 'log_chains') return row.log_chains;
  throw new Error(`Unknown feature column: ${col}`);
}

function designVectorStd(
  row: ProtocolFeatureRow,
  cols: readonly string[],
  means: readonly number[],
  stds: readonly number[],
): number[] {
  const x = [1];
  for (let i = 0; i < cols.length; i++) {
    x.push((rawFeatureVal(row, cols[i]!) - means[i]!) / stds[i]!);
  }
  return x;
}

interface HuberFit {
  beta: number[];
  means: number[];
  stds: number[];
  xtxInv: number[][];
}

function fitHuberRidge(
  rows: readonly ProtocolFeatureRow[],
  cols: readonly string[],
  lambda: number,
  delta = HUBER_DELTA,
): HuberFit {
  const p = cols.length;
  const k = p + 1;
  const means = new Array<number>(p).fill(0);
  const stds = new Array<number>(p).fill(1);
  for (let j = 0; j < p; j++) {
    const col = cols[j]!;
    let m = 0;
    for (const r of rows) m += rawFeatureVal(r, col);
    m /= Math.max(1, rows.length);
    let v = 0;
    for (const r of rows) v += (rawFeatureVal(r, col) - m) ** 2;
    const sd = Math.sqrt(v / Math.max(1, rows.length - 1));
    means[j] = m;
    stds[j] = sd < 1e-9 ? 1 : sd;
  }

  const w = new Array<number>(rows.length).fill(1);
  let beta = new Array<number>(k).fill(0);
  let xtxInv: number[][] = Array.from({ length: k }, (_, i) =>
    Array.from({ length: k }, (__, j) => (i === j ? 1 : 0)),
  );

  for (let it = 0; it < 12; it++) {
    const xtx = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    const xty = new Array<number>(k).fill(0);
    for (let idx = 0; idx < rows.length; idx++) {
      const r = rows[idx]!;
      const x = designVectorStd(r, cols, means, stds);
      const wt = w[idx]!;
      for (let i = 0; i < k; i++) {
        xty[i] = xty[i]! + wt * x[i]! * r.y;
        for (let j = 0; j < k; j++) {
          xtx[i]![j] = xtx[i]![j]! + wt * x[i]! * x[j]!;
        }
      }
    }
    for (let i = 1; i < k; i++) xtx[i]![i] = xtx[i]![i]! + lambda;
    xtx[0]![0] = xtx[0]![0]! + 1e-9;
    xtxInv = invertMatrix(xtx);
    const nextBeta = new Array<number>(k).fill(0);
    for (let i = 0; i < k; i++) {
      let sum = 0;
      for (let j = 0; j < k; j++) sum += xtxInv[i]![j]! * xty[j]!;
      nextBeta[i] = sum;
    }
    beta = nextBeta;
    for (let idx = 0; idx < rows.length; idx++) {
      const r = rows[idx]!;
      const x = designVectorStd(r, cols, means, stds);
      let pred = 0;
      for (let i = 0; i < k; i++) pred += beta[i]! * x[i]!;
      const absRes = Math.abs(r.y - pred);
      w[idx] = absRes <= delta ? 1 : delta / absRes;
    }
  }
  return { beta, means, stds, xtxInv };
}

function predictHuberFit(fit: HuberFit, row: ProtocolFeatureRow, cols: readonly string[]): number {
  const x = designVectorStd(row, cols, fit.means, fit.stds);
  let y = 0;
  for (let i = 0; i < x.length; i++) y += fit.beta[i]! * x[i]!;
  return y;
}

export function leverageOf(x: readonly number[], xtxInv: readonly (readonly number[])[]): number {
  let sum = 0;
  for (let i = 0; i < x.length; i++) {
    let inner = 0;
    for (let j = 0; j < x.length; j++) inner += xtxInv[i]![j]! * x[j]!;
    sum += x[i]! * inner;
  }
  return Math.max(0, Math.min(0.95, sum));
}

function starterLogPred(p: SnapshotProtocol, asOfMs: number): number {
  const ageDays = ageDaysFromAsOf(p.listed_at, asOfMs) ?? 365;
  const g = Math.min(120, Math.max(-60, p.change_7d ?? 0));
  const gm = 1 + (g / 100) * 0.5;
  const mm = 0.6 + (Math.min(ageDays, 1095) / 1095) * 0.4;
  return Math.log10(Math.max(1, p.tvl_usd * 0.25 * gm * mm));
}

function evaluateValuationSpec(
  data: readonly ProtocolFeatureRow[],
  datedSorted: readonly ProtocolFeatureRow[],
  cols: readonly string[],
  lambda: number,
  useCatShrink: boolean,
): {
  looHuber: number;
  wfHuber: number;
  looRmse: number;
  looMae: number;
  looMedAbs: number;
  wfRmse: number;
  wfMae: number;
  wfMedAbs: number;
  looResiduals: number[];
  wfResiduals: number[];
  looLeverages: number[];
  wfLeverages: number[];
  looPreds: number[];
} {
  const predictWithCat = (
    train: readonly ProtocolFeatureRow[],
    test: ProtocolFeatureRow,
  ): { pred: number; lev: number } => {
    const fit = fitHuberRidge(train, cols, lambda);
    let pred = predictHuberFit(fit, test, cols);
    if (useCatShrink) {
      let sum = 0;
      let count = 0;
      for (const r of train) {
        if (r.category === test.category) {
          sum += r.y - predictHuberFit(fit, r, cols);
          count++;
        }
      }
      if (count > 0) pred += sum / (count + CATEGORY_SHRINK_K);
    }
    const lev = leverageOf(designVectorStd(test, cols, fit.means, fit.stds), fit.xtxInv);
    return { pred, lev };
  };

  let seLoo = 0;
  let aeLoo = 0;
  let huLoo = 0;
  const looResiduals: number[] = [];
  const looLeverages: number[] = [];
  const looPreds: number[] = [];
  for (let i = 0; i < data.length; i++) {
    const train = data.filter((_, j) => j !== i);
    const { pred, lev } = predictWithCat(train, data[i]!);
    const err = data[i]!.y - pred;
    seLoo += err * err;
    aeLoo += Math.abs(err);
    huLoo += huberLoss(err);
    looResiduals.push(err);
    looLeverages.push(lev);
    looPreds.push(pred);
  }

  let seWf = 0;
  let aeWf = 0;
  let huWf = 0;
  const wfResiduals: number[] = [];
  const wfLeverages: number[] = [];
  for (let i = WF_MIN_TRAIN_VAL; i < datedSorted.length; i++) {
    const train = datedSorted.slice(0, i);
    const { pred, lev } = predictWithCat(train, datedSorted[i]!);
    const err = datedSorted[i]!.y - pred;
    seWf += err * err;
    aeWf += Math.abs(err);
    huWf += huberLoss(err);
    wfResiduals.push(err);
    wfLeverages.push(lev);
  }

  const nWf = Math.max(1, wfResiduals.length);
  return {
    looHuber: huLoo / data.length,
    wfHuber: huWf / nWf,
    looRmse: Math.sqrt(seLoo / data.length),
    looMae: aeLoo / data.length,
    looMedAbs: medianOf(looResiduals.map((e) => Math.abs(e))),
    wfRmse: Math.sqrt(seWf / nWf),
    wfMae: aeWf / nWf,
    wfMedAbs: medianOf(wfResiduals.map((e) => Math.abs(e))),
    looResiduals,
    wfResiduals,
    looLeverages,
    wfLeverages,
    looPreds,
  };
}

export function selectValuationModel(
  livePeers: readonly SnapshotProtocol[],
  asOf: string,
): ValuationModelResult {
  const asOfMs = Date.parse(`${asOf}T00:00:00Z`);
  const datedAges = livePeers
    .map((p) => ageDaysFromAsOf(p.listed_at, asOfMs))
    .filter((d): d is number => d !== null)
    .map((d) => Math.log10(d))
    .sort((a, b) => a - b);
  const medianLogAge = datedAges[Math.floor(datedAges.length / 2)] ?? Math.log10(540);

  const data: ProtocolFeatureRow[] = livePeers.map((p) => {
    const ageDays = ageDaysFromAsOf(p.listed_at, asOfMs);
    return {
      slug: p.slug,
      listed_at: p.listed_at,
      category: p.category ?? 'Uncategorized',
      y: Math.log10(p.mcap_usd!),
      log_tvl: Math.log10(Math.max(1, p.tvl_usd)),
      growth_7d: Math.asinh((p.change_7d ?? 0) / 10),
      log_age: ageDays !== null ? Math.log10(ageDays) : medianLogAge,
      log_chains: Math.log10(Math.max(1, p.chains.length)),
      age_days: ageDays,
      raw_change_7d: p.change_7d,
      chain_count: p.chains.length,
    };
  });

  const datedSorted = data
    .filter((d) => d.listed_at !== null)
    .sort((a, b) => a.listed_at!.localeCompare(b.listed_at!) || a.slug.localeCompare(b.slug));

  // Starter baseline metrics on the exact same clean peer & dated walk-forward sets
  const peerBySlug = new Map(livePeers.map((p) => [p.slug, p]));
  const starterLooErrs = livePeers.map((p) => Math.log10(p.mcap_usd!) - starterLogPred(p, asOfMs));
  const starterWfErrs = datedSorted
    .slice(WF_MIN_TRAIN_VAL)
    .map((r) => r.y - starterLogPred(peerBySlug.get(r.slug)!, asOfMs));
  const starterLooMae = starterLooErrs.reduce((a, b) => a + Math.abs(b), 0) / starterLooErrs.length;
  const starterWfMae =
    starterWfErrs.reduce((a, b) => a + Math.abs(b), 0) / Math.max(1, starterWfErrs.length);
  const starterLooMed = medianOf(starterLooErrs.map((e) => Math.abs(e)));
  const starterWfMed = medianOf(starterWfErrs.map((e) => Math.abs(e)));
  const starterLooRmse = Math.sqrt(
    starterLooErrs.reduce((a, b) => a + b * b, 0) / starterLooErrs.length,
  );
  const starterWfRmse = Math.sqrt(
    starterWfErrs.reduce((a, b) => a + b * b, 0) / Math.max(1, starterWfErrs.length),
  );

  // Select optimal Ridge lambda via dual LOO + WF Huber loss on core TVL spec
  let chosenLambda: number = RIDGE_GRID[1];
  let bestLambdaScore = Number.POSITIVE_INFINITY;
  for (const lam of RIDGE_GRID) {
    const ev = evaluateValuationSpec(data, datedSorted, ['log_tvl'], lam, false);
    const score = ev.looHuber + ev.wfHuber;
    if (score < bestLambdaScore) {
      bestLambdaScore = score;
      chosenLambda = lam;
    }
  }

  const baseline = evaluateValuationSpec(data, datedSorted, [], chosenLambda, false);
  let activeCols: string[] = [];
  let useCatShrink = false;
  let current = baseline;

  const candidates: Array<{
    term: string;
    label: string;
    formula: string;
    isCatShrink?: boolean;
  }> = [
    { term: 'log_tvl', label: 'Log10 TVL Size Curve', formula: 'log10(tvl_usd)' },
    { term: 'growth_7d', label: '7-Day TVL Momentum', formula: 'asinh(change_7d / 10)' },
    { term: 'log_age', label: 'Protocol Age', formula: 'log10(age_days)' },
    { term: 'log_chains', label: 'Multi-Chain Breadth', formula: 'log10(chains.length)' },
    {
      term: 'category_shrinkage',
      label: 'Category Peer Shrinkage',
      formula: `sum(cat_resid) / (n_cat + ${CATEGORY_SHRINK_K})`,
      isCatShrink: true,
    },
  ];

  const termAudits: TermAudit[] = [];
  const keptTerms: string[] = [];
  const droppedTerms: string[] = [];

  for (const cand of candidates) {
    const nextCols = cand.isCatShrink ? activeCols : [...activeCols, cand.term];
    const nextCat = cand.isCatShrink ? true : useCatShrink;
    const trial = evaluateValuationSpec(data, datedSorted, nextCols, chosenLambda, nextCat);
    const dLoo = trial.looHuber - current.looHuber;
    const dWf = trial.wfHuber - current.wfHuber;
    const improvesBoth = dLoo < -IMPROVE_EPS && dWf < -IMPROVE_EPS;

    if (improvesBoth) {
      activeCols = nextCols;
      useCatShrink = nextCat;
      keptTerms.push(cand.term);
      termAudits.push({
        term: cand.term,
        label: cand.label,
        formula: cand.formula,
        kept: true,
        loo_before: round4(current.looHuber),
        loo_after: round4(trial.looHuber),
        delta_loo: round4(dLoo),
        wf_before: round4(current.wfHuber),
        wf_after: round4(trial.wfHuber),
        delta_wf: round4(dWf),
        decision_reason: `KEPT: reduced LOO (${round4(dLoo)}) & WF (${round4(dWf)}) Huber loss`,
      });
      current = trial;
    } else {
      droppedTerms.push(cand.term);
      const failParts: string[] = [];
      if (!(dLoo < -IMPROVE_EPS)) failParts.push(`LOO ${dLoo >= 0 ? '+' : ''}${round4(dLoo)}`);
      if (!(dWf < -IMPROVE_EPS)) failParts.push(`WF ${dWf >= 0 ? '+' : ''}${round4(dWf)}`);
      termAudits.push({
        term: cand.term,
        label: cand.label,
        formula: cand.formula,
        kept: false,
        loo_before: round4(current.looHuber),
        loo_after: round4(trial.looHuber),
        delta_loo: round4(dLoo),
        wf_before: round4(current.wfHuber),
        wf_after: round4(trial.wfHuber),
        delta_wf: round4(dWf),
        decision_reason: `DROPPED: failed dual held-out gate (${failParts.join(', ')})`,
      });
    }
  }

  const finalFit = fitHuberRidge(data, activeCols, chosenLambda);
  const coefficients: Record<string, number> = {};
  const featureMeans: Record<string, number> = {};
  const featureStds: Record<string, number> = {};
  for (let i = 0; i < activeCols.length; i++) {
    const col = activeCols[i]!;
    coefficients[col] = round4(finalFit.beta[i + 1]!);
    featureMeans[col] = round4(finalFit.means[i]!);
    featureStds[col] = round4(finalFit.stds[i]!);
  }

  const catResidualSums = new Map<string, { sum: number; n: number }>();
  for (const r of data) {
    const res = r.y - predictHuberFit(finalFit, r, activeCols);
    const cur = catResidualSums.get(r.category) ?? { sum: 0, n: 0 };
    cur.sum += res;
    cur.n += 1;
    catResidualSums.set(r.category, cur);
  }
  const categoryResidualMeans: Record<string, { mean: number; n: number }> = {};
  for (const [cat, v] of catResidualSums.entries()) {
    categoryResidualMeans[cat] = { mean: round4(v.sum / v.n), n: v.n };
  }

  const peerScatter: PeerScatterPoint[] = data.map((r, i) => {
    const p = peerBySlug.get(r.slug)!;
    return {
      slug: r.slug,
      name: p.name,
      symbol: p.symbol,
      category: r.category,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      log_tvl: round4(r.log_tvl),
      log_mcap: round4(r.y),
      pred_log_mcap: round4(current.looPreds[i] ?? predictHuberFit(finalFit, r, activeCols)),
    };
  });

  const spearmanRho = spearmanCorr(
    data.map((r) => r.y),
    current.looPreds,
  );

  return {
    peer_count: data.length,
    dated_wf_eval_count: current.wfResiduals.length,
    wf_min_train: WF_MIN_TRAIN_VAL,
    ridge_lambda: chosenLambda,
    huber_delta: HUBER_DELTA,
    baseline_loo_rmse: round4(baseline.looRmse),
    baseline_wf_rmse: round4(baseline.wfRmse),
    starter_loo_rmse: round4(starterLooRmse),
    starter_wf_rmse: round4(starterWfRmse),
    starter_loo_mae_factor: round2(Math.pow(10, starterLooMae)),
    starter_wf_mae_factor: round2(Math.pow(10, starterWfMae)),
    starter_loo_med_factor: round2(Math.pow(10, starterLooMed)),
    starter_wf_med_factor: round2(Math.pow(10, starterWfMed)),
    final_loo_rmse: round4(current.looRmse),
    final_loo_mae: round4(current.looMae),
    final_loo_mae_factor: round2(Math.pow(10, current.looMae)),
    final_loo_med_factor: round2(Math.pow(10, current.looMedAbs)),
    final_wf_rmse: round4(current.wfRmse),
    final_wf_mae: round4(current.wfMae),
    final_wf_mae_factor: round2(Math.pow(10, current.wfMae)),
    final_wf_med_factor: round2(Math.pow(10, current.wfMedAbs)),
    final_loo_huber: round4(current.looHuber),
    final_wf_huber: round4(current.wfHuber),
    spearman_rho: spearmanRho,
    kept_terms: keptTerms,
    dropped_terms: droppedTerms,
    term_audits: termAudits,
    intercept: round4(finalFit.beta[0]!),
    coefficients,
    feature_means: featureMeans,
    feature_stds: featureStds,
    median_log_age: round4(medianLogAge),
    xtx_inv: finalFit.xtxInv,
    loo_residuals: current.looResiduals,
    wf_residuals: current.wfResiduals,
    loo_leverages: current.looLeverages,
    wf_leverages: current.wfLeverages,
    category_residual_means: categoryResidualMeans,
    category_shrink_k: CATEGORY_SHRINK_K,
    use_category_shrink: useCatShrink,
    peer_scatter: peerScatter,
  };
}

export function scoreValuationProtocol(
  protocol: SnapshotProtocol,
  model: ValuationModelResult,
  asOfMs: number,
): {
  log10_pred: number;
  leverage: number;
  contributions: ValuationTermContribution[];
} {
  const ageDays = ageDaysFromAsOf(protocol.listed_at, asOfMs);
  const feat: ProtocolFeatureRow = {
    slug: protocol.slug,
    listed_at: protocol.listed_at,
    category: protocol.category ?? 'Uncategorized',
    y: 0,
    log_tvl: Math.log10(Math.max(1, protocol.tvl_usd)),
    growth_7d: Math.asinh((protocol.change_7d ?? 0) / 10),
    log_age: ageDays !== null ? Math.log10(ageDays) : model.median_log_age,
    log_chains: Math.log10(Math.max(1, protocol.chains.length)),
    age_days: ageDays,
    raw_change_7d: protocol.change_7d,
    chain_count: protocol.chains.length,
  };

  const activeLinearCols = model.kept_terms.filter((t) => t !== 'category_shrinkage');
  const means = activeLinearCols.map((c) => model.feature_means[c] ?? 0);
  const stds = activeLinearCols.map((c) => model.feature_stds[c] ?? 1);
  const xStd = designVectorStd(feat, activeLinearCols, means, stds);

  let log10Pred = model.intercept;
  for (let i = 0; i < activeLinearCols.length; i++) {
    const col = activeLinearCols[i]!;
    log10Pred += (model.coefficients[col] ?? 0) * xStd[i + 1]!;
  }

  let catContrib = 0;
  if (model.use_category_shrink) {
    const catInfo = model.category_residual_means[feat.category];
    if (catInfo && catInfo.n > 0) {
      catContrib = (catInfo.mean * catInfo.n) / (catInfo.n + model.category_shrink_k);
      log10Pred += catContrib;
    }
  }

  const leverage = leverageOf(xStd, model.xtx_inv);

  const contributions: ValuationTermContribution[] = [
    {
      term: 'intercept',
      label: 'Peer Baseline Intercept',
      kept: true,
      raw_value: 'standardized center',
      coefficient: model.intercept,
      log10_contribution: model.intercept,
    },
    ...model.term_audits.map((audit) => {
      let rawVal = '';
      let contrib = 0;
      const idx = activeLinearCols.indexOf(audit.term);
      if (audit.term === 'log_tvl') {
        rawVal = `$${Math.round(protocol.tvl_usd).toLocaleString('en-US')} (log ${feat.log_tvl.toFixed(2)})`;
      } else if (audit.term === 'growth_7d') {
        rawVal =
          protocol.change_7d === null
            ? 'n/a (0.0%)'
            : `${protocol.change_7d >= 0 ? '+' : ''}${protocol.change_7d.toFixed(1)}%`;
      } else if (audit.term === 'log_age') {
        rawVal = ageDays !== null ? `${ageDays}d` : 'undated (median)';
      } else if (audit.term === 'log_chains') {
        rawVal = `${protocol.chains.length} chain${protocol.chains.length === 1 ? '' : 's'}`;
      } else {
        rawVal = feat.category;
      }

      let coef: number | null = null;
      if (audit.term === 'category_shrinkage') {
        contrib = audit.kept ? round4(catContrib) : 0;
        coef = audit.kept ? round4(catContrib) : null;
      } else if (audit.kept && idx >= 0) {
        coef = model.coefficients[audit.term] ?? null;
        if (coef !== null) contrib = round4(coef * xStd[idx + 1]!);
      }

      return {
        term: audit.term,
        label: audit.label,
        kept: audit.kept,
        raw_value: rawVal,
        coefficient: coef,
        log10_contribution: contrib,
      };
    }),
  ];

  return { log10_pred: log10Pred, leverage, contributions };
}

export function findPeerComps(
  protocol: SnapshotProtocol,
  livePeers: readonly SnapshotProtocol[],
  limit = 3,
): PeerComp[] {
  const targetLogTvl = Math.log10(Math.max(1, protocol.tvl_usd));
  const targetCat = protocol.category ?? 'Uncategorized';

  return [...livePeers]
    .map((peer) => {
      const peerCat = peer.category ?? 'Uncategorized';
      const sameCat = peerCat === targetCat;
      const dist = Math.abs(Math.log10(Math.max(1, peer.tvl_usd)) - targetLogTvl);
      return {
        peer,
        sameCat,
        score: (sameCat ? 0 : 0.65) + dist,
      };
    })
    .sort((a, b) => a.score - b.score || a.peer.slug.localeCompare(b.peer.slug))
    .slice(0, limit)
    .map(({ peer, sameCat }) => ({
      slug: peer.slug,
      name: peer.name,
      symbol: peer.symbol,
      category: peer.category ?? 'Uncategorized',
      tvl_usd: peer.tvl_usd,
      mcap_usd: peer.mcap_usd!,
      mcap_to_tvl: Math.round((peer.mcap_usd! / Math.max(1, peer.tvl_usd)) * 100) / 100,
      same_category: sameCat,
    }));
}

// ------------------------------------------------------------------ Launch-odds held-out selection

function sigmoid(z: number): number {
  const clamped = Math.max(-20, Math.min(20, z));
  return 1 / (1 + Math.exp(-clamped));
}

function rocAuc(y: readonly number[], probs: readonly number[]): number {
  const pos: number[] = [];
  const neg: number[] = [];
  for (let i = 0; i < y.length; i++) {
    if (y[i] === 1) pos.push(probs[i]!);
    else neg.push(probs[i]!);
  }
  if (pos.length === 0 || neg.length === 0) return 0.5;
  let wins = 0;
  for (const a of pos) {
    for (const b of neg) {
      if (a > b) wins += 1;
      else if (a === b) wins += 0.5;
    }
  }
  return wins / (pos.length * neg.length);
}

function designVectorRaw(row: ProtocolFeatureRow, cols: readonly string[]): number[] {
  const x = [1];
  for (const c of cols) x.push(rawFeatureVal(row, c));
  return x;
}

function fitLogistic(
  rows: readonly ProtocolFeatureRow[],
  cols: readonly string[],
  init?: readonly number[],
  iterations = 15,
  l2 = 2.0,
): number[] {
  const k = cols.length + 1;
  const w = init && init.length === k ? [...init] : new Array<number>(k).fill(0);
  for (let it = 0; it < iterations; it++) {
    const g = new Array<number>(k).fill(0);
    const H = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    for (const r of rows) {
      const x = designVectorRaw(r, cols);
      let z = 0;
      for (let i = 0; i < k; i++) z += x[i]! * w[i]!;
      const p = sigmoid(z);
      const diff = p - r.y;
      const wt = Math.max(1e-6, p * (1 - p));
      for (let i = 0; i < k; i++) {
        g[i] = g[i]! + x[i]! * diff;
        for (let j = 0; j < k; j++) H[i]![j] = H[i]![j]! + x[i]! * x[j]! * wt;
      }
    }
    for (let i = 1; i < k; i++) {
      g[i] = g[i]! + l2 * w[i]!;
      H[i]![i] = H[i]![i]! + l2;
    }
    H[0]![0] = H[0]![0]! + 1e-6;
    const step = solveLinearSystem(H, g);
    let maxStep = 0;
    for (let i = 0; i < k; i++) {
      w[i] = w[i]! - step[i]!;
      maxStep = Math.max(maxStep, Math.abs(step[i]!));
    }
    if (maxStep < 1e-6) break;
  }
  return w;
}

function evalLogisticSpec(
  rows: readonly ProtocolFeatureRow[],
  byTvl: readonly ProtocolFeatureRow[],
  cols: readonly string[],
  useCatShrink: boolean,
): {
  looBrier: number;
  looLogLoss: number;
  looAuc: number;
  wfBrier: number;
  wfLogLoss: number;
  wfAuc: number;
  nWf: number;
} {
  const predictFold = (
    train: readonly ProtocolFeatureRow[],
    test: readonly ProtocolFeatureRow[],
    w: readonly number[],
  ): number[] => {
    const k = cols.length + 1;
    const catRes = new Map<string, { s: number; n: number }>();
    if (useCatShrink) {
      for (const r of train) {
        const x = designVectorRaw(r, cols);
        let z = 0;
        for (let i = 0; i < k; i++) z += x[i]! * w[i]!;
        const p = sigmoid(z);
        const cur = catRes.get(r.category) ?? { s: 0, n: 0 };
        cur.s += r.y - p;
        cur.n += 1;
        catRes.set(r.category, cur);
      }
    }
    return test.map((r) => {
      const x = designVectorRaw(r, cols);
      let z = 0;
      for (let i = 0; i < k; i++) z += x[i]! * w[i]!;
      let p = sigmoid(z);
      if (useCatShrink) {
        const c = catRes.get(r.category);
        if (c && c.n > 0) p += c.s / (c.n + CATEGORY_SHRINK_K);
      }
      return Math.max(1e-4, Math.min(1 - 1e-4, p));
    });
  };

  // 10-fold deterministic cross-validation across all dated protocols
  const cvProbs: number[] = [];
  const cvYs: number[] = [];
  const folds = 10;
  for (let f = 0; f < folds; f++) {
    const train = rows.filter((_, i) => i % folds !== f);
    const test = rows.filter((_, i) => i % folds === f);
    const w = fitLogistic(train, cols);
    const ps = predictFold(train, test, w);
    for (let i = 0; i < test.length; i++) {
      cvProbs.push(ps[i]!);
      cvYs.push(test[i]!.y);
    }
  }

  let bLoo = 0;
  let llLoo = 0;
  for (let i = 0; i < cvYs.length; i++) {
    const y = cvYs[i]!;
    const p = cvProbs[i]!;
    bLoo += (y - p) ** 2;
    llLoo += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
  }

  // Walk-forward expanding window ordered by TVL
  const wfProbs: number[] = [];
  const wfYs: number[] = [];
  const stepSize = 20;
  let warmW = fitLogistic(byTvl.slice(0, WF_MIN_TRAIN_ODDS), cols);
  for (let start = WF_MIN_TRAIN_ODDS; start < byTvl.length; start += stepSize) {
    const train = byTvl.slice(0, start);
    const test = byTvl.slice(start, Math.min(byTvl.length, start + stepSize));
    warmW = fitLogistic(train, cols, warmW, 8);
    const ps = predictFold(train, test, warmW);
    for (let i = 0; i < test.length; i++) {
      wfProbs.push(ps[i]!);
      wfYs.push(test[i]!.y);
    }
  }

  let bWf = 0;
  let llWf = 0;
  for (let i = 0; i < wfYs.length; i++) {
    const y = wfYs[i]!;
    const p = wfProbs[i]!;
    bWf += (y - p) ** 2;
    llWf += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
  }

  return {
    looBrier: bLoo / Math.max(1, cvYs.length),
    looLogLoss: llLoo / Math.max(1, cvYs.length),
    looAuc: rocAuc(cvYs, cvProbs),
    wfBrier: bWf / Math.max(1, wfYs.length),
    wfLogLoss: llWf / Math.max(1, wfYs.length),
    wfAuc: rocAuc(wfYs, wfProbs),
    nWf: wfYs.length,
  };
}

export function selectLaunchOddsModel(
  datedProtocols: readonly SnapshotProtocol[],
  asOf: string,
): LaunchOddsModelResult {
  const asOfMs = Date.parse(`${asOf}T00:00:00Z`);
  const rows: ProtocolFeatureRow[] = datedProtocols.map((p) => {
    const ageDays = ageDaysFromAsOf(p.listed_at, asOfMs) ?? 365;
    return {
      slug: p.slug,
      listed_at: p.listed_at,
      category: p.category ?? 'Uncategorized',
      y: hasRecordedToken(p) ? 1 : 0,
      log_tvl: Math.log10(Math.max(1, p.tvl_usd)),
      growth_7d: Math.asinh((p.change_7d ?? 0) / 10),
      log_age: Math.log10(ageDays),
      log_chains: Math.log10(Math.max(1, p.chains.length)),
      age_days: ageDays,
      raw_change_7d: p.change_7d,
      chain_count: p.chains.length,
    };
  });

  const byTvl = [...rows].sort((a, b) => a.log_tvl - b.log_tvl || a.slug.localeCompare(b.slug));
  const baseline = evalLogisticSpec(rows, byTvl, [], false);
  let activeCols: string[] = [];
  let useCatShrink = false;
  let current = baseline;

  const candidates: Array<{
    term: string;
    label: string;
    formula: string;
    isCatShrink?: boolean;
  }> = [
    { term: 'log_age', label: 'Protocol Age', formula: 'log10(age_days)' },
    { term: 'log_tvl', label: 'Log10 TVL', formula: 'log10(tvl_usd)' },
    { term: 'log_chains', label: 'Multi-Chain Breadth', formula: 'log10(chains.length)' },
    { term: 'growth_7d', label: '7-Day TVL Momentum', formula: 'asinh(change_7d / 10)' },
    {
      term: 'category_shrinkage',
      label: 'Category Token-Rate Shrinkage',
      formula: `sum(cat_resid) / (n_cat + ${CATEGORY_SHRINK_K})`,
      isCatShrink: true,
    },
  ];

  const termAudits: TermAudit[] = [];
  const keptTerms: string[] = [];
  const droppedTerms: string[] = [];

  for (const cand of candidates) {
    const nextCols = cand.isCatShrink ? activeCols : [...activeCols, cand.term];
    const nextCat = cand.isCatShrink ? true : useCatShrink;
    const trial = evalLogisticSpec(rows, byTvl, nextCols, nextCat);
    const dLoo = trial.looBrier - current.looBrier;
    const dWf = trial.wfBrier - current.wfBrier;
    const improvesBoth = dLoo < -IMPROVE_EPS && dWf < -IMPROVE_EPS;

    if (improvesBoth) {
      activeCols = nextCols;
      useCatShrink = nextCat;
      keptTerms.push(cand.term);
      termAudits.push({
        term: cand.term,
        label: cand.label,
        formula: cand.formula,
        kept: true,
        loo_before: round4(current.looBrier),
        loo_after: round4(trial.looBrier),
        delta_loo: round4(dLoo),
        wf_before: round4(current.wfBrier),
        wf_after: round4(trial.wfBrier),
        delta_wf: round4(dWf),
        decision_reason: `KEPT: improved CV (${round4(dLoo)}) & WF (${round4(dWf)}) Brier`,
      });
      current = trial;
    } else {
      droppedTerms.push(cand.term);
      const failParts: string[] = [];
      if (!(dLoo < -IMPROVE_EPS)) failParts.push(`CV ${dLoo >= 0 ? '+' : ''}${round4(dLoo)}`);
      if (!(dWf < -IMPROVE_EPS)) failParts.push(`WF ${dWf >= 0 ? '+' : ''}${round4(dWf)}`);
      termAudits.push({
        term: cand.term,
        label: cand.label,
        formula: cand.formula,
        kept: false,
        loo_before: round4(current.looBrier),
        loo_after: round4(trial.looBrier),
        delta_loo: round4(dLoo),
        wf_before: round4(current.wfBrier),
        wf_after: round4(trial.wfBrier),
        delta_wf: round4(dWf),
        decision_reason: `DROPPED: failed dual held-out gate (${failParts.join(', ')})`,
      });
    }
  }

  const finalW = fitLogistic(rows, activeCols, undefined, 20);
  const coefficients: Record<string, number> = {};
  for (let i = 0; i < activeCols.length; i++) {
    coefficients[activeCols[i]!] = round4(finalW[i + 1]!);
  }

  const catSums = new Map<string, { sum: number; n: number }>();
  for (const r of rows) {
    const x = designVectorRaw(r, activeCols);
    let z = 0;
    for (let i = 0; i < x.length; i++) z += x[i]! * finalW[i]!;
    const p = sigmoid(z);
    const cur = catSums.get(r.category) ?? { sum: 0, n: 0 };
    cur.sum += r.y - p;
    cur.n += 1;
    catSums.set(r.category, cur);
  }
  const categoryResidualMeans: Record<string, { mean: number; n: number }> = {};
  for (const [cat, v] of catSums.entries()) {
    categoryResidualMeans[cat] = { mean: round4(v.sum / v.n), n: v.n };
  }

  return {
    dated_protocol_count: rows.length,
    wf_eval_count: current.nWf,
    baseline_loo_brier: round4(baseline.looBrier),
    baseline_wf_brier: round4(baseline.wfBrier),
    final_loo_brier: round4(current.looBrier),
    final_loo_logloss: round4(current.looLogLoss),
    final_loo_auc: round4(current.looAuc),
    final_wf_brier: round4(current.wfBrier),
    final_wf_logloss: round4(current.wfLogLoss),
    final_wf_auc: round4(current.wfAuc),
    kept_terms: keptTerms,
    dropped_terms: droppedTerms,
    term_audits: termAudits,
    intercept: round4(finalW[0]!),
    coefficients,
    category_residual_means: categoryResidualMeans,
    category_shrink_k: CATEGORY_SHRINK_K,
    use_category_shrink: useCatShrink,
  };
}
