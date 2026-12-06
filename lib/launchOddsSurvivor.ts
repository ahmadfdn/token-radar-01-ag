import type { SnapshotProtocol } from './snapshotAccounting.ts';
import { hasRecordedToken } from './snapshotAccounting.ts';
import type { LaunchOddsModelResult } from './heldOutModelSelection.ts';
import { ageDaysFromAsOf } from './heldOutModelSelection.ts';

export interface SurvivorCohort {
  label: string;
  min_days: number;
  max_days: number;
  mid_days: number;
  total: number;
  launched: number;
  raw_survival: number;
  monotone_survival: number;
}

export interface SurvivorCurveSummary {
  dated_total: number;
  median_pre_token_age_days: number;
  cohorts: SurvivorCohort[];
}

export interface ProtocolLaunchOdds {
  age_days: number;
  age_imputed: boolean;
  cohort_label: string;
  survival_now: number;
  survival_plus_1y: number;
  empirical_1y_odds: number;
  logistic_1y_odds: number;
  launch_odds_1y: number;
  note: string;
}

const COHORT_BOUNDS: ReadonlyArray<{ label: string; min: number; max: number; mid: number }> = [
  { label: '0-6m', min: 0, max: 180, mid: 90 },
  { label: '6-12m', min: 180, max: 365, mid: 272 },
  { label: '1-2y', min: 365, max: 730, mid: 547 },
  { label: '2-3y', min: 730, max: 1095, mid: 912 },
  { label: '3-4y', min: 1095, max: 1460, mid: 1277 },
  { label: '4y+', min: 1460, max: 99999, mid: 1750 },
];

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Pool-Adjacent-Violators isotonic regression enforcing non-increasing survival S(a1) >= S(a2). */
function isotonicNonIncreasing(values: readonly number[], weights: readonly number[]): number[] {
  interface Block {
    start: number;
    end: number;
    wSum: number;
    vSum: number;
  }
  const blocks: Block[] = [];
  for (let i = 0; i < values.length; i++) {
    const w = Math.max(1, weights[i]!);
    blocks.push({ start: i, end: i, wSum: w, vSum: values[i]! * w });
    while (blocks.length >= 2) {
      const last = blocks[blocks.length - 1]!;
      const prev = blocks[blocks.length - 2]!;
      if (prev.vSum / prev.wSum < last.vSum / last.wSum) {
        prev.end = last.end;
        prev.wSum += last.wSum;
        prev.vSum += last.vSum;
        blocks.pop();
      } else {
        break;
      }
    }
  }
  const out = new Array<number>(values.length).fill(0);
  for (const b of blocks) {
    const mean = b.vSum / b.wSum;
    for (let i = b.start; i <= b.end; i++) out[i] = mean;
  }
  return out;
}

export function buildSurvivorCurve(
  datedProtocols: readonly SnapshotProtocol[],
  asOf: string,
): SurvivorCurveSummary {
  const asOfMs = Date.parse(`${asOf}T00:00:00Z`);
  const preTokenAges: number[] = [];

  const counts = COHORT_BOUNDS.map(() => ({ total: 0, launched: 0 }));
  for (const p of datedProtocols) {
    const age = ageDaysFromAsOf(p.listed_at, asOfMs);
    if (age === null) continue;
    const launched = hasRecordedToken(p);
    if (!launched) preTokenAges.push(age);
    for (let i = 0; i < COHORT_BOUNDS.length; i++) {
      const b = COHORT_BOUNDS[i]!;
      if (age >= b.min && age < b.max) {
        counts[i]!.total += 1;
        if (launched) counts[i]!.launched += 1;
        break;
      }
    }
  }

  preTokenAges.sort((a, b) => a - b);
  const medianPreTokenAge =
    preTokenAges.length > 0 ? preTokenAges[Math.floor(preTokenAges.length / 2)]! : 365;

  const rawSurvivals = counts.map((c) => (c.total > 0 ? 1 - c.launched / c.total : 0.5));
  const weights = counts.map((c) => c.total);
  const monotone = isotonicNonIncreasing(rawSurvivals, weights);

  const cohorts: SurvivorCohort[] = COHORT_BOUNDS.map((b, i) => ({
    label: b.label,
    min_days: b.min,
    max_days: b.max,
    mid_days: b.mid,
    total: counts[i]!.total,
    launched: counts[i]!.launched,
    raw_survival: round3(rawSurvivals[i]!),
    monotone_survival: round3(monotone[i]!),
  }));

  return {
    dated_total: datedProtocols.length,
    median_pre_token_age_days: medianPreTokenAge,
    cohorts,
  };
}

