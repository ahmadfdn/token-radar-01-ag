import type { SnapshotProtocol } from './snapshotAccounting.ts';
import type { ProtocolLaunchOdds } from './launchOddsSurvivor.ts';
import type { HonestValuationInterval } from './rangeHonestyIntervals.ts';

export type FarmVerdict = 'FARM' | 'WATCH' | 'WAIT' | 'SKIP';

export interface FarmAssumptions {
  season_days: number;
  carry_drag_apr: number;
  airdrop_pool_share: number;
  active_tvl_share: number;
  linear_weight: number;
  tiered_weight: number;
  execution_chain: string;
  capital_tier_usd: number;
  hold_days: number;
  work_minutes: number;
  gas_cost_usd: number;
  opportunity_cost_usd: number;
  total_cost_usd: number;
  gross_expected_usd: number;
  p95_upside_usd: number;
  net_expected_usd: number;
  net_usd_per_hour: number;
  breakeven_ticket_usd: number | null;
  exit_rule_triggered: boolean;
  dilution_note: string;
}

export interface FarmStepItem {
  title: string;
  cost_usd: number;
  minutes: number;
  detail: string;
}

export interface CostedFarmPlan {
  verdict: FarmVerdict;
  verdict_reason: string;
  assumptions: FarmAssumptions;
  step_items: FarmStepItem[];
  farm_steps: string[];
}

const SEASON_DAYS = 180;
const LINEAR_POOL_WEIGHT = 0.70;
const TIERED_POOL_WEIGHT = 0.30;
const AVG_WALLET_DEPOSIT_USD = 25_000;

const LOW_GAS_CHAINS = new Map<string, number>([
  ['Solana', 2],
  ['Sui', 2],
  ['Base', 3],
  ['Arbitrum', 4],
  ['Optimism', 4],
  ['Polygon', 3],
  ['Monad', 3],
  ['Hyperliquid L1', 3],
  ['Sonic', 3],
  ['Sei', 3],
  ['Binance', 4],
  ['Tron', 5],
  ['Avalanche', 5],
  ['Scroll', 5],
  ['Berachain', 4],
  ['Ink', 3],
  ['Unichain', 3],
  ['Plasma', 4],
  ['Starknet', 5],
  ['Linea', 5],
  ['Mantle', 4],
  ['Blast', 5],
  ['Corn', 4],
  ['BOB', 5],
  ['Plume Mainnet', 4],
  ['Etherlink', 3],
  ['Katana', 4],
  ['Flare', 3],
  ['Stellar', 2],
  ['Mezo', 5],
]);

interface CategoryFarmProfile {
  airdropPoolShare: number;
  activeTvlShare: number;
  carryDragApr: number;
  holdDays: number;
  workMinutes: number;
  entryAction: string;
  ongoingAction: string;
  exitAction: string;
}

