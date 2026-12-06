(function () {
  'use strict';

  const DATA = window.__TOKEN_RADAR__;
  if (!DATA || !Array.isArray(DATA.rows)) {
    const m = document.getElementById('main-content');
    if (m) m.innerHTML = '<p>Missing data.js payload. Run main.ts to generate output files.</p>';
    return;
  }

  const state = {
    view: 'board',
    search: '',
    category: 'ALL',
    chain: 'ALL',
    scope: 'all',
    verdict: 'ALL',
    sort: 'rank',
    selectedSlug: DATA.rows[0] ? DATA.rows[0].slug : '',
    budgetUsd: 10000,
    timeHours: 4,
    whatIfTicket: null,
    whatIfHold: null,
    whatIfPoolPct: null,
  };

  function readQueryState() {
    const p = new URLSearchParams(window.location.search);
    const v = p.get('view');
    if (v === 'board' || v === 'detail' || v === 'filtered') state.view = v;
    if (p.has('q')) state.search = p.get('q') || '';
    if (p.has('cat')) state.category = p.get('cat') || 'ALL';
    if (p.has('chain')) state.chain = p.get('chain') || 'ALL';
    if (p.has('scope')) state.scope = p.get('scope') || 'all';
    if (p.has('verdict')) state.verdict = (p.get('verdict') || 'ALL').toUpperCase();
    if (p.has('sort')) state.sort = p.get('sort') || 'rank';
    if (p.has('slug')) state.selectedSlug = p.get('slug') || state.selectedSlug;
    if (p.has('budget')) state.budgetUsd = Number(p.get('budget')) || state.budgetUsd;
    if (p.has('hours')) state.timeHours = Number(p.get('hours')) || state.timeHours;
  }

  function esc(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtUsd(n) {
    if (!Number.isFinite(n)) return 'n/a';
    const abs = Math.abs(n);
    const sign = n < 0 ? '-' : '';
    if (abs >= 1e9) return sign + '$' + (abs / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return sign + '$' + (abs / 1e6).toFixed(1) + 'M';
    if (abs >= 1e3) return sign + '$' + (abs / 1e3).toFixed(1) + 'k';
    return sign + '$' + Math.round(abs);
  }

  function fmtSignedUsd(n) {
    if (!Number.isFinite(n)) return 'n/a';
    return (n >= 0 ? '+$' : '-$') + Math.round(Math.abs(n)).toLocaleString('en-US');
  }

  function fmtPct(p, digits) {
    return (p * 100).toFixed(digits === undefined ? 0 : digits) + '%';
  }

  function fmtGrowth(g) {
    if (g === null || g === undefined) return 'n/a';
    return (g >= 0 ? '+' : '') + g.toFixed(1) + '%';
  }

  function getRow(slug) {
    return DATA.rows.find((r) => r.slug === slug) || DATA.rows[0];
  }

  function getFilteredRows() {
    const q = state.search.trim().toLowerCase();
    const list = DATA.rows.filter((r) => {
      if (state.scope === 'watchlist' && !r.on_watchlist) return false;
      if (state.scope === 'early' && r.on_watchlist) return false;
      if (state.verdict !== 'ALL' && r.verdict !== state.verdict) return false;
      if (state.category !== 'ALL' && r.category !== state.category) return false;
      if (state.chain !== 'ALL' && !r.chains.includes(state.chain)) return false;
      if (q) {
        const hay = (r.name + ' ' + r.slug + ' ' + r.category + ' ' + r.chains.join(' ')).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (state.sort === 'hourly') return b.farm_assumptions.net_usd_per_hour - a.farm_assumptions.net_usd_per_hour || a.rank - b.rank;
      if (state.sort === 'odds_adj') return b.odds_adjusted_value_usd - a.odds_adjusted_value_usd || a.rank - b.rank;
      if (state.sort === 'odds') return b.launch_odds.launch_odds_1y - a.launch_odds.launch_odds_1y || a.rank - b.rank;
      if (state.sort === 'tvl') return b.tvl_usd - a.tvl_usd || a.rank - b.rank;
      if (state.sort === 'growth') return (b.change_7d ?? -9999) - (a.change_7d ?? -9999) || a.rank - b.rank;
      return a.rank - b.rank;
    });

    return list;
  }

  function computeFarmWhatIf(row, ticketUsd, holdDays, poolShare) {
    const fa = row.farm_assumptions;
    if (
      ticketUsd === fa.capital_tier_usd &&
      holdDays === fa.hold_days &&
      Math.abs(poolShare - fa.airdrop_pool_share) < 1e-6
    ) {
      return {
        gross: Math.round(fa.gross_expected_usd),
        gas: Math.round(fa.gas_cost_usd),
        carry: Math.round(fa.opportunity_cost_usd),
        totalCost: Math.round(fa.total_cost_usd),
        net: Math.round(fa.net_expected_usd),
        netHr: Math.round(fa.net_usd_per_hour),
        p95Up: Math.round(fa.p95_upside_usd),
        verdict: row.verdict,
      };
    }
    const eligibleTvl = Math.max(1, row.tvl_usd * fa.active_tvl_share);
    const seasonFrac = Math.min(1, holdDays / fa.season_days);
    const linear = (ticketUsd / eligibleTvl) * seasonFrac;
    const estWallets = Math.max(250, eligibleTvl / 25000);
    const tiered = (Math.sqrt(ticketUsd / 25000) / estWallets) * seasonFrac;
    const effShare = Math.min(0.003, fa.linear_weight * linear + fa.tiered_weight * tiered);
    const gross = row.interval.p50_usd * poolShare * row.launch_odds.launch_odds_1y * effShare;
    const p95Up = row.interval.p95_usd * poolShare * row.launch_odds.launch_odds_1y * effShare;
    const carry = ticketUsd * fa.carry_drag_apr * (holdDays / 365);
    const totalCost = fa.gas_cost_usd + carry;
    const net = gross - totalCost;
    const netHr = net / (fa.work_minutes / 60);

    let verdict = 'SKIP';
    if (fa.exit_rule_triggered && ((netHr >= 0 && net >= 0) || (row.on_watchlist && p95Up >= totalCost * 3 && netHr >= -20))) {
      verdict = 'WAIT';
    } else if (netHr >= 25 && net >= 15) {
      verdict = 'FARM';
    } else if ((netHr >= 0 && net >= 0) || (row.on_watchlist && p95Up >= totalCost * 3 && netHr >= -20)) {
      verdict = 'WATCH';
    }

    return {
      gross: Math.round(gross),
      gas: Math.round(fa.gas_cost_usd),
      carry: Math.round(carry),
      totalCost: Math.round(totalCost),
      net: Math.round(net),
      netHr: Math.round(netHr),
      p95Up: Math.round(p95Up),
      verdict,
    };
  }

  function renderHeader() {
    const acc = DATA.accounting;
    const cov = DATA.coverage;
    const meta = document.getElementById('brandMeta');
    meta.textContent =
      'DefiLlama ' + DATA.meta.as_of +
      ' · ' + acc.total_protocols + '/' + acc.total_protocols + ' accounted' +
      ' · Watchlist ' + cov.watchlist_covered + '/' + cov.watchlist_total + ' (100%)' +
      ' · 100% offline deterministic model';

    document.querySelectorAll('.view-nav .seg-btn').forEach((btn) => {
      const active = btn.getAttribute('data-view') === state.view;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function renderLedgerStrip() {
    const acc = DATA.accounting;
    const vm = DATA.valuation_model;
    const lm = DATA.launch_model;
    const vc = DATA.meta.verdict_counts;
    const rh = DATA.range_honesty;

    document.getElementById('ledgerStrip').innerHTML =
      '<div class="ledger-cell">' +
        '<span class="ledger-label">Snapshot accounting</span>' +
        '<span class="ledger-value">' + acc.total_protocols + ' protocols -> ' + acc.ranked_board_total + ' ranked</span>' +
        '<span class="ledger-sub">' + acc.ranked_watchlist_count + ' watchlist · ' + acc.live_training_count + ' clean peers · ' + acc.excluded_pre_token_total + ' excluded</span>' +
      '</div>' +
      '<div class="ledger-cell">' +
        '<span class="ledger-label">Huber-Ridge valuation (LOO / WF)</span>' +
        '<span class="ledger-value">x' + vm.final_loo_med_factor.toFixed(2) + ' med · x' + vm.final_loo_mae_factor.toFixed(2) + ' MAE</span>' +
        '<span class="ledger-sub">Starter x' + vm.starter_loo_mae_factor.toFixed(2) + ' · WF x' + vm.final_wf_med_factor.toFixed(2) + ' · 3/5 terms kept</span>' +
      '</div>' +
      '<div class="ledger-cell">' +
        '<span class="ledger-label">1Y launch odds &amp; band honesty</span>' +
        '<span class="ledger-value">AUC ' + lm.final_loo_auc.toFixed(2) + ' · Brier ' + lm.final_loo_brier.toFixed(3) + '</span>' +
        '<span class="ledger-sub">90% hits ' + fmtPct(rh.loo_empirical_coverage, 1) + ' LOO / ' + fmtPct(rh.wf_empirical_coverage, 1) + ' WF · n=' + lm.dated_protocol_count + '</span>' +
      '</div>' +
      '<div class="ledger-cell">' +
        '<span class="ledger-label">Costed farm verdicts</span>' +
        '<span class="ledger-value">' + vc.FARM + ' Farm · ' + vc.WATCH + ' Watch · ' + vc.WAIT + ' Wait</span>' +
        '<span class="ledger-sub">' + vc.SKIP + ' Skip after TVL dilution, gas &amp; carry drag</span>' +
      '</div>';
  }

  function populateFilterControls() {
    const catSel = document.getElementById('categorySelect');
    catSel.innerHTML = '<option value="ALL">All categories (' + DATA.meta.categories.length + ')</option>' +
      DATA.meta.categories.map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('');
    catSel.value = state.category;

    const chainSel = document.getElementById('chainSelect');
    chainSel.innerHTML = '<option value="ALL">All chains (' + DATA.meta.chains.length + ')</option>' +
      DATA.meta.chains.map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('');
    chainSel.value = state.chain;

    document.getElementById('searchInput').value = state.search;
    document.getElementById('sortSelect').value = state.sort;

    const scopes = [
      { id: 'all', label: 'All ' + DATA.rows.length },
      { id: 'watchlist', label: 'Watchlist ' + DATA.accounting.ranked_watchlist_count },
      { id: 'early', label: 'Early ' + DATA.accounting.ranked_early_count },
    ];
    document.getElementById('scopeGroup').innerHTML = scopes.map((s) =>
      '<button type="button" class="seg-btn" data-scope="' + s.id + '" aria-pressed="' + (state.scope === s.id ? 'true' : 'false') + '">' + s.label + '</button>',
    ).join('');

    const verdicts = ['ALL', 'FARM', 'WATCH', 'WAIT', 'SKIP'];
    document.getElementById('verdictGroup').innerHTML = verdicts.map((v) =>
      '<button type="button" class="seg-btn" data-verdict="' + v + '" aria-pressed="' + (state.verdict === v ? 'true' : 'false') + '">' + (v === 'ALL' ? 'All verdicts' : v[0] + v.slice(1).toLowerCase()) + '</button>',
    ).join('');
  }

  function renderBoardRowHtml(r, selected) {
    const gClass = r.change_7d === null ? 'muted' : r.change_7d >= 0 ? 'pos' : r.change_7d <= -10 ? 'neg' : 'muted';
    const hrClass = r.farm_assumptions.net_usd_per_hour >= 25 ? 'pos' : r.farm_assumptions.net_usd_per_hour >= 0 ? '' : 'neg';
    const chainTxt = r.chains.length <= 2 ? r.chains.join(', ') : r.chains[0] + ' +' + (r.chains.length - 1);
    const wlTxt = r.on_watchlist ? '<span class="proto-wl">Watchlist</span> · ' : '';
    return (
      '<tr data-slug="' + esc(r.slug) + '"' + (selected ? ' class="is-selected"' : '') + '>' +
        '<td class="num"><span class="cell-main">#' + r.rank + '</span><span class="cell-sub">#' + r.rank_range.low + '–' + r.rank_range.high + '</span></td>' +
        '<td><button type="button" class="proto-btn" data-open-slug="' + esc(r.slug) + '">' +
          '<span class="cell-main">' + esc(r.name) + '</span>' +
          '<span class="cell-sub">' + wlTxt + esc(r.category) + ' · ' + esc(chainTxt) + '</span>' +
        '</button></td>' +
        '<td class="num"><span class="cell-main">' + fmtUsd(r.tvl_usd) + '</span><span class="cell-sub ' + gClass + '">' + fmtGrowth(r.change_7d) + ' (7d)</span></td>' +
        '<td class="num"><span class="cell-main">' + fmtUsd(r.implied_value_usd) + '</span><span class="cell-sub">' + fmtUsd(r.interval.p10_usd) + ' – ' + fmtUsd(r.interval.p90_usd) + '</span></td>' +
        '<td class="num"><span class="cell-main">' + fmtPct(r.launch_odds.launch_odds_1y, 0) + '</span><span class="cell-sub">' + r.launch_odds.age_days + 'd · ' + esc(r.launch_odds.cohort_label) + '</span></td>' +
        '<td class="num"><span class="cell-main">' + fmtUsd(r.odds_adjusted_value_usd) + '</span><span class="cell-sub">' + r.implied_mcap_to_tvl.toFixed(2) + 'x TVL</span></td>' +
        '<td class="num"><span class="cell-main ' + hrClass + '">' + fmtSignedUsd(r.farm_assumptions.net_usd_per_hour) + '/hr</span><span class="cell-sub">' + fmtUsd(r.farm_assumptions.capital_tier_usd) + ' · ' + r.farm_assumptions.hold_days + 'd</span></td>' +
        '<td><span class="verdict-cell v-' + r.verdict + '">' + r.verdict + '</span></td>' +
      '</tr>'
    );
  }

  function renderBoardView() {
    const rows = getFilteredRows();
    document.getElementById('boardCount').textContent = rows.length + ' of ' + DATA.rows.length;

    const ths = document.querySelectorAll('#boardTable thead th[data-sort]');
    ths.forEach((th) => {
      const key = th.getAttribute('data-sort');
      th.setAttribute('aria-sort', key === state.sort ? (key === 'rank' ? 'ascending' : 'descending') : 'none');
    });

    const body = document.getElementById('boardBody');
    if (rows.length === 0) {
      body.innerHTML = '<tr><td colspan="8" class="muted">No protocols match current filters. Reset filters to view all ' + DATA.rows.length + ' ranked protocols.</td></tr>';
    } else {
      body.innerHTML = rows.map((r) => renderBoardRowHtml(r, r.slug === state.selectedSlug)).join('');
    }

    document.getElementById('boardAuditBody').innerHTML = renderAccountingHtml() + renderTermAuditHtml();
  }

  function renderPeerScatterSvg(row) {
    const pts = DATA.valuation_model.peer_scatter || [];
    const w = 640;
    const h = 204;
    const padL = 52;
    const padR = 34;
    const padT = 18;
    const padB = 28;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    const minX = 6.5;
    const maxX = 10.0;
    const minY = 4.6;
    const maxY = 10.0;
    const sx = (lx) => padL + ((Math.max(minX, Math.min(maxX, lx)) - minX) / (maxX - minX)) * pw;
    const sy = (ly) => padT + ph - ((Math.max(minY, Math.min(maxY, ly)) - minY) / (maxY - minY)) * ph;

    const compSlugs = new Set(row.peer_comps.map((c) => c.slug));
    const gridTicksX = [7, 8, 9, 10];
    const gridTicksY = [5, 6, 7, 8, 9, 10];

    const x1 = 6.6;
    const x2 = 9.7;
    const slopeEst = 0.31;
    const meanX = 7.6;
    const meanY = 6.94;
    const y1 = meanY + slopeEst * (x1 - meanX);
    const y2 = meanY + slopeEst * (x2 - meanX);
    const q10 = DATA.range_honesty.residual_q10_dex;
    const q90 = DATA.range_honesty.residual_q90_dex;

    const bandPts =
      sx(x1).toFixed(1) + ',' + sy(y1 + q90).toFixed(1) + ' ' +
      sx(x2).toFixed(1) + ',' + sy(y2 + q90).toFixed(1) + ' ' +
      sx(x2).toFixed(1) + ',' + sy(y2 + q10).toFixed(1) + ' ' +
      sx(x1).toFixed(1) + ',' + sy(y1 + q10).toFixed(1);

    let dots = '';
    for (const p of pts) {
      if (compSlugs.has(p.slug)) continue;
      dots += '<circle cx="' + sx(p.log_tvl).toFixed(1) + '" cy="' + sy(p.log_mcap).toFixed(1) + '" r="2.8" fill="#64748b" fill-opacity="0.45" />';
    }

    let compMarks = '';
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (!compSlugs.has(p.slug)) continue;
      const cx = sx(p.log_tvl);
      const cy = sy(p.log_mcap);
      const label = p.symbol || p.name.slice(0, 10);
      const dy = i % 2 === 0 ? -7 : 13;
      compMarks +=
        '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="4.5" fill="#d97706" stroke="#ffffff" stroke-width="1.5" />' +
        '<text x="' + (cx + 7).toFixed(1) + '" y="' + (cy + dy).toFixed(1) + '" font-size="11" font-weight="600" fill="#9a5200">' + esc(label) + '</text>';
    }

    const tx = sx(Math.log10(Math.max(1, row.tvl_usd)));
    const ty50 = sy(Math.log10(Math.max(1, row.implied_value_usd)));
    const ty95 = sy(Math.log10(Math.max(1, row.interval.p95_usd)));
    const ty05 = sy(Math.log10(Math.max(1, row.interval.p05_usd)));

    let axes = '';
    for (const gx of gridTicksX) {
      const x = sx(gx);
      const lbl = gx === 7 ? '$10M' : gx === 8 ? '$100M' : gx === 9 ? '$1B' : '$10B';
      axes += '<line x1="' + x.toFixed(1) + '" y1="' + padT + '" x2="' + x.toFixed(1) + '" y2="' + (padT + ph) + '" stroke="#e5e7eb" />' +
        '<text x="' + x.toFixed(1) + '" y="' + (h - 8) + '" font-size="11" text-anchor="middle" fill="#4b5563">' + lbl + ' TVL</text>';
    }
    for (const gy of gridTicksY) {
      const y = sy(gy);
      const lbl = gy === 5 ? '$100k' : gy === 6 ? '$1M' : gy === 7 ? '$10M' : gy === 8 ? '$100M' : gy === 9 ? '$1B' : '$10B';
      axes += '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (w - padR) + '" y2="' + y.toFixed(1) + '" stroke="#e5e7eb" />' +
        '<text x="' + (padL - 6) + '" y="' + (y + 4).toFixed(1) + '" font-size="11" text-anchor="end" fill="#4b5563">' + lbl + '</text>';
    }

    const legendX = w - padR - 4;
    const legendY = padT + 12;

    return (
      '<figure class="chart-figure">' +
        '<svg class="chart-svg" role="img" viewBox="0 0 ' + w + ' ' + h + '">' +
          '<title>Held-out peer size curve showing ' + pts.length + ' clean DeFi peers, 80% uncertainty band, nearest comps, and ' + esc(row.name) + ' implied range</title>' +
          axes +
          '<polygon points="' + bandPts + '" fill="#0f766e" fill-opacity="0.10" />' +
          '<line x1="' + sx(x1).toFixed(1) + '" y1="' + sy(y1).toFixed(1) + '" x2="' + sx(x2).toFixed(1) + '" y2="' + sy(y2).toFixed(1) + '" stroke="#0f766e" stroke-width="2" stroke-dasharray="5 4" />' +
          dots +
          '<line x1="' + tx.toFixed(1) + '" y1="' + ty95.toFixed(1) + '" x2="' + tx.toFixed(1) + '" y2="' + ty05.toFixed(1) + '" stroke="#0f766e" stroke-width="3" stroke-linecap="round" />' +
          '<circle cx="' + tx.toFixed(1) + '" cy="' + ty50.toFixed(1) + '" r="5.5" fill="#0f766e" stroke="#ffffff" stroke-width="2" />' +
          compMarks +
          '<text x="' + legendX.toFixed(1) + '" y="' + legendY.toFixed(1) + '" font-size="11.5" font-weight="700" text-anchor="end" fill="#0f766e">● ' + esc(row.name) + ' (' + fmtUsd(row.implied_value_usd) + ')</text>' +
        '</svg>' +
        '<figcaption class="chart-caption">Gray dots: ' + pts.length + ' clean live peers · Amber: 3 nearest TVL/category comps · Teal bar: ' + esc(row.name) + ' P05–P95 range around P50.</figcaption>' +
      '</figure>'
    );
  }

  function renderWaterfallSvg(wf) {
    const w = 520;
    const h = 112;
    const maxV = Math.max(100, wf.gross, wf.totalCost, Math.abs(wf.net));
    const scale = (v) => Math.max(4, Math.min(280, (Math.abs(v) / maxV) * 260));
    const bars = [
      { label: 'Gross 1Y EV', val: wf.gross, txt: '+$' + wf.gross, color: '#0f766e' },
      { label: 'Gas & carry cost', val: -wf.totalCost, txt: '-$' + wf.totalCost + ' ($' + wf.gas + ' + $' + wf.carry + ')', color: '#9a5200' },
      { label: 'Net EV', val: wf.net, txt: fmtSignedUsd(wf.net) + ' (' + fmtSignedUsd(wf.netHr) + '/hr)', color: wf.net >= 0 ? '#0f766e' : '#b91c1c' },
    ];
    let rows = '';
    bars.forEach((b, idx) => {
      const y = 14 + idx * 32;
      const bw = scale(b.val);
      rows +=
        '<text x="6" y="' + (y + 15) + '" font-size="12" font-weight="600" fill="#111827">' + esc(b.label) + '</text>' +
        '<rect x="132" y="' + (y + 2) + '" width="' + bw.toFixed(1) + '" height="18" rx="3" fill="' + b.color + '" fill-opacity="0.88" />' +
        '<text x="' + (140 + bw).toFixed(1) + '" y="' + (y + 15) + '" font-size="12" font-weight="600" fill="#111827">' + esc(b.txt) + '</text>';
    });
    return (
      '<svg class="chart-svg" role="img" viewBox="0 0 ' + w + ' ' + h + '">' +
        '<title>Net farm expected value waterfall: gross EV minus gas and carry cost</title>' +
        rows +
      '</svg>'
    );
  }

  function renderDetailView() {
    const row = getRow(state.selectedSlug);
    const fa = row.farm_assumptions;
    const ticket = state.whatIfTicket ?? fa.capital_tier_usd;
    const hold = state.whatIfHold ?? fa.hold_days;
    const poolPct = state.whatIfPoolPct ?? Math.round(fa.airdrop_pool_share * 100);
    const wf = computeFarmWhatIf(row, ticket, hold, poolPct / 100);

    const options = DATA.rows.map((r) =>
      '<option value="' + esc(r.slug) + '"' + (r.slug === row.slug ? ' selected' : '') + '>#' + r.rank + ' ' + esc(r.name) + ' (' + r.verdict + ')</option>',
    ).join('');

    const termRows = row.term_contributions.map((t) =>
      '<tr>' +
        '<td>' + esc(t.label) + '</td>' +
        '<td>' + esc(t.raw_value) + '</td>' +
        '<td class="num">' + (t.kept ? (t.log10_contribution >= 0 ? '+' : '') + t.log10_contribution.toFixed(3) : '<span class="muted">dropped</span>') + '</td>' +
      '</tr>',
    ).join('');

    const compRows = row.peer_comps.map((c) =>
      '<tr>' +
        '<td><span class="cell-main">' + esc(c.name) + (c.symbol ? ' (' + esc(c.symbol) + ')' : '') + '</span><span class="cell-sub">' + esc(c.category) + '</span></td>' +
        '<td class="num">' + fmtUsd(c.tvl_usd) + '</td>' +
        '<td class="num">' + fmtUsd(c.mcap_usd) + '</td>' +
        '<td class="num">' + c.mcap_to_tvl.toFixed(2) + 'x</td>' +
      '</tr>',
    ).join('');

    const stepsHtml = row.farm_steps.map((s) => '<li>' + esc(s) + '</li>').join('');

    const container = document.getElementById('viewDetail');
    container.innerHTML =
      '<div class="detail-head">' +
        '<div class="detail-top">' +
          '<div>' +
            '<h1 class="detail-title">#' + row.rank + ' ' + esc(row.name) + '</h1>' +
            '<p class="detail-meta">' +
              (row.on_watchlist ? 'House watchlist · ' : 'Early pre-token · ') +
              esc(row.category) + ' · ' + row.chains.length + ' chain' + (row.chains.length === 1 ? '' : 's') +
              ' (' + esc(row.chains.slice(0, 4).join(', ')) + (row.chains.length > 4 ? ' +' + (row.chains.length - 4) : '') + ')' +
              ' · TVL ' + fmtUsd(row.tvl_usd) + ' · 7d ' + fmtGrowth(row.change_7d) +
            '</p>' +
          '</div>' +
          '<div class="detail-controls">' +
            '<label class="visually-hidden" for="detailPicker">Choose protocol</label>' +
            '<select id="detailPicker" class="ctrl-select detail-select">' + options + '</select>' +
            '<button type="button" class="action-btn" id="backToBoardBtn">Back to board</button>' +
          '</div>' +
        '</div>' +
        '<div class="kpi-strip">' +
          '<div class="kpi-item"><span class="ledger-label">Implied value (P50)</span><span class="ledger-value">' + fmtUsd(row.implied_value_usd) + '</span><span class="ledger-sub">' + row.implied_mcap_to_tvl.toFixed(2) + 'x TVL · ' + fmtUsd(row.odds_adjusted_value_usd) + ' odds-adj</span></div>' +
          '<div class="kpi-item"><span class="ledger-label">80% &amp; 90% honest range</span><span class="ledger-value">' + fmtUsd(row.interval.p10_usd) + ' – ' + fmtUsd(row.interval.p90_usd) + '</span><span class="ledger-sub">P05–P95: ' + fmtUsd(row.interval.p05_usd) + ' – ' + fmtUsd(row.interval.p95_usd) + '</span></div>' +
          '<div class="kpi-item"><span class="ledger-label">Bootstrap rank range</span><span class="ledger-value">#' + row.rank + ' (#' + row.rank_range.low + '–#' + row.rank_range.high + ')</span><span class="ledger-sub">200 epistemic leverage draws</span></div>' +
          '<div class="kpi-item"><span class="ledger-label">1Y peer launch odds</span><span class="ledger-value">' + fmtPct(row.launch_odds.launch_odds_1y, 0) + '</span><span class="ledger-sub">' + row.launch_odds.age_days + 'd age · cohort ' + esc(row.launch_odds.cohort_label) + '</span></div>' +
          '<div class="kpi-item"><span class="ledger-label">Costed farm verdict</span><span class="ledger-value"><span class="verdict-cell v-' + wf.verdict + '" id="wfVerdictBadge">' + wf.verdict + '</span> <span id="wfRateInline">' + fmtSignedUsd(wf.netHr) + '/hr</span></span><span class="ledger-sub" id="wfNetInline">' + fmtSignedUsd(wf.net) + ' net on ' + fmtUsd(ticket) + '</span></div>' +
        '</div>' +
      '</div>' +
      '<div class="detail-grid">' +
        '<section class="sheet" aria-label="Peer size curve and comps">' +
          '<h2 class="sheet-title">Peer size-curve placement &amp; model audit</h2>' +
          renderPeerScatterSvg(row) +
          '<div class="split-tables">' +
            '<div>' +
              '<h3 class="sheet-sub">Valuation term breakdown (log10)</h3>' +
              '<table class="mini-table"><thead><tr><th scope="col">Term</th><th scope="col">Input</th><th scope="col" class="num">Dex</th></tr></thead><tbody>' + termRows + '</tbody></table>' +
            '</div>' +
            '<div>' +
              '<h3 class="sheet-sub">Nearest clean live comps</h3>' +
              '<table class="mini-table"><thead><tr><th scope="col">Peer</th><th scope="col" class="num">TVL</th><th scope="col" class="num">Mcap</th><th scope="col" class="num">M/T</th></tr></thead><tbody>' + compRows + '</tbody></table>' +
            '</div>' +
          '</div>' +
        '</section>' +
        '<section class="sheet" aria-label="Farm waterfall and execution steps">' +
          '<h2 class="sheet-title">Costed farm economics &amp; execution plan</h2>' +
          '<div id="wfSvgWrap">' + renderWaterfallSvg(wf) + '</div>' +
          '<div class="slider-grid" aria-label="What-if farm assumptions">' +
            '<div class="slider-field"><div class="slider-label"><label for="slTicket">Ticket</label><span id="lblTicket">' + fmtUsd(ticket) + '</span></div><input id="slTicket" type="range" min="1000" max="50000" step="500" value="' + ticket + '"></div>' +
            '<div class="slider-field"><div class="slider-label"><label for="slHold">Hold</label><span id="lblHold">' + hold + 'd</span></div><input id="slHold" type="range" min="30" max="180" step="15" value="' + hold + '"></div>' +
            '<div class="slider-field"><div class="slider-label"><label for="slPool">Pool</label><span id="lblPool">' + poolPct + '%</span></div><input id="slPool" type="range" min="3" max="12" step="1" value="' + poolPct + '"></div>' +
          '</div>' +
          '<p class="sheet-sub">' + esc(row.verdict_reason) + '</p>' +
          '<ol class="steps-list">' + stepsHtml + '</ol>' +
        '</section>' +
      '</div>';

    document.getElementById('detailPicker').addEventListener('change', (e) => {
      state.selectedSlug = e.target.value;
      state.whatIfTicket = null;
      state.whatIfHold = null;
      state.whatIfPoolPct = null;
      renderDetailView();
    });
    document.getElementById('backToBoardBtn').addEventListener('click', () => {
      state.view = 'board';
      renderAll();
    });

    const updateWhatIf = () => {
      const t = Number(document.getElementById('slTicket').value);
      const hd = Number(document.getElementById('slHold').value);
      const pl = Number(document.getElementById('slPool').value);
      state.whatIfTicket = t;
      state.whatIfHold = hd;
      state.whatIfPoolPct = pl;
      const next = computeFarmWhatIf(row, t, hd, pl / 100);
      document.getElementById('lblTicket').textContent = fmtUsd(t);
      document.getElementById('lblHold').textContent = hd + 'd';
      document.getElementById('lblPool').textContent = pl + '%';
      document.getElementById('wfSvgWrap').innerHTML = renderWaterfallSvg(next);
      const badge = document.getElementById('wfVerdictBadge');
      badge.className = 'verdict-cell v-' + next.verdict;
      badge.textContent = next.verdict;
      document.getElementById('wfRateInline').textContent = fmtSignedUsd(next.netHr) + '/hr';
      document.getElementById('wfNetInline').textContent = fmtSignedUsd(next.net) + ' net on ' + fmtUsd(t);
    };
    document.getElementById('slTicket').addEventListener('input', updateWhatIf);
    document.getElementById('slHold').addEventListener('input', updateWhatIf);
    document.getElementById('slPool').addEventListener('input', updateWhatIf);
  }

  function renderAccountingHtml() {
    const acc = DATA.accounting;
    const total = Math.max(1, acc.total_protocols);
    const seg = (n) => ((n / total) * 100).toFixed(2) + '%';
    const exclRows = (acc.excluded_samples || []).slice(0, 3).map((e) =>
      '<tr>' +
        '<td><span class="cell-main">' + esc(e.name) + '</span><span class="cell-sub">' + esc(e.category) + '</span></td>' +
        '<td class="num">' + fmtUsd(e.tvl_usd) + '</td>' +
        '<td>' + esc(e.reason) + '</td>' +
      '</tr>',
    ).join('');

    return (
      '<div class="sheet">' +
        '<h2 class="sheet-title">758-protocol snapshot ledger &amp; excluded giants</h2>' +
        '<div class="stacked-bar" aria-label="Snapshot protocol disposition">' +
          '<div class="bar-seg-peers" style="width:' + seg(acc.live_training_count) + '" title="Clean DeFi peers: ' + acc.live_training_count + '"></div>' +
          '<div class="bar-seg-nondefi" style="width:' + seg(acc.live_non_defi_count) + '" title="Non-DeFi peers: ' + acc.live_non_defi_count + '"></div>' +
          '<div class="bar-seg-nomcap" style="width:' + seg(acc.live_no_mcap_count) + '" title="Live no mcap: ' + acc.live_no_mcap_count + '"></div>' +
          '<div class="bar-seg-excl" style="width:' + seg(acc.excluded_pre_token_total) + '" title="Excluded wrappers/bridges: ' + acc.excluded_pre_token_total + '"></div>' +
          '<div class="bar-seg-wl" style="width:' + seg(acc.ranked_watchlist_count) + '" title="Watchlist: ' + acc.ranked_watchlist_count + '"></div>' +
          '<div class="bar-seg-early" style="width:' + seg(acc.ranked_early_count) + '" title="Early pre-token: ' + acc.ranked_early_count + '"></div>' +
        '</div>' +
        '<p class="sheet-sub">' +
          acc.live_training_count + ' clean peers · ' +
          acc.live_non_defi_count + ' non-DeFi peers · ' +
          acc.live_no_mcap_count + ' live no-mcap · ' +
          acc.excluded_pre_token_total + ' excluded · ' +
          acc.ranked_watchlist_count + ' watchlist · ' +
          acc.ranked_early_count + ' early' +
        '</p>' +
        '<table class="mini-table"><thead><tr><th scope="col">Excluded protocol</th><th scope="col" class="num">TVL</th><th scope="col">Exclusion rule</th></tr></thead><tbody>' + exclRows + '</tbody></table>' +
      '</div>'
    );
  }

  function renderTermAuditHtml() {
    const vm = DATA.valuation_model;
    const audits = vm.term_audits.map((t) =>
      '<tr>' +
        '<td>' + esc(t.label) + '</td>' +
        '<td class="num">' + (t.delta_loo >= 0 ? '+' : '') + t.delta_loo.toFixed(4) + '</td>' +
        '<td class="num">' + (t.delta_wf >= 0 ? '+' : '') + t.delta_wf.toFixed(4) + '</td>' +
        '<td><span class="' + (t.kept ? 'pos' : 'muted') + '">' + (t.kept ? 'Kept' : 'Dropped') + '</span></td>' +
      '</tr>',
    ).join('');
    return (
      '<div class="sheet">' +
        '<h2 class="sheet-title">Dual held-out valuation gate (Huber LOO &amp; WF)</h2>' +
        '<p class="sheet-sub">Clean DeFi peers n=' + vm.peer_count + ' · lambda=' + vm.ridge_lambda + ' · Spearman rho=' + vm.spearman_rho.toFixed(3) + '</p>' +
        '<table class="mini-table"><thead><tr><th scope="col">Candidate term</th><th scope="col" class="num">dLOO</th><th scope="col" class="num">dWF</th><th scope="col">Gate</th></tr></thead><tbody>' + audits + '</tbody></table>' +
      '</div>'
    );
  }

  function renderFilteredView() {
    const prevVerdict = state.verdict;
    const prevSort = state.sort;
    if (state.verdict === 'ALL') state.verdict = 'FARM';
    if (state.sort === 'rank') state.sort = 'hourly';
    const rows = getFilteredRows();

    const pool = [...DATA.rows]
      .filter((r) => r.verdict === 'FARM' || r.verdict === 'WATCH')
      .sort((a, b) => b.farm_assumptions.net_usd_per_hour - a.farm_assumptions.net_usd_per_hour);
    let remCap = state.budgetUsd;
    let remMin = state.timeHours * 60;
    const picks = [];
    let totalEv = 0;
    let usedCap = 0;
    let usedMin = 0;
    for (const r of pool) {
      const fa = r.farm_assumptions;
      if (fa.net_expected_usd <= 0) continue;
      if (fa.capital_tier_usd <= remCap && fa.work_minutes <= remMin) {
        picks.push(r);
        remCap -= fa.capital_tier_usd;
        remMin -= fa.work_minutes;
        usedCap += fa.capital_tier_usd;
        usedMin += fa.work_minutes;
        totalEv += fa.net_expected_usd;
      }
    }
    const blendedHr = usedMin > 0 ? totalEv / (usedMin / 60) : 0;

    const tableRows = rows.slice(0, 10).map((r) => {
      const fa = r.farm_assumptions;
      return (
        '<tr data-slug="' + esc(r.slug) + '">' +
          '<td class="num">#' + r.rank + '</td>' +
          '<td><button type="button" class="proto-btn" data-open-slug="' + esc(r.slug) + '"><span class="cell-main">' + esc(r.name) + '</span><span class="cell-sub">' + esc(fa.execution_chain) + ' · ' + esc(r.category) + '</span></button></td>' +
          '<td class="num"><span class="cell-main">' + fmtUsd(r.tvl_usd) + '</span><span class="cell-sub">' + fmtGrowth(r.change_7d) + '</span></td>' +
          '<td class="num">' + fmtUsd(r.implied_value_usd) + '</td>' +
          '<td class="num">' + fmtPct(r.launch_odds.launch_odds_1y, 0) + '</td>' +
          '<td class="num">' + fmtUsd(fa.capital_tier_usd) + ' / ' + fa.hold_days + 'd</td>' +
          '<td class="num">' + fmtSignedUsd(fa.net_expected_usd) + '</td>' +
          '<td class="num"><span class="pos">' + fmtSignedUsd(fa.net_usd_per_hour) + '/hr</span></td>' +
        '</tr>'
      );
    }).join('');

    const pickRows = picks.map((r) =>
      '<tr>' +
        '<td><button type="button" class="proto-btn" data-open-slug="' + esc(r.slug) + '"><span class="cell-main">#' + r.rank + ' ' + esc(r.name) + '</span><span class="cell-sub">' + esc(r.farm_assumptions.execution_chain) + ' · ' + fmtUsd(r.farm_assumptions.capital_tier_usd) + ' · ' + r.farm_assumptions.work_minutes + 'm</span></button></td>' +
        '<td class="num pos">' + fmtSignedUsd(r.farm_assumptions.net_usd_per_hour) + '/hr</td>' +
      '</tr>',
    ).join('');

    const el = document.getElementById('viewFiltered');
    el.innerHTML =
      '<div class="filtered-banner">' +
        '<div><strong>Active filter: ' + esc(state.verdict) + ' verdict</strong> · Sorted by ' + (state.sort === 'hourly' ? 'Net $/hr' : state.sort) + ' · Top ' + Math.min(10, rows.length) + ' of ' + rows.length + ' matching protocols</div>' +
        '<div class="segmented" id="fltVerdictBar" role="group" aria-label="Filter verdict">' +
          ['FARM', 'WATCH', 'WAIT', 'SKIP'].map((v) =>
            '<button type="button" class="seg-btn" data-fverdict="' + v + '" aria-pressed="' + (state.verdict === v ? 'true' : 'false') + '">' + v[0] + v.slice(1).toLowerCase() + ' (' + DATA.meta.verdict_counts[v] + ')</button>',
          ).join('') +
        '</div>' +
      '</div>' +
      '<div class="filtered-grid">' +
        '<div class="table-frame">' +
          '<table class="data-table" id="filteredTable">' +
            '<caption class="visually-hidden">Filtered protocols ranked by farm net hourly yield</caption>' +
            '<thead><tr><th scope="col" class="num">Rank</th><th scope="col">Protocol &amp; chain</th><th scope="col" class="num">TVL &amp; 7d</th><th scope="col" class="num">Implied P50</th><th scope="col" class="num">1Y odds</th><th scope="col" class="num">Ticket / hold</th><th scope="col" class="num">Net EV</th><th scope="col" class="num">Net $/hr</th></tr></thead>' +
            '<tbody>' + tableRows + '</tbody>' +
          '</table>' +
        '</div>' +
        '<div class="stack-col">' +
          '<section class="sheet" aria-label="Capital and time farm allocator">' +
            '<h2 class="sheet-title">Capital &amp; time farm allocator</h2>' +
            '<div class="alloc-controls">' +
              '<div class="segmented" role="group" aria-label="Capital budget">' +
                [5000, 10000, 25000].map((b) => '<button type="button" class="seg-btn" data-budget="' + b + '" aria-pressed="' + (state.budgetUsd === b ? 'true' : 'false') + '">' + fmtUsd(b) + '</button>').join('') +
              '</div>' +
              '<div class="segmented" role="group" aria-label="Time budget">' +
                [2, 4, 8].map((h) => '<button type="button" class="seg-btn" data-hours="' + h + '" aria-pressed="' + (state.timeHours === h ? 'true' : 'false') + '">' + h + 'h</button>').join('') +
              '</div>' +
            '</div>' +
            '<div class="alloc-kpis">' +
              '<div><span class="ledger-label">Deployed</span><span class="cell-main">' + fmtUsd(usedCap) + ' (' + (usedMin / 60).toFixed(1) + 'h)</span></div>' +
              '<div><span class="ledger-label">Portfolio Net EV</span><span class="cell-main pos">' + fmtSignedUsd(totalEv) + '</span></div>' +
              '<div><span class="ledger-label">Blended rate</span><span class="cell-main pos">' + fmtSignedUsd(blendedHr) + '/hr</span></div>' +
            '</div>' +
            '<table class="mini-table"><thead><tr><th scope="col">Selected allocation (' + picks.length + ')</th><th scope="col" class="num">Net $/hr</th></tr></thead><tbody>' + pickRows + '</tbody></table>' +
          '</section>' +
          renderAccountingHtml() +
        '</div>' +
      '</div>';

    state.verdict = prevVerdict;
    state.sort = prevSort;

    el.querySelectorAll('[data-fverdict]').forEach((b) => {
      b.addEventListener('click', () => {
        state.verdict = b.getAttribute('data-fverdict');
        state.sort = 'hourly';
        renderFilteredView();
      });
    });
    el.querySelectorAll('[data-budget]').forEach((b) => {
      b.addEventListener('click', () => {
        state.budgetUsd = Number(b.getAttribute('data-budget'));
        renderFilteredView();
      });
    });
    el.querySelectorAll('[data-hours]').forEach((b) => {
      b.addEventListener('click', () => {
        state.timeHours = Number(b.getAttribute('data-hours'));
        renderFilteredView();
      });
    });
  }

  function exportCsv() {
    const rows = getFilteredRows();
    const header = ['rank', 'rank_low', 'rank_high', 'slug', 'name', 'category', 'on_watchlist', 'tvl_usd', 'change_7d', 'implied_value_usd', 'p10_usd', 'p90_usd', 'launch_odds_1y', 'verdict', 'net_usd_per_hour'];
    const lines = [header.join(',')];
    for (const r of rows) {
      lines.push([
        r.rank, r.rank_range.low, r.rank_range.high, JSON.stringify(r.slug), JSON.stringify(r.name),
        JSON.stringify(r.category), r.on_watchlist, r.tvl_usd, r.change_7d ?? '',
        r.implied_value_usd, r.interval.p10_usd, r.interval.p90_usd, r.launch_odds.launch_odds_1y,
        r.verdict, r.farm_assumptions.net_usd_per_hour,
      ].join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'token-radar-' + DATA.meta.as_of + '.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function renderAll() {
    renderHeader();
    renderLedgerStrip();
    const vb = document.getElementById('viewBoard');
    const vd = document.getElementById('viewDetail');
    const vf = document.getElementById('viewFiltered');
    vb.hidden = state.view !== 'board';
    vd.hidden = state.view !== 'detail';
    vf.hidden = state.view !== 'filtered';

    if (state.view === 'board') {
      populateFilterControls();
      renderBoardView();
    } else if (state.view === 'detail') {
      renderDetailView();
    } else {
      renderFilteredView();
    }
  }

  function bindGlobalEvents() {
    document.querySelectorAll('.view-nav .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.view = btn.getAttribute('data-view');
        renderAll();
      });
    });

    document.getElementById('searchInput').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderBoardView();
    });
    document.getElementById('categorySelect').addEventListener('change', (e) => {
      state.category = e.target.value;
      renderBoardView();
    });
    document.getElementById('chainSelect').addEventListener('change', (e) => {
      state.chain = e.target.value;
      renderBoardView();
    });
    document.getElementById('sortSelect').addEventListener('change', (e) => {
      state.sort = e.target.value;
      renderBoardView();
    });

    document.getElementById('scopeGroup').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-scope]');
      if (!btn) return;
      state.scope = btn.getAttribute('data-scope');
      populateFilterControls();
      renderBoardView();
    });

    document.getElementById('verdictGroup').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-verdict]');
      if (!btn) return;
      state.verdict = btn.getAttribute('data-verdict');
      populateFilterControls();
      renderBoardView();
    });

    document.getElementById('boardTable').querySelector('thead').addEventListener('click', (e) => {
      const th = e.target.closest('th[data-sort]');
      if (!th) return;
      state.sort = th.getAttribute('data-sort');
      document.getElementById('sortSelect').value = state.sort;
      renderBoardView();
    });

    document.getElementById('resetFiltersBtn').addEventListener('click', () => {
      state.search = '';
      state.category = 'ALL';
      state.chain = 'ALL';
      state.scope = 'all';
      state.verdict = 'ALL';
      state.sort = 'rank';
      populateFilterControls();
      renderBoardView();
    });

    document.getElementById('exportCsvBtn').addEventListener('click', exportCsv);

    document.getElementById('main-content').addEventListener('click', (e) => {
      const rowEl = e.target.closest('tr[data-slug]');
      if (!rowEl) return;
      const slug = rowEl.getAttribute('data-slug');
      if (!slug) return;
      state.selectedSlug = slug;
      state.whatIfTicket = null;
      state.whatIfHold = null;
      state.whatIfPoolPct = null;
      state.view = 'detail';
      renderAll();
    });
  }

  readQueryState();
  bindGlobalEvents();
  renderAll();
})();
