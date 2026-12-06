import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountForSnapshot, parseSnapshot } from './lib/snapshotAccounting.ts';
import {
  findPeerComps,
  scoreValuationProtocol,
  selectLaunchOddsModel,
  selectValuationModel,
} from './lib/heldOutModelSelection.ts';
import { buildSurvivorCurve, estimateLaunchOdds1Y } from './lib/launchOddsSurvivor.ts';
import { buildRangeHonestyAudit, computeBootstrapRankRanges, computeHonestInterval } from './lib/rangeHonestyIntervals.ts';
import { buildCostedFarmPlan } from './lib/costedFarmVerdicts.ts';
import { auditWatchlistAndGate } from './lib/watchlistCoverage.ts';
import { buildDashboardPayload, renderDataJs } from './lib/dashboardRenderer.ts';
import type { RankedRadarRow } from './lib/dashboardRenderer.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const ROOT_DIR = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const PLAIN_IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function readFlag(name: string, fallback: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq !== undefined ? eq.slice(name.length + 3) : fallback;
}

function copyFlatDir(srcDir: string, dstDir: string): string[] {
  if (!existsSync(srcDir)) return [];
  mkdirSync(dstDir, { recursive: true });
  const names = readdirSync(srcDir)
    .filter((name) => !name.startsWith('.'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const copied: string[] = [];
  for (const name of names) {
    const srcPath = join(srcDir, name);
    if (!statSync(srcPath).isFile()) continue;
    copyFileSync(srcPath, join(dstDir, name));
    copied.push(name);
  }
  return copied;
}

function main(): void {
  const inputArg = readFlag('input', '/input');
  const snapshotPath = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
  if (!existsSync(snapshotPath)) {
    process.stderr.write(`token-radar: snapshot not found at ${snapshotPath}\n`);
    process.exit(2);
  }
  const outputDir = readFlag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

  const snapshot = parseSnapshot(readFileSync(snapshotPath, 'utf8'));
  const asOfMs = Date.parse(`${snapshot.as_of}T00:00:00Z`);

  // 1. Account for every protocol in the snapshot
  const accounting = accountForSnapshot(snapshot);

  // 2. Blind dual held-out feature selection (walk-forward + LOO/CV)
  const valuationModel = selectValuationModel(accounting.live_training, snapshot.as_of);
  const launchModel = selectLaunchOddsModel(snapshot.protocols, snapshot.as_of);

  // 3. Peer-derived survivor curve & range-honesty interval audit
  const survivorCurve = buildSurvivorCurve(accounting.all_dated, snapshot.as_of);
  const rangeHonesty = buildRangeHonestyAudit(valuationModel);

  // 4. Score every pre-token board candidate deterministically
  const scored: Array<Omit<RankedRadarRow, 'rank' | 'rank_range'> & { log10_pred: number; leverage: number }> =
    accounting.board_candidates.map(({ protocol, on_watchlist }) => {
      const val = scoreValuationProtocol(protocol, valuationModel, asOfMs);
      const interval = computeHonestInterval(val.log10_pred, val.leverage, rangeHonesty);
      const launchOdds = estimateLaunchOdds1Y(protocol, survivorCurve, launchModel, asOfMs);
      const farmPlan = buildCostedFarmPlan(protocol, interval, launchOdds, on_watchlist);
      const peerComps = findPeerComps(protocol, accounting.live_training, 3);
      const impliedMcapToTvl =
        Math.round((interval.p50_usd / Math.max(1, protocol.tvl_usd)) * 100) / 100;
      const oddsAdjustedValueUsd = Math.max(1, Math.round(interval.p50_usd * launchOdds.launch_odds_1y));

      return {
        slug: protocol.slug,
        name: protocol.name,
        category: protocol.category ?? 'Uncategorized',
        chains: [...protocol.chains],
        on_watchlist,
        tvl_usd: protocol.tvl_usd,
        change_7d: protocol.change_7d,
        listed_at: protocol.listed_at,
        implied_value_usd: interval.p50_usd,
        odds_adjusted_value_usd: oddsAdjustedValueUsd,
        interval,
        implied_mcap_to_tvl: impliedMcapToTvl,
        launch_odds: launchOdds,
        verdict: farmPlan.verdict,
        verdict_reason: farmPlan.verdict_reason,
        farm_assumptions: farmPlan.assumptions,
        step_items: farmPlan.step_items,
        farm_steps: farmPlan.farm_steps,
        term_contributions: val.contributions,
        peer_comps: peerComps,
        log10_pred: val.log10_pred,
        leverage: val.leverage,
      };
    });

  // Deterministic ranking: highest implied value first, tie-broken by launch odds, TVL, slug
  scored.sort(
    (a, b) =>
      b.implied_value_usd - a.implied_value_usd ||
      b.launch_odds.launch_odds_1y - a.launch_odds.launch_odds_1y ||
      b.tvl_usd - a.tvl_usd ||
      (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0),
  );

  const rankRanges = computeBootstrapRankRanges(scored, rangeHonesty, 200, 20261114);

  const rankedRows: RankedRadarRow[] = scored.map((row, idx) => {
    const { log10_pred: _lp, leverage: _lv, ...rest } = row;
    return {
      rank: idx + 1,
      rank_range: rankRanges[idx]!,
      ...rest,
    };
  });

  // 5. Audit 100% watchlist coverage and all board.json gate invariants
  const coverage = auditWatchlistAndGate(rankedRows, snapshot);
  if (!coverage.gate_ok) {
    process.stderr.write(`token-radar: board gate check failed: ${coverage.gate_issue}\n`);
    process.exit(1);
  }

  // 6. Write deterministic board.json and dashboard data.js
  mkdirSync(outputDir, { recursive: true });

  const boardJson = {
    as_of: snapshot.as_of,
    accounting: {
      total_protocols: accounting.total_protocols,
      live_training_count: accounting.live_training_count,
      live_no_mcap_count: accounting.live_no_mcap_count,
      excluded_pre_token_total: accounting.excluded_pre_token_total,
      ranked_board_total: accounting.ranked_board_total,
      watchlist_covered: coverage.watchlist_covered,
      watchlist_total: coverage.watchlist_total,
    },
    validation: {
      valuation_loo_rmse: valuationModel.final_loo_rmse,
      valuation_wf_rmse: valuationModel.final_wf_rmse,
      valuation_kept_terms: valuationModel.kept_terms,
      valuation_dropped_terms: valuationModel.dropped_terms,
      launch_loo_brier: launchModel.final_loo_brier,
      launch_wf_brier: launchModel.final_wf_brier,
      launch_kept_terms: launchModel.kept_terms,
      launch_dropped_terms: launchModel.dropped_terms,
      p90_loo_coverage: rangeHonesty.loo_empirical_coverage,
      p90_wf_coverage: rangeHonesty.wf_empirical_coverage,
    },
    rows: rankedRows.map((r) => ({
      slug: r.slug,
      name: r.name,
      rank: r.rank,
      rank_range: r.rank_range,
      implied_value_usd: r.implied_value_usd,
      odds_adjusted_value_usd: r.odds_adjusted_value_usd,
      p10_value_usd: r.interval.p10_usd,
      p90_value_usd: r.interval.p90_usd,
      p05_value_usd: r.interval.p05_usd,
      p95_value_usd: r.interval.p95_usd,
      on_watchlist: r.on_watchlist,
      category: r.category,
      tvl_usd: r.tvl_usd,
      launch_odds_1y: r.launch_odds.launch_odds_1y,
      verdict: r.verdict,
      net_usd_per_hour: r.farm_assumptions.net_usd_per_hour,
      farm_steps: r.farm_steps,
    })),
  };

  writeFileSync(join(outputDir, 'board.json'), `${JSON.stringify(boardJson, null, 2)}\n`, 'utf8');

  const payload = buildDashboardPayload(
    accounting,
    valuationModel,
    launchModel,
    survivorCurve,
    rangeHonesty,
    coverage,
    rankedRows,
  );
  writeFileSync(join(outputDir, 'data.js'), renderDataJs(payload), 'utf8');

  // 7. Copy static dashboard/ and screenshots/ into outputDir
  const dashCopied = copyFlatDir(join(ROOT_DIR, 'dashboard'), join(outputDir, 'dashboard'));
  const shotsCopied = copyFlatDir(join(ROOT_DIR, 'screenshots'), join(outputDir, 'screenshots'));

  for (const name of shotsCopied) {
    if (!PLAIN_IMAGE_NAME.test(name)) {
      process.stderr.write(`token-radar: invalid screenshot filename: ${name}\n`);
      process.exit(1);
    }
  }

  // Build dossier.json once 3+ screenshots exist (or fail clearly as required by gate)
  if (shotsCopied.length >= 3) {
    const dossierBytes = buildDossier(outputDir, {
      text_max_bytes: TEXT_MAX_BYTES,
      screenshots: SCREENSHOT_CAPS,
      dashboard: DASHBOARD_CAPS,
    });
    writeFileSync(join(outputDir, 'dossier.json'), dossierBytes);
  } else if (process.argv.includes('--allow-no-screenshots')) {
    process.stdout.write('token-radar: skipped dossier.json (--allow-no-screenshots bootstrap run)\n');
  } else {
    process.stderr.write(
      `token-radar: screenshots/ holds ${shotsCopied.length} images; need 3 to write dossier.json\n`,
    );
    process.exit(1);
  }

  const vCounts = payload.meta.verdict_counts;
  process.stdout.write(
    `token-radar: accounted ${accounting.total_protocols}/${accounting.total_protocols} protocols -> ` +
      `${accounting.live_training_count} clean peers (+${accounting.live_non_defi_count} non-DeFi), ${accounting.excluded_pre_token_total} excluded, ` +
      `${rankedRows.length} ranked (${coverage.watchlist_covered}/${coverage.watchlist_total} watchlist)\n` +
      `token-radar: valuation Huber LOO med x${valuationModel.final_loo_med_factor} (MAE x${valuationModel.final_loo_mae_factor} vs starter x${valuationModel.starter_loo_mae_factor}) / WF med x${valuationModel.final_wf_med_factor} ` +
      `(kept: ${valuationModel.kept_terms.join(', ')}); launch AUC LOO ${launchModel.final_loo_auc} / WF ${launchModel.final_wf_auc}, Brier ${launchModel.final_loo_brier}/${launchModel.final_wf_brier} ` +
      `(kept: ${launchModel.kept_terms.join(', ')})\n` +
      `token-radar: 90% interval honesty LOO ${(rangeHonesty.loo_empirical_coverage * 100).toFixed(1)}% / WF ${(rangeHonesty.wf_empirical_coverage * 100).toFixed(1)}% | ` +
      `verdicts FARM=${vCounts.FARM} WATCH=${vCounts.WATCH} WAIT=${vCounts.WAIT} SKIP=${vCounts.SKIP}\n` +
      `token-radar: wrote board.json, data.js, dashboard (${dashCopied.length} files), screenshots (${shotsCopied.length} images)\n`,
  );
}

main();
