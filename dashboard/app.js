(function () {
  'use strict';

  const DATA = window.__TOKEN_RADAR__;
  if (!DATA || !Array.isArray(DATA.rows)) {
    const wb = document.getElementById('workbench');
    if (wb) wb.innerHTML = '<div class="empty-state">Missing data.js payload. Run main.ts to generate /output/data.js.</div>';
    return;
  }

  const state = {
    search: '',
    category: 'ALL',
    chain: 'ALL',
    scope: 'all',
    verdict: 'ALL',
    sort: 'rank',
    selectedSlug: DATA.rows[0] ? DATA.rows[0].slug : '',
    budgetUsd: 10000,
    timeHours: 4,
  };

  function readQueryState() {
    const params = new URLSearchParams(window.location.search);
    if (params.has('q')) state.search = params.get('q') || '';
    if (params.has('cat')) state.category = params.get('cat') || 'ALL';
    if (params.has('chain')) state.chain = params.get('chain') || 'ALL';
    if (params.has('scope')) state.scope = params.get('scope') || 'all';
    if (params.has('verdict')) state.verdict = (params.get('verdict') || 'ALL').toUpperCase();
    if (params.has('sort')) state.sort = params.get('sort') || 'rank';
    if (params.has('slug')) state.selectedSlug = params.get('slug') || state.selectedSlug;
    if (params.has('budget')) state.budgetUsd = Number(params.get('budget')) || state.budgetUsd;
    if (params.has('hours')) state.timeHours = Number(params.get('hours')) || state.timeHours;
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
    return (p * 100).toFixed(digits === undefined ? 1 : digits) + '%';
  }

  function fmtGrowth(g) {
    if (g === null || g === undefined) return 'n/a';
    return (g >= 0 ? '+' : '') + g.toFixed(1) + '%';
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
      if (state.sort === 'odds') return b.launch_odds.launch_odds_1y - a.launch_odds.launch_odds_1y || a.rank - b.rank;
      if (state.sort === 'tvl') return b.tvl_usd - a.tvl_usd || a.rank - b.rank;
      if (state.sort === 'growth') return (b.change_7d ?? -9999) - (a.change_7d ?? -9999) || a.rank - b.rank;
      return a.rank - b.rank;
    });

    return list;
  }

  function renderHeader() {
    const acc = DATA.accounting;
    const cov = DATA.coverage;
    const sub = document.getElementById('metaSubtitle');
    sub.textContent =
      'Sealed DefiLlama snapshot as of ' +
      DATA.meta.as_of +
      ' · Watchlist floor ' +
      fmtUsd(DATA.meta.floor_usd) +
      ' · 100% offline deterministic model';

    const badges = document.getElementById('topbarBadges');
    badges.innerHTML =
      '<span class="top-pill accent">Watchlist ' + cov.watchlist_covered + '/' + cov.watchlist_total + ' (100%)</span>' +
      '<span class="top-pill">' + acc.total_protocols + '/' + acc.total_protocols + ' Accounted</span>' +
      '<span class="top-pill">FARM ' + DATA.meta.verdict_counts.FARM + ' · WATCH ' + DATA.meta.verdict_counts.WATCH + ' · SKIP ' + DATA.meta.verdict_counts.SKIP + '</span>';
  }

  function renderIntegrityStrip() {
    const acc = DATA.accounting;
    const val = DATA.valuation_model;
    const lm = DATA.launch_model;
    const rh = DATA.range_honesty;
    const el = document.getElementById('integrityStrip');

    el.innerHTML =
      '<div class="kpi-cell emerald">' +
        '<div class="kpi-label">Snapshot Accounting (100%)</div>' +
        '<div class="kpi-val">' + acc.total_protocols + ' -> ' + acc.ranked_board_total + ' Ranked</div>' +
        '<div class="kpi-sub">' + acc.live_training_count + ' peers · ' + acc.live_no_mcap_count + ' live no-mcap · ' + acc.excluded_pre_token_total + ' excl</div>' +
      '</div>' +
      '<div class="kpi-cell">' +
        '<div class="kpi-label">Valuation Dual Held-Out</div>' +
        '<div class="kpi-val">LOO ' + val.final_loo_rmse.toFixed(3) + ' / WF ' + val.final_wf_rmse.toFixed(3) + ' dex</div>' +
        '<div class="kpi-sub">' + val.kept_terms.length + '/5 terms kept (' + esc(val.kept_terms.join(', ')) + '); 4 dropped</div>' +
      '</div>' +
      '<div class="kpi-cell">' +
        '<div class="kpi-label">Launch Odds Dual Held-Out</div>' +
        '<div class="kpi-val">LOO ' + lm.final_loo_brier.toFixed(3) + ' / WF ' + lm.final_wf_brier.toFixed(3) + ' Brier</div>' +
        '<div class="kpi-sub">' + lm.kept_terms.length + '/4 terms kept (' + esc(lm.kept_terms.join(', ')) + '); n=' + lm.dated_protocol_count + '</div>' +
      '</div>' +
      '<div class="kpi-cell">' +
        '<div class="kpi-label">90% Interval Range Honesty</div>' +
        '<div class="kpi-val">LOO ' + fmtPct(rh.loo_empirical_coverage) + ' / WF ' + fmtPct(rh.wf_empirical_coverage) + '</div>' +
        '<div class="kpi-sub">Band [' + rh.residual_q05_dex.toFixed(2) + ', +' + rh.residual_q95_dex.toFixed(2) + '] dex (' + rh.p90_band_multiple + 'x)</div>' +
      '</div>' +
      '<div class="kpi-cell emerald">' +
        '<div class="kpi-label">Costed Farm Verdicts ($/hr)</div>' +
        '<div class="kpi-val">' + DATA.meta.verdict_counts.FARM + ' FARM · ' + DATA.meta.verdict_counts.WATCH + ' WATCH</div>' +
        '<div class="kpi-sub">' + DATA.meta.verdict_counts.SKIP + ' SKIP after TVL dilution, gas &amp; carry drag</div>' +
      '</div>';
  }

  function initFilterOptions() {
    const catSel = document.getElementById('categorySelect');
    catSel.innerHTML =
      '<option value="ALL">All Categories (' + DATA.meta.categories.length + ')</option>' +
      DATA.meta.categories.map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('');
    catSel.value = state.category;

    const chainSel = document.getElementById('chainSelect');
    chainSel.innerHTML =
      '<option value="ALL">All Chains (' + DATA.meta.chains.length + ')</option>' +
      DATA.meta.chains.slice(0, 35).map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('');
    chainSel.value = state.chain;

    const searchInput = document.getElementById('searchInput');
    searchInput.value = state.search;
    const sortSelect = document.getElementById('sortSelect');
    sortSelect.value = state.sort;

    searchInput.addEventListener('input', () => {
      state.search = searchInput.value;
      renderAll();
    });
    sortSelect.addEventListener('change', () => {
      state.sort = sortSelect.value;
      renderAll();
    });
    catSel.addEventListener('change', () => {
      state.category = catSel.value;
      renderAll();
    });
    chainSel.addEventListener('change', () => {
      state.chain = chainSel.value;
      renderAll();
    });
    document.getElementById('resetFiltersBtn').addEventListener('click', () => {
      state.search = '';
      state.category = 'ALL';
      state.chain = 'ALL';
      state.scope = 'all';
      state.verdict = 'ALL';
      state.sort = 'rank';
      searchInput.value = '';
      catSel.value = 'ALL';
      chainSel.value = 'ALL';
      sortSelect.value = 'rank';
      renderAll();
    });
  }

  function renderFilterPills() {
    const scopeGroup = document.getElementById('scopeGroup');
    const scopes = [
      { id: 'all', label: 'All ' + DATA.rows.length },
      { id: 'watchlist', label: 'WL ' + DATA.accounting.ranked_watchlist_count },
      { id: 'early', label: 'Early ' + DATA.accounting.ranked_early_count },
    ];
    scopeGroup.innerHTML = scopes
      .map(
        (s) =>
          '<button type="button" class="seg-btn' +
          (state.scope === s.id ? ' active' : '') +
          '" data-scope="' + s.id + '">' + s.label + '</button>',
      )
      .join('');
    scopeGroup.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.scope = btn.getAttribute('data-scope');
        renderAll();
      });
    });

    const verdictGroup = document.getElementById('verdictGroup');
    const verdicts = [
      { id: 'ALL', label: 'All', cls: '' },
      { id: 'FARM', label: 'FARM', cls: 'v-farm' },
      { id: 'WATCH', label: 'WATCH', cls: 'v-watch' },
      { id: 'SKIP', label: 'SKIP', cls: 'v-skip' },
    ];
    verdictGroup.innerHTML = verdicts
      .map(
        (v) =>
          '<button type="button" class="seg-btn ' + v.cls +
          (state.verdict === v.id ? ' active' : '') +
          '" data-verdict="' + v.id + '">' + v.label + '</button>',
      )
      .join('');
    verdictGroup.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.verdict = btn.getAttribute('data-verdict');
        renderAll();
      });
    });
  }

  function renderBoard(filtered) {
    const pill = document.getElementById('boardCountPill');
    pill.textContent = filtered.length + ' / ' + DATA.rows.length;

    const tbody = document.getElementById('boardBody');
    if (filtered.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-state">No protocols match current filters. Click Reset to view all ' + DATA.rows.length + ' rows.</td></tr>';
      return;
    }

    if (!filtered.some((r) => r.slug === state.selectedSlug)) {
      state.selectedSlug = filtered[0].slug;
    }

    tbody.innerHTML = filtered
      .map((r) => {
        const active = r.slug === state.selectedSlug;
        const hr = r.farm_assumptions.net_usd_per_hour;
        const hrCls = hr >= 25 ? 'pos' : hr < 0 ? 'neg' : '';
        const wlTag = r.on_watchlist ? '<span class="wl-tag">WL</span>' : '';
        const chainTag = r.chains.length > 1 ? r.farm_assumptions.execution_chain + ' +' + (r.chains.length - 1) : r.farm_assumptions.execution_chain;
        return (
          '<tr class="board-row' + (active ? ' active' : '') + '" data-slug="' + esc(r.slug) + '">' +
            '<td class="td-rank">' + r.rank + '</td>' +
            '<td>' +
              '<div class="proto-name">' + wlTag + '<span>' + esc(r.name) + '</span></div>' +
              '<div class="proto-meta">' + esc(r.category) + ' · ' + esc(chainTag) + ' · TVL ' + fmtUsd(r.tvl_usd) + '</div>' +
            '</td>' +
            '<td class="td-num">' + fmtUsd(r.implied_value_usd) + '</td>' +
            '<td class="td-num">' + Math.round(r.launch_odds.launch_odds_1y * 100) + '%</td>' +
            '<td class="td-num ' + hrCls + '">' + fmtSignedUsd(hr) + '/h</td>' +
            '<td style="text-align:center"><span class="verdict-pill verdict-' + r.verdict + '">' + r.verdict + '</span></td>' +
          '</tr>'
        );
      })
      .join('');

    tbody.querySelectorAll('tr.board-row').forEach((tr) => {
      tr.addEventListener('click', () => {
        state.selectedSlug = tr.getAttribute('data-slug');
        renderAll(false);
      });
    });

    const activeRow = tbody.querySelector('tr.board-row.active');
    if (activeRow) {
      activeRow.scrollIntoView({ block: 'nearest' });
    }
  }

  function renderDossier(row) {
    const panel = document.getElementById('dossierPanel');
    if (!row) {
      panel.innerHTML = '<div class="empty-state">Select a protocol from the ranked board to inspect its valuation dossier and costed farm plan.</div>';
      return;
    }

    const a = row.farm_assumptions;
    const lo = row.launch_odds;
    const iv = row.interval;

    // Log-scale interval visualization across global board P05..P95 range
    const minLog = Math.log10(150000);
    const maxLog = Math.log10(4000000000);
    const posPct = (val) => {
      const p = ((Math.log10(Math.max(1, val)) - minLog) / (maxLog - minLog)) * 100;
      return Math.max(2, Math.min(98, p));
    };
    const leftP = posPct(iv.p05_usd);
    const midP = posPct(iv.p50_usd);
    const rightP = posPct(iv.p95_usd);

    const hrColor = a.net_usd_per_hour >= 25 ? 'var(--emerald)' : a.net_usd_per_hour < 0 ? 'var(--red)' : 'var(--amber)';
    const chainPreview = row.chains.slice(0, 6).join(', ') + (row.chains.length > 6 ? ' +' + (row.chains.length - 6) + ' more' : '');

    const termRows = row.term_contributions
      .map((t) => {
        const badge = t.kept ? '<span class="tag-kept">KEPT</span>' : '<span class="tag-drop">DROP</span>';
        const contrib = t.kept ? (t.log10_contribution >= 0 ? '+' : '') + t.log10_contribution.toFixed(3) : '0.000';
        return (
          '<tr>' +
            '<td>' + esc(t.label) + ' ' + badge + '</td>' +
            '<td class="num">' + esc(t.raw_value.replace(/^log10\(.*?\)\s*=\s*/, '')) + '</td>' +
            '<td class="num">' + contrib + '</td>' +
          '</tr>'
        );
      })
      .join('');

    const compRows = row.peer_comps
      .map(
        (c) =>
          '<tr>' +
            '<td><strong>' + esc(c.name) + '</strong>' + (c.symbol ? ' <span style="color:var(--ink-light)">(' + esc(c.symbol) + ')</span>' : '') +
              '<div style="font-size:9.5px;color:var(--ink-light)">' + esc(c.category) + (c.same_category ? ' · same cat' : ' · TVL peer') + '</div></td>' +
            '<td class="num">' + fmtUsd(c.tvl_usd) + '</td>' +
            '<td class="num">' + fmtUsd(c.mcap_usd) + '</td>' +
            '<td class="num">' + c.mcap_to_tvl.toFixed(2) + 'x</td>' +
          '</tr>',
      )
      .join('');

    panel.innerHTML =
      '<div class="dossier-head">' +
        '<div>' +
          '<div class="dossier-title-row">' +
            '<span class="rank-badge">#' + row.rank + '</span>' +
            '<h2 class="dossier-title">' + esc(row.name) + '</h2>' +
            '<span class="scope-badge">' + (row.on_watchlist ? 'House Watchlist' : 'Early Pre-Token') + '</span>' +
          '</div>' +
          '<div class="dossier-sub">' +
            '<span><strong>Slug:</strong> ' + esc(row.slug) + '</span>' +
            '<span><strong>Category:</strong> ' + esc(row.category) + '</span>' +
            '<span><strong>Listed:</strong> ' + esc(row.listed_at || 'Undated') + ' (' + lo.age_days + 'd)</span>' +
            '<span><strong>7d TVL:</strong> ' + fmtGrowth(row.change_7d) + '</span>' +
          '</div>' +
          '<div class="dossier-sub"><span><strong>Chains (' + row.chains.length + '):</strong> ' + esc(chainPreview) + '</span></div>' +
        '</div>' +
        '<div class="verdict-hero">' +
          '<span class="verdict-pill verdict-' + row.verdict + '">' + row.verdict + '</span>' +
          '<div class="verdict-hr" style="color:' + hrColor + '">' + fmtSignedUsd(a.net_usd_per_hour) + '/hr</div>' +
        '</div>' +
      '</div>' +

      '<div class="dossier-kpis">' +
        '<div class="d-kpi">' +
          '<div class="d-kpi-lbl">Implied Value (P50)</div>' +
          '<div class="d-kpi-val">' + fmtUsd(iv.p50_usd) + '</div>' +
          '<div class="d-kpi-sub">' + row.implied_mcap_to_tvl.toFixed(2) + 'x TVL (' + fmtUsd(row.tvl_usd) + ')</div>' +
        '</div>' +
        '<div class="d-kpi">' +
          '<div class="d-kpi-lbl">90% Honest Range</div>' +
          '<div class="d-kpi-val">' + fmtUsd(iv.p05_usd) + '–' + fmtUsd(iv.p95_usd) + '</div>' +
          '<div class="d-kpi-sub">' + iv.spread_multiple + 'x P95/P05 peer width</div>' +
        '</div>' +
        '<div class="d-kpi">' +
          '<div class="d-kpi-lbl">1Y Peer Launch Odds</div>' +
          '<div class="d-kpi-val">' + Math.round(lo.launch_odds_1y * 100) + '%</div>' +
          '<div class="d-kpi-sub">Cohort ' + esc(lo.cohort_label) + ' · S=' + Math.round(lo.survival_now * 100) + '%->' + Math.round(lo.survival_plus_1y * 100) + '%</div>' +
        '</div>' +
        '<div class="d-kpi">' +
          '<div class="d-kpi-lbl">Net Farm EV (P50)</div>' +
          '<div class="d-kpi-val" style="color:' + hrColor + '">' + fmtSignedUsd(a.net_expected_usd) + '</div>' +
          '<div class="d-kpi-sub">Gross ' + fmtUsd(a.gross_expected_usd) + ' · Cost ' + fmtUsd(a.total_cost_usd) + '</div>' +
        '</div>' +
      '</div>' +

      '<div class="range-box">' +
        '<div class="range-top">' +
          '<span>Range Honesty (Log10 Implied Valuation Band)</span>' +
          '<span>P05 ' + fmtUsd(iv.p05_usd) + ' · P50 ' + fmtUsd(iv.p50_usd) + ' · P95 ' + fmtUsd(iv.p95_usd) + '</span>' +
        '</div>' +
        '<div class="range-track">' +
          '<div class="range-band" style="left:' + leftP.toFixed(1) + '%;width:' + Math.max(4, rightP - leftP).toFixed(1) + '%"></div>' +
          '<div class="range-dot" style="left:' + midP.toFixed(1) + '%"></div>' +
        '</div>' +
        '<div class="range-foot"><span>$150k</span><span class="range-note">' + esc(lo.note) + '</span><span>$4.0B</span></div>' +
      '</div>' +

      '<div class="split-grid">' +
        '<div class="sub-card">' +
          '<h3>Held-Out Model Term Breakdown</h3>' +
          '<table class="mini-table">' +
            '<thead><tr><th>Term</th><th class="num">Input</th><th class="num">Log10</th></tr></thead>' +
            '<tbody>' + termRows + '</tbody>' +
          '</table>' +
        '</div>' +
        '<div class="sub-card">' +
          '<h3>Live-Token Peer Comps (n=128)</h3>' +
          '<table class="mini-table">' +
            '<thead><tr><th>Peer</th><th class="num">TVL</th><th class="num">Mcap</th><th class="num">M/T</th></tr></thead>' +
            '<tbody>' + compRows + '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>' +

      '<div class="farm-card">' +
        '<div class="farm-card-head">' +
          '<h3>Costed Farm Plan &amp; Execution Steps</h3>' +
          '<span style="font-size:10.5px;color:var(--ink-muted)">70% linear TVL + 30% sqrt-tiered · ' + Math.round(a.airdrop_pool_share * 100) + '% pool · ' + a.season_days + 'd season</span>' +
        '</div>' +
        '<div class="farm-reason"><strong>' + row.verdict + ':</strong> ' + esc(row.verdict_reason) + '</div>' +
        '<div class="assumption-strip">' +
          '<div class="asmp-box"><div class="asmp-k">Chain</div><div class="asmp-v">' + esc(a.execution_chain) + '</div></div>' +
          '<div class="asmp-box"><div class="asmp-k">Ticket</div><div class="asmp-v">' + fmtUsd(a.capital_tier_usd) + '</div></div>' +
          '<div class="asmp-box"><div class="asmp-k">Hold / Work</div><div class="asmp-v">' + a.hold_days + 'd / ' + a.work_minutes + 'm</div></div>' +
          '<div class="asmp-box"><div class="asmp-k">Gas + Carry</div><div class="asmp-v">$' + a.gas_cost_usd + ' + $' + Math.round(a.opportunity_cost_usd) + '</div></div>' +
          '<div class="asmp-box"><div class="asmp-k">P50 / P95 EV</div><div class="asmp-v">' + fmtUsd(a.gross_expected_usd) + ' / ' + fmtUsd(a.p95_upside_usd) + '</div></div>' +
          '<div class="asmp-box"><div class="asmp-k">Net $/hr</div><div class="asmp-v" style="color:' + hrColor + '">' + fmtSignedUsd(a.net_usd_per_hour) + '</div></div>' +
        '</div>' +
        '<ol class="steps-list">' +
          row.farm_steps.map((s) => '<li>' + esc(s) + '</li>').join('') +
        '</ol>' +
      '</div>';
  }

  function renderAuditCard(activeRow) {
    const val = DATA.valuation_model;
    const lm = DATA.launch_model;
    const rh = DATA.range_honesty;
    const card = document.getElementById('auditCard');

    const valAuditRows = val.term_audits
      .map(
        (t) =>
          '<tr>' +
            '<td>' + esc(t.label) + '</td>' +
            '<td class="num">' + (t.delta_loo >= 0 ? '+' : '') + t.delta_loo.toFixed(4) + '</td>' +
            '<td class="num">' + (t.delta_wf >= 0 ? '+' : '') + t.delta_wf.toFixed(4) + '</td>' +
            '<td style="text-align:right">' + (t.kept ? '<span class="tag-kept">KEPT</span>' : '<span class="tag-drop">DROP</span>') + '</td>' +
          '</tr>',
      )
      .join('');

    const lmKept = lm.term_audits.filter((t) => t.kept).map((t) => t.label).join(', ');
    const lmDrop = lm.term_audits.filter((t) => !t.kept).map((t) => t.label).join(', ');

    // Peer survivor curve SVG
    const cohorts = lm.survivor_curve.cohorts;
    const W = 330;
    const H = 74;
    const padL = 24;
    const padR = 10;
    const padT = 8;
    const padB = 18;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const pts = cohorts.map((c, i) => {
      const x = padL + (i / (cohorts.length - 1)) * plotW;
      const y = padT + (1 - c.monotone_survival) * plotH;
      return { x, y, c };
    });
    const pathD = pts.map((p, i) => (i === 0 ? 'M' : 'L') + p.x.toFixed(1) + ',' + p.y.toFixed(1)).join(' ');
    const areaD = pathD + ' L' + pts[pts.length - 1].x.toFixed(1) + ',' + (padT + plotH) + ' L' + pts[0].x.toFixed(1) + ',' + (padT + plotH) + ' Z';
    const activeCohortLabel = activeRow ? activeRow.launch_odds.cohort_label : '';

    const svgDots = pts
      .map((p) => {
        const isCur = p.c.label === activeCohortLabel;
        return (
          '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="' + (isCur ? 4.5 : 2.8) + '" fill="' + (isCur ? '#0b6b4f' : '#0f2744') + '" stroke="#fff" stroke-width="1.2" />' +
          '<text x="' + p.x.toFixed(1) + '" y="' + (H - 4) + '" text-anchor="middle" font-size="8.5" fill="#526170">' + esc(p.c.label) + '</text>'
        );
      })
      .join('');

    card.innerHTML =
      '<div class="card-head">' +
        '<h3 class="card-title">Dual Held-Out Validation &amp; Survivor Curve</h3>' +
        '<span class="tag-kept">2x BLIND</span>' +
      '</div>' +
      '<table class="mini-table">' +
        '<thead><tr><th>Valuation Term</th><th class="num">dLOO</th><th class="num">dWF</th><th class="num">Gate</th></tr></thead>' +
        '<tbody>' + valAuditRows + '</tbody>' +
      '</table>' +
      '<div class="card-note">' +
        '<strong>Launch Odds (n=' + lm.dated_protocol_count + '):</strong> Kept ' + esc(lmKept) + ' (Brier ' + lm.baseline_loo_brier.toFixed(3) + '->' + lm.final_loo_brier.toFixed(3) + '); dropped ' + esc(lmDrop) + '.<br>' +
        '<strong>Range Honesty:</strong> Nominal 90% band hits <strong>' + fmtPct(rh.loo_empirical_coverage) + ' LOO</strong> / <strong>' + fmtPct(rh.wf_empirical_coverage) + ' WF</strong>.' +
      '</div>' +
      '<svg class="survivor-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Peer pre-token survival curve">' +
        '<line x1="' + padL + '" y1="' + padT + '" x2="' + (W - padR) + '" y2="' + padT + '" stroke="#e5e0d6" stroke-dasharray="2,2" />' +
        '<line x1="' + padL + '" y1="' + (padT + plotH / 2) + '" x2="' + (W - padR) + '" y2="' + (padT + plotH / 2) + '" stroke="#e5e0d6" stroke-dasharray="2,2" />' +
        '<text x="2" y="' + (padT + 4) + '" font-size="8" fill="#6d7b89">100%</text>' +
        '<text x="6" y="' + (padT + plotH / 2 + 3) + '" font-size="8" fill="#6d7b89">50%</text>' +
        '<path d="' + areaD + '" fill="rgba(11,110,104,0.12)" />' +
        '<path d="' + pathD + '" fill="none" stroke="#0b6e68" stroke-width="2" />' +
        svgDots +
      '</svg>';
  }

  function renderFunnelCard() {
    const acc = DATA.accounting;
    const cov = DATA.coverage;
    const card = document.getElementById('funnelCard');
    const t = acc.total_protocols;
    const pctW = (n) => ((n / t) * 100).toFixed(2) + '%';

    card.innerHTML =
      '<div class="card-head">' +
        '<h3 class="card-title">Full Snapshot Accounting (' + t + ' / ' + t + ')</h3>' +
        '<span class="tag-kept">WL ' + cov.watchlist_covered + '/' + cov.watchlist_total + '</span>' +
      '</div>' +
      '<div class="cov-bar-wrap" title="Every protocol in snapshot accounted for">' +
        '<div class="seg-live" style="width:' + pctW(acc.live_training_count) + '"></div>' +
        '<div class="seg-nomcap" style="width:' + pctW(acc.live_no_mcap_count) + '"></div>' +
        '<div class="seg-excl" style="width:' + pctW(acc.excluded_pre_token_total) + '"></div>' +
        '<div class="seg-wl" style="width:' + pctW(acc.ranked_watchlist_count) + '"></div>' +
        '<div class="seg-early" style="width:' + pctW(acc.ranked_early_count) + '"></div>' +
      '</div>' +
      '<div class="funnel-rows">' +
        '<div class="funnel-row"><span class="funnel-lbl"><span class="funnel-dot seg-live"></span>Live-token valuation peers</span><span class="funnel-num">' + acc.live_training_count + '</span></div>' +
        '<div class="funnel-row"><span class="funnel-lbl"><span class="funnel-dot seg-nomcap"></span>Live token (no reported mcap)</span><span class="funnel-num">' + acc.live_no_mcap_count + '</span></div>' +
        '<div class="funnel-row"><span class="funnel-lbl"><span class="funnel-dot seg-excl"></span>Excluded (' + acc.excluded_category_count + ' cat · ' + acc.excluded_version_wrapper_count + ' wrap/ver · ' + acc.excluded_inferred_parent_count + ' parent)</span><span class="funnel-num">' + acc.excluded_pre_token_total + '</span></div>' +
        '<div class="funnel-row"><span class="funnel-lbl"><span class="funnel-dot seg-wl"></span>Board: House Watchlist (&gt;= $50M)</span><span class="funnel-num">' + acc.ranked_watchlist_count + ' / ' + acc.watchlist_total + '</span></div>' +
        '<div class="funnel-row"><span class="funnel-lbl"><span class="funnel-dot seg-early"></span>Board: Early Pre-Token ($5M–$50M)</span><span class="funnel-num">' + acc.ranked_early_count + '</span></div>' +
      '</div>';
  }

  function renderAllocatorCard() {
    const card = document.getElementById('allocatorCard');
    const budgets = [5000, 10000, 25000];
    const hoursOpts = [2, 4, 8];

    const farmCandidates = DATA.rows
      .filter((r) => r.verdict === 'FARM' && r.farm_assumptions.net_expected_usd > 0)
      .sort((a, b) => b.farm_assumptions.net_usd_per_hour - a.farm_assumptions.net_usd_per_hour || a.rank - b.rank);

    let remCap = state.budgetUsd;
    let remMin = state.timeHours * 60;
    const picks = [];
    let totalNet = 0;
    let usedCap = 0;
    let usedMin = 0;

    for (const r of farmCandidates) {
      const needCap = r.farm_assumptions.capital_tier_usd;
      const needMin = r.farm_assumptions.work_minutes;
      if (needCap <= remCap && needMin <= remMin) {
        picks.push(r);
        remCap -= needCap;
        remMin -= needMin;
        usedCap += needCap;
        usedMin += needMin;
        totalNet += r.farm_assumptions.net_expected_usd;
        if (picks.length >= 5) break;
      }
    }

    const blendedHr = usedMin > 0 ? totalNet / (usedMin / 60) : 0;

    card.innerHTML =
      '<div class="card-head">' +
        '<h3 class="card-title">Capital &amp; Time Farm Allocator</h3>' +
        '<span style="font-size:10px;color:var(--ink-muted)">Top FARM EV</span>' +
      '</div>' +
      '<div class="alloc-controls">' +
        '<div class="seg-group">' +
          budgets.map((b) => '<button type="button" class="seg-btn' + (state.budgetUsd === b ? ' active' : '') + '" data-budget="' + b + '">' + fmtUsd(b) + '</button>').join('') +
        '</div>' +
        '<div class="seg-group">' +
          hoursOpts.map((h) => '<button type="button" class="seg-btn' + (state.timeHours === h ? ' active' : '') + '" data-hours="' + h + '">' + h + 'h</button>').join('') +
        '</div>' +
      '</div>' +
      '<div class="alloc-summary">' +
        '<div class="alloc-stat"><div class="k">Deployed</div><div class="v">' + fmtUsd(usedCap) + '</div></div>' +
        '<div class="alloc-stat"><div class="k">Net EV</div><div class="v">' + fmtSignedUsd(totalNet) + '</div></div>' +
        '<div class="alloc-stat"><div class="k">Blended</div><div class="v">' + fmtSignedUsd(blendedHr) + '/h</div></div>' +
      '</div>' +
      '<div class="alloc-list">' +
        (picks.length === 0
          ? '<div class="card-note">Increase budget or time to allocate FARM candidates.</div>'
          : picks
              .map(
                (p) =>
                  '<div class="alloc-item' + (p.slug === state.selectedSlug ? ' active' : '') + '" data-alloc-slug="' + esc(p.slug) + '">' +
                    '<span class="alloc-name">#' + p.rank + ' ' + esc(p.name) + ' <span style="font-weight:400;color:var(--ink-light)">(' + fmtUsd(p.farm_assumptions.capital_tier_usd) + ' · ' + p.farm_assumptions.work_minutes + 'm)</span></span>' +
                    '<span class="alloc-meta">' + fmtSignedUsd(p.farm_assumptions.net_usd_per_hour) + '/h</span>' +
                  '</div>',
              )
              .join('')) +
      '</div>';

    card.querySelectorAll('[data-budget]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.budgetUsd = Number(btn.getAttribute('data-budget'));
        renderAllocatorCard();
      });
    });
    card.querySelectorAll('[data-hours]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.timeHours = Number(btn.getAttribute('data-hours'));
        renderAllocatorCard();
      });
    });
    card.querySelectorAll('[data-alloc-slug]').forEach((el) => {
      el.addEventListener('click', () => {
        state.selectedSlug = el.getAttribute('data-alloc-slug');
        if (state.scope === 'watchlist' || (state.verdict !== 'ALL' && state.verdict !== 'FARM')) {
          state.scope = 'all';
          state.verdict = 'ALL';
        }
        renderAll();
      });
    });
  }

  function renderAll() {
    renderFilterPills();
    const filtered = getFilteredRows();
    renderBoard(filtered);
    const activeRow = filtered.find((r) => r.slug === state.selectedSlug) || DATA.rows.find((r) => r.slug === state.selectedSlug) || null;
    renderDossier(activeRow);
    renderAuditCard(activeRow);
    renderAllocatorCard();
  }

  readQueryState();
  renderHeader();
  renderIntegrityStrip();
  initFilterOptions();
  renderFunnelCard();
  renderAll();
})();
