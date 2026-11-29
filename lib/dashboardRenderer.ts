import type { SnapshotAccounting } from './snapshotAccounting.ts';
import type {
  LaunchOddsModelResult,
  PeerComp,
  ValuationModelResult,
  ValuationTermContribution,
} from './heldOutModelSelection.ts';
import type { ProtocolLaunchOdds, SurvivorCurveSummary } from './launchOddsSurvivor.ts';
import type { HonestValuationInterval, RangeHonestyAudit } from './rangeHonestyIntervals.ts';
import type { CostedFarmPlan, FarmVerdict } from './costedFarmVerdicts.ts';
import type { WatchlistCoverageAudit } from './watchlistCoverage.ts';

export interface RankedRadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string;
  chains: string[];
  on_watchlist: boolean;
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  implied_value_usd: number;
  interval: HonestValuationInterval;
  implied_mcap_to_tvl: number;
  launch_odds: ProtocolLaunchOdds;
  verdict: FarmVerdict;
  verdict_reason: string;
  farm_assumptions: CostedFarmPlan['assumptions'];
  farm_steps: string[];
  term_contributions: ValuationTermContribution[];
  peer_comps: PeerComp[];
}

export interface DashboardPayload {
  meta: {
    as_of: string;
    source: string;
    floor_usd: number;
    board_count: number;
    verdict_counts: Record<FarmVerdict, number>;
    categories: string[];
    chains: string[];
  };
  accounting: {
    total_protocols: number;
    watchlist_total: number;
    live_token_total: number;
    live_training_count: number;
    live_no_mcap_count: number;
    excluded_pre_token_total: number;
    excluded_category_count: number;
    excluded_version_wrapper_count: number;
    excluded_inferred_parent_count: number;
    ranked_board_total: number;
    ranked_watchlist_count: number;
    ranked_early_count: number;
    invariant_ok: boolean;
    buckets: SnapshotAccounting['buckets'];
    excluded_category_breakdown: SnapshotAccounting['excluded_category_breakdown'];
    excluded_samples: SnapshotAccounting['excluded_samples'];
  };
  valuation_model: {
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
    intercept: number;
    coefficients: Record<string, number>;
    term_audits: ValuationModelResult['term_audits'];
  };
  launch_model: {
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
    intercept: number;
    coefficients: Record<string, number>;
    term_audits: LaunchOddsModelResult['term_audits'];
    survivor_curve: SurvivorCurveSummary;
  };
  range_honesty: RangeHonestyAudit;
  coverage: WatchlistCoverageAudit;
  rows: RankedRadarRow[];
}

export function buildDashboardPayload(
  accounting: SnapshotAccounting,
  valuationModel: ValuationModelResult,
  launchModel: LaunchOddsModelResult,
  survivorCurve: SurvivorCurveSummary,
  rangeHonesty: RangeHonestyAudit,
  coverage: WatchlistCoverageAudit,
  rows: RankedRadarRow[],
): DashboardPayload {
  const verdictCounts: Record<FarmVerdict, number> = { FARM: 0, WATCH: 0, SKIP: 0 };
  const catSet = new Set<string>();
  const chainCounts = new Map<string, number>();

  for (const r of rows) {
    verdictCounts[r.verdict] += 1;
    catSet.add(r.category);
    for (const c of r.chains) {
      chainCounts.set(c, (chainCounts.get(c) ?? 0) + 1);
    }
  }

  const categories = [...catSet].sort((a, b) => a.localeCompare(b));
  const chains = [...chainCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([c]) => c);

  return {
    meta: {
      as_of: accounting.as_of,
      source: accounting.source,
      floor_usd: accounting.floor_usd,
      board_count: rows.length,
      verdict_counts: verdictCounts,
      categories,
      chains,
    },
    accounting: {
      total_protocols: accounting.total_protocols,
      watchlist_total: accounting.watchlist_total,
      live_token_total: accounting.live_token_total,
      live_training_count: accounting.live_training_count,
      live_no_mcap_count: accounting.live_no_mcap_count,
      excluded_pre_token_total: accounting.excluded_pre_token_total,
      excluded_category_count: accounting.excluded_category_count,
      excluded_version_wrapper_count: accounting.excluded_version_wrapper_count,
      excluded_inferred_parent_count: accounting.excluded_inferred_parent_count,
      ranked_board_total: accounting.ranked_board_total,
      ranked_watchlist_count: accounting.ranked_watchlist_count,
      ranked_early_count: accounting.ranked_early_count,
      invariant_ok: accounting.invariant_ok,
      buckets: accounting.buckets,
      excluded_category_breakdown: accounting.excluded_category_breakdown,
      excluded_samples: accounting.excluded_samples,
    },
    valuation_model: {
      peer_count: valuationModel.peer_count,
      dated_wf_eval_count: valuationModel.dated_wf_eval_count,
      wf_min_train: valuationModel.wf_min_train,
      ridge_lambda: valuationModel.ridge_lambda,
      baseline_loo_rmse: valuationModel.baseline_loo_rmse,
      baseline_wf_rmse: valuationModel.baseline_wf_rmse,
      final_loo_rmse: valuationModel.final_loo_rmse,
      final_loo_mae: valuationModel.final_loo_mae,
      final_wf_rmse: valuationModel.final_wf_rmse,
      final_wf_mae: valuationModel.final_wf_mae,
      kept_terms: valuationModel.kept_terms,
      dropped_terms: valuationModel.dropped_terms,
      intercept: valuationModel.intercept,
      coefficients: valuationModel.coefficients,
      term_audits: valuationModel.term_audits,
    },
    launch_model: {
      dated_protocol_count: launchModel.dated_protocol_count,
      wf_eval_count: launchModel.wf_eval_count,
      baseline_loo_brier: launchModel.baseline_loo_brier,
      baseline_wf_brier: launchModel.baseline_wf_brier,
      final_loo_brier: launchModel.final_loo_brier,
      final_loo_logloss: launchModel.final_loo_logloss,
      final_wf_brier: launchModel.final_wf_brier,
      final_wf_logloss: launchModel.final_wf_logloss,
      kept_terms: launchModel.kept_terms,
      dropped_terms: launchModel.dropped_terms,
      intercept: launchModel.intercept,
      coefficients: launchModel.coefficients,
      term_audits: launchModel.term_audits,
      survivor_curve: survivorCurve,
    },
    range_honesty: rangeHonesty,
    coverage,
    rows,
  };
}

export function renderDataJs(payload: DashboardPayload): string {
  // Deterministic single-assignment browser data bundle consumed by dashboard/index.html
  return `window.__TOKEN_RADAR__ = ${JSON.stringify(payload)};\n`;
}
