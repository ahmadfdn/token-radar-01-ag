import type { SnapshotAccounting, SnapshotProtocol } from './snapshotAccounting.ts';
import { isWrapperOrNonNative } from './snapshotAccounting.ts';
import type {
  LaunchOddsModelResult,
  PeerComp,
  PeerScatterPoint,
  ValuationModelResult,
  ValuationTermContribution,
} from './heldOutModelSelection.ts';
import { scoreValuationProtocol } from './heldOutModelSelection.ts';
import type { ProtocolLaunchOdds, SurvivorCurveSummary } from './launchOddsSurvivor.ts';
import type { HonestValuationInterval, RangeHonestyAudit } from './rangeHonestyIntervals.ts';
import type { CostedFarmPlan, FarmStepItem, FarmVerdict } from './costedFarmVerdicts.ts';
import type { WatchlistCoverageAudit } from './watchlistCoverage.ts';

export interface RankedRadarRow {
  rank: number;
  rank_range: { low: number; high: number };
  slug: string;
  name: string;
  category: string;
  chains: string[];
  on_watchlist: boolean;
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  implied_value_usd: number;
  odds_adjusted_value_usd: number;
  interval: HonestValuationInterval;
  implied_mcap_to_tvl: number;
  launch_odds: ProtocolLaunchOdds;
  verdict: FarmVerdict;
  verdict_reason: string;
  farm_assumptions: CostedFarmPlan['assumptions'];
  step_items: FarmStepItem[];
  farm_steps: string[];
  term_contributions: ValuationTermContribution[];
  peer_comps: PeerComp[];
}

export interface LivePeerRow {
  slug: string;
  name: string;
  symbol: string | null;
  category: string;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  pred_usd: number;
  err_factor: number;
  mcap_to_tvl: number;
  clean: boolean;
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
    live_non_defi_count: number;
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
    intercept: number;
    coefficients: Record<string, number>;
    term_audits: ValuationModelResult['term_audits'];
    peer_scatter: PeerScatterPoint[];
  };
  launch_model: {
    dated_protocol_count: number;
    total_protocol_count: number;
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
    intercept: number;
    coefficients: Record<string, number>;
    term_audits: LaunchOddsModelResult['term_audits'];
    survivor_curve: SurvivorCurveSummary;
  };
  range_honesty: Omit<RangeHonestyAudit, 'std_residuals_sorted'>;
  coverage: WatchlistCoverageAudit;
  rows: RankedRadarRow[];
  live_peers: LivePeerRow[];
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
  const verdictCounts: Record<FarmVerdict, number> = { FARM: 0, WATCH: 0, WAIT: 0, SKIP: 0 };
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

  const asOfMs = Date.parse(`${accounting.as_of}T00:00:00Z`);
  const looMap = new Map(
    valuationModel.peer_scatter.map((p) => [p.slug, Math.pow(10, p.pred_log_mcap)]),
  );
  const livePeers: LivePeerRow[] = [...accounting.live_all_priced]
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || a.slug.localeCompare(b.slug))
    .map((p: SnapshotProtocol) => {
      const clean = !isWrapperOrNonNative(p);
      const predUsd = Math.round(
        looMap.get(p.slug) ??
          Math.pow(10, scoreValuationProtocol(p, valuationModel, asOfMs).log10_pred),
      );
      const ratio = p.mcap_usd! / Math.max(1, predUsd);
      const errFactor = Math.round(Math.max(ratio, 1 / Math.max(1e-6, ratio)) * 100) / 100;
      return {
        slug: p.slug,
        name: p.name,
        symbol: p.symbol,
        category: p.category ?? 'Uncategorized',
        chains: [...p.chains],
        tvl_usd: p.tvl_usd,
        mcap_usd: p.mcap_usd!,
        pred_usd: predUsd,
        err_factor: errFactor,
        mcap_to_tvl: Math.round((p.mcap_usd! / Math.max(1, p.tvl_usd)) * 100) / 100,
        clean,
      };
    });

  const { std_residuals_sorted: _omitRes, ...rangeSummary } = rangeHonesty;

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
      live_non_defi_count: accounting.live_non_defi_count,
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
      huber_delta: valuationModel.huber_delta,
      baseline_loo_rmse: valuationModel.baseline_loo_rmse,
      baseline_wf_rmse: valuationModel.baseline_wf_rmse,
      starter_loo_rmse: valuationModel.starter_loo_rmse,
      starter_wf_rmse: valuationModel.starter_wf_rmse,
      starter_loo_mae_factor: valuationModel.starter_loo_mae_factor,
      starter_wf_mae_factor: valuationModel.starter_wf_mae_factor,
      starter_loo_med_factor: valuationModel.starter_loo_med_factor,
      starter_wf_med_factor: valuationModel.starter_wf_med_factor,
      final_loo_rmse: valuationModel.final_loo_rmse,
      final_loo_mae: valuationModel.final_loo_mae,
      final_loo_mae_factor: valuationModel.final_loo_mae_factor,
      final_loo_med_factor: valuationModel.final_loo_med_factor,
      final_wf_rmse: valuationModel.final_wf_rmse,
      final_wf_mae: valuationModel.final_wf_mae,
      final_wf_mae_factor: valuationModel.final_wf_mae_factor,
      final_wf_med_factor: valuationModel.final_wf_med_factor,
      final_loo_huber: valuationModel.final_loo_huber,
      final_wf_huber: valuationModel.final_wf_huber,
      spearman_rho: valuationModel.spearman_rho,
      kept_terms: valuationModel.kept_terms,
      dropped_terms: valuationModel.dropped_terms,
      intercept: valuationModel.intercept,
      coefficients: valuationModel.coefficients,
      term_audits: valuationModel.term_audits,
      peer_scatter: valuationModel.peer_scatter,
    },
    launch_model: {
      dated_protocol_count: launchModel.dated_protocol_count,
      total_protocol_count: launchModel.total_protocol_count,
      wf_eval_count: launchModel.wf_eval_count,
      baseline_loo_brier: launchModel.baseline_loo_brier,
      baseline_wf_brier: launchModel.baseline_wf_brier,
      final_loo_brier: launchModel.final_loo_brier,
      final_loo_logloss: launchModel.final_loo_logloss,
      final_loo_auc: launchModel.final_loo_auc,
      final_wf_brier: launchModel.final_wf_brier,
      final_wf_logloss: launchModel.final_wf_logloss,
      final_wf_auc: launchModel.final_wf_auc,
      kept_terms: launchModel.kept_terms,
      dropped_terms: launchModel.dropped_terms,
      intercept: launchModel.intercept,
      coefficients: launchModel.coefficients,
      term_audits: launchModel.term_audits,
      survivor_curve: survivorCurve,
    },
    range_honesty: rangeSummary,
    coverage,
    rows,
    live_peers: livePeers,
  };
}

export function renderDataJs(payload: DashboardPayload): string {
  return `window.__TOKEN_RADAR__ = ${JSON.stringify(payload)};\n`;
}
