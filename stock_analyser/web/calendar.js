/* Home-screen earnings calendar: every NYSE / Nasdaq company reporting on a day, ranked by market cap.
   Uses helpers from index.html (fmtCap, fmtDate, esc, run, store). */

const EarnCal = (() => {
  const S = {
    view: 'today',                            // today | tomorrow | week | date (always opens on today)
    pick: '',                                 // custom date (YYYY-MM-DD)
    exch: store.get('cal.exch', 'all'),       // all | NYSE | Nasdaq | other
    timing: store.get('cal.timing', 'all'),   // all | Before open | After close
    minCap: store.get('cal.minCap', 0),       // minimum market cap in $
    q: '',
    slot: 'all',                              // release-time filter (Vilnius time)
    sort: 'marketCap', dir: -1,
  };
  let cache = {}, pending = {}, errors = {};
  const times = {}, timesPending = {};   // date -> {ticker: release-time info}

  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = () => iso(new Date());
  const addDays = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return iso(d); };
  const weekday = s => new Date(s + 'T00:00:00').getDay();
  const dayName = s => {
    if (s === today()) return 'Today';
    if (s === addDays(today(), 1)) return 'Tomorrow';
    return new Date(s + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long' });
  };
  const fmtEps = x => x == null ? '—' : (x < 0 ? '−$' : '$') + Math.abs(x).toFixed(2);

  function range() {
    if (S.view === 'today') return [today(), 1];
    if (S.view === 'tomorrow') return [addDays(today(), 1), 1];
    if (S.view === 'week') return [today(), 7];
    return [S.pick || today(), 1];
  }

  // each view (date range) loads independently, so switching views never waits on another request
  function load(start, n) {
    const key = start + '/' + n;
    if (cache[key] || pending[key]) return;
    delete errors[key];
    pending[key] = fetch(`api/earnings-calendar?start=${start}&days=${n}`)
      .then(async r => { const j = await r.json(); if (!r.ok || j.error) throw new Error(j.error || r.statusText); cache[key] = j.days; })
      .catch(e => { errors[key] = /fetch/i.test(e.message) ? 'The analysis engine is not running. Close this window and open Stock Analyser.bat again.' : 'Could not load the earnings calendar: ' + e.message; })
      .finally(() => { delete pending[key]; render(); });
  }

  // exact / expected release times arrive separately (first lookup of a busy day can take a while)
  function loadTimes(d) {
    if (times[d] || timesPending[d]) return;
    timesPending[d] = fetch(`api/earnings-times?date=${d}`).then(r => r.json())
      .then(j => { times[d] = j.error ? {} : j; }).catch(() => { times[d] = {}; })
      .finally(() => { delete timesPending[d]; render(); });
  }
  const tinfo = r => times[r.date] ? (times[r.date][r.ticker] || { status: 'unknown' }) : null;
  const toMin = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  // minutes after midnight (Vilnius) for sorting; windows sort just before the US open / just after the close
  function minutes(r) {
    const t = tinfo(r); if (!t) return null;
    if (t.time) return toMin(t.time) + (t.nextDay ? 1440 : 0);   // after midnight in Vilnius = end of the day
    if (t.status === 'window') return t.window.startsWith('before') ? toMin(t.usOpen) - 0.5 : toMin(t.usClose) + 0.5;
    return null;
  }
  const slotOf = r => { const t = tinfo(r); return !t ? null : t.time ? t.time + (t.nextDay ? ' +1d' : '') : t.status === 'window' ? t.window : 'unknown'; };
  const nd = t => t.nextDay ? '<sup class="nd" title="After midnight in Vilnius: the next calendar day">+1d</sup>' : '';

  function timeCell(r) {
    const t = tinfo(r);
    if (!t) return '<span class="muted">…</span>';
    if (t.status === 'released') return `<div class="vt" title="Released at ${esc(t.et)} New York time"><b class="mono">${t.time}${nd(t)}</b><span class="vt-s ok">✓ released</span></div>`;
    if (t.status === 'expected') return `<div class="vt" title="Same time as last quarter's release (${esc(t.et)} New York, ${fmtDate(t.basis)})"><b class="mono">${t.time}${nd(t)}</b><span class="vt-s">expected</span></div>`;
    if (t.status === 'window') return `<div class="vt" title="No exact time published yet: the US market ${t.window.startsWith('before') ? 'opens' : 'closes'} at ${t.window.slice(-5)} Vilnius time"><span class="mono">${esc(t.window)}</span><span class="vt-s">no exact time</span></div>`;
    return '<span class="muted">—</span>';
  }

  function filtered(rows, ignoreSlot) {
    const q = S.q.trim().toLowerCase();
    return rows.filter(r =>
      (S.exch === 'all' || (S.exch === 'other' ? !['NYSE', 'Nasdaq'].includes(r.exchange) : r.exchange === S.exch)) &&
      (S.timing === 'all' || r.timing === S.timing) &&
      (!S.minCap || (r.marketCap || 0) >= S.minCap) &&
      (!q || r.ticker.toLowerCase().includes(q) || r.name.toLowerCase().includes(q)) &&
      (ignoreSlot || S.slot === 'all' || slotOf(r) === S.slot));
  }

  function sorted(rows) {
    const k = S.sort, d = S.dir;
    const v = r => k === 'change' ? change(r) : k === 'vtime' ? minutes(r) : r[k];
    return [...rows].sort((a, b) => {
      const x = v(a), y = v(b);
      if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
      return (typeof x === 'string' ? x.localeCompare(y) : x - y) * d;
    });
  }
  const change = r => r.epsForecast != null && r.lastYearEps != null && r.lastYearEps !== 0 ? (r.epsForecast / Math.abs(r.lastYearEps) - Math.sign(r.lastYearEps)) * 100 : null;

  const COLS = [['#', null], ['Company', 'ticker'], ['Time (Vilnius)', 'vtime'], ['Exchange', 'exchange'], ['Market cap', 'marketCap'], ['Reports', 'timing'],
    ['EPS forecast', 'epsForecast'], ['EPS a year ago', 'lastYearEps'], ['Expected change', 'change'], ['Analysts', 'estimates'], ['', null]];

  function table(rows) {
    if (!rows.length) return '';
    const maxCap = Math.max(...rows.map(r => r.marketCap || 0), 1);
    return `<table class="cal-table"><thead><tr>${COLS.map(([l, k]) => `<th ${k ? `data-k="${k}"` : ''} class="${k ? 'sortable' : ''}">${l}${S.sort === k ? (S.dir > 0 ? ' ↑' : ' ↓') : ''}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r, i) => { const ch = change(r); return `<tr data-t="${esc(r.ticker)}">
        <td class="muted mono">${i + 1}</td>
        <td><div class="cal-co"><b>${esc(r.ticker)}</b><span>${esc(r.name)}</span></div></td>
        <td>${timeCell(r)}</td>
        <td><span class="xpill ${r.exchange === 'NYSE' ? 'nyse' : r.exchange === 'Nasdaq' ? 'nasdaq' : ''}">${esc(r.exchange)}</span></td>
        <td><div class="cap-cell"><span class="mono">${r.marketCap ? fmtCap(r.marketCap) : '—'}</span><div class="capbar"><i style="width:${Math.max(2, Math.sqrt((r.marketCap || 0) / maxCap) * 100)}%"></i></div></div></td>
        <td>${r.timing === 'Before open' ? '<span class="tpill pre">☀ Before open</span>' : r.timing === 'After close' ? '<span class="tpill post">☾ After close</span>' : '<span class="muted">Not specified</span>'}</td>
        <td class="mono">${fmtEps(r.epsForecast)}</td>
        <td class="mono muted">${fmtEps(r.lastYearEps)}</td>
        <td class="mono ${ch == null ? '' : ch >= 0 ? 'pos' : 'neg'}">${ch == null ? '<span class="muted">—</span>' : (ch >= 0 ? '+' : '') + ch.toFixed(0) + '%'}</td>
        <td class="mono muted">${r.estimates ?? '—'}</td>
        <td><button class="btn cal-go" data-go="${esc(r.ticker)}">Analyse →</button></td>
      </tr>`; }).join('')}</tbody></table>`;
  }

  function slotChips(rows) {
    if (!rows.length) return '';
    const known = rows.every(r => tinfo(r));
    const counts = {};
    rows.forEach(r => { const s = slotOf(r); if (s) counts[s] = (counts[s] || 0) + 1; });
    const keyMin = s => s === 'unknown' ? 1e9 : s.startsWith('before') ? toMin(s.slice(-5)) - 0.5 : s.startsWith('after') ? toMin(s.slice(-5)) + 0.5 : toMin(s.slice(0, 5)) + (s.endsWith('+1d') ? 1440 : 0);
    const slots = Object.keys(counts).sort((a, b) => keyMin(a) - keyMin(b));
    const lbl = s => s === 'unknown' ? 'Unknown' : s;
    return `<div class="cal-slots"><span class="lbl">Release time (Vilnius)</span>
      <button data-s="all" class="${S.slot === 'all' ? 'on' : ''}">All</button>
      ${slots.map(s => `<button data-s="${esc(s)}" class="${S.slot === s ? 'on' : ''}">${lbl(s)} <i>${counts[s]}</i></button>`).join('')}
      ${known ? '' : '<span class="muted">loading times…</span>'}</div>`;
  }

  function controls(total, shown, loading) {
    const caps = [[0, 'Any size'], [1e9, '> $1B'], [10e9, '> $10B'], [100e9, '> $100B']];
    return `<div class="cal-ctrl">
      <div class="seg" id="calView">
        <button data-v="today" class="${S.view === 'today' ? 'on' : ''}">Today</button>
        <button data-v="tomorrow" class="${S.view === 'tomorrow' ? 'on' : ''}">Tomorrow</button>
        <button data-v="week" class="${S.view === 'week' ? 'on' : ''}">Next 7 days</button>
      </div>
      <label class="cal-date ${S.view === 'date' ? 'on' : ''}">Date <input type="date" id="calDate" value="${S.view === 'date' ? S.pick : ''}"></label>
      <div class="seg" id="calExch">${[['all', 'All exchanges'], ['NYSE', 'NYSE'], ['Nasdaq', 'Nasdaq'], ['other', 'Other']].map(([v, l]) => `<button data-v="${v}" class="${S.exch === v ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="seg" id="calTime">${[['all', 'Any time'], ['Before open', '☀ Before open'], ['After close', '☾ After close']].map(([v, l]) => `<button data-v="${v}" class="${S.timing === v ? 'on' : ''}">${l}</button>`).join('')}</div>
      <select id="calCap">${caps.map(([v, l]) => `<option value="${v}" ${S.minCap == v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <input id="calQ" class="cal-q" placeholder="Filter ticker or company" value="${esc(S.q)}">
      <span class="cal-count">${loading ? 'Loading…' : `<b>${shown}</b> of ${total} companies`}</span>
    </div>`;
  }

  async function render() {
    const el = document.getElementById('calendar');
    if (!el) return;
    const [start, n] = range(), key = start + '/' + n, data = cache[key], lastErr = errors[key], loading = !data && !lastErr;
    if (loading) load(start, n);
    const daysList = data ? Object.keys(data).sort() : [];
    const all = daysList.flatMap(d => data[d]);
    if (data) daysList.forEach(loadTimes);
    if (S.slot !== 'all' && !all.some(r => slotOf(r) === S.slot)) S.slot = 'all';
    const shownAll = filtered(all);
    const title = S.view === 'week' ? `${fmtDate(start)} – ${fmtDate(addDays(start, 6))}` : `${dayName(start)} · ${fmtDate(start)}`;
    let body;
    if (lastErr) body = `<div class="empty">${esc(lastErr)}</div>`;
    else if (!data) body = `<div class="empty">Loading earnings calendar…</div>`;
    else if (n === 1 && [0, 6].includes(weekday(start)) && !all.length) body = `<div class="empty">The market is closed on ${dayName(start).toLowerCase() === 'today' ? 'weekends' : 'this day'} — no earnings reports. Try “Next 7 days”.</div>`;
    else if (!shownAll.length) body = `<div class="empty">No companies match these filters.</div>`;
    else if (n === 1) body = table(sorted(shownAll));
    else body = daysList.map(d => { const rows = sorted(filtered(data[d])); return rows.length ? `<div class="cal-day"><h4>${dayName(d)} · ${fmtDate(d)} <span class="muted">${rows.length} companies</span></h4>${table(rows)}</div>` : ''; }).join('');
    el.innerHTML = `<div class="card cal-card">
      <div class="card-head"><h3>Earnings calendar</h3><span class="hint">${title} · all NYSE & Nasdaq companies, ranked by market cap · times in Vilnius time · click a row to analyse</span></div>
      ${controls(all.length, shownAll.length, loading)}
      ${data ? slotChips(filtered(all, true)) : ''}
      <div class="tbl-wrap">${body}</div>
      <p class="cal-foot">Source: Nasdaq.com earnings calendar (covers every US exchange) · exchanges from SEC listings · release times from Earnings Whispers: <b>released</b> = the actual time today, <b>expected</b> = the same time as the company's last quarterly release (companies keep a fixed schedule), converted to Vilnius time for that date · "Expected change" = analysts' EPS forecast vs the same quarter last year.</p>
    </div>`;
    bind(el);
  }

  function bind(el) {
    const seg = (id, key, after) => el.querySelector('#' + id).addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      S[key] = b.dataset.v; if (key !== 'view') store.set('cal.' + key, S[key]);
      after ? after() : render();
    });
    seg('calView', 'view', () => { render(); });
    seg('calExch', 'exch'); seg('calTime', 'timing');
    const sl = el.querySelector('.cal-slots');
    if (sl) sl.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; S.slot = b.dataset.s; render(); });
    el.querySelector('#calDate').addEventListener('change', e => { if (!e.target.value) return; S.pick = e.target.value; S.view = 'date'; render(); });
    el.querySelector('#calCap').addEventListener('change', e => { S.minCap = +e.target.value; store.set('cal.minCap', S.minCap); render(); });
    const q = el.querySelector('#calQ');
    q.addEventListener('input', () => { S.q = q.value; const pos = q.selectionStart; render().then(() => { const n = document.getElementById('calQ'); n.focus(); n.setSelectionRange(pos, pos); }); });
    el.querySelectorAll('th.sortable').forEach(th => th.addEventListener('click', () => {
      const k = th.dataset.k; S.dir = S.sort === k ? -S.dir : (['ticker', 'exchange', 'timing', 'vtime'].includes(k) ? 1 : -1); S.sort = k; render();
    }));
    el.querySelectorAll('tbody tr').forEach(tr => tr.addEventListener('click', () => run(tr.dataset.t)));
  }

  return { render };
})();