function getCategoryProfile(category: string | null): CategoryFarmProfile {
  const c = (category ?? '').toLowerCase();
  if (/dex|perp|deriv|option|prediction|synthetic|launchpad/.test(c)) {
    return {
      airdropPoolShare: 0.08,
      activeTvlShare: 0.30,
      carryDragApr: 0.022,
      holdDays: 60,
      workMinutes: 55,
      entryAction: 'seed a liquid spot/perp pool or open small recurring maker orders across two core markets',
      ongoingAction: 'log weekly organic volume across at least 3 distinct calendar weeks to clear sybil filters',
      exitAction: 'unwind LP/margin positions after 60 days once snapshot cadence or points epoch closes',
    };
  }
  if (/lend|cdp|borrow|collateral|credit/.test(c)) {
    return {
      airdropPoolShare: 0.07,
      activeTvlShare: 0.35,
      carryDragApr: 0.012,
      holdDays: 90,
      workMinutes: 45,
      entryAction: 'supply liquid blue-chip collateral and maintain a conservative <= 45% LTV borrow position',
      ongoingAction: 'check health factor bi-weekly and compound accrued protocol points without triggering liquidation',
      exitAction: 'repay debt first, withdraw collateral cleanly after 90 days, and retain claim wallet receipts',
    };
  }
  if (/yield|allocator|curator|basis|farm|vault|index/.test(c)) {
    return {
      airdropPoolShare: 0.06,
      activeTvlShare: 0.40,
      carryDragApr: 0.010,
      holdDays: 90,
      workMinutes: 35,
      entryAction: 'deposit stablecoins or base-layer collateral into the flagship audited vault with lowest fee drag',
      ongoingAction: 'verify vault utilization and underlying yield spread every 14 days while accumulating points',
      exitAction: 'queue standard withdrawal after 90 days to avoid instant-exit penalties and track TGE claims',
    };
  }
  if (/rwa|treasur|otc|payment|privacy/.test(c)) {
    return {
      airdropPoolShare: 0.05,
      activeTvlShare: 0.45,
      carryDragApr: 0.010,
      holdDays: 90,
      workMinutes: 40,
      entryAction: 'mint or hold the core on-chain instrument using an eligible non-custodial wallet',
      ongoingAction: 'complete periodic on-chain transfers or vault rebalances once per month to prove real usage',
      exitAction: 'redeem principal at par after 90 days and monitor governance announcements for token distribution',
    };
  }
  return {
    airdropPoolShare: 0.06,
    activeTvlShare: 0.35,
    carryDragApr: 0.025,
    holdDays: 75,
    workMinutes: 45,
    entryAction: 'deploy capital into the primary audited pool or core protocol contract on its lowest-fee chain',
    ongoingAction: 'maintain active balance across at least 4 weekly epochs and interact with core product features',
    exitAction: 'exit cleanly after 75 days if no token announcement materializes and rotate capital to higher EV',
  };
}

function chooseExecutionChain(chains: readonly string[]): { chain: string; gasUsd: number } {
  if (chains.length === 0) return { chain: 'Primary Chain', gasUsd: 12 };
  let bestChain = chains[0]!;
  let bestGas = 32;
  for (const ch of chains) {
    const low = LOW_GAS_CHAINS.get(ch);
    const gas = low !== undefined ? low : ch === 'Ethereum' ? 32 : 12;
    if (gas < bestGas) {
      bestGas = gas;
      bestChain = ch;
    }
  }
  return { chain: bestChain, gasUsd: bestGas };
}