function interpolateSurvival(ageDays: number, curve: SurvivorCurveSummary): number {
  const pts: Array<{ x: number; y: number }> = [
    { x: 0, y: 1.0 },
    ...curve.cohorts.map((c) => ({ x: c.mid_days, y: c.monotone_survival })),
    { x: 2600, y: Math.max(0.08, curve.cohorts[curve.cohorts.length - 1]!.monotone_survival * 0.78) },
  ];
  if (ageDays <= pts[0]!.x) return pts[0]!.y;
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1]!;
    const p1 = pts[i]!;
    if (ageDays <= p1.x) {
      const t = (ageDays - p0.x) / Math.max(1, p1.x - p0.x);
      return p0.y + t * (p1.y - p0.y);
    }
  }
  const last = pts[pts.length - 1]!;
  const extraYears = (ageDays - last.x) / 365;
  return Math.max(0.05, last.y * Math.pow(0.88, extraYears));
}

function sigmoid(z: number): number {
  return 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, z))));
}

function logitProb(p: number): number {
  const c = Math.max(0.02, Math.min(0.98, p));
  return Math.log(c / (1 - c));
}

function logisticLaunchProbAtAge(
  ageDays: number,
  isUndated: boolean,
  protocol: SnapshotProtocol,
  oddsModel: LaunchOddsModelResult,
): number {
  let z = oddsModel.intercept;
  const base = oddsModel.base_rate;
  for (const term of oddsModel.kept_terms) {
    const coef = oddsModel.coefficients[term] ?? 0;
    if (term === 'log_age') z += coef * Math.log10(Math.max(1, ageDays));
    else if (term === 'is_undated') z += coef * (isUndated ? 1 : 0);
    else if (term === 'cat_rate_logit') {
      const cat = protocol.category ?? 'Uncategorized';
      const info = oddsModel.cat_rates[cat];
      const p = info
        ? (info.s + oddsModel.cat_shrink_k * base) / (info.n + oddsModel.cat_shrink_k)
        : base;
      z += coef * logitProb(p);
    } else if (term === 'chain_rate_logit') {
      if (protocol.chains.length === 0) {
        z += coef * logitProb(base);
      } else {
        let s = 0;
        for (const ch of protocol.chains) {
          const info = oddsModel.chain_rates[ch];
          s += info
            ? (info.s + oddsModel.chain_shrink_k * base) / (info.n + oddsModel.chain_shrink_k)
            : base;
        }
        z += coef * logitProb(s / protocol.chains.length);
      }
    } else if (term === 'log_tvl') z += coef * Math.log10(Math.max(1, protocol.tvl_usd));
    else if (term === 'log_chains') z += coef * Math.log10(Math.max(1, protocol.chains.length));
    else if (term === 'growth_7d') z += coef * Math.asinh((protocol.change_7d ?? 0) / 10);
  }
  return Math.max(0.02, Math.min(0.98, sigmoid(z)));
}

export function estimateLaunchOdds1Y(
  protocol: SnapshotProtocol,
  curve: SurvivorCurveSummary,
  oddsModel: LaunchOddsModelResult,
  asOfMs: number,
): ProtocolLaunchOdds {
  const rawAge = ageDaysFromAsOf(protocol.listed_at, asOfMs);
  const ageImputed = rawAge === null;
  const ageDays = rawAge ?? curve.median_pre_token_age_days;

  const cohort =
    curve.cohorts.find((c) => ageDays >= c.min_days && ageDays < c.max_days) ??
    curve.cohorts[curve.cohorts.length - 1]!;

  const sNow = interpolateSurvival(ageDays, curve);
  const sNext = interpolateSurvival(ageDays + 365, curve);
  const empiricalHazard = Math.max(0.04, Math.min(0.65, 1 - sNext / Math.max(0.05, sNow)));

  const lNow = logisticLaunchProbAtAge(ageDays, ageImputed, protocol, oddsModel);
  const lNext = logisticLaunchProbAtAge(ageDays + 365, ageImputed, protocol, oddsModel);
  const survLogNow = Math.max(0.05, 1 - lNow);
  const survLogNext = Math.max(0.03, 1 - lNext);
  const logisticHazard = Math.max(0.04, Math.min(0.65, 1 - survLogNext / survLogNow));

  // Blend monotone peer survivor curve (50%) with held-out-validated 758-protocol logistic hazard (50%)
  const blended = Math.max(0.06, Math.min(0.62, 0.5 * empiricalHazard + 0.5 * logisticHazard));

  const ageLabel = ageImputed ? `~${ageDays}d (median imputed)` : `${ageDays}d`;
  const note = `Peer cohort ${cohort.label} (${cohort.launched}/${cohort.total} live tokens, S=${Math.round(cohort.monotone_survival * 100)}%); age ${ageLabel} -> ${Math.round(blended * 100)}% 1y conditional hazard`;

  return {
    age_days: ageDays,
    age_imputed: ageImputed,
    cohort_label: cohort.label,
    survival_now: round3(sNow),
    survival_plus_1y: round3(sNext),
    empirical_1y_odds: round3(empiricalHazard),
    logistic_1y_odds: round3(logisticHazard),
    launch_odds_1y: round3(blended),
    note,
  };
}
