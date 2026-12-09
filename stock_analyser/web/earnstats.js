/* Earnings statistics: what the price did 1 day and 1 week (5 sessions) after each report,
   split by EPS result, revenue growth and record quarters.
   Uses globals `data`, fmtPct, fmtDate, fmtCap, esc, css and Earnings from the other scripts.
   Works on data.earnings, which is already limited to the selected Period. */

const EarningsStats = (() => {
  /* ---------------------------------------------------------- maths */
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
  const median = a => {
    if (!a.length) return null;
    const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const stdev = a => {
    if (a.length < 2) return null;
    const m = mean(a);
    return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
  };
  const share = (a, f) => a.length ? Math.round(a.filter(f).length / a.length * 100) : null;
  function regress(xs, ys) {
    const n = xs.length;
    if (n < 3) return null;
    const mx = mean(xs), my = mean(ys);
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; }
    if (!sxx || !syy) return null;
    const slope = sxy / sxx;
    return { slope, intercept: my - slope * mx, r: sxy / Math.sqrt(sxx * syy), n };
  }
  const strength = r => {
    const a = Math.abs(r);
    return a < 0.1 ? 'no' : a < 0.3 ? 'a weak' : a < 0.5 ? 'a moderate' : 'a strong';
  };
  const pct = (x, d = 1) => x == null ? '—' : fmtPct(x, d);
  const pp = x => x == null ? '—' : (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(1) + ' pts';
  const cls = x => x == null ? '' : x >= 0 ? 'pos' : 'neg';
  const isRecord = e => e.recordRevenue || e.recordProfit || e.recordEps;

  // what the scatter chart plots on its horizontal axis
  const X_OPTIONS = {
    surprise: { label: 'EPS surprise', get: e => e.surprisePct, fmt: v => (v > 0 ? '+' : '') + v + '%', unit: '%' },
    growth: { label: 'Revenue growth YoY', get: e => e.revenueYoY, fmt: v => (v > 0 ? '+' : '') + v + '%', unit: '%' },
    accel: { label: 'Revenue growth change', get: e => e.revenueAccel, fmt: v => (v > 0 ? '+' : '') + v + ' pts', unit: ' pts' },
  };
  let scatterX = 'surprise';

  /* ---------------------------------------------------------- groups */
  function reports() { return data.earnings.filter(e => !e.upcoming && e.weekPct != null); }

  function groupRow(label, list, note) {
    const w = list.map(e => e.weekPct), d = list.filter(e => e.reactionPct != null).map(e => e.reactionPct);
    return {
      label, note, n: list.length,
      day: mean(d), week: mean(w), med: median(w), up: share(w, x => x > 0),
      best: w.length ? Math.max(...w) : null, worst: w.length ? Math.min(...w) : null,
    };
  }

  function compute() {
    const R = reports();
    if (!R.length) return null;
    const withS = R.filter(e => e.surprisePct != null);
    const beats = withS.filter(e => e.surprisePct >= 0), misses = withS.filter(e => e.surprisePct < 0);
    const big = beats.filter(e => e.surprisePct >= 10), small = beats.filter(e => e.surprisePct < 10);
    const withRev = R.filter(e => e.revenueYoY != null), withAcc = R.filter(e => e.revenueAccel != null);
    const accUp = withAcc.filter(e => e.revenueAccel > 0), accDown = withAcc.filter(e => e.revenueAccel < 0);
    const recRev = R.filter(e => e.recordRevenue), recProfit = R.filter(e => e.recordProfit);
    const anyRec = R.filter(isRecord);

    const sections = [
      ['Overall', [groupRow('All reports', R)]],
      ['EPS vs estimate', [
        groupRow('Beat estimates', beats, 'EPS ≥ estimate'),
        groupRow('Big beat', big, 'surprise ≥ +10%'),
        groupRow('Small beat', small, 'surprise 0 to +10%'),
        groupRow('Missed estimates', misses, 'EPS < estimate'),
      ]],
      ['Revenue', [
        groupRow('Revenue growth speeding up', accUp, 'YoY growth higher than last quarter'),
        groupRow('Revenue growth slowing', accDown, 'YoY growth lower than last quarter'),
        groupRow('Revenue growth ≥ 20%', withRev.filter(e => e.revenueYoY >= 20), 'vs same quarter last year'),
        groupRow('Revenue growth 10–20%', withRev.filter(e => e.revenueYoY >= 10 && e.revenueYoY < 20)),
        groupRow('Revenue growth < 10%', withRev.filter(e => e.revenueYoY < 10)),
        groupRow('EPS beat + revenue speeding up', accUp.filter(e => e.surprisePct >= 0)),
        groupRow('EPS beat + revenue slowing', accDown.filter(e => e.surprisePct >= 0)),
      ]],
      ['Record quarters', [
        groupRow('Record revenue', recRev, 'highest quarterly revenue so far'),
        groupRow('Record profit', recProfit, 'highest quarterly net income so far'),
        groupRow('Record EPS', R.filter(e => e.recordEps), 'highest EPS so far'),
        groupRow('Any record', anyRec, 'revenue, profit or EPS'),
        groupRow('No record', R.filter(e => !isRecord(e) && (e.revenue != null || e.epsActual != null))),
      ]],
      ['Price action', [
        groupRow('Day 1 was up', R.filter(e => e.reactionPct > 0), 'first reaction positive'),
        groupRow('Day 1 was down', R.filter(e => e.reactionPct < 0), 'first reaction negative'),
        groupRow('Near a volume signal', R.filter(e => e.signals), 'signal within 1 day'),
      ]],
      ['Recent', [
        groupRow('Last 4 reports', R.slice(-4), 'most recent year'),
        groupRow('Last 8 reports', R.slice(-8), 'most recent 2 years'),
      ]],
    ].map(([name, rows]) => [name, rows.filter(g => g.n > 0)]).filter(([, rows]) => rows.length);
    const groups = sections.flatMap(([, rows]) => rows);

    // follow-through: after day 1, did the price keep going the same way over the rest of the week?
    const both = R.filter(e => e.reactionPct != null && e.reactionPct !== 0);
    const drift = both.map(e => e.weekPct - e.reactionPct);
    const contin = both.filter(e => Math.sign(e.weekPct - e.reactionPct) === Math.sign(e.reactionPct)).length;

    const week = R.map(e => e.weekPct);
    const fit = k => { const P = R.filter(e => X_OPTIONS[k].get(e) != null); return regress(P.map(X_OPTIONS[k].get), P.map(e => e.weekPct)); };
    const recent = R.slice(-8).map(e => e.weekPct), older = R.slice(0, -8).map(e => e.weekPct);

    return {
      R, sections, groups, week,
      avgWeek: mean(week), medWeek: median(week), sdWeek: stdev(week), upRate: share(week, x => x > 0),
      avgAbsWeek: mean(week.map(Math.abs)),
      contRate: both.length ? Math.round(contin / both.length * 100) : null, contN: both.length,
      avgDrift: mean(drift),
      fits: { surprise: fit('surprise'), growth: fit('growth'), accel: fit('accel') },
      recentAvg: mean(recent), olderAvg: mean(older),
      recRev, recProfit, anyRec,
      best: R.reduce((m, e) => !m || e.weekPct > m.weekPct ? e : m, null),
      worst: R.reduce((m, e) => !m || e.weekPct < m.weekPct ? e : m, null),
    };
  }

  /* ---------------------------------------------------------- plain-language takeaways */
  function takeaways(S) {
    const t = [], tk = esc(data.ticker), g = l => S.groups.find(x => x.label === l);
    const nUp = S.week.filter(x => x > 0).length;
    t.push(`${tk} was <b>higher one week after earnings in ${nUp} of ${S.R.length} reports (${S.upRate}%)</b>. The average 1-week move was <b class="${cls(S.avgWeek)}">${pct(S.avgWeek, 2)}</b> and the median <b class="${cls(S.medWeek)}">${pct(S.medWeek, 2)}</b>${(S.avgWeek > 0) !== (S.medWeek > 0) ? ' — a few big moves pull the average away from the typical report' : ''}. A typical week moved about <b>±${S.avgAbsWeek.toFixed(1)}%</b>.`);
    const gb = g('Beat estimates'), gm = g('Missed estimates');
    if (gb && gm && gb.n >= 2 && gm.n >= 2) {
      t.push(`<b>EPS:</b> after a beat the stock rose over the week <b>${gb.up}%</b> of the time (avg <span class="${cls(gb.week)}">${pct(gb.week, 2)}</span>); after a miss, <b>${gm.up}%</b> of the time (avg <span class="${cls(gm.week)}">${pct(gm.week, 2)}</span>).`);
    }
    const gu = g('Revenue growth speeding up'), gs = g('Revenue growth slowing');
    if (gu && gs && gu.n >= 3 && gs.n >= 3) {
      t.push(`<b>Revenue:</b> when revenue growth <b>sped up</b> vs the previous quarter, the stock rose over the week <b>${gu.up}%</b> of the time (avg <span class="${cls(gu.week)}">${pct(gu.week, 2)}</span>); when growth <b>slowed</b>, <b>${gs.up}%</b> of the time (avg <span class="${cls(gs.week)}">${pct(gs.week, 2)}</span>).`);
    }
    const gr = g('Any record'), gn = g('No record');
    if (gr && gr.n >= 3) {
      t.push(`<b>Record quarters:</b> ${gr.n} reports set a record (revenue ${S.recRev.length}, profit ${S.recProfit.length}). After those, the stock was higher a week later <b>${gr.up}%</b> of the time (avg <span class="${cls(gr.week)}">${pct(gr.week, 2)}</span>)${gn && gn.n >= 3 ? `, vs <b>${gn.up}%</b> (avg <span class="${cls(gn.week)}">${pct(gn.week, 2)}</span>) after non-record quarters` : ''}.`);
    }
    if (S.contRate != null && S.contN >= 4) {
      const word = S.contRate >= 55 ? 'tended to <b>continue</b>' : S.contRate <= 45 ? 'tended to <b>fade</b>' : 'showed <b>no clear follow-through</b>';
      t.push(`The day-1 move ${word}: in ${S.contRate}% of reports the rest of the week went the same way as day 1 (average extra drift <span class="${cls(S.avgDrift)}">${pct(S.avgDrift, 2)}</span>).`);
    }
    const links = Object.entries(S.fits).filter(([, f]) => f && f.n >= 6)
      .map(([k, f]) => `${X_OPTIONS[k].label} ${strength(f.r).replace('a ', '')} (r = ${f.r.toFixed(2)})`);
    if (links.length) t.push(`Link to the 1-week move — ${links.join(' · ')}. Closer to ±1 means a tighter link; under 0.3 is weak.`);
    if (S.recentAvg != null && S.olderAvg != null && S.R.length >= 12) {
      const diff = S.recentAvg - S.olderAvg;
      t.push(`Recent trend: the last 8 reports averaged <span class="${cls(S.recentAvg)}">${pct(S.recentAvg, 2)}</span> vs <span class="${cls(S.olderAvg)}">${pct(S.olderAvg, 2)}</span> before that${Math.abs(diff) >= 1 ? ` — reactions have been ${diff > 0 ? '<b>stronger</b>' : '<b>weaker</b>'} lately` : ' — about the same'}.`);
    }
    return t;
  }

  /* ---------------------------------------------------------- render */
  function render() {
    const el = document.getElementById('earnStats');
    if (!el) return;
    const S = compute();
    if (!S) { el.innerHTML = `<div class="empty">No completed earnings reports with a full week of prices in this period.</div>`; return; }
    const last8 = S.R.slice(-8);
    const recG = S.groups.find(x => x.label === 'Any record');
    el.innerHTML = `
      <div class="takeaways">${takeaways(S).map(x => `<p>${x}</p>`).join('')}</div>

      <div class="wk-tiles">
        <div class="estat"><div class="k">Avg 1-week move</div><div class="v mono ${cls(S.avgWeek)}">${pct(S.avgWeek, 2)}</div><div class="s">median ${pct(S.medWeek, 2)}</div></div>
        <div class="estat"><div class="k">Higher after 1 week</div><div class="v mono">${S.upRate}%</div><div class="s">${S.week.filter(x => x > 0).length} of ${S.week.length} reports</div></div>
        <div class="estat"><div class="k">Volatility</div><div class="v mono">±${S.sdWeek == null ? '—' : S.sdWeek.toFixed(1) + '%'}</div><div class="s">std. deviation of 1-week moves</div></div>
        <div class="estat"><div class="k">Follow-through</div><div class="v mono">${S.contRate == null ? '—' : S.contRate + '%'}</div><div class="s">day-1 direction continued</div></div>
        <div class="estat"><div class="k"><span class="star">★</span> Record quarters</div><div class="v mono">${S.anyRec.length}</div><div class="s">${recG ? `avg 1-week ${pct(recG.week, 2)}` : 'none in this period'}</div></div>
        <div class="estat"><div class="k">Last ${last8.length} reports</div><div class="streak">${last8.map(e => `<i class="${e.weekPct >= 0 ? 'u' : 'd'}" title="${fmtDate(e.date)}: ${pct(e.weekPct, 2)}">${e.weekPct >= 0 ? '▲' : '▼'}</i>`).join('')}</div><div class="s">1-week direction, oldest → newest</div></div>
      </div>

      <div class="wk-charts">
        <div class="wk-chart"><div class="wk-title">1-week move after each report<span class="wk-legend"><i class="lg-bar"></i>1-week move <i class="lg-line"></i>4-report average <span class="star">★</span>Record quarter</span></div><div id="wkBars" class="wk-svg"></div></div>
        <div class="wk-chart"><div class="wk-title">
          <div class="seg" id="scatterX">${Object.entries(X_OPTIONS).map(([k, o]) => `<button data-x="${k}" class="${k === scatterX ? 'on' : ''}">${o.label}</button>`).join('')}</div>
          <span class="muted" id="scatterR"></span>
          <span class="wk-legend"><i class="lg-dot"></i>Report <i class="lg-dot e"></i>Near volume signal</span></div>
          <div id="wkScatter" class="wk-svg"></div></div>
      </div>

      <div class="wk-charts one">
        <div class="wk-chart"><div class="wk-title">Quarterly revenue and net income<span class="wk-legend"><i class="lg-sq"></i>Revenue <i class="lg-sq gold"></i>Record revenue <i class="lg-line ni"></i>Net income <span class="star">★</span>Record profit</span></div><div id="wkRevenue" class="wk-svg"></div></div>
      </div>

      <div class="tbl-wrap">
        <table class="gtable"><thead><tr>
          <th>Group</th><th>Reports</th><th>Avg 1-day</th><th>Avg 1-week</th><th>Median 1-week</th><th>Higher after 1 week</th><th>Best week</th><th>Worst week</th>
        </tr></thead><tbody>${S.sections.map(([name, rows]) => `<tr class="gsec"><td colspan="8">${name}</td></tr>` + rows.map(g => `<tr>
          <td><b>${g.label}</b>${g.note ? `<div class="sub">${g.note}</div>` : ''}</td>
          <td class="mono">${g.n}</td>
          <td class="mono ${cls(g.day)}">${pct(g.day, 2)}</td>
          <td class="mono ${cls(g.week)}" style="font-weight:600">${pct(g.week, 2)}</td>
          <td class="mono ${cls(g.med)}">${pct(g.med, 2)}</td>
          <td><div class="gain-cell" style="justify-content:flex-start"><span class="mono" style="min-width:38px">${g.up}%</span><div class="gbar"><i style="width:${g.up}%;background:${g.up >= 50 ? 'var(--up)' : 'var(--down)'}"></i></div></div></td>
          <td class="mono pos">${pct(g.best)}</td>
          <td class="mono neg">${pct(g.worst)}</td>
        </tr>`).join('')).join('')}</tbody></table>
      </div>
      <p class="wk-foot">1-week move = from the last close before the market could react to the report, to the close 5 trading sessions later (the reaction day counts as session 1). Revenue and net income come from SEC filings (about 2009 onwards); "revenue growth change" = this quarter's YoY growth minus last quarter's, in percentage points. A record = higher than every earlier quarter on file (needs at least 4 earlier quarters). Revenue <i>estimates</i> are not available from free sources, so there is no revenue beat/miss. Groups with only a few reports are not reliable on their own.</p>`;
    document.getElementById('scatterX').addEventListener('click', ev => {
      const b = ev.target.closest('button'); if (!b) return;
      scatterX = b.dataset.x;
      document.querySelectorAll('#scatterX button').forEach(x => x.classList.toggle('on', x.dataset.x === scatterX));
      drawScatter(S);
    });
    drawAll(S);
  }

  function drawAll(S) { drawBars(S); drawScatter(S); drawRevenue(S); }

  /* ---------------------------------------------------------- charts (plain SVG) */
  const NS = 'http://www.w3.org/2000/svg';
  let tipEl;
  function tip(html, ev) {
    if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'wk-tip'; document.body.appendChild(tipEl); }
    if (!html) { tipEl.style.display = 'none'; return; }
    tipEl.innerHTML = html; tipEl.style.display = 'block';
    const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    tipEl.style.left = Math.min(window.innerWidth - w - 8, ev.clientX + 12) + 'px';
    tipEl.style.top = Math.max(8, ev.clientY - h - 12) + 'px';
  }
  function niceTicks(lo, hi, n = 5) {
    const span = hi - lo || 1, raw = span / n, mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => span / s <= n) || 10 * mag;
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
    return out;
  }
  function recordText(e) {
    const r = [e.recordRevenue && 'revenue', e.recordProfit && 'profit', e.recordEps && 'EPS'].filter(Boolean);
    return r.length ? `<br><span class="star">★</span> <b>Record ${r.join(', ')}</b>` : '';
  }
  function tipHTML(e) {
    return `<b>${fmtDate(e.date)}</b> · ${Earnings.quarterName(e)}<br>
      1-day <span class="${cls(e.reactionPct)}">${pct(e.reactionPct, 2)}</span> · 1-week <b class="${cls(e.weekPct)}">${pct(e.weekPct, 2)}</b><br>
      EPS ${Earnings.fmtEps(e.epsActual)} vs ${Earnings.fmtEps(e.epsEst)}${e.surprisePct != null ? ` (<span class="${cls(e.surprisePct)}">${pct(e.surprisePct)}</span>)` : ''}
      ${e.revenue != null ? `<br>Revenue ${fmtCap(e.revenue)}${e.revenueYoY != null ? ` (<span class="${cls(e.revenueYoY)}">${pct(e.revenueYoY)} YoY</span>${e.revenueAccel != null ? `, growth ${pp(e.revenueAccel)}` : ''})` : ''}` : ''}
      ${recordText(e)}
      ${e.signals ? '<br><span style="color:var(--earn)">Volume signal near this report</span>' : ''}`;
  }

  function frame(host, H) {
    host.innerHTML = '';
    const W = host.clientWidth || 600;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', W); svg.setAttribute('height', H);
    host.appendChild(svg);
    return { svg, W, H };
  }
  function add(svg, tag, attrs, text) {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    svg.appendChild(n);
    return n;
  }
  function star(svg, cx, cy, r) {
    const p = [];
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * 0.45 : r;
      p.push((cx + rr * Math.cos(a)).toFixed(1) + ',' + (cy + rr * Math.sin(a)).toFixed(1));
    }
    return add(svg, 'polygon', { points: p.join(' '), fill: css('--gold'), stroke: css('--panel-2'), 'stroke-width': 1, 'pointer-events': 'none' });
  }

  function yAxis(svg, ticks, y, x0, x1, fmt = t => (t > 0 ? '+' : '') + t + '%') {
    ticks.forEach(t => {
      add(svg, 'line', { x1: x0, x2: x1, y1: y(t), y2: y(t), stroke: t === 0 ? css('--border-2') : css('--grid'), 'stroke-width': t === 0 ? 1.5 : 1 });
      add(svg, 'text', { x: x0 - 6, y: y(t) + 4, 'text-anchor': 'end', class: 'wk-ax' }, fmt(t));
    });
  }
  function yearLabels(svg, R, x, H, step) {
    let lastYear = null, lastX = -1e9;
    R.forEach((e, i) => {
      const yr = e.date.slice(0, 4);
      if (yr === lastYear) return;
      lastYear = yr;
      if (x(i) - lastX < 34 || (step * 4 <= 26 && +yr % 5 !== 0)) return;  // keep labels from colliding
      add(svg, 'text', { x: x(i), y: H - 6, 'text-anchor': 'middle', class: 'wk-ax' }, yr);
      lastX = x(i);
    });
  }
  function hover(svg, e, x, w, top, h) {
    const hit = add(svg, 'rect', { x: x - w / 2, y: top, width: w, height: h, fill: 'transparent', style: 'cursor:pointer' });
    hit.addEventListener('mousemove', ev => tip(tipHTML(e), ev));
    hit.addEventListener('mouseleave', () => tip(null));
    hit.addEventListener('click', () => Earnings.show(e.date));
  }

  function drawBars(S) {
    const host = document.getElementById('wkBars'); if (!host) return;
    const { svg, W, H } = frame(host, 250);
    const R = S.R, m = { l: 48, r: 10, t: 16, b: 24 };
    const lo = Math.min(0, ...R.map(e => e.weekPct)), hi = Math.max(0, ...R.map(e => e.weekPct));
    const ticks = niceTicks(lo, hi);
    const y0 = Math.min(lo, ticks[0]), y1 = Math.max(hi, ticks[ticks.length - 1]);
    const y = v => m.t + (y1 - v) / (y1 - y0 || 1) * (H - m.t - m.b);
    const step = (W - m.l - m.r) / R.length, bw = Math.max(1.5, Math.min(18, step - 2));
    const x = i => m.l + i * step + step / 2;
    yAxis(svg, ticks, y, m.l, W - m.r);
    yearLabels(svg, R, x, H, step);
    R.forEach((e, i) => {
      const v = e.weekPct, top = y(Math.max(0, v)), h = Math.max(1, Math.abs(y(v) - y(0)));
      add(svg, 'rect', { x: x(i) - bw / 2, y: top, width: bw, height: h, rx: Math.min(2, bw / 2), fill: v >= 0 ? css('--up') : css('--down'), opacity: 0.85 });
      if (isRecord(e)) star(svg, x(i), v >= 0 ? top - 8 : top + h + 8, Math.max(4, Math.min(6, step / 2)));
      hover(svg, e, x(i), step, m.t, H - m.t - m.b);
    });
    const pts = R.map((e, i) => i < 3 ? null : [x(i), y(mean(R.slice(i - 3, i + 1).map(z => z.weekPct)))]).filter(Boolean);
    if (pts.length > 1) add(svg, 'path', { d: 'M' + pts.map(p => p.join(',')).join('L'), fill: 'none', stroke: css('--text'), 'stroke-width': 2, 'stroke-linejoin': 'round', opacity: 0.85, 'pointer-events': 'none' });
  }

  function drawScatter(S) {
    const host = document.getElementById('wkScatter'); if (!host) return;
    const opt = X_OPTIONS[scatterX], f = S.fits[scatterX];
    const rEl = document.getElementById('scatterR');
    if (rEl) rEl.textContent = f ? `r = ${f.r.toFixed(2)} (${strength(f.r).replace('a ', '')} link)` : '';
    const P = S.R.filter(e => opt.get(e) != null);
    const { svg, W, H } = frame(host, 250);
    if (P.length < 3) { add(svg, 'text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'wk-ax' }, `Not enough reports with ${opt.label.toLowerCase()} data`); return; }
    const m = { l: 48, r: 14, t: 10, b: 30 };
    // keep extreme values from squashing the chart: x range = 5th–95th percentile, outliers drawn hollow at the edge
    const xs = P.map(opt.get).sort((a, b) => a - b);
    const q = p => xs[Math.min(xs.length - 1, Math.max(0, Math.round(p * (xs.length - 1))))];
    let x0 = Math.min(0, q(0.05)), x1 = Math.max(0, q(0.95));
    const pad = (x1 - x0) * 0.08 || 1; x0 -= pad; x1 += pad;
    const ys = P.map(e => e.weekPct);
    const yt = niceTicks(Math.min(0, ...ys), Math.max(0, ...ys));
    const y0 = Math.min(...ys, yt[0]), y1 = Math.max(...ys, yt[yt.length - 1]);
    const X = v => m.l + (Math.max(x0, Math.min(x1, v)) - x0) / (x1 - x0) * (W - m.l - m.r);
    const Y = v => m.t + (y1 - v) / (y1 - y0 || 1) * (H - m.t - m.b);
    yAxis(svg, yt, Y, m.l, W - m.r);
    niceTicks(x0, x1, 6).forEach(t => {
      add(svg, 'line', { x1: X(t), x2: X(t), y1: m.t, y2: H - m.b, stroke: t === 0 ? css('--border-2') : 'transparent' });
      add(svg, 'text', { x: X(t), y: H - m.b + 16, 'text-anchor': 'middle', class: 'wk-ax' }, opt.fmt(t));
    });
    add(svg, 'text', { x: W - m.r, y: H - 2, 'text-anchor': 'end', class: 'wk-ax' }, opt.label + ' →');
    if (f) add(svg, 'line', { x1: X(x0), y1: Y(f.intercept + f.slope * x0), x2: X(x1), y2: Y(f.intercept + f.slope * x1), stroke: css('--accent'), 'stroke-width': 2, 'stroke-dasharray': '6 4', opacity: 0.9 });
    P.forEach(e => {
      const v = opt.get(e), out = v < x0 || v > x1, col = e.signals ? css('--earn') : css('--accent');
      const c = add(svg, 'circle', { cx: X(v), cy: Y(e.weekPct), r: 5, fill: out ? 'none' : col, 'fill-opacity': 0.75,
        stroke: out ? col : css('--panel'), 'stroke-width': out ? 1.5 : 2, style: 'cursor:pointer' });
      c.addEventListener('mousemove', ev => tip(tipHTML(e) + (out ? '<br><span class="muted">(off the scale, drawn at the edge)</span>' : ''), ev));
      c.addEventListener('mouseleave', () => tip(null));
      c.addEventListener('click', () => Earnings.show(e.date));
    });
  }

  function drawRevenue(S) {
    const host = document.getElementById('wkRevenue'); if (!host) return;
    // every completed report with revenue (not only those with a full week of prices)
    const R = data.earnings.filter(e => !e.upcoming && e.revenue != null);
    const { svg, W, H } = frame(host, 230);
    if (R.length < 2) { add(svg, 'text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'wk-ax' }, 'No revenue data from SEC filings for this period'); return; }
    const m = { l: 60, r: 10, t: 16, b: 24 };
    const vals = R.flatMap(e => [e.revenue, e.netIncome]).filter(v => v != null);
    const ticks = niceTicks(Math.min(0, ...vals), Math.max(...vals));
    const y0 = Math.min(0, ...vals, ticks[0]), y1 = Math.max(...vals, ticks[ticks.length - 1]);
    const y = v => m.t + (y1 - v) / (y1 - y0 || 1) * (H - m.t - m.b);
    const step = (W - m.l - m.r) / R.length, bw = Math.max(1.5, Math.min(18, step - 2));
    const x = i => m.l + i * step + step / 2;
    yAxis(svg, ticks, y, m.l, W - m.r, t => t === 0 ? '0' : fmtCap(Math.abs(t)).replace('$', t < 0 ? '−$' : '$'));
    yearLabels(svg, R, x, H, step);
    R.forEach((e, i) => {
      add(svg, 'rect', { x: x(i) - bw / 2, y: y(e.revenue), width: bw, height: Math.max(1, y(0) - y(e.revenue)), rx: Math.min(2, bw / 2),
        fill: e.recordRevenue ? css('--gold') : css('--accent'), opacity: e.recordRevenue ? 1 : 0.55 });
    });
    const pts = R.map((e, i) => e.netIncome == null ? null : [x(i), y(e.netIncome), e]).filter(Boolean);
    if (pts.length > 1) add(svg, 'path', { d: 'M' + pts.map(p => p[0] + ',' + p[1]).join('L'), fill: 'none', stroke: css('--text'), 'stroke-width': 2, 'stroke-linejoin': 'round', opacity: 0.85 });
    pts.forEach(([px, py, e]) => { if (e.recordProfit) star(svg, px, py - 9, 5); });
    R.forEach((e, i) => hover(svg, e, x(i), step, m.t, H - m.t - m.b));
  }

  let rz;
  window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (data && document.getElementById('earnStats')) { const S = compute(); if (S) drawAll(S); } }, 150); });

  return { render };
})();