function fmtUsdShort(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}k`;
  return `$${Math.round(n)}`;
}

export function buildCostedFarmPlan(
  protocol: SnapshotProtocol,
  interval: HonestValuationInterval,
  launchOdds: ProtocolLaunchOdds,
  onWatchlist: boolean,
): CostedFarmPlan {
  const profile = getCategoryProfile(protocol.category);
  const { chain, gasUsd } = chooseExecutionChain(protocol.chains);

  // Capital tier adapts cleanly to protocol TVL scale and chain gas overhead
  const capitalTierUsd =
    protocol.tvl_usd >= 250_000_000
      ? 10_000
      : protocol.tvl_usd >= 50_000_000 || gasUsd >= 25
        ? 5_000
        : 2_500;

  const eligibleTvl = Math.max(1, protocol.tvl_usd * profile.activeTvlShare);
  const seasonFraction = Math.min(1, profile.holdDays / SEASON_DAYS);

  // 70% linear TVL pro-rata + 30% sqrt-tiered active-wallet allocation (mirrors real DeFi airdrops)
  const linearShare = (capitalTierUsd / eligibleTvl) * seasonFraction;
  const estActiveWallets = Math.max(250, eligibleTvl / AVG_WALLET_DEPOSIT_USD);
  const tieredShare =
    (Math.sqrt(capitalTierUsd / AVG_WALLET_DEPOSIT_USD) / estActiveWallets) * seasonFraction;
  const effectivePoolShare = Math.min(
    0.003,
    LINEAR_POOL_WEIGHT * linearShare + TIERED_POOL_WEIGHT * tieredShare,
  );

  const grossExpected =
    interval.p50_usd * profile.airdropPoolShare * launchOdds.launch_odds_1y * effectivePoolShare;
  const p95Upside =
    interval.p95_usd * profile.airdropPoolShare * launchOdds.launch_odds_1y * effectivePoolShare;

  const opportunityCost = capitalTierUsd * profile.carryDragApr * (profile.holdDays / 365);
  const totalCost = gasUsd + opportunityCost;
  const netExpected = grossExpected - totalCost;
  const hours = profile.workMinutes / 60;
  const netUsdPerHour = netExpected / hours;
  const netHrRounded = Math.round(netUsdPerHour * 10) / 10;
  const netHrDisplay = Math.round(netHrRounded);

  let breakevenTicketUsd: number | null = null;
  for (const t of [1_000, 2_500, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000, 500_000]) {
    const lin = (t / eligibleTvl) * seasonFraction;
    const trd = (Math.sqrt(t / AVG_WALLET_DEPOSIT_USD) / estActiveWallets) * seasonFraction;
    const eff = Math.min(0.003, LINEAR_POOL_WEIGHT * lin + TIERED_POOL_WEIGHT * trd);
    const gEv = interval.p50_usd * profile.airdropPoolShare * launchOdds.launch_odds_1y * eff;
    const cEv = gasUsd + t * profile.carryDragApr * (profile.holdDays / 365);
    if (gEv > cEv) {
      breakevenTicketUsd = t;
      break;
    }
  }

  const exitRuleTriggered = protocol.change_7d !== null && protocol.change_7d <= -10;

  let verdict: FarmVerdict;
  let verdictReason: string;
  if (exitRuleTriggered && ((netUsdPerHour >= 0 && netExpected >= 0) || (onWatchlist && p95Upside >= totalCost * 3.0 && netUsdPerHour >= -20))) {
    verdict = 'WAIT';
    verdictReason = `Exit-rule hold: 7d TVL outflow (${protocol.change_7d!.toFixed(1)}%) breaches -10% threshold despite ${netExpected >= 0 ? '+' : ''}$${Math.round(netExpected)} base EV; wait for flow stabilization`;
  } else if (netUsdPerHour >= 25 && netExpected >= 15) {
    verdict = 'FARM';
    verdictReason = `Positive net EV (+$${Math.round(netExpected)}, +$${netHrDisplay}/hr) after $${Math.round(totalCost)} gas and carry drag; strong risk-adjusted airdrop yield`;
  } else if (netUsdPerHour >= 0 && netExpected >= 0) {
    verdict = 'WATCH';
    verdictReason = `Modest positive base EV (+$${Math.round(netExpected)}, +$${netHrDisplay}/hr) with $${Math.round(p95Upside)} P95 upside; monitor points boost or dilution`;
  } else if (onWatchlist && p95Upside >= totalCost * 3.0 && netUsdPerHour >= -20) {
    verdict = 'WATCH';
    verdictReason = `Watchlist flagship with near-breakeven base EV ($${Math.round(netExpected)}) and $${Math.round(p95Upside)} P95 tail upside; track TGE or tiered announcements`;
  } else {
    verdict = 'SKIP';
    verdictReason = `Dilution and drag dominate (${fmtUsdShort(protocol.tvl_usd)} TVL, $${Math.round(totalCost)} cost): net EV $${Math.round(netExpected)} ($${netHrDisplay}/hr) on $${capitalTierUsd.toLocaleString('en-US')}`;
  }

  let dilutionNote: string;
  if (protocol.change_7d === null) {
    dilutionNote = '7d TVL change unreported; verify live vault inflows before scaling capital.';
  } else if (protocol.change_7d >= 15) {
    dilutionNote = `Fast 7d inflow (+${protocol.change_7d.toFixed(1)}%) increases points dilution; enter early with fixed ticket cap.`;
  } else if (protocol.change_7d <= -10) {
    dilutionNote = `Sharp 7d outflow (${protocol.change_7d.toFixed(1)}%) signals liquidity exit risk; cap hold window and audit contract TVL first.`;
  } else {
    dilutionNote = `Steady 7d TVL (${protocol.change_7d >= 0 ? '+' : ''}${protocol.change_7d.toFixed(1)}%) keeps points dilution predictable over the ${profile.holdDays}-day hold.`;
  }

  const catLabel = protocol.category ?? 'DeFi';
  const dragPct = (profile.carryDragApr * 100).toFixed(1);
  const m1 = Math.max(4, Math.round(profile.workMinutes * 0.15));
  const m2 = Math.round(profile.workMinutes * 0.35);
  const m3 = Math.round(profile.workMinutes * 0.25);
  const m4 = Math.round(profile.workMinutes * 0.10);
  const m5 = Math.max(3, profile.workMinutes - m1 - m2 - m3 - m4);
  const entryGas = Math.ceil(gasUsd / 2);
  const exitGas = gasUsd - entryGas;
  const carryRounded = Math.round(opportunityCost);

  const step1 = `Stage $${capitalTierUsd.toLocaleString('en-US')} on ${chain} ($${entryGas} entry gas, ${m1}m): verify ${protocol.name} (${catLabel}, ${fmtUsdShort(protocol.tvl_usd)} TVL) contracts before depositing.`;
  const step2 = `Execute core ${catLabel} activity ($0 extra gas, ${m2}m): ${profile.entryAction}.`;
  const step3 = `Hold for ${profile.holdDays} days ($${carryRounded} carry drag at ${dragPct}% APR, ${m3}m upkeep): ${profile.ongoingAction}.`;
  const step4 = `Manage dilution & risk ($0, ${m4}m): ${dilutionNote}`;
  const step5 = `Close & evaluate ($${exitGas} exit gas, ${m5}m; ${profile.workMinutes}m total): ${profile.exitAction}; verdict ${verdict} at ${netHrDisplay >= 0 ? '+' : ''}$${netHrDisplay}/hr (${Math.round(launchOdds.launch_odds_1y * 100)}% 1y odds).`;

  const stepItems: FarmStepItem[] = [
    { title: `Stage on ${chain}`, cost_usd: entryGas, minutes: m1, detail: `Verify ${protocol.name} (${fmtUsdShort(protocol.tvl_usd)} TVL) contracts and bridge $${capitalTierUsd.toLocaleString('en-US')}.` },
    { title: `Execute ${catLabel}`, cost_usd: 0, minutes: m2, detail: profile.entryAction },
    { title: `Hold ${profile.holdDays}d & track`, cost_usd: carryRounded, minutes: m3, detail: `${profile.ongoingAction} (${dragPct}% APR carry).` },
    { title: 'Dilution & exit check', cost_usd: 0, minutes: m4, detail: dilutionNote },
    { title: 'Unwind & claim', cost_usd: exitGas, minutes: m5, detail: `${profile.exitAction}; verdict ${verdict} at ${netHrDisplay >= 0 ? '+' : ''}$${netHrDisplay}/hr.` },
  ];

  return {
    verdict,
    verdict_reason: verdictReason,
    assumptions: {
      season_days: SEASON_DAYS,
      carry_drag_apr: profile.carryDragApr,
      airdrop_pool_share: profile.airdropPoolShare,
      active_tvl_share: profile.activeTvlShare,
      linear_weight: LINEAR_POOL_WEIGHT,
      tiered_weight: TIERED_POOL_WEIGHT,
      execution_chain: chain,
      capital_tier_usd: capitalTierUsd,
      hold_days: profile.holdDays,
      work_minutes: profile.workMinutes,
      gas_cost_usd: gasUsd,
      opportunity_cost_usd: Math.round(opportunityCost * 100) / 100,
      total_cost_usd: Math.round(totalCost * 100) / 100,
      gross_expected_usd: Math.round(grossExpected * 100) / 100,
      p95_upside_usd: Math.round(p95Upside * 100) / 100,
      net_expected_usd: Math.round(netExpected * 100) / 100,
      net_usd_per_hour: netHrRounded,
      breakeven_ticket_usd: breakevenTicketUsd,
      exit_rule_triggered: exitRuleTriggered,
      dilution_note: dilutionNote,
    },
    step_items: stepItems,
    farm_steps: [step1, step2, step3, step4, step5],
  };
}
