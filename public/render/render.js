// Tallycast — output renderer (vMix Web Browser input, 1920x1080, transparent)
// URL: /render/?mode=l3|popup|bug   [&debug=1] [&checker=1] [&safe=1] [&preview=1 (driven by panel via postMessage)]
(() => {
  const qs = new URLSearchParams(location.search);
  const MODE = ['l3', 'popup', 'bug'].includes(qs.get('mode')) ? qs.get('mode') : 'l3';
  const PREVIEW = qs.has('preview');
  const CLIENT_ID = Math.random().toString(36).slice(2, 7);
  // OBS Browser Source exposes window.obsstudio: never draw the test checkerboard / safe-zone there, even if the URL has them.
  const IN_OBS = typeof window.obsstudio !== 'undefined';
  ['debug', 'checker', 'safe'].forEach((k) => qs.has(k) && !(IN_OBS && k !== 'debug') && document.body.classList.add(k));
  if (qs.has('checker') && !IN_OBS && !qs.has('preview')) {
    const w = document.createElement('div'); w.className = 'testbanner';
    w.textContent = 'TRANG XEM THỬ: nền ô vuông = vùng trong suốt. Không dùng link này cho vMix/OBS, hãy bấm "Copy" trong Link Output (link không có &checker).';
    document.getElementById('stage').appendChild(w); // script runs at the end of <body>, so #stage exists
  }

  const $ = (id) => document.getElementById(id);
  const card = $('card'), root = document.documentElement;
  card.classList.add('mode-' + MODE);

  const stage = $('stage');
  const fit = () => { stage.style.transform = `scale(${Math.min(innerWidth / 1920, innerHeight / 1080)})`; };
  addEventListener('resize', fit); fit();

  // ---------------- KV + fonts ----------------
  let K = { primary: '#ff6a00', accent: '#00d1ff', text: '#fff', muted: '#a9adbd', series: ['#ff6a00', '#00d1ff'], font: 'Be Vietnam Pro', titleFont: 'Be Vietnam Pro' };
  const loadedCss = new Set(), loadedFaces = new Set();

  function hexToRgba(hex, a) {
    const h = (hex || '#000').replace('#', ''); const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }
  const isLight = (hex) => { const h = (hex || '#000').replace('#', ''); const n = parseInt(h.slice(0, 6), 16); return ((n >> 16 & 255) * .299 + (n >> 8 & 255) * .587 + (n & 255) * .114) > 160; };

  async function loadFonts(fonts) {
    const waits = [];
    for (const f of fonts || []) {
      if (f.css) for (const href of f.css) {
        if (loadedCss.has(href)) continue; loadedCss.add(href);
        const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l);
        waits.push(new Promise((r) => { l.onload = r; l.onerror = r; }));
      }
      if (f.file && !loadedFaces.has(f.family + f.file)) {
        loadedFaces.add(f.family + f.file);
        // One file covers all weights: declare a weight range so the browser doesn't fake bold.
        const face = new FontFace(f.family, `url("${f.file}")`, { weight: '100 900' });
        document.fonts.add(face); waits.push(face.load().catch(() => {}));
      }
    }
    await Promise.all(waits);
    const fams = [...new Set((fonts || []).map((f) => f.family))];
    await Promise.race([Promise.all(fams.flatMap((fm) => [400, 600, 700, 800, 900].map((w) => document.fonts.load(`${w} 40px "${fm}"`)))).catch(() => {}),
                        new Promise((r) => setTimeout(r, 1500))]);
  }

  function applyKV(kv) {
    if (!kv) return;
    curKV = kv;
    const c = kv.colors || {};
    const s = root.style;
    s.setProperty('--kv-primary', c.primary); s.setProperty('--kv-accent', c.accent);
    s.setProperty('--kv-bg', hexToRgba(c.bg, kv.bgOpacity ?? 0.92));
    s.setProperty('--kv-row', isLight(c.bg) ? 'rgba(0,0,0,.06)' : 'rgba(255,255,255,.07)');
    s.setProperty('--kv-text', c.text); s.setProperty('--kv-muted', c.muted);
    s.setProperty('--kv-radius', (kv.radius ?? 10) + 'px');
    s.setProperty('--kv-font-title', `"${kv.fonts?.title || 'Be Vietnam Pro'}", "Be Vietnam Pro", sans-serif`);
    s.setProperty('--kv-font-body', `"${kv.fonts?.body || 'Be Vietnam Pro'}", "Be Vietnam Pro", sans-serif`);
    s.setProperty('--kv-title-transform', kv.uppercaseTitle === false ? 'none' : 'uppercase');
    const logo = $('logo');
    if (kv.logo) { if (logo.getAttribute('src') !== kv.logo) logo.src = kv.logo; logo.classList.add('on'); } else logo.classList.remove('on');
    K = { primary: c.primary, accent: c.accent, text: c.text, muted: c.muted, bg: c.bg,
          series: (c.series && c.series.length ? c.series : [c.primary, c.accent]), font: kv.fonts?.body || 'Be Vietnam Pro', titleFont: kv.fonts?.title || 'Be Vietnam Pro' };
  }

  // ---------------- charts ----------------
  const chart = echarts.init($('chart'), null, { renderer: 'canvas', devicePixelRatio: 1 });
  let FS = MODE === 'bug' ? 18 : MODE === 'l3' ? 24 : 28;
  const anim = { animationDuration: 700, animationDurationUpdate: 700, animationEasingUpdate: 'cubicOut' };
  const fmt = (v) => Number(v).toLocaleString('vi-VN', { maximumFractionDigits: 1 });
  let ITEM_COLORS = []; // team colours of the graphic being drawn (from the team registry), by item index
  const col = (i) => ITEM_COLORS[i] || K.series[i % K.series.length];

  // A small still picture for an asset: images as-is, videos use their poster frame (made by the server with ffmpeg).
  const still = (m) => (!m ? '' : m.type === 'video' ? (m.poster || '') : m.url);
  // Category labels with a small logo in front (asset library mapping).
  function imgLabel(g) {
    const imgs = (g.images || []).map((x) => (still(x) ? { url: still(x) } : null)); if (!imgs.some(Boolean)) return {};
    const size = Math.round(FS * 1.35), rich = {};
    g.labels.forEach((l, i) => { if (imgs[i]) rich['i' + i] = { width: size, height: size, align: 'center', backgroundColor: { image: imgs[i].url } }; });
    return { rich, formatter: (v) => { const i = g.labels.indexOf(v); return imgs[i] ? `${v}  {i${i}|}` : v; } };
  }
  const B = {
    bar(g) {
      return { ...anim, backgroundColor: 'transparent', textStyle: { fontFamily: K.font },
        grid: { left: 6, right: 110, top: 4, bottom: 4, containLabel: true },
        xAxis: { type: 'value', max: 'dataMax', show: false },
        yAxis: { type: 'category', inverse: true, data: g.labels, animationDuration: 300, animationDurationUpdate: 300, axisLine: { show: false }, axisTick: { show: false },
                 axisLabel: { color: K.text, fontSize: FS, fontFamily: K.font, fontWeight: 600, interval: 0, ...imgLabel(g) } },
        series: [{ type: 'bar', realtimeSort: true, barCategoryGap: '28%', itemStyle: { borderRadius: [0, 6, 6, 0] },
          data: g.values.map((v, i) => ({ value: v, itemStyle: { color: col(i) } })),
          label: { show: true, position: 'right', color: K.text, fontSize: FS, fontWeight: 800, fontFamily: K.titleFont, valueAnimation: true, formatter: (p) => fmt(p.value) + g.unit } }],
      };
    },
    donut(g) {
      const bug = MODE === 'bug';
      return { ...anim, backgroundColor: 'transparent', textStyle: { fontFamily: K.font },
        legend: bug ? { show: false } : { orient: 'vertical', right: 20, top: 'middle', icon: 'circle', itemGap: 16, itemWidth: (g.images || []).some(still) ? Math.round(FS * 1.4) : 25, itemHeight: (g.images || []).some(still) ? Math.round(FS * 1.4) : 14,
          data: g.labels.map((l, i) => (still(g.images?.[i]) ? { name: l, icon: 'image://' + still(g.images[i]) } : { name: l })),
          textStyle: { color: K.text, fontSize: FS, fontFamily: K.font }, formatter: (n) => { const i = g.labels.indexOf(n); return `${n}  ${fmt(g.values[i])}${g.unit}`; } },
        series: [{ type: 'pie', radius: ['52%', '90%'], center: [bug ? '50%' : '30%', '50%'],
          itemStyle: { borderColor: K.bg, borderWidth: 4 },
          label: { show: !bug, position: 'inside', color: '#fff', fontSize: FS * .8, fontWeight: 800, fontFamily: K.titleFont, formatter: '{d}%' },
          data: g.labels.map((l, i) => ({ name: l, value: g.values[i], itemStyle: { color: col(i) } })) }],
      };
    },
    line(g) {
      return { ...anim, backgroundColor: 'transparent', textStyle: { fontFamily: K.font },
        grid: { left: 6, right: 110, top: 16, bottom: 4, containLabel: true },
        xAxis: { type: 'category', data: g.labels, boundaryGap: false, axisLine: { lineStyle: { color: K.muted } }, axisLabel: { color: K.muted, fontSize: FS * .8, fontFamily: K.font } },
        yAxis: { type: 'value', splitLine: { lineStyle: { color: hexToRgba(K.text, .1) } }, axisLabel: { color: K.muted, fontSize: FS * .75, fontFamily: K.font } },
        series: [{ type: 'line', smooth: true, data: g.values, symbolSize: 10, lineStyle: { width: 5, color: K.primary }, itemStyle: { color: K.primary },
          areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: hexToRgba(K.primary, .55) }, { offset: 1, color: hexToRgba(K.primary, 0) }]) },
          endLabel: { show: true, color: K.text, fontSize: FS, fontWeight: 800, fontFamily: K.titleFont, valueAnimation: true, formatter: (p) => fmt(p.value) + g.unit } }],
      };
    },
    versus(g) {
      const [a = 0, b = 0] = g.values; const tot = (a + b) || 1;
      const pa = +(a / tot * 100).toFixed(1), pb = +(100 - pa).toFixed(1);
      const im = [0, 1].map((i) => still(g.images?.[i]));
      const lsz = Math.round(FS * 1.6);
      const rich = Object.fromEntries(im.map((u, i) => [ 'm' + i, u ? { width: lsz, height: lsz, backgroundColor: { image: u } } : {} ]));
      const lab = (i, pct) => { const t = MODE === 'bug' ? `${pct}%` : `${g.labels[i] || ''}  ${pct}%`; return !im[i] ? t : i === 0 ? `{m0|}  ${t}` : `${t}  {m1|}`; };
      return { ...anim, backgroundColor: 'transparent', grid: { left: 0, right: 0, top: 6, bottom: 6 },
        xAxis: { type: 'value', max: 100, show: false }, yAxis: { type: 'category', data: [''], show: false },
        series: [
          { type: 'bar', stack: 'v', data: [pa], barWidth: '78%', itemStyle: { color: g.colorA || col(0), borderRadius: [8, 0, 0, 8] },
            label: { show: true, position: 'insideLeft', color: '#fff', fontSize: FS * 1.25, fontWeight: 900, fontFamily: K.titleFont, rich, formatter: () => lab(0, pa) } },
          { type: 'bar', stack: 'v', data: [pb], itemStyle: { color: g.colorB || col(1), borderRadius: [0, 8, 8, 0] },
            label: { show: true, position: 'insideRight', color: '#fff', fontSize: FS * 1.25, fontWeight: 900, fontFamily: K.titleFont, rich, formatter: () => lab(1, pb) } }],
      };
    },
  };

  B.gauge = (g) => {
    const v = g.values[0] || 0, bug = MODE === 'bug';
    return { ...anim, backgroundColor: 'transparent',
      series: [{ type: 'gauge', min: 0, max: g.max || 100, startAngle: 200, endAngle: -20, radius: bug ? '105%' : '95%', center: ['50%', bug ? '62%' : '60%'],
        progress: { show: true, roundCap: true, width: bug ? 16 : 26, itemStyle: { color: K.primary } },
        axisLine: { roundCap: true, lineStyle: { width: bug ? 16 : 26, color: [[1, hexToRgba(K.text, .12)]] } },
        pointer: { show: false }, axisTick: { show: false }, splitLine: { show: false },
        axisLabel: { show: !bug, distance: -60, color: K.muted, fontSize: FS * .7, fontFamily: K.font, formatter: (x) => (x === 0 || x === g.max ? fmt(x) : '') },
        title: { show: !bug && !!g.labels[0], offsetCenter: [0, '38%'], color: K.muted, fontSize: FS, fontFamily: K.font },
        detail: { valueAnimation: true, offsetCenter: [0, bug ? '0%' : '-5%'], color: K.text, fontSize: bug ? 44 : FS * 2.6, fontWeight: 900, fontFamily: K.titleFont,
          formatter: (x) => fmt(Math.round(x * 10) / 10) + (g.unit || '') },
        data: [{ value: v, name: g.labels[0] || '' }] }],
      graphic: still(g.images?.[0]) && !bug ? { elements: [{ type: 'image', left: 'center', top: '20%', z: 10,
        style: { image: still(g.images[0]), width: Math.round(FS * 2.6), height: Math.round(FS * 2.6) } }] } : { elements: [] },
    };
  };

  const measureCtx = document.createElement('canvas').getContext('2d');
  const textWidth = (s, px, font, weight = 400) => { measureCtx.font = `${weight} ${px}px ${font}`; return measureCtx.measureText(String(s)).width; };
  B.radar = (g) => {
    // Each axis gets its own scale: metrics usually have different units (kills vs damage).
    const axisMax = g.columns.map((_, j) => { const m = Math.max(...g.matrix.map((r) => r[j] || 0), 0); return m > 0 ? m * 1.15 : 1; });
    // Size the web in pixels so every axis name fits inside the chart box (between the side photos):
    // a % radius ignores label width, so long names ("Sát thương", "Headshot %") were cut at the canvas edge.
    // The radar canvas spans the whole body (see render()); the web sits between the side photos and its labels may
    // reach a little into the photo slots, which are mostly transparent around the player.
    const bodyEl = card.querySelector('.body'), cs = getComputedStyle(bodyEl);
    const dl = parseFloat(cs.getPropertyValue('--decor-l')) || 0, dr = parseFloat(cs.getPropertyValue('--decor-r')) || 0;
    const nameFS = FS * .8, gap = 12, H = chart.getHeight(), legendH = FS * 1.9;
    const W = chart.getWidth() - (dl + dr) * .78;
    const n = g.columns.length, ang = (j) => Math.PI / 2 - (2 * Math.PI * j) / n; // ECharts starts at 12 o'clock, clockwise
    let rW = Infinity, rUp = Infinity, rDown = Infinity;
    g.columns.forEach((c, j) => {
      const cx = Math.cos(ang(j)), sy = Math.sin(ang(j)), lw = textWidth(c, nameFS, K.font, 600);
      if (Math.abs(cx) > .05) rW = Math.min(rW, (W / 2 - 6 - lw - gap * Math.abs(cx)) / Math.abs(cx)); // side labels extend outward
      const vRoom = (H - legendH) / 2 - nameFS - gap - 6; // labels sit above the top / below the bottom vertices
      if (sy > .05) rUp = Math.min(rUp, vRoom / Math.max(sy, .5));
      if (sy < -.05) rDown = Math.min(rDown, vRoom / Math.max(-sy, .5));
    });
    const cap = Math.min(W, H - legendH) / 2 * (MODE === 'popup' ? .82 : .74);
    const radius = Math.max(30, Math.min(rW, rUp, rDown, cap));
    return { ...anim, backgroundColor: 'transparent',
      legend: { bottom: 0, icon: 'circle', itemGap: 22, itemWidth: (g.images || []).some(still) ? Math.round(FS * 1.3) : 25, itemHeight: (g.images || []).some(still) ? Math.round(FS * 1.3) : 14,
        textStyle: { color: K.text, fontSize: FS * .85, fontFamily: K.font }, data: g.labels.map((l, i) => (still(g.images?.[i]) ? { name: l, icon: 'image://' + still(g.images[i]) } : { name: l })) },
      radar: { center: [Math.round((dl * .78 + chart.getWidth() - dr * .78) / 2), Math.round((H - legendH) / 2)], radius: Math.round(radius), nameGap: gap, indicator: g.columns.map((c, j) => ({ name: c, max: axisMax[j] })),
        axisName: { color: K.text, fontSize: nameFS, fontFamily: K.font, fontWeight: 600 },
        splitLine: { lineStyle: { color: hexToRgba(K.text, .15) } }, splitArea: { show: false }, axisLine: { lineStyle: { color: hexToRgba(K.text, .15) } } },
      series: [{ type: 'radar', symbolSize: 6,
        data: g.labels.map((l, i) => ({ name: l, value: g.matrix[i], lineStyle: { width: 3, color: col(i) }, itemStyle: { color: col(i) }, areaStyle: { color: hexToRgba(col(i), .25) } })) }],
    };
  };

  // Bar race: each value column is a frame (period); the renderer steps through frames on its own timer.
  let raceTimer = null, raceFrame = 0, raceG = null, raceMs = 0;
  B.barrace = (g, f = raceFrame) => {
    const frame = Math.min(f, g.columns.length - 1);
    const dur = g.raceSec * 1000;
    return { backgroundColor: 'transparent', animationDuration: 0, animationDurationUpdate: dur * .9, animationEasing: 'linear', animationEasingUpdate: 'linear',
      grid: { left: 6, right: 120, top: 4, bottom: 4, containLabel: true },
      xAxis: { type: 'value', max: 'dataMax', show: false },
      yAxis: { type: 'category', inverse: true, data: g.labels, max: Math.min(g.topN, g.labels.length) - 1, animationDuration: 300, animationDurationUpdate: 300,
               axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: K.text, fontSize: FS, fontFamily: K.font, fontWeight: 600, interval: 0, ...imgLabel(g) } },
      series: [{ type: 'bar', realtimeSort: true, barCategoryGap: '25%', itemStyle: { borderRadius: [0, 6, 6, 0] },
        data: g.matrix.map((r, i) => ({ value: r[frame] ?? 0, itemStyle: { color: col(i) } })),
        label: { show: true, position: 'right', color: K.text, fontSize: FS, fontWeight: 800, fontFamily: K.titleFont, valueAnimation: true, formatter: (p) => fmt(Math.round(p.value)) + g.unit } }],
      graphic: { elements: [{ type: 'text', right: 30, bottom: 20, z: 100,
        style: { text: g.columns[frame] || '', font: `900 ${MODE === 'popup' ? 72 : 44}px "${K.titleFont}"`, fill: hexToRgba(K.text, .35) } }] },
    };
  };
  function drawRace(notMerge) { chart.setOption(B.barrace(raceG, raceFrame), { notMerge }); }
  function startRace(g, isNew) {
    const ms = g.raceSec * 1000;
    const restart = isNew || !raceTimer || ms !== raceMs || (raceG && raceG.columns.length !== g.columns.length);
    raceG = g;
    if (!restart) return drawRace(false); // data changed mid-race: keep the current frame
    stopRace(); raceFrame = 0; raceMs = ms; drawRace(true);
    raceTimer = setInterval(() => {
      if (raceFrame >= raceG.columns.length - 1) { if (!raceG.loop) return stopRace(); raceFrame = 0; drawRace(true); return; }
      raceFrame++; drawRace(false);
    }, ms);
  }
  function stopRace() { clearInterval(raceTimer); raceTimer = null; }

  // Big number: DOM + GSAP count-up, auto-fit to card width
  const bigState = { v: 0 };
  function renderBig(g) {
    const big = $('big'), val = $('bigval');
    $('bigunit').textContent = (g.unit || '').trim();
    const target = Number(g.values[0] || 0);
    const im = still(g.images?.[0]) ? { url: still(g.images[0]) } : null; let bi = $('bigimg');
    if (im) { if (!bi) { bi = document.createElement('img'); bi.id = 'bigimg'; bi.className = 'big-img'; $('big').prepend(bi); } if (bi.getAttribute('src') !== im.url) bi.src = im.url; }
    else bi?.remove();
    big.style.fontSize = '';
    const prev = val.textContent; val.textContent = fmt(target);
    const avail = big.clientWidth - 10, need = val.offsetWidth + $('bigunit').offsetWidth + 10;
    if (need > avail) big.style.fontSize = Math.floor(parseFloat(getComputedStyle(big).fontSize) * avail / need) + 'px';
    val.textContent = prev;
    gsap.to(bigState, { v: target, duration: .9, delay: entering ? .35 : 0, ease: 'power2.out', overwrite: true, onUpdate: () => { val.textContent = fmt(Math.round(bigState.v * 10) / 10); } });
  }

  // Leaderboard: DOM rows keyed by label, animated re-ordering. Every value column is shown (header row when > 1);
  // rank, sort and the background bar follow the first column.
  const lbRows = new Map();
  let lbShape = '';
  function renderLeaderboard(g) {
    const lb = $('lb'); const n = g.labels.length || 1;
    const cols = (g.columns && g.columns.length ? g.columns : ['']).slice(0, 8);
    const multi = cols.length > 1;
    const shape = JSON.stringify(cols);
    if (shape !== lbShape) { clearLeaderboard(); lbShape = shape; }
    const gap = MODE === 'popup' ? 10 : 6;
    const headH = multi ? Math.round(Math.min(34, lb.clientHeight * 0.09)) : 0;
    const h = Math.min(MODE === 'popup' ? 64 : 46, (lb.clientHeight - headH - gap * n) / n);
    const fs = Math.round(h * (multi ? Math.max(0.3, 0.45 - cols.length * 0.02) : 0.45));
    // value cells share the right part of the row; one width for every row so the columns line up
    const cellW = Math.round(Math.max(fs * 3.2, Math.min(fs * 6.5, (lb.clientWidth * (multi ? 0.6 : 0.3)) / cols.length)));
    const sc = Math.min(cols.length - 1, Math.max(0, g.sortCol || 0)); // the ranking metric drives the bar and is highlighted
    const first = g.matrix ? g.matrix.map((r) => Number(r?.[sc]) || 0) : g.values.map((v) => Number(v) || 0);
    const max = Math.max(...first, 1);
    // header
    let head = lb.querySelector('.lb-head');
    if (multi) {
      if (!head) { head = document.createElement('div'); head.className = 'lb-head'; lb.prepend(head); }
      head.style.height = headH + 'px'; head.style.fontSize = Math.round(headH * 0.5) + 'px';
      head.innerHTML = '<span class="lb-head-name"></span>' + cols.map((c) => `<span class="lb-head-cell" style="width:${cellW}px">${esc(c)}</span>`).join('');
    } else if (head) head.remove();
    const seen = new Set();
    g.labels.forEach((label, i) => {
      seen.add(label);
      const vals = g.matrix ? cols.map((_, k) => Number(g.matrix[i]?.[k])) : [Number(g.values[i])];
      let r = lbRows.get(label);
      if (!r) {
        const el = document.createElement('div'); el.className = 'lb-row';
        el.innerHTML = '<div class="lb-fill"></div><div class="lb-rank"></div><img class="lb-logo" alt=""><div class="lb-name"></div>' + cols.map(() => '<div class="lb-val"></div>').join('');
        lb.appendChild(el);
        r = { el, v: cols.map(() => ({ x: 0 })) }; lbRows.set(label, r);
        gsap.set(el, { y: headH + i * (h + gap), opacity: 0 });
      }
      r.el.style.height = h + 'px'; r.el.style.fontSize = fs + 'px';
      r.el.classList.toggle('top1', i === 0);
      r.el.querySelector('.lb-rank').textContent = i + 1;
      r.el.querySelector('.lb-name').textContent = label;
      const lg = r.el.querySelector('.lb-logo'); const im = still(g.images?.[i]) ? { url: still(g.images[i]) } : null;
      if (im) { if (lg.getAttribute('src') !== im.url) lg.src = im.url; lg.style.display = ''; } else lg.style.display = 'none';
      gsap.to(r.el, { y: headH + i * (h + gap), opacity: 1, duration: .6, ease: 'power2.out' });
      r.el.querySelector('.lb-fill').style.background = g.colors?.[i] || '';
      gsap.to(r.el.querySelector('.lb-fill'), { scaleX: Math.max(0, first[i]) / max, duration: .7, ease: 'power2.out' });
      r.el.querySelectorAll('.lb-val').forEach((cell, k) => {
        cell.style.width = multi ? cellW + 'px' : '';
        cell.classList.toggle('lb-val-main', k === sc);
        const v = vals[k];
        if (!Number.isFinite(v)) { cell.textContent = '–'; return; }
        const unit = k === sc || !multi ? g.unit : '';
        gsap.to(r.v[k], { x: v, duration: .7, ease: 'power2.out', overwrite: true, onUpdate: () => { cell.textContent = fmt(Math.round(r.v[k].x * 10) / 10) + unit; } });
      });
    });
    for (const [label, r] of lbRows) if (!seen.has(label)) { r.el.remove(); lbRows.delete(label); }
  }
  function clearLeaderboard() { for (const r of lbRows.values()) r.el.remove(); lbRows.clear(); $('lb').querySelector('.lb-head')?.remove(); lbShape = ''; }

  // ---------------- layout (position / size / font scale / PNG background) ----------------
  const BASE_FS = MODE === 'bug' ? 18 : MODE === 'l3' ? 24 : 28;
  let curLayout = null;
  function applyLayout(L) {
    if (!L) return;
    curLayout = L;
    const s = card.style;
    s.left = L.x + 'px'; s.top = L.y + 'px'; s.width = L.w + 'px'; s.height = L.h + 'px'; s.right = 'auto'; s.bottom = 'auto';
    s.setProperty('--fs', L.scale || 1);
    FS = BASE_FS * (L.scale || 1);
    const [t = 0, r = 0, b = 0, l = 0] = L.inset || [];
    s.padding = `${t}px ${r}px ${b}px ${l}px`;
    // Background image / video lives on its own layer so its opacity is independent of the KV colour.
    const layer = $('bglayer');
    const fitCss = { stretch: '100% 100%', cover: 'cover', contain: 'contain' }[L.bgFit] || '100% 100%';
    const hasMedia = !!(L.bgImage || L.bgVideo);
    layer.style.opacity = L.bgOpacity ?? 1;
    if (L.bgVideo) {
      const v = mediaEl('bg', L.bgVideo, 'video');
      const old = layer.querySelector('video'); if (old && old !== v) { old.pause(); old.remove(); }
      if (v.parentNode !== layer) layer.appendChild(v);
      if (v.paused) v.play().catch(() => {});
      v.style.objectFit = { stretch: 'fill', cover: 'cover', contain: 'contain' }[L.bgFit] || 'fill';
      layer.style.backgroundImage = '';
    } else {
      layer.querySelector('video')?.remove();
      layer.style.backgroundImage = L.bgImage ? `url("${L.bgImage}")` : '';
      layer.style.backgroundSize = fitCss;
    }
    s.backgroundImage = '';
    s.backgroundColor = hasMedia && L.hideBg ? 'transparent' : '';
    s.boxShadow = hasMedia && L.hideBg ? 'none' : '';
    card.classList.toggle('nohead', L.showHead === false);
    applyReadability(L);
  }

  // ---------------- readability on busy backgrounds (row plates + text shadow) ----------------
  let curKV = null;
  function applyReadability(L) {
    const rd = curKV?.readability || {};
    const hasImg = !!(L?.bgImage || L?.bgVideo);
    const plateOn = rd.plate === 'on' || (rd.plate !== 'off' && hasImg);
    const shadowOn = rd.shadow === 'on' || (rd.shadow !== 'off' && hasImg);
    const op = rd.plateOpacity ?? 0.6;
    root.style.setProperty('--kv-plate', plateOn ? hexToRgba(K.bg || '#000', op) : 'var(--kv-row)');
    root.style.setProperty('--kv-plate-strong', plateOn ? hexToRgba(K.bg || '#000', Math.min(1, op + 0.2)) : 'transparent');
    document.body.classList.toggle('shadow', shadowOn);
    TXT_SHADOW = shadowOn ? { textShadowColor: 'rgba(0,0,0,.85)', textShadowBlur: 6, textShadowOffsetY: 1 } : {};
  }
  let TXT_SHADOW = {};

  // ---------------- colour helpers ----------------
  const rgbOf = (hex) => { const h = (hex || '#000').replace('#', ''); const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const toHex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
  const mix = (a, b, t) => { const A = rgbOf(a), Bc = rgbOf(b); return toHex(...A.map((v, i) => v + (Bc[i] - v) * t)); };
  const onColor = (hex) => (isLight(hex) ? '#111' : '#fff'); // readable text colour on top of a fill

  // ---------------- versus with several metrics (2 teams x N metrics) ----------------
  // Styles: butterfly (bars grow out from the centre label), split (one bar split by share), numbers (big numbers only).
  function fmtV(v, g) {
    if (g.compact && Math.abs(v) >= 1000) {
      const [d, s] = Math.abs(v) >= 1e6 ? [1e6, 'M'] : [1e3, 'K'];
      return (v / d).toLocaleString('vi-VN', { maximumFractionDigits: 1 }) + s;
    }
    return fmt(Math.round(v * 10) / 10);
  }
  function vsStyleFor(g, n, h, midW) {
    if (g.vsStyle && g.vsStyle !== 'auto') return g.vsStyle;
    const rowH = h / (n + 1);
    if (MODE === 'bug' || rowH < 34) return 'numbers';
    if (rowH < 58 || midW < 560) return 'split'; // narrow middle (e.g. characters on both sides): label goes above the bar
    return 'butterfly';
  }
  function renderVersusMulti(g) {
    const vs = $('vs');
    const [A = '', Bn = ''] = g.labels; const [ra = [], rb = []] = g.matrix;
    const cA = g.colorA || col(0), cB = g.colorB || col(1);
    const n = g.columns.length;
    const imgs = g.images || [];
    const imgMode = versusImgMode(g);
    const sideW = 0; // side pictures live in the decoration layer; #vs is already narrowed by it
    const style = vsStyleFor(g, n, vs.clientHeight, vs.clientWidth);
    const sc = curLayout?.scale || 1;
    const rowH = (vs.clientHeight - 8 * n) / (n + 1);
    // Font follows row height and the user's font scale, but is capped by the box width so bars always keep room.
    const widthCap = (vs.clientWidth - 2 * sideW) / ({ butterfly: 19, split: 13, numbers: 9 }[style]);
    const fsz = Math.round(Math.max(13, Math.min(rowH * (style === 'numbers' ? .62 : .42) * sc, (MODE === 'popup' ? 32 : 26) * sc, widthCap)));
    const barH = Math.round(Math.max(8, Math.min(rowH * .36, 26 * sc)));
    vs.style.setProperty('--vs-a', cA); vs.style.setProperty('--vs-b', cB);
    vs.style.setProperty('--vs-a-on', onColor(cA)); vs.style.setProperty('--vs-b-on', onColor(cB));
    vs.style.setProperty('--vs-fs', fsz + 'px'); vs.style.setProperty('--vs-bar', barH + 'px');
    vs.className = 'vs vs-' + style;
    const key = JSON.stringify([g.labels, g.columns, style, fsz, barH, cA, cB, imgMode, imgs.map((x) => x?.url), sideW]);
    if (vs.dataset.key !== key) { // rebuild only when structure changes, so value updates animate
      vs.dataset.key = key;
      const logo = (k) => ((imgMode === 'header' || (imgMode === 'sides' && (g.characters || []).some(Boolean))) && still(imgs[k]) ? `<img class="tlogo" src="${esc(still(imgs[k]))}" alt="">` : '');
      const head = `<div class="vs-head"><span class="team a"><i></i>${logo(0)}${esc(A)}</span><span class="vs-mid">VS</span><span class="team b">${esc(Bn)}${logo(1)}<i></i></span></div>`;
      const row = (c) => {
        if (style === 'split') return `<div class="vs-row"><div class="vs-label">${esc(c)}</div>
          <div class="vs-share"><div class="seg a"><span class="v">0</span></div><div class="seg b"><span class="v">0</span></div></div></div>`;
        if (style === 'numbers') return `<div class="vs-row"><span class="vs-val a">0</span><span class="vs-label">${esc(c)}</span><span class="vs-val b">0</span>
          <div class="vs-mini"><i class="a"></i><i class="b"></i></div></div>`;
        return `<div class="vs-row"><span class="vs-val a">0</span><div class="vs-track a"><div class="vs-bar"></div></div>
          <span class="vs-label">${esc(c)}</span><div class="vs-track b"><div class="vs-bar"></div></div><span class="vs-val b">0</span></div>`;
      };
      vs.innerHTML = head + g.columns.map(row).join('');
      vs._v = g.columns.map(() => ({ a: 0, b: 0 }));
    }
    const loseA = mix(cA, '#808080', .55), loseB = mix(cB, '#808080', .55);
    [...vs.querySelectorAll('.vs-row')].forEach((rowEl, j) => {
      const a = Number(ra[j]) || 0, b = Number(rb[j]) || 0, mx = Math.max(a, b, 1e-9), tot = (a + b) || 1;
      const st = vs._v[j];
      const vals = rowEl.querySelectorAll('.vs-val, .seg .v');
      rowEl.classList.toggle('win-a', a > b); rowEl.classList.toggle('win-b', b > a);
      if (style === 'butterfly') {
        const [barA, barB] = rowEl.querySelectorAll('.vs-bar');
        barA.style.background = a >= b ? cA : loseA; barB.style.background = b >= a ? cB : loseB;
        gsap.to(barA, { width: (a / mx * 100) + '%', duration: .7, ease: 'power2.out' });
        gsap.to(barB, { width: (b / mx * 100) + '%', duration: .7, ease: 'power2.out' });
      } else if (style === 'split') {
        const [sa, sb] = rowEl.querySelectorAll('.seg');
        sa.style.background = cA; sb.style.background = cB;
        gsap.to(sa, { flexGrow: Math.max(a / tot, .12), duration: .7, ease: 'power2.out' }); // keep a minimum so the number still fits
        gsap.to(sb, { flexGrow: Math.max(b / tot, .12), duration: .7, ease: 'power2.out' });
      } else {
        const [ma, mb] = rowEl.querySelectorAll('.vs-mini i');
        gsap.to(ma, { flexGrow: a / tot, duration: .7, ease: 'power2.out' }); gsap.to(mb, { flexGrow: b / tot, duration: .7, ease: 'power2.out' });
      }
      gsap.to(st, { a, b, duration: .7, ease: 'power2.out', overwrite: true, onUpdate: () => {
        vals[0].textContent = fmtV(st.a, g) + g.unit; vals[1].textContent = fmtV(st.b, g) + g.unit; } });
    });
  }
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // Shrink the title (down to 55%) instead of cutting it with '…' when the box is narrow.
  function fitTitle() {
    const t = $('title'); t.style.fontSize = '';
    const base = parseFloat(getComputedStyle(t).fontSize); let f = base;
    while (t.scrollWidth > t.clientWidth + 1 && f > base * .55) { f -= 1; t.style.fontSize = f + 'px'; }
  }
  let currentType = null, lastPayload = null;
  // A late font (e.g. a weight that loaded after first paint) changes text metrics: re-layout once it arrives.
  document.fonts.addEventListener('loadingdone', () => { if (visible && lastPayload && B[currentType] && currentType !== 'barrace') { chart.setOption(B[currentType](lastPayload.graphic), { notMerge: true }); } });
  // Media elements are cached per slot+url so a TAKE never has to create/decode a video from scratch.
  const mediaCache = new Map();
  function mediaEl(slot, url, type) {
    const key = slot + '|' + url; let el = mediaCache.get(key);
    if (!el) {
      el = document.createElement(type === 'video' ? 'video' : 'img');
      if (type === 'video') { el.muted = true; el.loop = true; el.autoplay = true; el.playsInline = true; el.preload = 'auto'; }
      el.src = url; if (type === 'video') el.load();
      mediaCache.set(key, el);
      if (mediaCache.size > 16) { const [k, old] = mediaCache.entries().next().value; if (!old.isConnected) { old.removeAttribute('src'); old.load?.(); mediaCache.delete(k); } }
    }
    return el;
  }
  function mediaReady(el, ms) {
    const ok = el.tagName === 'VIDEO' ? el.readyState >= 3 : el.complete && el.naturalWidth > 0;
    if (ok) return Promise.resolve();
    return Promise.race([new Promise((r) => { el.addEventListener(el.tagName === 'VIDEO' ? 'canplay' : 'load', r, { once: true }); el.addEventListener('error', r, { once: true }); }),
                         new Promise((r) => setTimeout(r, ms))]);
  }
  const imgWarm = new Map();
  function warmImage(url) { if (!url || imgWarm.has(url)) return imgWarm.get(url); const im = new Image(); im.src = url; const p = (im.decode ? im.decode() : Promise.resolve()).catch(() => {}); imgWarm.set(url, p); return p; }
  function decorPicks(g) {
    const vsSides = g.chartType === 'versus' && versusImgMode(g) === 'sides';
    // Radar: the first two players' photos on the left / right unless a picture is picked
    const radarSides = g.chartType === 'radar' && MODE !== 'bug';
    const auto = (i) => (vsSides ? (g.characters?.[i] || g.images?.[i]) : radarSides ? g.characters?.[i] : null) || null;
    return { L: g.decorOffL ? null : g.decorLeft || auto(0), R: g.decorOffR ? null : g.decorRight || auto(1) };
  }
  // Load everything a payload needs (fonts, decor videos, logos, background) before it is shown. Capped by ms.
  async function prepare(p, ms = 900) {
    const g = p.graphic, L = p.layout || {}, waits = [loadFonts(p.fonts)];
    const { L: dl, R: dr } = decorPicks(g);
    if (dl) waits.push(mediaReady(mediaEl('a', dl.url, dl.type), ms));
    if (dr) waits.push(mediaReady(mediaEl('b', dr.url, dr.type), ms));
    if (L.bgVideo) waits.push(mediaReady(mediaEl('bg', L.bgVideo, 'video'), ms));
    if (L.bgImage) waits.push(warmImage(L.bgImage));
    (g.images || []).forEach((m) => m && waits.push(warmImage(still(m))));
    if (p.kv?.logo) waits.push(warmImage(p.kv.logo));
    await Promise.race([Promise.all(waits), new Promise((r) => setTimeout(r, ms))]);
  }
  const waitFrames = (n = 2) => new Promise((r) => { const step = () => (--n <= 0 ? r() : requestAnimationFrame(step)); requestAnimationFrame(step); setTimeout(r, 100); });

  function versusImgMode(g) {
    const imgs = g.images || []; let m = g.vsImages || 'auto';
    if (m === 'auto') m = ((g.characters || []).some(Boolean) || imgs.some((x) => x?.kind === 'player' || x?.type === 'video')) && MODE !== 'bug' ? 'sides' : imgs.some(Boolean) ? 'header' : 'off';
    if (m === 'sides' && MODE === 'bug') m = 'header';
    return m;
  }
  function renderDecor(g) {
    const body = card.querySelector('.body'), dec = $('decor');
    // explicit picks win; versus falls back to the two teams' pictures when its image mode is "sides"
    const { L, R } = decorPicks(g);
    const pct = Math.min(40, Math.max(12, Number(g.vsSideSize) || 24)) / 100;
    const sideW = (L || R) ? Math.round(Math.min(body.clientHeight, body.clientWidth * pct)) : 0;
    body.style.setProperty('--decor-l', (L ? sideW : 0) + 'px');
    body.style.setProperty('--decor-r', (R ? sideW : 0) + 'px');
    [['a', L], ['b', R]].forEach(([side, m]) => {
      const cur = dec.querySelector('.decor-' + side);
      const el = m ? mediaEl(side, m.url, m.type) : null;
      if (cur && cur !== el) { cur.classList.remove('decor-img', 'decor-' + side); cur.remove(); if (cur.tagName === 'VIDEO') cur.pause(); }
      if (!m) return;
      if (el.parentNode !== dec) { el.className = 'decor-img decor-' + side; dec.appendChild(el); }
      if (el.tagName === 'VIDEO' && el.paused) el.play().catch(() => {});
      el.style.width = sideW + 'px';
      el.style.objectPosition = `center ${100 - Math.max(0, Math.min(100, g.vsSideY || 0))}%`;
      const dx = (g.vsSideX || 0) / 100 * sideW * (side === 'b' ? -1 : 1);
      el.style.transform = `translateX(${dx}px)` + (side === 'b' && g.vsFlipB ? ' scaleX(-1)' : '');
    });
  }
  function render(p, isNew) {
    lastPayload = p;
    const g = p.graphic;
    ITEM_COLORS = g.colors || [];
    renderDecor(g);
    $('title').textContent = g.title; $('subtitle').textContent = g.subtitle;
    fitTitle();
    const t = g.chartType;
    $('chart').style.display = B[t] ? 'block' : 'none';
    $('big').style.display = t === 'bignumber' ? 'flex' : 'none';
    $('lb').style.display = t === 'leaderboard' ? 'block' : 'none';
    const vsMulti = t === 'versus' && g.columns.length >= 2;
    $('vs').style.display = vsMulti ? 'flex' : 'none';
    if (vsMulti) $('chart').style.display = 'none';
    if (!vsMulti) $('vs').dataset.key = '';
    if (t !== 'leaderboard' || isNew) clearLeaderboard();
    if (t !== 'barrace') stopRace();
    if (vsMulti) { renderVersusMulti(g); currentType = 'versus-multi'; return; }
    if (t === 'barrace') { $('chart').style.left = $('chart').style.right = ''; chart.resize(); startRace(g, isNew || currentType !== t); }
    else if (B[t]) { const full = t === 'radar'; $('chart').style.left = full ? '0px' : ''; $('chart').style.right = full ? '0px' : ''; chart.resize(); const o = B[t](g); o.textStyle = { ...(o.textStyle || {}), ...TXT_SHADOW }; if (entering) o.animationDelay = 350; chart.setOption(o, { notMerge: isNew || currentType !== t }); }
    else if (t === 'bignumber') renderBig(g);
    else if (t === 'leaderboard') renderLeaderboard(g);
    currentType = t;
  }

  // ---------------- in / out ----------------
  const inFrom = { l3: { x: -90, opacity: 0 }, popup: { scale: .92, opacity: 0 }, bug: { y: -30, opacity: 0 } }[MODE];
  let visible = false, queue = Promise.resolve();
  const run = (fn) => (queue = queue.then(fn).catch((e) => console.error(e)));
  // Never let the command queue wait forever on an animation (killed tween, throttled/hidden browser source).
  const settle = (tw, ms) => Promise.race([tw, new Promise((r) => setTimeout(r, ms))]);

  let entering = false;
  async function show(p) {
    applyKV(p.kv); applyLayout(p.layout);
    await prepare(p);
    if (visible) return render(p, false);
    visible = true; gsap.killTweensOf(card);
    gsap.set(card, { visibility: 'visible', ...inFrom });
    entering = true; render(p, true); entering = false;
    await waitFrames(2); // let layout, canvas and first video frames paint before moving anything
    await settle(gsap.to(card, { x: 0, y: 0, scale: 1, opacity: 1, duration: .6, ease: 'power3.out', force3D: true }), 900);
  }
  async function hide() {
    if (!visible) return;
    visible = false; gsap.killTweensOf(card);
    await settle(gsap.to(card, { ...inFrom, duration: .45, ease: 'power2.in' }), 700);
    gsap.set(card, { visibility: 'hidden' });
    stopRace();
  }
  async function update(p) {
    if (!visible) return show(p);
    await prepare(p, 600);
    const resized = JSON.stringify([curLayout?.w, curLayout?.h, curLayout?.scale, curLayout?.inset, curLayout?.showHead]) !== JSON.stringify([p.layout?.w, p.layout?.h, p.layout?.scale, p.layout?.inset, p.layout?.showHead]);
    applyKV(p.kv); applyLayout(p.layout); await loadFonts(p.fonts);
    if (resized) { $('vs').dataset.key = ''; clearLeaderboard(); }
    render(p, resized);
  }
  async function swap(p) { await hide(); currentType = null; await show(p); }

  let lastLatency = null, msgs = 0;
  function handle(m) {
    if (m.mode && m.mode !== MODE) return;
    msgs++;
    if (m.payload?.sentTs && !m.resume) lastLatency = Date.now() - m.payload.sentTs;
    if (m.action === 'show') run(() => show(m.payload));
    else if (m.action === 'update') run(() => update(m.payload));
    else if (m.action === 'swap') run(() => swap(m.payload));
    else if (m.action === 'preload') { applyKV(m.payload.kv); prepare(m.payload, 4000); } // warm caches only, does not touch the queue
    else if (m.action === 'hide') run(hide);
  }

  // ---------------- layout editor: drag to move, corner to resize (KV preview with &edit=1) ----------------
  if (qs.has('edit')) {
    document.body.classList.add('edit');
    const SNAP = 14, sz = $('sizebox');
    const lines = { x: [0, 96, 960, 1824, 1920], y: [0, 54, 540, 1026, 1080] }; // canvas edges, safe zone, centre
    let drag = null;
    const guides = [];
    const clearGuides = () => { guides.splice(0).forEach((g) => g.remove()); };
    const guide = (axis, v) => { const d = document.createElement('div'); d.className = 'guide'; Object.assign(d.style, axis === 'x' ? { left: v - 1 + 'px', top: 0, width: '2px', height: '1080px' } : { top: v - 1 + 'px', left: 0, height: '2px', width: '1920px' }); stage.appendChild(d); guides.push(d); };
    const snap = (val, size, axis) => { // snap left/right (or top/bottom) edges and centre to guide lines
      for (const L of lines[axis]) {
        if (Math.abs(val - L) < SNAP) { guide(axis, L); return L; }
        if (Math.abs(val + size - L) < SNAP) { guide(axis, L); return L - size; }
        if (Math.abs(val + size / 2 - L) < SNAP && L === (axis === 'x' ? 960 : 540)) { guide(axis, L); return L - size / 2; }
      }
      return val;
    };
    card.addEventListener('pointerdown', (e) => {
      if (!curLayout) return;
      const scale = Math.min(innerWidth / 1920, innerHeight / 1080);
      drag = { mode: e.target.id === 'rz' ? 'resize' : 'move', sx: e.clientX, sy: e.clientY, scale, start: { ...curLayout } };
      try { card.setPointerCapture(e.pointerId); } catch {} document.body.classList.add('dragging'); e.preventDefault();
    });
    card.addEventListener('pointermove', (e) => {
      if (!drag) return;
      clearGuides();
      const dx = (e.clientX - drag.sx) / drag.scale, dy = (e.clientY - drag.sy) / drag.scale, s = drag.start;
      const L = { ...curLayout };
      if (drag.mode === 'move') { L.x = Math.round(snap(s.x + dx, s.w, 'x')); L.y = Math.round(snap(s.y + dy, s.h, 'y')); }
      else {
        L.w = Math.max(160, Math.round(s.w + dx)); L.h = Math.max(90, Math.round(s.h + dy));
        const r = snap(s.x + L.w, 0, 'x'); L.w = Math.round(r - s.x); const b = snap(s.y + L.h, 0, 'y'); L.h = Math.round(b - s.y);
      }
      applyLayout(L);
      sz.textContent = drag.mode === 'move' ? `x ${L.x}  y ${L.y}` : `${L.w} × ${L.h}`;
      sz.style.left = L.x + 'px'; sz.style.top = Math.max(0, L.y - 46) + 'px';
    });
    const end = () => {
      if (!drag) return;
      drag = null; clearGuides(); document.body.classList.remove('dragging');
      if (lastPayload) render(lastPayload, false);
      parent.postMessage({ __livechartLayout: true, mode: MODE, x: curLayout.x, y: curLayout.y, w: curLayout.w, h: curLayout.h }, location.origin);
    };
    card.addEventListener('pointerup', end); card.addEventListener('pointercancel', end);
  }

  // ---------------- transport ----------------
  let ws = null, wsState = PREVIEW ? 'preview' : 'off';
  if (PREVIEW) {
    addEventListener('message', (e) => { if (e.origin === location.origin && e.data && e.data.__livechart) handle(e.data); });
    parent.postMessage({ __livechartReady: MODE }, location.origin);
  } else {
    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?role=render&mode=${MODE}`);
      wsState = 'connecting';
      ws.onopen = () => (wsState = 'ok');
      ws.onmessage = (e) => { try { handle(JSON.parse(e.data)); } catch (err) { console.error(err); } };
      ws.onclose = () => { wsState = 'retry'; setTimeout(connect, 1000); }; // last frame stays on screen while reconnecting
    };
    connect();
  }

  // ---------------- stats ----------------
  let frames = 0;
  requestAnimationFrame(function tick() { frames++; requestAnimationFrame(tick); });
  setInterval(() => {
    const fps = frames; frames = 0;
    const heap = performance.memory ? (performance.memory.usedJSHeapSize / 1048576).toFixed(1) + ' MB' : 'n/a';
    $('debug').textContent = `mode ${MODE}  ${wsState}\nfps ${fps}\nlatency ${lastLatency ?? '-'} ms\nmsgs ${msgs}\nheap ${heap}`;
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'stats', mode: MODE, id: CLIENT_ID, fps, latency: lastLatency, msgs, heap }));
  }, 1000);
})();
