/* Earnings layer: "E" badges along the bottom of the chart (like TradingView), hover cards,
   and the Earnings history table. Uses globals `chart`, `candleSeries`, `data` and helpers
   (fmtDate, fmtPct, fmtCap, esc, css, selectSignal) from index.html. */

const Earnings = (() => {
  const SVGNS = 'http://www.w3.org/2000/svg';
  let svg, tip, wrap, nodes = [], rafId = null, focusDate = null, focusUntil = 0;
  let visible = loadPref('show', true);
  let filter = 'all';

  function loadPref(k, d) { try { const v = localStorage.getItem('earn.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } }
  function savePref(k, v) { try { localStorage.setItem('earn.' + k, JSON.stringify(v)); } catch {} }

  const fmtEps = x => x == null ? '—' : (x < 0 ? '−$' : '$') + Math.abs(x).toFixed(Math.abs(x) < 0.1 ? 3 : 2);
  const fmtBig = x => x == null ? '—' : (x < 0 ? '−' : '') + fmtCap(Math.abs(x));
  const quarterName = e => {
    if (!e.quarterEnd) return '—';
    const d = new Date(e.quarterEnd + 'T00:00:00');
    return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) + ' qtr';
  };
  const recordPills = e => [e.recordRevenue && 'Record revenue', e.recordProfit && 'Record profit', e.recordEps && 'Record EPS']
    .filter(Boolean).map(t => `<span class="epill rec">★ ${t}</span>`).join(' ');
  const outcome = e => e.upcoming ? 'upcoming' : e.surprisePct == null ? 'na' : e.surprisePct >= 0 ? 'beat' : 'miss';

  /* ---------------------------------------------------------- chart badges */
  function attach() {
    wrap = document.querySelector('.chart-wrap');
    if (!wrap || !data.earnings) return;
    svg = document.createElementNS(SVGNS, 'svg');
    svg.id = 'earnLayer';
    document.getElementById('chart').appendChild(svg);
    tip = document.createElement('div');
    tip.className = 'earn-tip';
    wrap.appendChild(tip);
    nodes = data.earnings.map(e => {
      const g = document.createElementNS(SVGNS, 'g');
      const rec = e.recordRevenue || e.recordProfit || e.recordEps;
      g.setAttribute('class', 'ebadge ' + outcome(e) + (e.signals ? ' linked' : '') + (rec ? ' record' : ''));
      g.innerHTML = `<line class="estem"/><circle class="ering" r="13"/><circle class="ecirc" r="9"/><text class="etxt" text-anchor="middle" dy="4">E</text><polygon class="estar" points="0.0,-25.0 1.6,-21.2 5.7,-20.9 2.6,-18.2 3.5,-14.1 0.0,-16.3 -3.5,-14.1 -2.6,-18.2 -5.7,-20.9 -1.6,-21.2"/>`;
      g.addEventListener('mouseenter', ev => showTip(e, g));
      g.addEventListener('mouseleave', hideTip);
      g.addEventListener('click', () => { focus(e.date); scrollToRow(e.date); });
      svg.appendChild(g);
      return { e, g };
    });
    svg.style.display = visible ? '' : 'none';
    if (!rafId) loop();
    syncToggle();
  }

  function xForDate(e) {
    const ts = chart.timeScale();
    const day = e.tradingDay || e.date;
    let x = ts.timeToCoordinate(day);
    if (x == null && e.upcoming) {
      // future date: count weekdays past the last candle
      let n = 0;
      for (let d = new Date(data.lastDate + 'T00:00:00'); d < new Date(e.date + 'T00:00:00');) {
        d.setDate(d.getDate() + 1);
        if (d.getDay() % 6) n++;
      }
      x = ts.logicalToCoordinate(data.candles.length - 1 + n);
    }
    return x;
  }

  function loop() {
    rafId = requestAnimationFrame(loop);
    if (!svg || !svg.isConnected || !chart || !visible) return;
    const ts = chart.timeScale();
    const w = ts.width();
    const h = svg.clientHeight - ts.height();
    const r = ts.getVisibleLogicalRange();
    const spacing = r ? w / Math.max(1, r.to - r.from) : 1;
    const compact = spacing * 63 < 22;  // quarterly badges would overlap -> draw small dots
    const y = h - 14;
    const now = performance.now();
    for (const { e, g } of nodes) {
      const x = xForDate(e);
      if (x == null || x < -12 || x > w + 2) { g.style.display = 'none'; continue; }
      g.style.display = '';
      g.setAttribute('transform', `translate(${x},${y})`);
      g.classList.toggle('compact', compact);
      g.classList.toggle('focus', focusDate === e.date && now < focusUntil);
      const stem = g.firstChild;
      stem.setAttribute('y1', -(h - 30)); stem.setAttribute('y2', -12);
    }
  }

  function showTip(e, g) {
    const s = e.signals ? data.signals.filter(x => e.signals.includes(x.date)) : [];
    const oc = outcome(e);
    const head = oc === 'upcoming' ? '<span class="epill up">Upcoming</span>'
      : oc === 'beat' ? `<span class="epill beat">Beat ${fmtPct(e.surprisePct)}</span>`
      : oc === 'miss' ? `<span class="epill miss">Missed ${fmtPct(e.surprisePct)}</span>` : '';
    tip.innerHTML = `
      <div class="et-head"><b>Earnings · ${fmtDate(e.date)}</b>${head}</div>
      <div class="et-sub">${esc(e.timing)}${e.quarterEnd ? ' · ' + quarterName(e) : ''}</div>
      ${recordPills(e) ? `<div style="margin:-4px 0 8px">${recordPills(e)}</div>` : ''}
      <div class="et-grid">
        <span>EPS actual</span><b class="mono">${fmtEps(e.epsActual)}</b>
        <span>EPS estimate</span><b class="mono">${fmtEps(e.epsEst)}</b>
        ${e.revenue != null ? `<span>Revenue</span><b class="mono">${fmtBig(e.revenue)}${e.revenueYoY != null ? ` <i class="${e.revenueYoY >= 0 ? 'pos' : 'neg'}">${fmtPct(e.revenueYoY)} YoY</i>` : ''}</b>` : ''}
        ${e.revenueAccel != null ? `<span>Revenue growth</span><b class="mono ${e.revenueAccel >= 0 ? 'pos' : 'neg'}">${e.revenueAccel >= 0 ? 'speeding up' : 'slowing'} ${e.revenueAccel > 0 ? '+' : e.revenueAccel < 0 ? '−' : ''}${Math.abs(e.revenueAccel).toFixed(1)} pts</b>` : ''}
        ${e.netIncome != null ? `<span>Net income</span><b class="mono">${fmtBig(e.netIncome)}${e.netIncomeYoY != null ? ` <i class="${e.netIncomeYoY >= 0 ? 'pos' : 'neg'}">${fmtPct(e.netIncomeYoY)} YoY</i>` : ''}</b>` : ''}
        ${e.reactionPct != null ? `<span>1-day move</span><b class="mono ${e.reactionPct >= 0 ? 'pos' : 'neg'}">${fmtPct(e.reactionPct, 2)} <i class="muted">${fmtDate(e.reactionDate)}</i></b>` : ''}
        ${e.weekPct != null ? `<span>1 week later</span><b class="mono ${e.weekPct >= 0 ? 'pos' : 'neg'}">${fmtPct(e.weekPct, 2)} <i class="muted">${fmtDate(e.weekDate)}</i></b>` : ''}
        ${e.reactionVolChg != null ? `<span>Volume that day</span><b class="mono">${fmtPct(e.reactionVolChg, 0)} vs prior day</b>` : ''}
      </div>
      ${s.map(x => `<div class="et-link">Volume signal on ${fmtDate(x.date)} (${esc(x.earnings.relation.toLowerCase())}), then ${sigValueText(x)}</div>`).join('')}`;
    tip.style.display = 'block';
    const wr = wrap.getBoundingClientRect(), gr = g.querySelector('.ecirc').getBoundingClientRect();
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = gr.left + gr.width / 2 - wr.left - tw / 2;
    left = Math.max(56, Math.min(wr.width - tw - 70, left));
    tip.style.left = left + 'px';
    tip.style.top = (gr.top - wr.top - th - 10) + 'px';
  }
  function hideTip() { if (tip) tip.style.display = 'none'; }

  function focus(date) { focusDate = date; focusUntil = performance.now() + 2500; }

  function toggle() {
    visible = !visible; savePref('show', visible);
    if (svg) svg.style.display = visible ? '' : 'none';
    hideTip(); syncToggle();
  }
  function syncToggle() { const b = document.getElementById('earnToggle'); if (b) b.classList.toggle('on', visible); }

  /* ---------------------------------------------------------- zoom chart to a report */
  function show(date) {
    const e = data.earnings.find(x => x.date === date);
    if (!e || !chart) return;
    if (!visible) toggle();
    const c = new Date((e.reactionDate || e.date) + 'T00:00:00');
    const from = new Date(c - 75 * 864e5).toISOString().slice(0, 10);
    const to = new Date(Math.min(+c + 75 * 864e5, +new Date(data.lastDate))).toISOString().slice(0, 10);
    fitPrice();
    if (!e.upcoming) chart.timeScale().setVisibleRange({ from, to });
    document.querySelectorAll('#rangeSeg button').forEach(b => b.classList.remove('on'));
    focus(date);
    document.querySelector('.chart-wrap').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* ---------------------------------------------------------- table */
  function renderTable() {
    const el = document.getElementById('earnTbl');
    if (!el) return;
    const E = [...data.earnings].reverse();
    if (!E.length) { el.innerHTML = `<div class="empty">No earnings data available for this ticker.</div>`; return; }
    const rows = filter === 'linked' ? E.filter(e => e.signals)
      : filter === 'records' ? E.filter(e => e.recordRevenue || e.recordProfit || e.recordEps) : E;
    el.innerHTML = rows.length ? `<table class="etable"><thead><tr>
        <th>Report date</th><th>Quarter</th><th>EPS est.</th><th>EPS actual</th><th>Surprise</th>
        <th>Revenue</th><th>Rev. YoY</th><th>Net income</th><th>1-day move</th><th>1-week move</th><th>Volume</th><th>Volume signal</th>
      </tr></thead><tbody>${rows.map(e => {
        const oc = outcome(e);
        const sig = e.signals ? data.signals.find(x => x.date === e.signals[0]) : null;
        return `<tr data-e="${e.date}" class="${e.signals ? 'linked' : ''} ${oc === 'upcoming' ? 'upcoming' : ''}">
          <td><b>${fmtDate(e.date)}</b><div class="sub">${esc(e.timing)}</div>${recordPills(e) ? `<div class="recs">${recordPills(e)}</div>` : ''}</td>
          <td>${quarterName(e)}</td>
          <td class="mono">${fmtEps(e.epsEst)}</td>
          <td class="mono">${fmtEps(e.epsActual)}</td>
          <td>${oc === 'upcoming' ? '<span class="epill up">Upcoming</span>' : e.surprisePct == null ? '—' : `<span class="epill ${oc}">${fmtPct(e.surprisePct)}</span>`}</td>
          <td class="mono">${fmtBig(e.revenue)}</td>
          <td class="mono ${e.revenueYoY >= 0 ? 'pos' : 'neg'}">${e.revenueYoY == null ? '<span class="muted">—</span>' : fmtPct(e.revenueYoY)}${e.revenueAccel != null ? `<div class="sub" title="Change in YoY growth vs the previous quarter">${e.revenueAccel >= 0 ? '▲' : '▼'} ${Math.abs(e.revenueAccel).toFixed(1)} pts</div>` : ''}</td>
          <td class="mono">${fmtBig(e.netIncome)}</td>
          <td class="mono ${e.reactionPct >= 0 ? 'pos' : 'neg'}" style="font-weight:600">${e.reactionPct == null ? '<span class="muted">—</span>' : fmtPct(e.reactionPct, 2)}</td>
          <td class="mono ${e.weekPct >= 0 ? 'pos' : 'neg'}" style="font-weight:600">${e.weekPct == null ? '<span class="muted">—</span>' : fmtPct(e.weekPct, 2)}</td>
          <td class="mono">${e.reactionVolChg == null ? '—' : fmtPct(e.reactionVolChg, 0)}</td>
          <td>${sig ? `<button class="epill linked" data-sig="${sig.date}">▲ ${fmtDate(sig.date)} · ${fmtPct(sigValue(sig))}</button>` : '<span class="muted">—</span>'}</td>
        </tr>`; }).join('')}</tbody></table>` : `<div class="empty">No earnings reports had a volume signal within 1 day.</div>`;
    el.querySelectorAll('tbody tr').forEach(tr => tr.onclick = ev => {
      const b = ev.target.closest('[data-sig]');
      if (b) { selectSignal(data.signals.find(s => s.date === b.dataset.sig)); return; }
      el.querySelectorAll('tr.sel').forEach(x => x.classList.remove('sel'));
      tr.classList.add('sel');
      show(tr.dataset.e);
    });
  }

  function scrollToRow(date) {
    if (filter === 'linked' && !data.earnings.find(e => e.date === date && e.signals)) setFilter('all');
    const tr = document.querySelector(`#earnTbl tr[data-e="${date}"]`);
    if (!tr) return;
    document.querySelectorAll('#earnTbl tr.sel').forEach(x => x.classList.remove('sel'));
    tr.classList.add('sel');
    tr.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function setFilter(f) {
    filter = f;
    document.querySelectorAll('#earnFilter button').forEach(b => b.classList.toggle('on', b.dataset.f === f));
    renderTable();
  }

  /* ---------------------------------------------------------- summary numbers */
  function stats() {
    const past = data.earnings.filter(e => !e.upcoming);
    const withS = past.filter(e => e.surprisePct != null);
    const beats = withS.filter(e => e.surprisePct >= 0), misses = withS.filter(e => e.surprisePct < 0);
    const avg = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
    const absMoves = past.filter(e => e.reactionPct != null);
    const biggest = absMoves.reduce((m, e) => !m || Math.abs(e.reactionPct) > Math.abs(m.reactionPct) ? e : m, null);
    return {
      count: past.length,
      beatRate: withS.length ? Math.round(beats.length / withS.length * 100) : null,
      avgBeatMove: avg(beats.filter(e => e.reactionPct != null).map(e => e.reactionPct)),
      avgMissMove: avg(misses.filter(e => e.reactionPct != null).map(e => e.reactionPct)),
      avgAbsMove: avg(absMoves.map(e => Math.abs(e.reactionPct))),
      biggest,
      next: data.earnings.find(e => e.upcoming),
      first: past[0],
    };
  }

  return { attach, toggle, renderTable, setFilter, stats, show, quarterName, fmtEps, recordPills };
})();
