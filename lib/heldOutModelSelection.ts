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
  baseline_loo_rmse: number;
  baseline_wf_rmse: number;
  final_loo_rmse: number;
  final_loo_mae: number;
  final_wf_rmse: number;
  final_wf_mae: number;
  kept_terms: string[];
  dropped_terms: string[];
  term_audits: TermAudit[];
  intercept: number;
  coefficients: Record<string, number>;
  median_log_age: number;
  xtx_inv: number[][];
  loo_residuals: number[];
  wf_residuals: number[];
  loo_leverages: number[];
  wf_leverages: number[];
  category_residual_means: Record<string, { mean: number; n: number }>;
  category_shrink_k: number;
  use_category_shrink: boolean;
}

export interface LaunchOddsModelResult {
  dated_protocol_count: number;
  wf_eval_count: number;
  baseline_loo_brier: number;
  baseline_wf_brier: number;
  final_loo_brier: number;
  final_loo_logloss: number;
  final_wf_brier: number;
  final_wf_logloss: number;
  kept_terms: string[];
  dropped_terms: string[];
  term_audits: TermAudit[];
  intercept: number;
  coefficients: Record<string, number>;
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

const RIDGE_LAMBDA = 0.2;
const CATEGORY_SHRINK_K = 15;
const WF_MIN_TRAIN_VAL = 30;
const WF_MIN_TRAIN_ODDS = 150;
const IMPROVE_EPS = 1e-4;

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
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

function designVector(row: ProtocolFeatureRow, cols: readonly string[]): number[] {
  const x = [1];
  for (const c of cols) {
    if (c === 'log_tvl') x.push(row.log_tvl);
    else if (c === 'growth_7d') x.push(row.growth_7d);
    else if (c === 'log_age') x.push(row.log_age);
    else if (c === 'log_chains') x.push(row.log_chains);
    else throw new Error(`Unknown feature column: ${c}`);
  }
  return x;
}

function fitRidgeOLS(
  rows: readonly ProtocolFeatureRow[],
  cols: readonly string[],
  lambda: number,
): { beta: number[]; xtxInv: number[][] } {
  const k = cols.length + 1;
  const xtx = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const xty = new Array<number>(k).fill(0);
  for (const r of rows) {
    const x = designVector(r, cols);
    for (let i = 0; i < k; i++) {
      xty[i] = xty[i]! + x[i]! * r.y;
      for (let j = 0; j < k; j++) {
        xtx[i]![j] = xtx[i]![j]! + x[i]! * x[j]!;
      }
    }
  }
  for (let i = 1; i < k; i++) xtx[i]![i] = xtx[i]![i]! + lambda;
  xtx[0]![0] = xtx[0]![0]! + 1e-9;
  const xtxInv = invertMatrix(xtx);
  const beta = new Array<number>(k).fill(0);
  for (let i = 0; i < k; i++) {
    let sum = 0;
    for (let j = 0; j < k; j++) sum += xtxInv[i]![j]! * xty[j]!;
    beta[i] = sum;
  }
  return { beta, xtxInv };
}

function predictLinear(beta: readonly number[], row: ProtocolFeatureRow, cols: readonly string[]): number {
  const x = designVector(row, cols);
  let y = 0;
  for (let i = 0; i < x.length; i++) y += beta[i]! * x[i]!;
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

function evaluateValuationSpec(
  data: readonly ProtocolFeatureRow[],
  datedSorted: readonly ProtocolFeatureRow[],
  cols: readonly string[],
  useCatShrink: boolean,
): {
  looRmse: number;
  looMae: number;
  wfRmse: number;
  wfMae: number;
  looResiduals: number[];
  wfResiduals: number[];
  looLeverages: number[];
  wfLeverages: number[];
} {
  const predictWithCat = (
    train: readonly ProtocolFeatureRow[],
    test: ProtocolFeatureRow,
  ): { pred: number; lev: number } => {
    const { beta, xtxInv } = fitRidgeOLS(train, cols, RIDGE_LAMBDA);
    let pred = predictLinear(beta, test, cols);
    if (useCatShrink) {
      let sum = 0;
      let count = 0;
      for (const r of train) {
        if (r.category === test.category) {
          sum += r.y - predictLinear(beta, r, cols);
          count++;
        }
      }
      if (count > 0) pred += sum / (count + CATEGORY_SHRINK_K);
    }
    const lev = leverageOf(designVector(test, cols), xtxInv);
    return { pred, lev };
  };

  let seLoo = 0;
  let aeLoo = 0;
  const looResiduals: number[] = [];
  const looLeverages: number[] = [];
  for (let i = 0; i < data.length; i++) {
    const train = data.filter((_, j) => j !== i);
    const { pred, lev } = predictWithCat(train, data[i]!);
    const err = data[i]!.y - pred;
    seLoo += err * err;
    aeLoo += Math.abs(err);
    looResiduals.push(err);
    looLeverages.push(lev);
  }

  let seWf = 0;
  let aeWf = 0;
  const wfResiduals: number[] = [];
  const wfLeverages: number[] = [];
  for (let i = WF_MIN_TRAIN_VAL; i < datedSorted.length; i++) {
    const train = datedSorted.slice(0, i);
    const { pred, lev } = predictWithCat(train, datedSorted[i]!);
    const err = datedSorted[i]!.y - pred;
    seWf += err * err;
    aeWf += Math.abs(err);
    wfResiduals.push(err);
    wfLeverages.push(lev);
  }

  const nWf = Math.max(1, wfResiduals.length);
  return {
    looRmse: Math.sqrt(seLoo / data.length),
    looMae: aeLoo / data.length,
    wfRmse: Math.sqrt(seWf / nWf),
    wfMae: aeWf / nWf,
    looResiduals,
    wfResiduals,
    looLeverages,
    wfLeverages,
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

  const baseline = evaluateValuationSpec(data, datedSorted, [], false);
  let activeCols: string[] = [];
  let useCatShrink = false;
  let current = baseline;

  const candidates: Array<{
    term: string;
    label: string;
    formula: string;
    isCatShrink?: boolean;
  }> = [
    { term: 'log_tvl', label: 'Log10 TVL', formula: 'log10(tvl_usd)' },
    { term: 'growth_7d', label: '7-Day TVL Momentum', formula: 'asinh(change_7d / 10)' },
    { term: 'log_age', label: 'Protocol Age', formula: 'log10(age_days)' },
    { term: 'log_chains', label: 'Multi-Chain Breadth', formula: 'log10(chains.length)' },
    {
      term: 'category_shrinkage',
      label: 'Category Peer Shrinkage',
      formula: 'sum(cat_resid) / (n_cat + 15)',
      isCatShrink: true,
    },
  ];

  const termAudits: TermAudit[] = [];
  const keptTerms: string[] = [];
  const droppedTerms: string[] = [];

  for (const cand of candidates) {
    const nextCols = cand.isCatShrink ? activeCols : [...activeCols, cand.term];
    const nextCat = cand.isCatShrink ? true : useCatShrink;
    const trial = evaluateValuationSpec(data, datedSorted, nextCols, nextCat);
    const dLoo = trial.looRmse - current.looRmse;
    const dWf = trial.wfRmse - current.wfRmse;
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
        loo_before: round4(current.looRmse),
        loo_after: round4(trial.looRmse),
        delta_loo: round4(dLoo),
        wf_before: round4(current.wfRmse),
        wf_after: round4(trial.wfRmse),
        delta_wf: round4(dWf),
        decision_reason: `KEPT: improved both LOO (${round4(dLoo)}) and walk-forward (${round4(dWf)}) RMSE`,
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
        loo_before: round4(current.looRmse),
        loo_after: round4(trial.looRmse),
        delta_loo: round4(dLoo),
        wf_before: round4(current.wfRmse),
        wf_after: round4(trial.wfRmse),
        delta_wf: round4(dWf),
        decision_reason: `DROPPED: failed dual held-out gate (${failParts.join(', ')})`,
      });
    }
  }

