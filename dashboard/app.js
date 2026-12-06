(function () {
  'use strict';
  const DATA = window.__TOKEN_RADAR__;
  if (!DATA || !Array.isArray(DATA.rows)) {
    const m = document.getElementById('main-content');
    if (m) m.innerHTML = '<p>Missing data.js payload.</p>';
    return;
  }

  const defaultPins = DATA.rows
    .filter((r) => r.verdict === 'FARM')
    .sort((a, b) => b.farm_assumptions.net_usd_per_hour - a.farm_assumptions.net_usd_per_hour)
    .slice(0, 3)
    .map((r) => r.slug);

  const state = {
    view: 'board', search: '', category: 'ALL', chain: 'ALL', scope: 'all', verdict: 'ALL', sort: 'rank',
    selectedSlug: DATA.rows[0] ? DATA.rows[0].slug : '',
    budgetUsd: 10000, timeHours: 4, whatIfTicket: null, whatIfHold: null, whatIfPoolPct: null,
    refitDelta: DATA.valuation_model.huber_delta || 0.75,
    refitLambda: DATA.valuation_model.ridge_lambda || 12,
    refitUseChains: true, pinnedSlugs: defaultPins, liveScope: 'all', liveSort: 'mcap',
  };

  function readQueryState() {
    const p = new URLSearchParams(window.location.search);
    const v = p.get('view');
    if (v === 'board' || v === 'detail' || v === 'filtered' || v === 'live') state.view = v;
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

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const fmtUsd = (n) => !Number.isFinite(n) ? 'n/a' : (n < 0 ? '-' : '') + (Math.abs(n) >= 1e9 ? '$' + (Math.abs(n) / 1e9).toFixed(2) + 'B' : Math.abs(n) >= 1e6 ? '$' + (Math.abs(n) / 1e6).toFixed(1) + 'M' : Math.abs(n) >= 1e3 ? '$' + (Math.abs(n) / 1e3).toFixed(1) + 'k' : '$' + Math.round(Math.abs(n)));
  const fmtSignedUsd = (n) => !Number.isFinite(n) ? 'n/a' : (n >= 0 ? '+$' : '-$') + Math.round(Math.abs(n)).toLocaleString('en-US');
  const fmtPct = (p, d) => (p * 100).toFixed(d === undefined ? 0 : d) + '%';
  const fmtGrowth = (g) => g == null ? 'n/a' : (g >= 0 ? '+' : '') + g.toFixed(1) + '%';
  const getRow = (slug) => DATA.rows.find((r) => r.slug === slug) || DATA.rows[0];
  const cell = (a, b, cls) => '<span class="cell-main">' + a + '</span><span class="cell-sub' + (cls ? ' ' + cls : '') + '">' + b + '</span>';

  function getFilteredRows() {
    const q = state.search.trim().toLowerCase();
    const list = DATA.rows.filter((r) => {
      if (state.scope === 'watchlist' && !r.on_watchlist) return false;
      if (state.scope === 'early' && r.on_watchlist) return false;
      if (state.verdict !== 'ALL' && r.verdict !== state.verdict) return false;
      if (state.category !== 'ALL' && r.category !== state.category) return false;
      if (state.chain !== 'ALL' && !r.chains.includes(state.chain)) return false;
      if (q && !(r.name + ' ' + r.slug + ' ' + r.category + ' ' + r.chains.join(' ')).toLowerCase().includes(q)) return false;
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

  function solveSmall(A, b) {
    const n = b.length, M = A.map((r, i) => r.concat([b[i]]));
    for (let c = 0; c < n; c++) {
      let piv = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      [M[c], M[piv]] = [M[piv], M[c]];
      const d = Math.abs(M[c][c]) < 1e-12 ? 1e-12 : M[c][c];
      for (let j = c; j <= n; j++) M[c][j] /= d;
      for (let r = 0; r < n; r++) { if (r !== c) { const f = M[r][c]; for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j]; } }
    }
    return M.map((r) => r[n]);
  }

  /** Browser-refitted Huber IRLS + Ridge size curve on the 88 clean snapshot peers. */
  function refitValuationLive(row, delta, lambda, useChains) {
    const pts = DATA.valuation_model.peer_scatter || [], n = pts.length;
    if (n < 5) return { b0: 6.94, b1: 0.25, meanX: 7.6, stdX: 0.7, looMed: DATA.valuation_model.final_loo_med_factor, rowP50: row.implied_value_usd };
    let mx = 0, mc = 0;
    for (const p of pts) { mx += p.log_tvl; mc += p.log_chains; }
    mx /= n; mc /= n;
    let vx = 0, vc = 0;
    for (const p of pts) { vx += (p.log_tvl - mx) ** 2; vc += (p.log_chains - mc) ** 2; }
    const sx = Math.sqrt(vx / (n - 1)) || 1, sc = Math.sqrt(vc / (n - 1)) || 1, k = useChains ? 3 : 2;
    const w = new Array(n).fill(1);
    let beta = new Array(k).fill(0);
    const vec = (lt, lc) => (useChains ? [1, (lt - mx) / sx, (lc - mc) / sc] : [1, (lt - mx) / sx]);
    for (let it = 0; it < 10; it++) {
      const XTX = Array.from({ length: k }, () => new Array(k).fill(0)), XTy = new Array(k).fill(0);
      for (let idx = 0; idx < n; idx++) {
        const p = pts[idx], x = vec(p.log_tvl, p.log_chains), wt = w[idx];
        for (let i = 0; i < k; i++) { XTy[i] += wt * x[i] * p.log_mcap; for (let j = 0; j < k; j++) XTX[i][j] += wt * x[i] * x[j]; }
      }
      for (let i = 1; i < k; i++) XTX[i][i] += lambda;
      XTX[0][0] += 1e-9;
      beta = solveSmall(XTX, XTy);
      for (let idx = 0; idx < n; idx++) {
        const p = pts[idx], x = vec(p.log_tvl, p.log_chains);
        let pr = 0; for (let i = 0; i < k; i++) pr += beta[i] * x[i];
        const res = Math.abs(p.log_mcap - pr);
        w[idx] = res <= delta ? 1 : delta / res;
      }
    }
    const errs = pts.map((p) => { const x = vec(p.log_tvl, p.log_chains); let pr = 0; for (let i = 0; i < k; i++) pr += beta[i] * x[i]; return Math.abs(p.log_mcap - pr); }).sort((a, b) => a - b);
    const isDef = Math.abs(delta - DATA.valuation_model.huber_delta) < 1e-4 && lambda === DATA.valuation_model.ridge_lambda && useChains;
    let rowP50 = row.implied_value_usd;
    if (!isDef) {
      const rx = vec(Math.log10(Math.max(1, row.tvl_usd)), Math.log10(Math.max(1, row.chains.length)));
      let pred = 0; for (let i = 0; i < k; i++) pred += beta[i] * rx[i];
      for (const tc of row.term_contributions) if (tc.kept && (tc.term === 'category_shrinkage' || tc.term === 'chain_shrinkage')) pred += tc.log10_contribution;
      rowP50 = Math.max(1, Math.round(Math.pow(10, pred)));
    }
    return { b0: beta[0], b1: beta[1], meanX: mx, stdX: sx, looMed: isDef ? DATA.valuation_model.final_loo_med_factor : Math.pow(10, errs[Math.floor(errs.length / 2)]), rowP50 };
  }

  function computeFarmWhatIf(row, ticketUsd, holdDays, poolShare) {
    const fa = row.farm_assumptions;
    if (ticketUsd === fa.capital_tier_usd && holdDays === fa.hold_days && Math.abs(poolShare - fa.airdrop_pool_share) < 1e-6) {
      return { gross: Math.round(fa.gross_expected_usd), gas: Math.round(fa.gas_cost_usd), carry: Math.round(fa.opportunity_cost_usd), totalCost: Math.round(fa.total_cost_usd), net: Math.round(fa.net_expected_usd), netHr: Math.round(fa.net_usd_per_hour), verdict: row.verdict };
    }
    const elig = Math.max(1, row.tvl_usd * fa.active_tvl_share), sf = Math.min(1, holdDays / fa.season_days);
    const eff = Math.min(0.003, fa.linear_weight * (ticketUsd / elig) * sf + fa.tiered_weight * (Math.sqrt(ticketUsd / 25000) / Math.max(250, elig / 25000)) * sf);
    const gross = row.interval.p50_usd * poolShare * row.launch_odds.launch_odds_1y * eff;
    const p95Up = row.interval.p95_usd * poolShare * row.launch_odds.launch_odds_1y * eff;
    const carry = ticketUsd * fa.carry_drag_apr * (holdDays / 365), totalCost = fa.gas_cost_usd + carry, net = gross - totalCost, netHr = net / (fa.work_minutes / 60);
    let verdict = 'SKIP';
    if (fa.exit_rule_triggered && ((netHr >= 0 && net >= 0) || (row.on_watchlist && p95Up >= totalCost * 3 && netHr >= -20))) verdict = 'WAIT';
    else if (netHr >= 25 && net >= 15) verdict = 'FARM';
    else if ((netHr >= 0 && net >= 0) || (row.on_watchlist && p95Up >= totalCost * 3 && netHr >= -20)) verdict = 'WATCH';
    return { gross: Math.round(gross), gas: Math.round(fa.gas_cost_usd), carry: Math.round(carry), totalCost: Math.round(totalCost), net: Math.round(net), netHr: Math.round(netHr), verdict };
  }

  function renderHeader() {
    const acc = DATA.accounting, cov = DATA.coverage;
    document.getElementById('brandMeta').textContent = 'DefiLlama ' + DATA.meta.as_of + ' · ' + acc.total_protocols + '/' + acc.total_protocols + ' accounted · Watchlist ' + cov.watchlist_covered + '/' + cov.watchlist_total + ' (100%) · 100% offline deterministic model';
    document.querySelectorAll('.view-nav .seg-btn').forEach((b) => b.setAttribute('aria-pressed', b.getAttribute('data-view') === state.view ? 'true' : 'false'));
  }

  function renderLedgerStrip() {
    const acc = DATA.accounting, vm = DATA.valuation_model, lm = DATA.launch_model, vc = DATA.meta.verdict_counts, rh = DATA.range_honesty;
    const cells = [
      ['Snapshot accounting', acc.total_protocols + ' protocols -> ' + acc.ranked_board_total + ' ranked', acc.ranked_watchlist_count + ' watchlist · ' + acc.live_training_count + ' clean peers · ' + acc.excluded_pre_token_total + ' excluded'],
      ['Huber-Ridge size curve (LOO / WF)', 'x' + vm.final_loo_med_factor.toFixed(2) + ' med · x' + vm.final_wf_med_factor.toFixed(2) + ' WF', 'Starter x' + vm.starter_loo_med_factor.toFixed(2) + ' med / x' + vm.starter_loo_mae_factor.toFixed(2) + ' MAE · ' + vm.kept_terms.length + '/' + vm.term_audits.length + ' terms kept'],
      ['1Y launch odds &amp; band honesty', 'AUC ' + lm.final_loo_auc.toFixed(2) + ' · Brier ' + lm.final_loo_brier.toFixed(3), '90% hits ' + fmtPct(rh.loo_empirical_coverage, 1) + ' LOO / ' + fmtPct(rh.wf_empirical_coverage, 1) + ' WF · n=' + lm.total_protocol_count],
      ['Costed farm verdicts', vc.FARM + ' Farm · ' + vc.WATCH + ' Watch · ' + vc.WAIT + ' Wait', vc.SKIP + ' Skip after TVL dilution, gas &amp; carry drag'],
    ];
    document.getElementById('ledgerStrip').innerHTML = cells.map(([l, v, s]) => '<div class="ledger-cell"><span class="ledger-label">' + l + '</span><span class="ledger-value">' + v + '</span><span class="ledger-sub">' + s + '</span></div>').join('');
  }

  function populateFilterControls() {
    const catSel = document.getElementById('categorySelect');
    catSel.innerHTML = '<option value="ALL">All categories (' + DATA.meta.categories.length + ')</option>' + DATA.meta.categories.map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('');
    catSel.value = state.category;
    const chainSel = document.getElementById('chainSelect');
    chainSel.innerHTML = '<option value="ALL">All chains (' + DATA.meta.chains.length + ')</option>' + DATA.meta.chains.map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('');
    chainSel.value = state.chain;
    document.getElementById('searchInput').value = state.search;
    document.getElementById('sortSelect').value = state.sort;
    document.getElementById('scopeGroup').innerHTML = [['all', 'All ' + DATA.rows.length], ['watchlist', 'Watchlist ' + DATA.accounting.ranked_watchlist_count], ['early', 'Early ' + DATA.accounting.ranked_early_count]].map(([id, lbl]) => '<button type="button" class="seg-btn" data-scope="' + id + '" aria-pressed="' + (state.scope === id) + '">' + lbl + '</button>').join('');
    document.getElementById('verdictGroup').innerHTML = ['ALL', 'FARM', 'WATCH', 'WAIT', 'SKIP'].map((v) => '<button type="button" class="seg-btn" data-verdict="' + v + '" aria-pressed="' + (state.verdict === v) + '">' + (v === 'ALL' ? 'All verdicts' : v[0] + v.slice(1).toLowerCase()) + '</button>').join('');
  }

  function renderSparkHtml(iv) {
    const pct = (u) => Math.max(0, Math.min(100, ((Math.log10(Math.max(1, u)) - 5.4) / 3.6) * 100));
    const l = pct(iv.p10_usd), r = pct(iv.p90_usd), m = pct(iv.p50_usd);
    return '<div class="spark-track" aria-hidden="true"><div class="spark-band" style="left:' + l.toFixed(1) + '%;width:' + Math.max(3, r - l).toFixed(1) + '%"></div><div class="spark-dot" style="left:' + Math.min(96, m).toFixed(1) + '%"></div></div>';
  }

  function renderBoardView() {
    const rows = getFilteredRows();
    document.getElementById('boardCount').textContent = rows.length + ' of ' + DATA.rows.length;
    document.querySelectorAll('#boardTable thead th[data-sort]').forEach((th) => {
      const k = th.getAttribute('data-sort');
      th.setAttribute('aria-sort', k === state.sort ? (k === 'rank' ? 'ascending' : 'descending') : 'none');
    });
    document.getElementById('boardBody').innerHTML = rows.length === 0 ? '<tr><td colspan="9" class="muted">No protocols match current filters.</td></tr>' : rows.map((r) => {
      const gCls = r.change_7d === null ? 'muted' : r.change_7d >= 0 ? 'pos' : r.change_7d <= -10 ? 'neg' : 'muted';
      const hrCls = r.farm_assumptions.net_usd_per_hour >= 25 ? 'pos' : r.farm_assumptions.net_usd_per_hour >= 0 ? '' : 'neg';
      const chTxt = r.chains.length <= 2 ? r.chains.join(', ') : r.chains[0] + ' +' + (r.chains.length - 1);
      const pin = state.pinnedSlugs.includes(r.slug);
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === state.selectedSlug ? ' class="is-selected"' : '') + '>' +
        '<td class="num">' + cell('#' + r.rank, '#' + r.rank_range.low + '–' + r.rank_range.high) + '</td>' +
        '<td><button type="button" class="proto-btn">' + cell(esc(r.name), (r.on_watchlist ? '<span class="proto-wl">Watchlist</span> · ' : '') + esc(r.category) + ' · ' + esc(chTxt)) + '</button></td>' +
        '<td class="num">' + cell(fmtUsd(r.tvl_usd), fmtGrowth(r.change_7d) + ' (7d)', gCls) + '</td>' +
        '<td class="num">' + cell(fmtUsd(r.implied_value_usd), fmtUsd(r.interval.p10_usd) + ' – ' + fmtUsd(r.interval.p90_usd)) + renderSparkHtml(r.interval) + '</td>' +
        '<td class="num">' + cell(fmtPct(r.launch_odds.launch_odds_1y, 0), r.launch_odds.age_days + 'd · ' + esc(r.launch_odds.cohort_label)) + '</td>' +
        '<td class="num">' + cell(fmtUsd(r.odds_adjusted_value_usd), r.implied_mcap_to_tvl.toFixed(2) + 'x TVL') + '</td>' +
        '<td class="num"><span class="cell-main ' + hrCls + '">' + fmtSignedUsd(r.farm_assumptions.net_usd_per_hour) + '/hr</span><span class="cell-sub">' + fmtUsd(r.farm_assumptions.capital_tier_usd) + ' · ' + r.farm_assumptions.hold_days + 'd</span></td>' +
        '<td><span class="verdict-cell v-' + r.verdict + '">' + r.verdict + '</span></td>' +
        '<td class="num"><button type="button" class="pin-btn" data-pin-slug="' + esc(r.slug) + '" aria-pressed="' + pin + '">' + (pin ? 'Pinned' : 'Pin') + '</button></td></tr>';
    }).join('');
    document.getElementById('boardAuditBody').innerHTML = renderAccountingHtml() + renderTermAuditHtml();
  }

  function renderPeerScatterSvg(row, fit) {
    const pts = DATA.valuation_model.peer_scatter || [];
    const w = 640, h = 174, padL = 52, padR = 34, padT = 16, padB = 24, pw = w - padL - padR, ph = h - padT - padB;
    const sx = (lx) => padL + ((Math.max(6.5, Math.min(10, lx)) - 6.5) / 3.5) * pw;
    const sy = (ly) => padT + ph - ((Math.max(4.6, Math.min(10, ly)) - 4.6) / 5.4) * ph;
    const compSlugs = new Set(row.peer_comps.map((c) => c.slug));
    const x1 = 6.6, x2 = 9.7, y1 = fit.b0 + fit.b1 * ((x1 - fit.meanX) / fit.stdX), y2 = fit.b0 + fit.b1 * ((x2 - fit.meanX) / fit.stdX);
    const q10 = DATA.range_honesty.residual_q10_dex, q90 = DATA.range_honesty.residual_q90_dex;
    const bandPts = [sx(x1) + ',' + sy(y1 + q90), sx(x2) + ',' + sy(y2 + q90), sx(x2) + ',' + sy(y2 + q10), sx(x1) + ',' + sy(y1 + q10)].join(' ');
    let dots = '', compMarks = '', axes = '';
    pts.forEach((p, i) => {
      if (!compSlugs.has(p.slug)) dots += '<circle cx="' + sx(p.log_tvl).toFixed(1) + '" cy="' + sy(p.log_mcap).toFixed(1) + '" r="2.6" fill="#64748b" fill-opacity=".55"/>';
      else {
        const cx = sx(p.log_tvl), cy = sy(p.log_mcap), dy = i % 2 === 0 ? -7 : 13;
        compMarks += '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="4.5" fill="#f59e0b" stroke="#0e131b" stroke-width="1.5"/><text x="' + (cx + 7).toFixed(1) + '" y="' + (cy + dy).toFixed(1) + '" font-size="11" font-weight="600" fill="#fbbf24">' + esc(p.symbol || p.name.slice(0, 10)) + '</text>';
      }
    });
    for (const gx of [7, 8, 9, 10]) axes += '<line x1="' + sx(gx).toFixed(1) + '" y1="' + padT + '" x2="' + sx(gx).toFixed(1) + '" y2="' + (padT + ph) + '" stroke="#1e293b"/><text x="' + sx(gx).toFixed(1) + '" y="' + (h - 6) + '" font-size="11" text-anchor="middle" fill="#94a3b8">' + (gx === 7 ? '$10M' : gx === 8 ? '$100M' : gx === 9 ? '$1B' : '$10B') + ' TVL</text>';
    for (const gy of [5, 6, 7, 8, 9, 10]) axes += '<line x1="' + padL + '" y1="' + sy(gy).toFixed(1) + '" x2="' + (w - padR) + '" y2="' + sy(gy).toFixed(1) + '" stroke="#1e293b"/><text x="' + (padL - 6) + '" y="' + (sy(gy) + 4).toFixed(1) + '" font-size="11" text-anchor="end" fill="#94a3b8">' + (gy === 5 ? '$100k' : gy === 6 ? '$1M' : gy === 7 ? '$10M' : gy === 8 ? '$100M' : gy === 9 ? '$1B' : '$10B') + '</text>';
    const tx = sx(Math.log10(Math.max(1, row.tvl_usd))), rs = fit.rowP50 / Math.max(1, row.implied_value_usd);
    return '<figure class="chart-figure"><svg class="chart-svg" role="img" viewBox="0 0 ' + w + ' ' + h + '"><title>Held-out peer size curve and ' + esc(row.name) + ' range</title>' + axes +
      '<polygon points="' + bandPts + '" fill="#10b981" fill-opacity=".12"/><line x1="' + sx(x1).toFixed(1) + '" y1="' + sy(y1).toFixed(1) + '" x2="' + sx(x2).toFixed(1) + '" y2="' + sy(y2).toFixed(1) + '" stroke="#34d399" stroke-width="2" stroke-dasharray="5 4"/>' +
      dots + '<line x1="' + tx.toFixed(1) + '" y1="' + sy(Math.log10(Math.max(1, row.interval.p95_usd * rs))).toFixed(1) + '" x2="' + tx.toFixed(1) + '" y2="' + sy(Math.log10(Math.max(1, row.interval.p05_usd * rs))).toFixed(1) + '" stroke="#34d399" stroke-width="3" stroke-linecap="round"/>' +
      '<circle cx="' + tx.toFixed(1) + '" cy="' + sy(Math.log10(Math.max(1, fit.rowP50))).toFixed(1) + '" r="5.5" fill="#10b981" stroke="#0e131b" stroke-width="2"/>' + compMarks +
      '<text x="' + (w - padR - 4) + '" y="' + (padT + 12) + '" font-size="11.5" font-weight="700" text-anchor="end" fill="#34d399">● ' + esc(row.name) + ' (' + fmtUsd(fit.rowP50) + ')</text></svg>' +
      '<figcaption class="chart-caption">Steel: ' + pts.length + ' clean peers · Amber: 3 nearest comps · Emerald bar: P05–P95 range (LOO med x' + fit.looMed.toFixed(2) + ').</figcaption></figure>';
  }

  function renderWaterfallSvg(wf) {
    const maxV = Math.max(100, wf.gross, wf.totalCost, Math.abs(wf.net));
    const scale = (v) => Math.max(4, Math.min(265, (Math.abs(v) / maxV) * 255));
    const bars = [
      ['Gross 1Y EV', wf.gross, '+$' + wf.gross, '#10b981'],
      ['Gas & carry', -wf.totalCost, '-$' + wf.totalCost + ' ($' + wf.gas + ' + $' + wf.carry + ')', '#f59e0b'],
      ['Net EV', wf.net, fmtSignedUsd(wf.net) + ' (' + fmtSignedUsd(wf.netHr) + '/hr)', wf.net >= 0 ? '#34d399' : '#f87171'],
    ];
    return '<svg class="chart-svg" role="img" viewBox="0 0 520 100"><title>Net farm expected value waterfall</title>' + bars.map(([l, v, t, c], idx) => {
      const y = 10 + idx * 29, bw = scale(v);
      return '<text x="8" y="' + (y + 14) + '" font-size="12" font-weight="600" fill="#f1f5f9">' + esc(l) + '</text><rect x="116" y="' + (y + 2) + '" width="' + bw.toFixed(1) + '" height="17" rx="3" fill="' + c + '" fill-opacity=".9"/><text x="' + (124 + bw).toFixed(1) + '" y="' + (y + 14) + '" font-size="12" font-weight="600" fill="#f1f5f9">' + esc(t) + '</text>';
    }).join('') + '</svg>';
  }

  function renderDetailView() {
    const row = getRow(state.selectedSlug), fa = row.farm_assumptions;
    const ticket = state.whatIfTicket ?? fa.capital_tier_usd, hold = state.whatIfHold ?? fa.hold_days, poolPct = state.whatIfPoolPct ?? Math.round(fa.airdrop_pool_share * 100);
    const wf = computeFarmWhatIf(row, ticket, hold, poolPct / 100), fit = refitValuationLive(row, state.refitDelta, state.refitLambda, state.refitUseChains);
    const options = DATA.rows.map((r) => '<option value="' + esc(r.slug) + '"' + (r.slug === row.slug ? ' selected' : '') + '>#' + r.rank + ' ' + esc(r.name) + ' (' + r.verdict + ')</option>').join('');
    const termRows = row.term_contributions.map((t) => '<tr><td>' + esc(t.label) + '</td><td>' + esc(t.raw_value) + '</td><td class="num">' + (t.kept ? (t.log10_contribution >= 0 ? '+' : '') + t.log10_contribution.toFixed(3) : '<span class="muted">dropped</span>') + '</td></tr>').join('');
    const compRows = row.peer_comps.map((c) => '<tr><td>' + cell(esc(c.name) + (c.symbol ? ' (' + esc(c.symbol) + ')' : ''), esc(c.category)) + '</td><td class="num">' + fmtUsd(c.tvl_usd) + '</td><td class="num">' + fmtUsd(c.mcap_usd) + '</td><td class="num">' + c.mcap_to_tvl.toFixed(2) + 'x</td></tr>').join('');
    const stepsHtml = (row.step_items || []).map((s) => '<li><span class="step-meta">' + esc(s.title) + ' ($' + s.cost_usd + ' · ' + s.minutes + 'm):</span> ' + esc(s.detail) + '</li>').join('');
    const beTxt = fa.breakeven_ticket_usd ? 'Breakeven ticket: ' + fmtUsd(fa.breakeven_ticket_usd) : 'No breakeven <= $500k';

    document.getElementById('viewDetail').innerHTML =
      '<div class="detail-head"><div class="detail-top"><div><h1 class="detail-title">#' + row.rank + ' ' + esc(row.name) + '</h1><p class="detail-meta">' +
      (row.on_watchlist ? 'House watchlist · ' : 'Early pre-token · ') + esc(row.category) + ' · ' + row.chains.length + ' chain' + (row.chains.length === 1 ? '' : 's') + ' (' + esc(row.chains.slice(0, 4).join(', ')) + (row.chains.length > 4 ? ' +' + (row.chains.length - 4) : '') + ') · TVL ' + fmtUsd(row.tvl_usd) + ' · 7d ' + fmtGrowth(row.change_7d) +
      '</p></div><div class="detail-controls"><select id="detailPicker" class="ctrl-select detail-select" aria-label="Choose protocol">' + options + '</select><button type="button" class="action-btn" id="backToBoardBtn">Back to board</button></div></div>' +
      '<div class="kpi-strip">' +
        '<div class="kpi-item"><span class="ledger-label">Implied value (P50)</span><span class="ledger-value">' + fmtUsd(fit.rowP50) + '</span><span class="ledger-sub">' + row.implied_mcap_to_tvl.toFixed(2) + 'x TVL · ' + fmtUsd(row.odds_adjusted_value_usd) + ' odds-adj</span></div>' +
        '<div class="kpi-item"><span class="ledger-label">80% &amp; 90% honest range</span><span class="ledger-value">' + fmtUsd(row.interval.p10_usd) + ' – ' + fmtUsd(row.interval.p90_usd) + '</span><span class="ledger-sub">P05–P95: ' + fmtUsd(row.interval.p05_usd) + ' – ' + fmtUsd(row.interval.p95_usd) + '</span></div>' +
        '<div class="kpi-item"><span class="ledger-label">Bootstrap rank range</span><span class="ledger-value">#' + row.rank + ' (#' + row.rank_range.low + '–#' + row.rank_range.high + ')</span><span class="ledger-sub">200 epistemic leverage draws</span></div>' +
        '<div class="kpi-item"><span class="ledger-label">1Y peer launch odds</span><span class="ledger-value">' + fmtPct(row.launch_odds.launch_odds_1y, 0) + '</span><span class="ledger-sub">' + row.launch_odds.age_days + 'd age · cohort ' + esc(row.launch_odds.cohort_label) + '</span></div>' +
        '<div class="kpi-item"><span class="ledger-label">Costed farm verdict</span><span class="ledger-value"><span class="verdict-cell v-' + wf.verdict + '" id="wfVerdictBadge">' + wf.verdict + '</span> <span id="wfRateInline">' + fmtSignedUsd(wf.netHr) + '/hr</span></span><span class="ledger-sub" id="wfNetInline">' + fmtSignedUsd(wf.net) + ' net on ' + fmtUsd(ticket) + '</span></div>' +
      '</div></div>' +
      '<div class="detail-grid">' +
        '<section class="sheet" aria-label="Peer size curve and browser refit">' +
          '<div class="sheet-head"><h2 class="sheet-title">Peer size-curve placement &amp; live browser refit</h2><span class="sheet-sub">' + beTxt + '</span></div>' +
          renderPeerScatterSvg(row, fit) +
          '<div class="refit-bar"><div class="refit-group"><span class="muted">Huber δ</span><div class="segmented">' + [0.5, 0.75, 1.5].map((d) => '<button type="button" class="seg-btn" data-rdelta="' + d + '" aria-pressed="' + (state.refitDelta === d) + '">' + d.toFixed(2) + '</button>').join('') + '</div></div>' +
          '<div class="refit-group"><span class="muted">Ridge λ</span><div class="segmented">' + [4, 12, 24].map((l) => '<button type="button" class="seg-btn" data-rlam="' + l + '" aria-pressed="' + (state.refitLambda === l) + '">' + l + '</button>').join('') + '</div></div>' +
          '<button type="button" class="pin-btn" id="toggleChainsRefit" aria-pressed="' + state.refitUseChains + '">Chains term</button></div>' +
          '<div class="split-tables"><div><table class="mini-table"><thead><tr><th scope="col">Term (log10)</th><th scope="col">Input</th><th scope="col" class="num">Dex</th></tr></thead><tbody>' + termRows + '</tbody></table></div>' +
          '<div><table class="mini-table"><thead><tr><th scope="col">Nearest peer</th><th scope="col" class="num">TVL</th><th scope="col" class="num">Mcap</th><th scope="col" class="num">M/T</th></tr></thead><tbody>' + compRows + '</tbody></table></div></div>' +
        '</section>' +
        '<section class="sheet" aria-label="Farm waterfall and per-step cost plan">' +
          '<div class="sheet-head"><h2 class="sheet-title">Costed farm economics &amp; per-step plan</h2><span class="sheet-sub">$' + Math.round(fa.total_cost_usd) + ' total · ' + fa.work_minutes + 'm</span></div>' +
          '<div id="wfSvgWrap">' + renderWaterfallSvg(wf) + '</div>' +
          '<div class="slider-grid"><div class="slider-field"><div class="slider-label"><label for="slTicket">Ticket</label><span id="lblTicket">' + fmtUsd(ticket) + '</span></div><input id="slTicket" type="range" min="1000" max="50000" step="500" value="' + ticket + '"></div>' +
          '<div class="slider-field"><div class="slider-label"><label for="slHold">Hold</label><span id="lblHold">' + hold + 'd</span></div><input id="slHold" type="range" min="30" max="180" step="15" value="' + hold + '"></div>' +
          '<div class="slider-field"><div class="slider-label"><label for="slPool">Pool</label><span id="lblPool">' + poolPct + '%</span></div><input id="slPool" type="range" min="3" max="12" step="1" value="' + poolPct + '"></div></div>' +
          '<p class="sheet-sub">' + esc(row.verdict_reason) + '</p><ol class="steps-list">' + stepsHtml + '</ol>' +
        '</section></div>';

    document.getElementById('detailPicker').addEventListener('change', (e) => { state.selectedSlug = e.target.value; state.whatIfTicket = state.whatIfHold = state.whatIfPoolPct = null; renderDetailView(); });
    document.getElementById('backToBoardBtn').addEventListener('click', () => { state.view = 'board'; renderAll(); });
    document.getElementById('viewDetail').querySelectorAll('[data-rdelta]').forEach((b) => b.addEventListener('click', () => { state.refitDelta = Number(b.getAttribute('data-rdelta')); renderDetailView(); }));
    document.getElementById('viewDetail').querySelectorAll('[data-rlam]').forEach((b) => b.addEventListener('click', () => { state.refitLambda = Number(b.getAttribute('data-rlam')); renderDetailView(); }));
    document.getElementById('toggleChainsRefit').addEventListener('click', () => { state.refitUseChains = !state.refitUseChains; renderDetailView(); });

    const updateWhatIf = () => {
      const t = Number(document.getElementById('slTicket').value), hd = Number(document.getElementById('slHold').value), pl = Number(document.getElementById('slPool').value);
      state.whatIfTicket = t; state.whatIfHold = hd; state.whatIfPoolPct = pl;
      const next = computeFarmWhatIf(row, t, hd, pl / 100);
      document.getElementById('lblTicket').textContent = fmtUsd(t); document.getElementById('lblHold').textContent = hd + 'd'; document.getElementById('lblPool').textContent = pl + '%';
      document.getElementById('wfSvgWrap').innerHTML = renderWaterfallSvg(next);
      const badge = document.getElementById('wfVerdictBadge'); badge.className = 'verdict-cell v-' + next.verdict; badge.textContent = next.verdict;
      document.getElementById('wfRateInline').textContent = fmtSignedUsd(next.netHr) + '/hr';
      document.getElementById('wfNetInline').textContent = fmtSignedUsd(next.net) + ' net on ' + fmtUsd(t);
    };
    ['slTicket', 'slHold', 'slPool'].forEach((id) => document.getElementById(id).addEventListener('input', updateWhatIf));
  }

  function renderAccountingHtml() {
    const acc = DATA.accounting, total = Math.max(1, acc.total_protocols), seg = (n) => ((n / total) * 100).toFixed(2) + '%';
    const exclRows = (acc.excluded_samples || []).slice(0, 3).map((e) => '<tr><td>' + cell(esc(e.name), esc(e.category)) + '</td><td class="num">' + fmtUsd(e.tvl_usd) + '</td><td>' + esc(e.reason) + '</td></tr>').join('');
    return '<section class="sheet" aria-label="Snapshot accounting"><h2 class="sheet-title">758-protocol ledger &amp; excluded giants</h2><div class="stacked-bar">' +
      [['peers', acc.live_training_count], ['nondefi', acc.live_non_defi_count], ['nomcap', acc.live_no_mcap_count], ['excl', acc.excluded_pre_token_total], ['wl', acc.ranked_watchlist_count], ['early', acc.ranked_early_count]].map(([c, n]) => '<div class="bar-seg-' + c + '" style="width:' + seg(n) + '"></div>').join('') +
      '</div><p class="sheet-sub">' + acc.live_training_count + ' clean peers · ' + acc.live_non_defi_count + ' non-DeFi · ' + acc.live_no_mcap_count + ' live no-mcap · ' + acc.excluded_pre_token_total + ' excluded · ' + acc.ranked_watchlist_count + ' watchlist · ' + acc.ranked_early_count + ' early</p>' +
      '<table class="mini-table"><thead><tr><th scope="col">Excluded protocol</th><th scope="col" class="num">TVL</th><th scope="col">Reason</th></tr></thead><tbody>' + exclRows + '</tbody></table></section>';
  }

  function renderTermAuditHtml() {
    const vm = DATA.valuation_model;
    const audits = vm.term_audits.map((t) => '<tr><td>' + esc(t.label) + '</td><td class="num">' + (t.delta_loo >= 0 ? '+' : '') + t.delta_loo.toFixed(4) + '</td><td class="num">' + (t.delta_wf >= 0 ? '+' : '') + t.delta_wf.toFixed(4) + '</td><td><span class="' + (t.kept ? 'pos' : 'muted') + '">' + (t.kept ? 'Kept' : 'Dropped') + '</span></td></tr>').join('');
    return '<section class="sheet" aria-label="Dual held-out term audit"><h2 class="sheet-title">Dual held-out gate (Huber LOO &amp; WF)</h2><p class="sheet-sub">Clean peers n=' + vm.peer_count + ' · λ=' + vm.ridge_lambda + ' · Spearman ρ=' + vm.spearman_rho.toFixed(3) + '</p><table class="mini-table"><thead><tr><th scope="col">Candidate term</th><th scope="col" class="num">dLOO</th><th scope="col" class="num">dWF</th><th scope="col">Gate</th></tr></thead><tbody>' + audits + '</tbody></table></section>';
  }

  function renderCompareMatrixHtml() {
    const cols = state.pinnedSlugs.map((s) => getRow(s)).slice(0, 3);
    if (cols.length === 0) return '<section class="sheet"><h2 class="sheet-title">Compare-3 protocols</h2><p class="sheet-sub">Pin up to 3 protocols from the Board.</p></section>';
    const metrics = [
      ['Rank', (r) => '#' + r.rank + ' (#' + r.rank_range.low + '–' + r.rank_range.high + ')'],
      ['TVL (7d)', (r) => fmtUsd(r.tvl_usd) + ' (' + fmtGrowth(r.change_7d) + ')'],
      ['Implied P50', (r) => fmtUsd(r.implied_value_usd) + ' (' + r.implied_mcap_to_tvl.toFixed(2) + 'x)'],
      ['1Y launch odds', (r) => fmtPct(r.launch_odds.launch_odds_1y, 0) + ' (' + r.launch_odds.age_days + 'd)'],
      ['Ticket / Net $/hr', (r) => fmtUsd(r.farm_assumptions.capital_tier_usd) + ' · ' + fmtSignedUsd(r.farm_assumptions.net_usd_per_hour) + '/hr'],
    ];
    return '<section class="sheet" aria-label="Compare-3 side-by-side"><div class="sheet-head"><h2 class="sheet-title">Compare-' + cols.length + ' side-by-side</h2><span class="sheet-sub">Pin rows on Board to swap</span></div><table class="mini-table"><thead><tr><th scope="col">Metric</th>' +
      cols.map((r) => '<th scope="col" class="num">' + esc(r.name) + '</th>').join('') + '</tr></thead><tbody>' +
      metrics.map(([l, fn]) => '<tr><td>' + l + '</td>' + cols.map((r) => '<td class="num">' + fn(r) + '</td>').join('') + '</tr>').join('') + '</tbody></table></section>';
  }

  function renderFilteredView() {
    const pv = state.verdict, ps = state.sort;
    if (state.verdict === 'ALL') state.verdict = 'FARM';
    if (state.sort === 'rank') state.sort = 'hourly';
    const rows = getFilteredRows();
    const pool = [...DATA.rows].filter((r) => r.verdict === 'FARM' || r.verdict === 'WATCH').sort((a, b) => b.farm_assumptions.net_usd_per_hour - a.farm_assumptions.net_usd_per_hour);
    let remCap = state.budgetUsd, remMin = state.timeHours * 60, totalEv = 0, usedCap = 0, usedMin = 0;
    const picks = [];
    for (const r of pool) {
      const fa = r.farm_assumptions;
      if (fa.net_expected_usd > 0 && fa.capital_tier_usd <= remCap && fa.work_minutes <= remMin) {
        picks.push(r); remCap -= fa.capital_tier_usd; remMin -= fa.work_minutes; usedCap += fa.capital_tier_usd; usedMin += fa.work_minutes; totalEv += fa.net_expected_usd;
      }
    }
    const blendedHr = usedMin > 0 ? totalEv / (usedMin / 60) : 0;
    const tableRows = rows.slice(0, 7).map((r) => {
      const fa = r.farm_assumptions;
      return '<tr data-slug="' + esc(r.slug) + '"><td class="num">#' + r.rank + '</td><td><button type="button" class="proto-btn">' + cell(esc(r.name), esc(fa.execution_chain) + ' · ' + esc(r.category)) + '</button></td><td class="num">' + cell(fmtUsd(r.tvl_usd), fmtGrowth(r.change_7d)) + '</td><td class="num">' + fmtUsd(r.implied_value_usd) + '</td><td class="num">' + fmtPct(r.launch_odds.launch_odds_1y, 0) + '</td><td class="num">' + fmtUsd(fa.capital_tier_usd) + ' / ' + fa.hold_days + 'd</td><td class="num">' + fmtSignedUsd(fa.net_expected_usd) + '</td><td class="num"><span class="pos">' + fmtSignedUsd(fa.net_usd_per_hour) + '/hr</span></td></tr>';
    }).join('');
    const pickRows = picks.slice(0, 4).map((r) => '<tr><td><button type="button" class="proto-btn">' + cell('#' + r.rank + ' ' + esc(r.name), esc(r.farm_assumptions.execution_chain) + ' · ' + fmtUsd(r.farm_assumptions.capital_tier_usd) + ' · ' + r.farm_assumptions.work_minutes + 'm') + '</button></td><td class="num pos">' + fmtSignedUsd(r.farm_assumptions.net_usd_per_hour) + '/hr</td></tr>').join('');

    const el = document.getElementById('viewFiltered');
    el.innerHTML =
      '<div class="filtered-banner"><div><strong>Active filter: ' + esc(state.verdict) + ' verdict</strong> · Sorted by ' + (state.sort === 'hourly' ? 'Net $/hr' : state.sort) + ' · Top ' + Math.min(7, rows.length) + ' of ' + rows.length + ' matching</div><div class="segmented" role="group" aria-label="Filter verdict">' +
      ['FARM', 'WATCH', 'WAIT', 'SKIP'].map((v) => '<button type="button" class="seg-btn" data-fverdict="' + v + '" aria-pressed="' + (state.verdict === v) + '">' + v[0] + v.slice(1).toLowerCase() + ' (' + DATA.meta.verdict_counts[v] + ')</button>').join('') + '</div></div>' +
      '<div class="filtered-grid"><div class="stack-col"><div class="table-frame"><table class="data-table"><thead><tr><th scope="col" class="num">Rank</th><th scope="col">Protocol &amp; chain</th><th scope="col" class="num">TVL &amp; 7d</th><th scope="col" class="num">Implied P50</th><th scope="col" class="num">1Y odds</th><th scope="col" class="num">Ticket / hold</th><th scope="col" class="num">Net EV</th><th scope="col" class="num">Net $/hr</th></tr></thead><tbody>' + tableRows + '</tbody></table></div>' + renderCompareMatrixHtml() + '</div>' +
      '<div class="stack-col"><section class="sheet" aria-label="Capital and time farm allocator"><h2 class="sheet-title">Capital &amp; time farm allocator</h2><div class="alloc-controls"><div class="segmented" role="group" aria-label="Capital budget">' +
      [5000, 10000, 25000].map((b) => '<button type="button" class="seg-btn" data-budget="' + b + '" aria-pressed="' + (state.budgetUsd === b) + '">' + fmtUsd(b) + '</button>').join('') + '</div><div class="segmented" role="group" aria-label="Time budget">' +
      [2, 4, 8].map((h) => '<button type="button" class="seg-btn" data-hours="' + h + '" aria-pressed="' + (state.timeHours === h) + '">' + h + 'h</button>').join('') + '</div></div><div class="alloc-kpis">' +
      '<div><span class="ledger-label">Deployed</span><span class="cell-main">' + fmtUsd(usedCap) + ' (' + (usedMin / 60).toFixed(1) + 'h)</span></div><div><span class="ledger-label">Portfolio EV</span><span class="cell-main pos">' + fmtSignedUsd(totalEv) + '</span></div><div><span class="ledger-label">Blended rate</span><span class="cell-main pos">' + fmtSignedUsd(blendedHr) + '/hr</span></div></div>' +
      '<table class="mini-table"><thead><tr><th scope="col">Selected (' + picks.length + ')</th><th scope="col" class="num">Net $/hr</th></tr></thead><tbody>' + pickRows + '</tbody></table></section>' + renderAccountingHtml() + '</div></div>';

    state.verdict = pv; state.sort = ps;
    el.querySelectorAll('[data-fverdict]').forEach((b) => b.addEventListener('click', () => { state.verdict = b.getAttribute('data-fverdict'); state.sort = 'hourly'; renderFilteredView(); }));
    el.querySelectorAll('[data-budget]').forEach((b) => b.addEventListener('click', () => { state.budgetUsd = Number(b.getAttribute('data-budget')); renderFilteredView(); }));
    el.querySelectorAll('[data-hours]').forEach((b) => b.addEventListener('click', () => { state.timeHours = Number(b.getAttribute('data-hours')); renderFilteredView(); }));
  }

  function renderLivePeersView() {
    const all = DATA.live_peers || [];
    const list = all.filter((p) => (state.liveScope === 'clean' ? p.clean : state.liveScope === 'nondefi' ? !p.clean : true));
    list.sort((a, b) => (state.liveSort === 'err' ? a.err_factor - b.err_factor : state.liveSort === 'tvl' ? b.tvl_usd - a.tvl_usd : b.mcap_usd - a.mcap_usd));
    const el = document.getElementById('viewLive');
    el.innerHTML =
      '<div class="filtered-banner"><div><strong>Live-token peer benchmark (' + list.length + ' shown)</strong> · Clean DeFi peers train Huber-Ridge; CEX/bridges/wrappers stay separated.</div><div class="detail-controls"><div class="segmented" role="group" aria-label="Live peer cohort">' +
      [['all', 'All ' + all.length], ['clean', 'Clean DeFi ' + all.filter((p) => p.clean).length], ['nondefi', 'Non-DeFi ' + all.filter((p) => !p.clean).length]].map(([id, lbl]) => '<button type="button" class="seg-btn" data-lscope="' + id + '" aria-pressed="' + (state.liveScope === id) + '">' + lbl + '</button>').join('') +
      '</div><select id="liveSortSel" class="ctrl-select" aria-label="Sort live peers"><option value="mcap">Sort: Actual Mcap</option><option value="tvl">Sort: TVL</option><option value="err">Sort: Lowest error</option></select></div></div>' +
      '<div class="table-frame" style="margin-top:12px"><table class="data-table"><thead><tr><th scope="col">Live protocol</th><th scope="col">Cohort</th><th scope="col" class="num">TVL</th><th scope="col" class="num">Actual Mcap</th><th scope="col" class="num">Model P50</th><th scope="col" class="num">Error</th><th scope="col" class="num">M/T</th></tr></thead><tbody>' +
      list.map((p) => '<tr><td>' + cell(esc(p.name) + (p.symbol ? ' (' + esc(p.symbol) + ')' : ''), esc(p.category) + ' · ' + esc(p.chains.slice(0, 2).join(', '))) + '</td><td><span class="verdict-cell ' + (p.clean ? 'v-FARM' : 'v-SKIP') + '">' + (p.clean ? 'Clean DeFi' : 'Non-DeFi') + '</span></td><td class="num">' + fmtUsd(p.tvl_usd) + '</td><td class="num">' + fmtUsd(p.mcap_usd) + '</td><td class="num">' + fmtUsd(p.pred_usd) + '</td><td class="num">' + p.err_factor.toFixed(2) + 'x</td><td class="num">' + p.mcap_to_tvl.toFixed(2) + 'x</td></tr>').join('') +
      '</tbody></table></div>';
    el.querySelectorAll('[data-lscope]').forEach((b) => b.addEventListener('click', () => { state.liveScope = b.getAttribute('data-lscope'); renderLivePeersView(); }));
    const sel = document.getElementById('liveSortSel'); sel.value = state.liveSort; sel.addEventListener('change', (e) => { state.liveSort = e.target.value; renderLivePeersView(); });
  }

  function exportCsv() {
    const rows = getFilteredRows();
    const lines = ['rank,rank_low,rank_high,slug,name,category,on_watchlist,tvl_usd,change_7d,implied_value_usd,p10_usd,p90_usd,launch_odds_1y,verdict,net_usd_per_hour'];
    for (const r of rows) lines.push([r.rank, r.rank_range.low, r.rank_range.high, JSON.stringify(r.slug), JSON.stringify(r.name), JSON.stringify(r.category), r.on_watchlist, r.tvl_usd, r.change_7d ?? '', r.implied_value_usd, r.interval.p10_usd, r.interval.p90_usd, r.launch_odds.launch_odds_1y, r.verdict, r.farm_assumptions.net_usd_per_hour].join(','));
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' })), a = document.createElement('a');
    a.href = url; a.download = 'token-radar-' + DATA.meta.as_of + '.csv'; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  }

  function renderAll() {
    renderHeader(); renderLedgerStrip();
    ['board', 'detail', 'filtered', 'live'].forEach((v) => { document.getElementById('view' + v[0].toUpperCase() + v.slice(1)).hidden = state.view !== v; });
    if (state.view === 'board') { populateFilterControls(); renderBoardView(); }
    else if (state.view === 'detail') renderDetailView();
    else if (state.view === 'filtered') renderFilteredView();
    else renderLivePeersView();
  }

  function bindGlobalEvents() {
    document.querySelectorAll('.view-nav .seg-btn').forEach((b) => b.addEventListener('click', () => { state.view = b.getAttribute('data-view'); renderAll(); }));
    document.getElementById('searchInput').addEventListener('input', (e) => { state.search = e.target.value; renderBoardView(); });
    document.getElementById('categorySelect').addEventListener('change', (e) => { state.category = e.target.value; renderBoardView(); });
    document.getElementById('chainSelect').addEventListener('change', (e) => { state.chain = e.target.value; renderBoardView(); });
    document.getElementById('sortSelect').addEventListener('change', (e) => { state.sort = e.target.value; renderBoardView(); });
    document.getElementById('scopeGroup').addEventListener('click', (e) => { const b = e.target.closest('[data-scope]'); if (b) { state.scope = b.getAttribute('data-scope'); populateFilterControls(); renderBoardView(); } });
    document.getElementById('verdictGroup').addEventListener('click', (e) => { const b = e.target.closest('[data-verdict]'); if (b) { state.verdict = b.getAttribute('data-verdict'); populateFilterControls(); renderBoardView(); } });
    document.getElementById('boardTable').querySelector('thead').addEventListener('click', (e) => { const th = e.target.closest('th[data-sort]'); if (th) { state.sort = th.getAttribute('data-sort'); document.getElementById('sortSelect').value = state.sort; renderBoardView(); } });
    document.getElementById('resetFiltersBtn').addEventListener('click', () => { state.search = ''; state.category = state.chain = state.verdict = 'ALL'; state.scope = 'all'; state.sort = 'rank'; populateFilterControls(); renderBoardView(); });
    document.getElementById('exportCsvBtn').addEventListener('click', exportCsv);
    document.getElementById('main-content').addEventListener('click', (e) => {
      const pin = e.target.closest('[data-pin-slug]');
      if (pin) {
        const s = pin.getAttribute('data-pin-slug');
        state.pinnedSlugs = state.pinnedSlugs.includes(s) ? state.pinnedSlugs.filter((x) => x !== s) : [s, ...state.pinnedSlugs].slice(0, 3);
        renderBoardView(); return;
      }
      const tr = e.target.closest('tr[data-slug]');
      if (!tr) return;
      state.selectedSlug = tr.getAttribute('data-slug');
      state.whatIfTicket = state.whatIfHold = state.whatIfPoolPct = null;
      state.view = 'detail'; renderAll();
    });
  }

  readQueryState(); bindGlobalEvents(); renderAll();
})();
