import type { Snapshot } from './snapshotAccounting.ts';

export interface BoardGateRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  on_watchlist: boolean;
}

export interface WatchlistCoverageAudit {
  watchlist_total: number;
  watchlist_covered: number;
  coverage_pct: number;
  missing_slugs: string[];
  board_rows_total: number;
  early_rows_total: number;
  gate_ok: boolean;
  gate_issue: string | null;
}

const MAX_IMPLIED_VALUE = 100_000_000_000_000;

export function auditWatchlistAndGate(
  rows: readonly BoardGateRow[],
  snapshot: Snapshot,
): WatchlistCoverageAudit {
  const validSlugs = new Set<string>(snapshot.protocols.map((p) => p.slug));
  const rowSlugs = new Set<string>();
  const missingWatchlist: string[] = [];

  let gateIssue: string | null = null;

  if (rows.length < 100 || rows.length > 4000) {
    gateIssue = `Row count ${rows.length} outside required [100, 4000] range`;
  }

  let prevVal = Number.POSITIVE_INFINITY;
  let minVal = Number.POSITIVE_INFINITY;
  let maxVal = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (!validSlugs.has(r.slug)) {
      gateIssue ??= `Row ${i + 1} has unknown slug "${r.slug}"`;
    }
    if (rowSlugs.has(r.slug)) {
      gateIssue ??= `Duplicate slug "${r.slug}"`;
    }
    rowSlugs.add(r.slug);

    if (typeof r.name !== 'string' || r.name.trim().length === 0) {
      gateIssue ??= `Row ${r.slug} has empty name`;
    }
    if (!Number.isSafeInteger(r.rank) || r.rank !== i + 1) {
      gateIssue ??= `Row ${r.slug} has rank ${r.rank}, expected ${i + 1}`;
    }
    if (
      !Number.isSafeInteger(r.implied_value_usd) ||
      r.implied_value_usd <= 0 ||
      r.implied_value_usd > MAX_IMPLIED_VALUE
    ) {
      gateIssue ??= `Row ${r.slug} has invalid implied_value_usd ${r.implied_value_usd}`;
    }
    if (r.implied_value_usd > prevVal) {
      gateIssue ??= `Row ${r.slug} implied_value_usd ${r.implied_value_usd} rises above rank ${i} (${prevVal})`;
    }
    prevVal = r.implied_value_usd;
    if (r.implied_value_usd < minVal) minVal = r.implied_value_usd;
    if (r.implied_value_usd > maxVal) maxVal = r.implied_value_usd;

    if (!Array.isArray(r.farm_steps) || r.farm_steps.length < 3 || r.farm_steps.length > 12) {
      gateIssue ??= `Row ${r.slug} has ${r.farm_steps?.length ?? 0} farm_steps (need 3-12)`;
    } else {
      for (let s = 0; s < r.farm_steps.length; s++) {
        const len = r.farm_steps[s]!.trim().length;
        if (len < 20 || len > 600) {
          gateIssue ??= `Row ${r.slug} farm_steps[${s}] length ${len} outside [20, 600]`;
        }
      }
    }
  }

  if (rows.length >= 2 && minVal === maxVal) {
    gateIssue ??= 'All rows carry identical implied_value_usd';
  }

  let covered = 0;
  for (const slug of snapshot.watchlist) {
    if (rowSlugs.has(slug)) covered++;
    else missingWatchlist.push(slug);
  }
  if (missingWatchlist.length > 0) {
    gateIssue ??= `Missing ${missingWatchlist.length} watchlist slug(s): ${missingWatchlist.slice(0, 5).join(', ')}`;
  }

  const coveragePct =
    snapshot.watchlist.length > 0
      ? Math.round((covered / snapshot.watchlist.length) * 1000) / 10
      : 100;

  return {
    watchlist_total: snapshot.watchlist.length,
    watchlist_covered: covered,
    coverage_pct: coveragePct,
    missing_slugs: missingWatchlist,
    board_rows_total: rows.length,
    early_rows_total: rows.length - covered,
    gate_ok: gateIssue === null,
    gate_issue: gateIssue,
  };
}