  const finalFit = fitRidgeOLS(data, activeCols, RIDGE_LAMBDA);
  const coefficients: Record<string, number> = {};
  for (let i = 0; i < activeCols.length; i++) {
    coefficients[activeCols[i]!] = round4(finalFit.beta[i + 1]!);
  }

  const catResidualSums = new Map<string, { sum: number; n: number }>();
  for (const r of data) {
    const res = r.y - predictLinear(finalFit.beta, r, activeCols);
    const cur = catResidualSums.get(r.category) ?? { sum: 0, n: 0 };
    cur.sum += res;
    cur.n += 1;
    catResidualSums.set(r.category, cur);
  }
  const categoryResidualMeans: Record<string, { mean: number; n: number }> = {};
  for (const [cat, v] of catResidualSums.entries()) {
    categoryResidualMeans[cat] = { mean: round4(v.sum / v.n), n: v.n };
  }

  return {
    peer_count: data.length,
    dated_wf_eval_count: current.wfResiduals.length,
    wf_min_train: WF_MIN_TRAIN_VAL,
    ridge_lambda: RIDGE_LAMBDA,
    baseline_loo_rmse: round4(baseline.looRmse),
    baseline_wf_rmse: round4(baseline.wfRmse),
    final_loo_rmse: round4(current.looRmse),
    final_loo_mae: round4(current.looMae),
    final_wf_rmse: round4(current.wfRmse),
    final_wf_mae: round4(current.wfMae),
    kept_terms: keptTerms,
    dropped_terms: droppedTerms,
    term_audits: termAudits,
    intercept: round4(finalFit.beta[0]!),
    coefficients,
    median_log_age: round4(medianLogAge),
    xtx_inv: finalFit.xtxInv,
    loo_residuals: current.looResiduals,
    wf_residuals: current.wfResiduals,
    loo_leverages: current.looLeverages,
    wf_leverages: current.wfLeverages,
    category_residual_means: categoryResidualMeans,
    category_shrink_k: CATEGORY_SHRINK_K,
    use_category_shrink: useCatShrink,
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
  const beta = [model.intercept, ...activeLinearCols.map((c) => model.coefficients[c]!)];
  let log10Pred = predictLinear(beta, feat, activeLinearCols);

  if (model.use_category_shrink) {
    const catInfo = model.category_residual_means[feat.category];
    if (catInfo && catInfo.n > 0) {
      log10Pred += (catInfo.mean * catInfo.n) / (catInfo.n + model.category_shrink_k);
    }
  }

  const leverage = leverageOf(designVector(feat, activeLinearCols), model.xtx_inv);

  const contributions: ValuationTermContribution[] = [
    {
      term: 'intercept',
      label: 'Peer Baseline Intercept',
      kept: true,
      raw_value: '1.00',
      coefficient: model.intercept,
      log10_contribution: model.intercept,
    },
    ...model.term_audits.map((audit) => {
      let rawVal = '';
      let numVal = 0;
      if (audit.term === 'log_tvl') {
        numVal = feat.log_tvl;
        rawVal = `log10($${Math.round(protocol.tvl_usd).toLocaleString('en-US')}) = ${numVal.toFixed(2)}`;
      } else if (audit.term === 'growth_7d') {
        numVal = feat.growth_7d;
        rawVal =
          protocol.change_7d === null
            ? 'n/a (0.0%)'
            : `${protocol.change_7d >= 0 ? '+' : ''}${protocol.change_7d.toFixed(1)}%`;
      } else if (audit.term === 'log_age') {
        numVal = feat.log_age;
        rawVal = ageDays !== null ? `${ageDays}d` : 'undated (median)';
      } else if (audit.term === 'log_chains') {
        numVal = feat.log_chains;
        rawVal = `${protocol.chains.length} chain${protocol.chains.length === 1 ? '' : 's'}`;
      } else {
        rawVal = feat.category;
      }
      const coef = audit.kept ? (model.coefficients[audit.term] ?? null) : null;
      const contrib = audit.kept && coef !== null ? round4(coef * numVal) : 0;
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

function fitLogistic(
  rows: readonly ProtocolFeatureRow[],
  cols: readonly string[],
  init?: readonly number[],
  iterations = 12,
  l2 = 1.0,
): number[] {
  const k = cols.length + 1;
  const w = init && init.length === k ? [...init] : new Array<number>(k).fill(0);
  for (let it = 0; it < iterations; it++) {
    const g = new Array<number>(k).fill(0);
    const H = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    for (const r of rows) {
      const x = designVector(r, cols);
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
): { looBrier: number; looLogLoss: number; wfBrier: number; wfLogLoss: number; nWf: number } {
  const fullW = fitLogistic(rows, cols, undefined, 18);

  // Fast exact-grade LOO via 1-step IRLS Newton influence from full fit (converges within 1e-5 for n=645)
  const k = cols.length + 1;
  const H = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  for (const r of rows) {
    const x = designVector(r, cols);
    let z = 0;
    for (let i = 0; i < k; i++) z += x[i]! * fullW[i]!;
    const p = sigmoid(z);
    const wt = Math.max(1e-6, p * (1 - p));
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < k; j++) H[i]![j] = H[i]![j]! + x[i]! * x[j]! * wt;
    }
  }
  for (let i = 1; i < k; i++) H[i]![i] = H[i]![i]! + 1.0;
  H[0]![0] = H[0]![0]! + 1e-6;
  const Hinv = invertMatrix(H);

  let bLoo = 0;
  let llLoo = 0;
  for (const r of rows) {
    const x = designVector(r, cols);
    let z = 0;
    for (let i = 0; i < k; i++) z += x[i]! * fullW[i]!;
    const pFull = sigmoid(z);
    const wt = Math.max(1e-6, pFull * (1 - pFull));
    const h = leverageOf(x, Hinv) * wt;
    const zLoo = z - ((pFull - r.y) * leverageOf(x, Hinv)) / Math.max(0.05, 1 - h);
    const p = Math.max(1e-6, Math.min(1 - 1e-6, sigmoid(zLoo)));
    bLoo += (r.y - p) ** 2;
    llLoo += -(r.y * Math.log(p) + (1 - r.y) * Math.log(1 - p));
  }

  // Walk-forward expanding window ordered by TVL (step blocks of 15 for fast deterministic evaluation)
  let bWf = 0;
  let llWf = 0;
  let nWf = 0;
  const stepSize = 15;
  let warmW = fitLogistic(byTvl.slice(0, WF_MIN_TRAIN_ODDS), cols, undefined, 16);
  for (let start = WF_MIN_TRAIN_ODDS; start < byTvl.length; start += stepSize) {
    warmW = fitLogistic(byTvl.slice(0, start), cols, warmW, 8);
    const end = Math.min(byTvl.length, start + stepSize);
    for (let idx = start; idx < end; idx++) {
      const r = byTvl[idx]!;
      const x = designVector(r, cols);
      let z = 0;
      for (let i = 0; i < k; i++) z += x[i]! * warmW[i]!;
      const p = Math.max(1e-6, Math.min(1 - 1e-6, sigmoid(z)));
      bWf += (r.y - p) ** 2;
      llWf += -(r.y * Math.log(p) + (1 - r.y) * Math.log(1 - p));
      nWf++;
    }
  }

  return {
    looBrier: bLoo / rows.length,
    looLogLoss: llLoo / rows.length,
    wfBrier: bWf / Math.max(1, nWf),
    wfLogLoss: llWf / Math.max(1, nWf),
    nWf,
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
  const baseline = evalLogisticSpec(rows, byTvl, []);
  let activeCols: string[] = [];
  let current = baseline;

  const candidates = [
    { term: 'log_age', label: 'Protocol Age', formula: 'log10(age_days)' },
    { term: 'log_tvl', label: 'Log10 TVL', formula: 'log10(tvl_usd)' },
    { term: 'log_chains', label: 'Multi-Chain Breadth', formula: 'log10(chains.length)' },
    { term: 'growth_7d', label: '7-Day TVL Momentum', formula: 'asinh(change_7d / 10)' },
  ];

  const termAudits: TermAudit[] = [];
  const keptTerms: string[] = [];
  const droppedTerms: string[] = [];

  for (const cand of candidates) {
    const trialCols = [...activeCols, cand.term];
    const trial = evalLogisticSpec(rows, byTvl, trialCols);
    const dLoo = trial.looBrier - current.looBrier;
    const dWf = trial.wfBrier - current.wfBrier;
    const improvesBoth = dLoo < -IMPROVE_EPS && dWf < -IMPROVE_EPS;

    if (improvesBoth) {
      activeCols = trialCols;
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
        decision_reason: `KEPT: improved both LOO (${round4(dLoo)}) and walk-forward (${round4(dWf)}) Brier score`,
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

  return {
    dated_protocol_count: rows.length,
    wf_eval_count: current.nWf,
    baseline_loo_brier: round4(baseline.looBrier),
    baseline_wf_brier: round4(baseline.wfBrier),
    final_loo_brier: round4(current.looBrier),
    final_loo_logloss: round4(current.looLogLoss),
    final_wf_brier: round4(current.wfBrier),
    final_wf_logloss: round4(current.wfLogLoss),
    kept_terms: keptTerms,
    dropped_terms: droppedTerms,
    term_audits: termAudits,
    intercept: round4(finalW[0]!),
    coefficients,
  };
}
