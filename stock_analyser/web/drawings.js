/* Drawing tools for the chart (TradingView-style): Horizontal line + Price range.
   Uses the globals `chart`, `candleSeries`, `data` from index.html.
   Drawings are stored per ticker in localStorage and anchored to (bar index, price),
   so they stay put when you zoom, pan, or switch between linear and log scale. */

const Drawings = (() => {
  const SVGNS = 'http://www.w3.org/2000/svg';
  let svg, layer, wrap;
  let items = [];          // { id, type: 'hline', price } | { id, type: 'range', a: {l, p}, b: {l, p} }
  let tool = 'cursor';     // 'cursor' | 'hline' | 'range'
  let magnet = loadPref('magnet', true);
  let selectedId = null;
  let draft = null;        // range being drawn
  let drag = null;         // active drag operation
  let ticker = null;
  let nodes = new Map();   // id -> { g, priceLine, ... }
  let rafId = null;

  function loadPref(k, d) { try { const v = localStorage.getItem('draw.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } }
  function savePref(k, v) { try { localStorage.setItem('draw.' + k, JSON.stringify(v)); } catch {} }
  function save() { if (ticker) try { localStorage.setItem('drawings:' + ticker, JSON.stringify(items)); } catch {} }
  function uid() { return Math.random().toString(36).slice(2, 10); }
  const cssv = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

  /* ---------------------------------------------------------- coordinates */
  function paneSize() {
    return { w: chart.timeScale().width(), h: chart.paneSize ? chart.paneSize().height : wrap.clientHeight - chart.timeScale().height() };
  }
  const xOf = l => chart.timeScale().logicalToCoordinate(l);
  const yOf = p => candleSeries.priceToCoordinate(p);
  const lOf = x => chart.timeScale().coordinateToLogical(x);
  const pOf = y => candleSeries.coordinateToPrice(y);

  function pointFromEvent(e, snap = true) {
    const r = svg.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    let l = lOf(x), p = pOf(y);
    if (l == null || p == null) return null;
    l = Math.round(l);
    if (snap && magnet) {
      const c = data.candles[Math.max(0, Math.min(data.candles.length - 1, l))];
      if (c && l >= 0 && l < data.candles.length) {
        let best = null;
        for (const v of [c.open, c.high, c.low, c.close]) {
          const d = Math.abs(yOf(v) - y);
          if (d < 24 && (!best || d < best.d)) best = { v, d };
        }
        if (best) p = best.v;
      }
    }
    return { l, p, x, y };
  }

  /* ---------------------------------------------------------- formatting */
  const fmtP = x => Math.abs(x) < 1 ? x.toFixed(4) : Math.abs(x) < 10 ? x.toFixed(3) : x.toFixed(2);
  function spanText(l1, l2) {
    const i1 = Math.max(0, Math.min(data.candles.length - 1, Math.min(l1, l2)));
    const i2 = Math.max(0, Math.min(data.candles.length - 1, Math.max(l1, l2)));
    const days = Math.round((new Date(data.candles[i2].time) - new Date(data.candles[i1].time)) / 864e5);
    const bars = Math.abs(l2 - l1);
    const y = Math.floor(days / 365), m = Math.floor((days % 365) / 30.4), d = Math.round(days % 365 % 30.4);
    const t = [y ? y + 'y' : '', m ? m + 'm' : '', (d || (!y && !m)) ? d + 'd' : ''].filter(Boolean).join(' ');
    return `${bars} bars, ${t}`;
  }

  /* ---------------------------------------------------------- attach to a (new) chart */
  function attach() {
    wrap = document.querySelector('.chart-wrap');
    if (!wrap) return;
    nodes.forEach(n => n.g && n.g.remove());
    nodes.clear();
    svg = document.createElementNS(SVGNS, 'svg');
    svg.id = 'drawLayer';
    svg.innerHTML = `<defs><clipPath id="paneClip"><rect id="paneClipRect" x="0" y="0" width="0" height="0"/></clipPath>
</defs>
      <g id="drawItems" clip-path="url(#paneClip)"></g>`;
    document.getElementById('chart').appendChild(svg);
    layer = svg.querySelector('#drawItems');
    svg.addEventListener('mousedown', onDown);
    svg.addEventListener('mousemove', onHover);
    wrap.addEventListener('mousedown', e => { if (tool === 'cursor' && !e.target.closest('.drawing') && !e.target.closest('.draw-tools')) select(null); });
    if (!rafId) loop();
    if (data && data.ticker !== ticker) load(data.ticker);
    else items.forEach(build);
    setTool(tool);
    renderToolbar();
  }

  function load(t) {
    ticker = t;
    selectedId = null;
    nodes.forEach(n => destroy(n));
    nodes.clear();
    try { items = JSON.parse(localStorage.getItem('drawings:' + t)) || []; } catch { items = []; }
    items.forEach(build);
    renderToolbar();
  }

  /* ---------------------------------------------------------- building SVG nodes */
  function el(tag, attrs, parent) {
    const n = document.createElementNS(SVGNS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }

  function build(it) {
    const g = el('g', { 'data-id': it.id, class: 'drawing ' + it.type }, layer);
    const n = { g, it };
    if (it.type === 'hline') {
      n.hit = el('line', { class: 'hit', 'stroke-width': 12, stroke: 'transparent' }, g);
      n.line = el('line', { class: 'ln', 'stroke-width': 1.5 }, g);
      n.h1 = el('circle', { class: 'handle', r: 5 }, g);
      n.priceLine = candleSeries.createPriceLine({ price: it.price, color: cssv('--accent'), lineVisible: false, axisLabelVisible: true, title: '' });
    } else {
      n.rect = el('rect', { class: 'box' }, g);
      n.top = el('line', { class: 'edge' }, g);
      n.bot = el('line', { class: 'edge' }, g);
      n.arrow = el('line', { class: 'arrow' }, g);
      n.head = el('path', { class: 'head' }, g);
      n.lblBg = el('rect', { class: 'lblbg', rx: 6 }, g);
      n.lbl1 = el('text', { class: 'lbl1', 'text-anchor': 'middle' }, g);
      n.lbl2 = el('text', { class: 'lbl2', 'text-anchor': 'middle' }, g);
      n.ha = el('circle', { class: 'handle', r: 5, 'data-h': 'a' }, g);
      n.hb = el('circle', { class: 'handle', r: 5, 'data-h': 'b' }, g);
    }
    nodes.set(it.id, n);
    return n;
  }

  function destroy(n) {
    if (n.priceLine) try { candleSeries.removePriceLine(n.priceLine); } catch {}
    n.g.remove();
  }

  /* ---------------------------------------------------------- render loop */
  function loop() {
    rafId = requestAnimationFrame(loop);
    if (!svg || !svg.isConnected || !chart) return;
    const { w, h } = paneSize();
    const clip = svg.querySelector('#paneClipRect');
    clip.setAttribute('width', w); clip.setAttribute('height', h);
    const accent = cssv('--accent');
    nodes.forEach(n => draw(n, w, h, accent));
    if (draft) draw(draft.node, w, h, accent);
  }

  function draw(n, w, h, accent) {
    const it = n.it, sel = it.id === selectedId;
    n.g.classList.toggle('sel', sel);
    if (it.type === 'hline') {
      const y = yOf(it.price);
      const vis = y != null;
      n.g.style.display = vis ? '' : 'none';
      if (!vis) return;
      for (const ln of [n.hit, n.line]) { ln.setAttribute('x1', 0); ln.setAttribute('x2', w); ln.setAttribute('y1', y); ln.setAttribute('y2', y); }
      n.line.setAttribute('stroke', accent);
      n.h1.setAttribute('cx', w / 2); n.h1.setAttribute('cy', y);
      n.priceLine.applyOptions({ price: it.price, color: accent });
      return;
    }
    const xa = xOf(it.a.l), xb = xOf(it.b.l), ya = yOf(it.a.p), yb = yOf(it.b.p);
    if ([xa, xb, ya, yb].some(v => v == null)) { n.g.style.display = 'none'; return; }
    n.g.style.display = '';
    const up = it.b.p >= it.a.p;
    const col = up ? cssv('--accent') : cssv('--down');
    const x1 = Math.min(xa, xb), x2 = Math.max(xa, xb), y1 = Math.min(ya, yb), y2 = Math.max(ya, yb);
    Object.entries({ x: x1, y: y1, width: Math.max(1, x2 - x1), height: Math.max(1, y2 - y1) }).forEach(([k, v]) => n.rect.setAttribute(k, v));
    n.rect.setAttribute('fill', col);
    for (const [ln, yy] of [[n.top, y1], [n.bot, y2]]) { ln.setAttribute('x1', x1); ln.setAttribute('x2', x2); ln.setAttribute('y1', yy); ln.setAttribute('y2', yy); ln.setAttribute('stroke', col); }
    const xm = (x1 + x2) / 2;
    n.arrow.setAttribute('x1', xm); n.arrow.setAttribute('x2', xm);
    n.arrow.setAttribute('y1', ya); n.arrow.setAttribute('y2', yb);
    n.arrow.setAttribute('stroke', col);
    const showArrow = Math.abs(yb - ya) > 12;
    n.arrow.style.display = n.head.style.display = showArrow ? '' : 'none';
    const dir = yb > ya ? 1 : -1;
    n.arrow.setAttribute('y2', yb - dir * 6);
    n.head.setAttribute('d', `M${xm - 5},${yb - dir * 8} L${xm + 5},${yb - dir * 8} L${xm},${yb} Z`);
    n.head.setAttribute('fill', col);

    const diff = it.b.p - it.a.p, pct = it.a.p ? diff / it.a.p * 100 : 0;
    n.lbl1.textContent = `${diff >= 0 ? '+' : '−'}${fmtP(Math.abs(diff))} (${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(2)}%)`;
    n.lbl2.textContent = spanText(it.a.l, it.b.l);
    const lw = Math.max(n.lbl1.getComputedTextLength(), n.lbl2.getComputedTextLength()) + 20, lh = 40;
    let ly = up ? y1 - lh - 8 : y2 + 8;
    ly = Math.max(4, Math.min(h - lh - 4, ly));
    const lx = Math.max(4, Math.min(w - lw - 4, xm - lw / 2));
    Object.entries({ x: lx, y: ly, width: lw, height: lh }).forEach(([k, v]) => n.lblBg.setAttribute(k, v));
    n.lblBg.setAttribute('fill', col);
    n.lbl1.setAttribute('x', lx + lw / 2); n.lbl1.setAttribute('y', ly + 17);
    n.lbl2.setAttribute('x', lx + lw / 2); n.lbl2.setAttribute('y', ly + 32);
    n.ha.setAttribute('cx', xa); n.ha.setAttribute('cy', ya);
    n.hb.setAttribute('cx', xb); n.hb.setAttribute('cy', yb);
    n.ha.setAttribute('stroke', col); n.hb.setAttribute('stroke', col);
  }

  /* ---------------------------------------------------------- mouse */
  function onHover(e) {
    if (tool !== 'cursor' || drag) return;
    svg.style.cursor = '';
  }

  function onDown(e) {
    if (e.button !== 0) return;
    const target = e.target.closest('.drawing');
    const pt = pointFromEvent(e);
    if (!pt) return;

    if (tool === 'hline') {
      const it = { id: uid(), type: 'hline', price: pt.p };
      items.push(it); build(it); selectedId = it.id; save();
      finishTool();
      e.preventDefault(); e.stopPropagation();
      return;
    }

    if (tool === 'range') {
      e.preventDefault(); e.stopPropagation();
      if (draft) { completeDraft(pt); return; }  // second click of click-click mode
      const it = { id: uid(), type: 'range', a: { l: pt.l, p: pt.p }, b: { l: pt.l, p: pt.p } };
      draft = { it, node: build(it), downX: e.clientX, downY: e.clientY };
      nodes.delete(it.id);
      startDrag(ev => { const q = pointFromEvent(ev); if (q) { it.b = { l: q.l, p: q.p }; } },
        ev => { if (Math.hypot(ev.clientX - draft.downX, ev.clientY - draft.downY) > 6) completeDraft(null); });
      return;
    }

    // cursor tool: select / move / resize existing drawing
    if (!target) { select(null); return; }
    e.preventDefault(); e.stopPropagation();
    const id = target.getAttribute('data-id');
    const it = items.find(x => x.id === id);
    select(id);
    const start = pointFromEvent(e, false);
    const handle = e.target.getAttribute('data-h');
    if (it.type === 'hline') {
      startDrag(ev => { const q = pointFromEvent(ev); if (q) it.price = q.p; }, save);
    } else if (handle) {
      startDrag(ev => { const q = pointFromEvent(ev); if (q) it[handle] = { l: q.l, p: q.p }; }, save);
    } else {
      const a0 = { ...it.a }, b0 = { ...it.b };
      startDrag(ev => {
        const q = pointFromEvent(ev, false); if (!q) return;
        const dl = q.l - start.l;
        const ya = yOf(a0.p) + (q.y - start.y), yb = yOf(b0.p) + (q.y - start.y);
        it.a = { l: a0.l + dl, p: pOf(ya) ?? a0.p };
        it.b = { l: b0.l + dl, p: pOf(yb) ?? b0.p };
      }, save);
    }
  }

  function completeDraft(pt) {
    const { it, node } = draft;
    if (pt) it.b = { l: pt.l, p: pt.p };
    draft = null;
    if (it.a.l === it.b.l && it.a.p === it.b.p) { node.g.remove(); return; }
    items.push(it); nodes.set(it.id, node); selectedId = it.id; save();
    finishTool();
  }

  function startDrag(move, end) {
    drag = true;
    const mm = ev => { move(ev); };
    const mu = ev => {
      window.removeEventListener('mousemove', mm);
      window.removeEventListener('mouseup', mu);
      drag = null;
      end && end(ev);
    };
    window.addEventListener('mousemove', mm);
    window.addEventListener('mouseup', mu);
  }

  // in click-click mode for the range tool, follow the mouse until the second click
  window.addEventListener('mousemove', ev => {
    if (draft && !drag && svg) { const q = pointFromEvent(ev); if (q) draft.it.b = { l: q.l, p: q.p }; }
  });

  /* ---------------------------------------------------------- selection / tools */
  function select(id) { selectedId = id; renderToolbar(); }

  function finishTool() { setTool('cursor'); }

  function setTool(t) {
    tool = t;
    if (draft && t !== 'range') { draft.node.g.remove(); draft = null; }
    if (svg) {
      svg.classList.toggle('drawing-mode', t !== 'cursor');
      svg.style.cursor = t === 'cursor' ? '' : 'crosshair';
    }
    renderToolbar();
  }

  function removeSelected() {
    if (!selectedId) return;
    const n = nodes.get(selectedId);
    if (n) destroy(n);
    nodes.delete(selectedId);
    items = items.filter(x => x.id !== selectedId);
    selectedId = null; save(); renderToolbar();
  }

  function removeAll() {
    if (!items.length) return;
    nodes.forEach(destroy); nodes.clear(); items = []; selectedId = null; save(); renderToolbar();
  }

  function renderToolbar() {
    const tb = document.getElementById('drawTools');
    if (!tb) return;
    tb.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === tool));
    const m = tb.querySelector('[data-act="magnet"]'); if (m) m.classList.toggle('on', magnet);
    const d = tb.querySelector('[data-act="delete"]'); if (d) d.disabled = !selectedId;
    const c = tb.querySelector('[data-act="clear"]'); if (c) c.disabled = !items.length;
  }

  function onToolbarClick(e) {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.tool) setTool(tool === b.dataset.tool && b.dataset.tool !== 'cursor' ? 'cursor' : b.dataset.tool);
    else if (b.dataset.act === 'magnet') { magnet = !magnet; savePref('magnet', magnet); renderToolbar(); }
    else if (b.dataset.act === 'delete') removeSelected();
    else if (b.dataset.act === 'clear') removeAll();
  }

  document.addEventListener('keydown', e => {
    if (!svg || !svg.isConnected || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
    if (e.key === 'Escape') { setTool('cursor'); select(null); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) { e.preventDefault(); removeSelected(); }
    else if (e.altKey && e.key.toLowerCase() === 'h') { e.preventDefault(); setTool('hline'); }
    else if (e.altKey && e.key.toLowerCase() === 'r') { e.preventDefault(); setTool('range'); }
  });

  return { attach, load, onToolbarClick, setTool };
})();
