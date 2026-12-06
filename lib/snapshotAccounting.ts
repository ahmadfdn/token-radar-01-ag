export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export type DispositionCode =
  | 'board_watchlist'
  | 'board_early'
  | 'live_training'
  | 'live_non_defi_peer'
  | 'live_no_mcap'
  | 'excluded_category'
  | 'excluded_version_or_wrapper'
  | 'excluded_inferred_parent';

export interface ExcludedRecord {
  slug: string;
  name: string;
  category: string;
  tvl_usd: number;
  disposition: DispositionCode;
  reason: string;
}

export interface AccountingBucket {
  code: DispositionCode;
  label: string;
  count: number;
  pct: number;
  detail: string;
}

export interface SnapshotAccounting {
  as_of: string;
  source: string;
  floor_usd: number;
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
  buckets: AccountingBucket[];
  excluded_category_breakdown: Array<{ category: string; count: number }>;
  live_training: SnapshotProtocol[];
  live_all_priced: SnapshotProtocol[];
  all_dated: SnapshotProtocol[];
  board_candidates: Array<{ protocol: SnapshotProtocol; on_watchlist: boolean }>;
  excluded_samples: ExcludedRecord[];
}

const EXCLUDED_CATEGORIES = new Set<string>([
  'Bridge',
  'Canonical Bridge',
  'Cross Chain Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const VERSION_SUFFIX_RE = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_STAKED_RE = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX_RE = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

export function hasRecordedToken(p: SnapshotProtocol): boolean {
  return p.gecko_id !== null || p.symbol !== null || (p.mcap_usd !== null && p.mcap_usd > 0);
}

export function parseSnapshot(rawJson: string): Snapshot {
  const parsed = JSON.parse(rawJson) as Partial<Snapshot>;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('snapshot.json must parse to a JSON object');
  }
  if (typeof parsed.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(parsed.as_of)) {
    throw new Error(`snapshot.json has invalid as_of: ${String(parsed.as_of)}`);
  }
  if (typeof parsed.source !== 'string' || parsed.source.length === 0) {
    throw new Error('snapshot.json is missing source');
  }
  if (typeof parsed.floor_usd !== 'number' || !Number.isFinite(parsed.floor_usd)) {
    throw new Error('snapshot.json is missing numeric floor_usd');
  }
  if (!Array.isArray(parsed.protocols) || !Array.isArray(parsed.watchlist)) {
    throw new Error('snapshot.json must contain protocols[] and watchlist[]');
  }
  return {
    as_of: parsed.as_of,
    source: parsed.source,
    floor_usd: parsed.floor_usd,
    protocols: parsed.protocols,
    watchlist: parsed.watchlist,
  };
}

export function isWrapperOrNonNative(p: SnapshotProtocol): boolean {
  const cat = p.category ?? 'Uncategorized';
  return (
    EXCLUDED_CATEGORIES.has(cat) ||
    VERSION_SUFFIX_RE.test(p.name) ||
    WRAPPED_STAKED_RE.test(p.name) ||
    EXCHANGE_PREFIX_RE.test(p.name)
  );
}

export function accountForSnapshot(snapshot: Snapshot): SnapshotAccounting {
  const watchlistSet = new Set<string>(snapshot.watchlist);
  const liveTraining: SnapshotProtocol[] = [];
  const liveAllPriced: SnapshotProtocol[] = [];
  const allDated: SnapshotProtocol[] = [];
  const boardCandidates: Array<{ protocol: SnapshotProtocol; on_watchlist: boolean }> = [];
  const excludedRecords: ExcludedRecord[] = [];
  const excludedCatMap = new Map<string, number>();

  let liveNonDefiCount = 0;
  let liveNoMcapCount = 0;
  let excludedCategoryCount = 0;
  let excludedVersionWrapperCount = 0;
  let excludedInferredParentCount = 0;
  let rankedWatchlistCount = 0;
  let rankedEarlyCount = 0;

  for (const p of snapshot.protocols) {
    if (p.listed_at !== null) {
      allDated.push(p);
    }

    if (watchlistSet.has(p.slug)) {
      boardCandidates.push({ protocol: p, on_watchlist: true });
      rankedWatchlistCount++;
      continue;
    }

    if (hasRecordedToken(p)) {
      if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0) {
        liveAllPriced.push(p);
        if (isWrapperOrNonNative(p)) {
          liveNonDefiCount++;
        } else {
          liveTraining.push(p);
        }
      } else {
        liveNoMcapCount++;
      }
      continue;
    }

    const cat = p.category ?? 'Uncategorized';
    if (EXCLUDED_CATEGORIES.has(cat)) {
      excludedCategoryCount++;
      excludedCatMap.set(cat, (excludedCatMap.get(cat) ?? 0) + 1);
      excludedRecords.push({
        slug: p.slug,
        name: p.name,
        category: cat,
        tvl_usd: p.tvl_usd,
        disposition: 'excluded_category',
        reason: `Excluded non-native/wrapper category (${cat})`,
      });
      continue;
    }

    if (VERSION_SUFFIX_RE.test(p.name) || WRAPPED_STAKED_RE.test(p.name) || EXCHANGE_PREFIX_RE.test(p.name)) {
      excludedVersionWrapperCount++;
      const why = VERSION_SUFFIX_RE.test(p.name)
        ? 'Versioned deployment suffix (e.g. V2 / 2.0)'
        : WRAPPED_STAKED_RE.test(p.name)
          ? 'Wrapped or staked derivative product'
          : 'Centralized exchange branded product';
      excludedRecords.push({
        slug: p.slug,
        name: p.name,
        category: cat,
        tvl_usd: p.tvl_usd,
        disposition: 'excluded_version_or_wrapper',
        reason: why,
      });
      continue;
    }

    if (p.tvl_usd >= snapshot.floor_usd) {
      excludedInferredParentCount++;
      excludedRecords.push({
        slug: p.slug,
        name: p.name,
        category: cat,
        tvl_usd: p.tvl_usd,
        disposition: 'excluded_inferred_parent',
        reason: `TVL >= $${Math.round(snapshot.floor_usd / 1e6)}M yet omitted from house watchlist (inferred parentProtocol sub-product)`,
      });
      continue;
    }

    boardCandidates.push({ protocol: p, on_watchlist: false });
    rankedEarlyCount++;
  }

  const total = snapshot.protocols.length;
  const liveTokenTotal = liveTraining.length + liveNonDefiCount + liveNoMcapCount;
  const excludedPreTokenTotal =
    excludedCategoryCount + excludedVersionWrapperCount + excludedInferredParentCount;
  const rankedBoardTotal = rankedWatchlistCount + rankedEarlyCount;
  const accountedSum = liveTokenTotal + excludedPreTokenTotal + rankedBoardTotal;
  const invariantOk = accountedSum === total && rankedWatchlistCount === snapshot.watchlist.length;

  if (!invariantOk) {
    throw new Error(
      `Snapshot accounting invariant failed: sum=${accountedSum}, total=${total}, watchlist=${rankedWatchlistCount}/${snapshot.watchlist.length}`,
    );
  }

  const pct = (n: number): number => Math.round((n / total) * 1000) / 10;

  const buckets: AccountingBucket[] = [
    {
      code: 'live_training',
      label: 'Clean DeFi Valuation Peers',
      count: liveTraining.length,
      pct: pct(liveTraining.length),
      detail: 'Native DeFi protocols with positive market cap and TVL used for Huber size-curve fits',
    },
    {
      code: 'live_non_defi_peer',
      label: 'Live Non-DeFi / Wrapper Peers',
      count: liveNonDefiCount,
      pct: pct(liveNonDefiCount),
      detail: 'Priced CEX, Bridge, Liquid Staking, and versioned tokens separated from native DeFi fit',
    },
    {
      code: 'live_no_mcap',
      label: 'Live Token (No Reported Mcap)',
      count: liveNoMcapCount,
      pct: pct(liveNoMcapCount),
      detail: 'Carries gecko_id or symbol without mcap_usd; used in launch-odds survival curve',
    },
    {
      code: 'excluded_category',
      label: 'Excluded Wrapper / Infra Categories',
      count: excludedCategoryCount,
      pct: pct(excludedCategoryCount),
      detail: 'Bridge, Canonical/Cross-Chain Bridge, Liquid Staking/Restaking, Restaked BTC, CEX',
    },
    {
      code: 'excluded_version_or_wrapper',
      label: 'Excluded Versioned / Wrapped Names',
      count: excludedVersionWrapperCount,
      pct: pct(excludedVersionWrapperCount),
      detail: 'Versioned forks (V2, 2.0), wrapped/staked naming, or exchange-branded wrappers',
    },
    {
      code: 'excluded_inferred_parent',
      label: 'Excluded Inferred Parent Sub-Protocols',
      count: excludedInferredParentCount,
      pct: pct(excludedInferredParentCount),
      detail: 'TVL >= $50M and otherwise clean, but omitted from DefiLlama house watchlist (parentProtocol)',
    },
    {
      code: 'board_watchlist',
      label: 'Ranked Board: House Watchlist (>= $50M)',
      count: rankedWatchlistCount,
      pct: pct(rankedWatchlistCount),
      detail: `100% coverage of all ${snapshot.watchlist.length} watchlist protocols`,
    },
    {
      code: 'board_early',
      label: 'Ranked Board: Early Pre-Token ($5M-$50M)',
      count: rankedEarlyCount,
      pct: pct(rankedEarlyCount),
      detail: 'Clean pre-token protocols below the $50M watchlist floor',
    },
  ];

  const excludedCategoryBreakdown = [...excludedCatMap.entries()]
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));

  const excludedSamples = [...excludedRecords]
    .sort((a, b) => b.tvl_usd - a.tvl_usd || a.slug.localeCompare(b.slug))
    .slice(0, 12);

  return {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    total_protocols: total,
    watchlist_total: snapshot.watchlist.length,
    live_token_total: liveTokenTotal,
    live_training_count: liveTraining.length,
    live_non_defi_count: liveNonDefiCount,
    live_no_mcap_count: liveNoMcapCount,
    excluded_pre_token_total: excludedPreTokenTotal,
    excluded_category_count: excludedCategoryCount,
    excluded_version_wrapper_count: excludedVersionWrapperCount,
    excluded_inferred_parent_count: excludedInferredParentCount,
    ranked_board_total: rankedBoardTotal,
    ranked_watchlist_count: rankedWatchlistCount,
    ranked_early_count: rankedEarlyCount,
    invariant_ok: invariantOk,
    buckets,
    excluded_category_breakdown: excludedCategoryBreakdown,
    live_training: liveTraining,
    live_all_priced: liveAllPriced,
    all_dated: allDated,
    board_candidates: boardCandidates,
    excluded_samples: excludedSamples,
  };
}
