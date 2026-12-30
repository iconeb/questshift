'use strict';
/*
 * Top-down overworld of the simulated fleet (original pixel-art style, drawn procedurally).
 * Islands = clusters, fenced plots = projects, houses = deployments, creatures = pods,
 * lanterns = services, portals = routes, statues = policies, obelisks = managed clusters.
 * Walking into a plot or island asks the host to switch oc project / context (two-way sync).
 */
(function (G) {
  const S = G.Sim, C = G.CRD;
  const T = 32;
  const TILE = { WATER: 0, SAND: 1, GROUND: 2, ROAD: 3, FENCE: 4, GATE: 5, BRIDGE: 6, TREE: 7, PLOT: 8, PORTAL: 9, BLOCK: 10 };
  const WALK = new Set([TILE.SAND, TILE.GROUND, TILE.ROAD, TILE.GATE, TILE.BRIDGE, TILE.PLOT]);
  const BIOMES = {
    meadow: { name: 'Meadow', ground: ['#5c9e4a', '#62a450'], road: '#c2aa7c', plot: '#79b562', fence: '#8a5a32', tree: 'oak' },
    forest: { name: 'Forest', ground: ['#3c7438', '#42793d'], road: '#9b815a', plot: '#5a9150', fence: '#5e3d22', tree: 'pine' },
    desert: { name: 'Desert', ground: ['#d4b16b', '#cda963'], road: '#b48f55', plot: '#e2c587', fence: '#9a6b3a', tree: 'cactus' },
    tundra: { name: 'Tundra', ground: ['#e3ebf0', '#d9e2e9'], road: '#aab6bf', plot: '#f1f5f8', fence: '#6d7f8c', tree: 'snowpine' },
    citadel: { name: 'Citadel', ground: ['#767b8a', '#7e8392'], road: '#a59c88', plot: '#8d93a2', fence: '#3d4250', tree: 'hedge' },
  };
  const BIOME_FOR = { hub: 'citadel', 'prod-east': 'forest', 'prod-west': 'desert', 'dev-1': 'meadow', 'edge-7': 'tundra', cluster: 'meadow' };
  const BIOME_ORDER = ['forest', 'desert', 'meadow', 'tundra'];
  const hash = (s) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

  // ---------- tile sprites (cached per biome/type/variant) ----------
  const spriteCache = {};
  const WATER_DEPTH = ['#3f9cc4', '#3285b8', '#2a6fa6', '#245f93']; // shallow -> deep
  function tileSprite(biomeKey, type, v, depth = 3) {
    const key = `${biomeKey}:${type}:${v}:${type === TILE.WATER || type === TILE.BRIDGE ? depth : 0}`;
    if (spriteCache[key]) return spriteCache[key];
    const b = BIOMES[biomeKey];
    const cv = document.createElement('canvas'); cv.width = cv.height = T;
    const g = cv.getContext('2d');
    const r = (x, y, w, h, col) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
    let seed = v * 7919 + type * 104729 + 17;
    const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed >>> 8) / 16777216; };
    const speck = (cols, n, size = 2) => { for (let i = 0; i < n; i++) r(Math.floor(rnd() * (T - size)), Math.floor(rnd() * (T - size)), size, size, cols[i % cols.length]); };
    const tuft = (col, hi) => { const x = 3 + Math.floor(rnd() * 24), y = 6 + Math.floor(rnd() * 22); r(x, y, 1, 3, col); r(x + 2, y - 1, 1, 4, col); r(x + 4, y, 1, 3, col); if (hi) r(x + 2, y - 1, 1, 1, hi); };
    const water = (d) => {
      r(0, 0, T, T, WATER_DEPTH[d]);
      speck([d < 2 ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.06)'], 10, 2);
      if (v % 3 === 0) { r(5, 11, 9, 2, 'rgba(255,255,255,.22)'); r(7, 10, 5, 1, 'rgba(255,255,255,.12)'); }
      if (v % 3 === 1) { r(17, 22, 8, 2, 'rgba(255,255,255,.18)'); }
    };
    switch (type) {
      case TILE.WATER: water(depth); break;
      case TILE.SAND: {
        const base = biomeKey === 'tundra' ? '#d6e1e8' : '#e6d29c';
        r(0, 0, T, T, base);
        speck(biomeKey === 'tundra' ? ['#c4d1da', '#f4f8fb'] : ['#d6bf86', '#f1e2b6', '#cdb277'], 14, 1);
        speck(biomeKey === 'tundra' ? ['#b8c6d0'] : ['#c8ac72'], 2, 2);
        break;
      }
      case TILE.GROUND: {
        r(0, 0, T, T, b.ground[v % 2]);
        if (biomeKey === 'citadel') {
          // flagstones with bevels
          const off = v % 2 ? 8 : 0;
          for (let y = 0; y < T; y += 16) for (let x = -16; x < T; x += 16) {
            const xx = x + (y % 32 ? off : 0);
            r(xx + 1, y + 1, 14, 14, v % 3 ? '#7e8494' : '#787e8e'); r(xx + 1, y + 1, 14, 1, 'rgba(255,255,255,.14)'); r(xx + 1, y + 14, 14, 1, 'rgba(0,0,0,.18)');
          }
        } else if (biomeKey === 'desert') {
          speck(['#c29c58', '#e2c789', '#b98f4e'], 12, 1);
          for (let k = 0; k < 2; k++) { const y = 6 + Math.floor(rnd() * 20); r(3 + Math.floor(rnd() * 10), y, 12, 1, 'rgba(120,80,30,.18)'); r(5 + Math.floor(rnd() * 10), y + 1, 10, 1, 'rgba(255,240,200,.18)'); }
        } else if (biomeKey === 'tundra') {
          speck(['#cfd9e0', '#f8fbfd', '#c3ced6'], 12, 1);
          if (v % 3 === 0) r(10 + (v % 9), 14, 1, 1, '#ffffff');
        } else {
          const dark = biomeKey === 'forest' ? '#2f6230' : '#4a8a3b', light = biomeKey === 'forest' ? '#4f8a47' : '#7cbc63';
          speck([dark, light], 10, 2);
          for (let k = 0; k < 3; k++) tuft(dark, light);
          if (biomeKey === 'meadow' && v % 4 === 0) { r(8, 9, 3, 3, '#f6e86a'); r(9, 10, 1, 1, '#c99a1e'); r(21, 20, 3, 3, '#f59ac0'); r(22, 21, 1, 1, '#fff2f7'); }
          if (biomeKey === 'forest' && v % 5 === 0) { r(20, 8, 4, 3, '#b8452f'); r(21, 7, 2, 1, '#e7d7c2'); }
        }
        break;
      }
      case TILE.ROAD:
        r(0, 0, T, T, b.road);
        speck(['rgba(0,0,0,.10)', 'rgba(255,255,255,.12)'], 12, 2);
        for (let k = 0; k < 3; k++) { const x = Math.floor(rnd() * 26), y = Math.floor(rnd() * 26); r(x, y, 4, 3, 'rgba(0,0,0,.10)'); r(x, y, 4, 1, 'rgba(255,255,255,.12)'); }
        break;
      case TILE.PLOT:
        r(0, 0, T, T, b.plot);
        speck(['rgba(0,0,0,.06)', 'rgba(255,255,255,.10)'], 8, 2);
        if (biomeKey === 'meadow' || biomeKey === 'forest') tuft('rgba(0,0,0,.10)');
        break;
      case TILE.BRIDGE:
        water(depth);
        r(0, 4, T, 26, 'rgba(0,0,0,.25)');
        r(0, 2, T, 26, '#8b6239');
        for (let i = 0; i < 4; i++) { r(i * 8, 2, 1, 26, '#5e3d22'); r(i * 8 + 1, 2, 1, 26, '#a5774a'); }
        r(0, 2, T, 3, '#b98a57'); r(0, 25, T, 3, '#4f321b');
        r(2, 0, 3, 5, '#5e3d22'); r(18, 0, 3, 5, '#5e3d22');
        break;
      case TILE.FENCE: case TILE.GATE: case TILE.PORTAL: r(0, 0, T, T, b.plot); speck(['rgba(0,0,0,.06)'], 5, 2); break;
      case TILE.TREE: case TILE.BLOCK: r(0, 0, T, T, b.ground[v % 2]); speck(['rgba(0,0,0,.06)', 'rgba(255,255,255,.06)'], 6, 2); break;
    }
    spriteCache[key] = cv;
    return cv;
  }
  // Water distance to land (0 = shore ... 3 = open sea), computed once per layout.
  function addDepth(L) {
    const depth = new Uint8Array(L.W * L.H).fill(3);
    let frontier = [];
    for (let y = 0; y < L.H; y++) for (let x = 0; x < L.W; x++) {
      const i = L.idx(x, y);
      if (L.tiles[i] !== TILE.WATER && L.tiles[i] !== TILE.BRIDGE) { depth[i] = 0; frontier.push(i); }
    }
    for (let d = 1; d <= 3 && frontier.length; d++) {
      const next = [];
      for (const i of frontier) {
        const x = i % L.W, y = (i - x) / L.W;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= L.W || ny >= L.H) continue;
          const j = L.idx(nx, ny);
          if (depth[j] === 3 && (L.tiles[j] === TILE.WATER || L.tiles[j] === TILE.BRIDGE)) { depth[j] = d - 1; next.push(j); }
        }
      }
      frontier = next;
    }
    L.depth = depth;
    return L;
  }

  // ---------- layout ----------
  const SKIP_NS = /^(openshift-|kube-)/;
  function visibleProjects(c) {
    return Object.keys(c.projects).filter((n) => !SKIP_NS.test(n) || n === 'openshift-gitops').sort((a, b) => (a === 'default') - (b === 'default') || a.localeCompare(b));
  }
  function crItems(c, p) {
    const out = [];
    if (!C) return out;
    const list = (res) => (p.crs[res] ? Object.values(p.crs[res]) : []);
    for (const o of list('policies')) if (!o._replica) out.push({ kind: 'policy', name: o.metadata.name });
    for (const o of list('placements')) out.push({ kind: 'placement', name: o.metadata.name });
    for (const o of list('applicationsets')) out.push({ kind: 'appset', name: o.metadata.name });
    for (const o of list('managedclusteraddons')) out.push({ kind: 'addon', name: o.metadata.name });
    return out;
  }
  function plotSpec(c, p) {
    const deps = Object.keys(p.deployments).sort();
    const items = crItems(c, p);
    const dCols = Math.min(3, Math.max(1, deps.length));
    const dRows = Math.ceil(deps.length / dCols);
    const innerW = Math.max(9, dCols * 5, Math.min(items.length, 4) * 3);
    const iCols = Math.max(1, Math.floor(innerW / 3));
    const iRows = Math.ceil(items.length / iCols);
    const innerH = Math.max(4, dRows * 5 + iRows * 3);
    return { ns: p.name, deps, items, dCols, iCols, w: innerW + 2, h: innerH + 3 };
  }
  function islandSpec(c) {
    const plots = visibleProjects(c).map((n) => plotSpec(c, c.projects[n]));
    const maxRow = Math.max(30, Math.ceil(Math.sqrt(plots.reduce((s, p) => s + p.w * p.h, 0)) * 1.25));
    let x = 0, y = 0, rowH = 0, w = 0;
    for (const p of plots) {
      if (x > 0 && x + p.w > maxRow) { x = 0; y += rowH + 3; rowH = 0; }
      p.x = x; p.y = y;
      x += p.w + 3; rowH = Math.max(rowH, p.h); w = Math.max(w, x - 3);
    }
    const innerW = Math.max(w, 18), innerH = Math.max(y + rowH, 10);
    return { c, plots, w: innerW + 8, h: innerH + 9, pad: { x: 4, y: 5 } };
  }

  function buildLayout(Wd) {
    const clusters = Object.values(Wd.clusters);
    const hub = clusters.find((c) => c.acm);
    const isl = clusters.map(islandSpec);
    const byName = Object.fromEntries(isl.map((i) => [i.c.name, i]));
    // macro grid: hub in the middle, managed clusters W, E, N, S, then a row below
    const cells = {};
    if (hub) {
      const others = clusters.filter((c) => c !== hub).map((c) => c.name);
      cells[hub.name] = [1, 1];
      const slots = [[1, 0], [1, 2], [0, 1], [2, 1], [0, 0], [0, 2], [2, 0], [2, 2]];
      others.forEach((n, i) => { cells[n] = slots[i] || [3, i - 8]; });
    } else clusters.forEach((c, i) => { cells[c.name] = [0, i]; });
    const rows = Math.max(...Object.values(cells).map((v) => v[0])) + 1;
    const cols = Math.max(...Object.values(cells).map((v) => v[1])) + 1;
    const colW = Array(cols).fill(0), rowH = Array(rows).fill(0);
    for (const i of isl) { const [r, cc] = cells[i.c.name]; colW[cc] = Math.max(colW[cc], i.w); rowH[r] = Math.max(rowH[r], i.h); }
    const GAP = 7, M = 5;
    const colX = [], rowY = [];
    colW.reduce((acc, w, k) => { colX[k] = acc; return acc + w + GAP; }, M);
    rowH.reduce((acc, h, k) => { rowY[k] = acc; return acc + h + GAP; }, M);
    const WW = colX[cols - 1] + colW[cols - 1] + M, HH = rowY[rows - 1] + rowH[rows - 1] + M;
    for (const i of isl) { const [r, cc] = cells[i.c.name]; i.ox = colX[cc] + Math.floor((colW[cc] - i.w) / 2); i.oy = rowY[r] + Math.floor((rowH[r] - i.h) / 2); i.biome = BIOME_FOR[i.c.name] || BIOME_ORDER[hash(i.c.name) % BIOME_ORDER.length]; }

    const tiles = new Uint8Array(WW * HH);
    const island = new Int16Array(WW * HH).fill(-1);
    const plot = new Int16Array(WW * HH).fill(-1);
    const variant = new Uint8Array(WW * HH);
    const idx = (x, y) => y * WW + x;
    const set = (x, y, t) => { if (x >= 0 && y >= 0 && x < WW && y < HH) tiles[idx(x, y)] = t; };
    for (let i = 0; i < WW * HH; i++) variant[i] = hash(i) % 7;
    const plots = [], entities = [];
    isl.forEach((I, ii) => {
      // island body: rounded rect with sand shore
      for (let y = 0; y < I.h; y++) for (let x = 0; x < I.w; x++) {
        const cx = Math.min(x, I.w - 1 - x), cy = Math.min(y, I.h - 1 - y);
        if (cx + cy < 2) continue;
        const gx = I.ox + x, gy = I.oy + y;
        island[idx(gx, gy)] = ii;
        set(gx, gy, cx === 0 || cy === 0 || cx + cy === 2 ? TILE.SAND : TILE.GROUND);
      }
      // ring road
      for (let x = 2; x < I.w - 2; x++) { set(I.ox + x, I.oy + 3, TILE.ROAD); set(I.ox + x, I.oy + I.h - 3, TILE.ROAD); }
      for (let y = 3; y < I.h - 2; y++) { set(I.ox + 2, I.oy + y, TILE.ROAD); set(I.ox + I.w - 3, I.oy + y, TILE.ROAD); }
      I.plotRects = [];
      for (const P of I.plots) {
        const px = I.ox + I.pad.x + P.x, py = I.oy + I.pad.y + P.y;
        const pi = plots.length;
        const rec = { i: pi, island: ii, cluster: I.c.name, ns: P.ns, x: px, y: py, w: P.w, h: P.h, spec: P, gate: { x: px + Math.floor(P.w / 2) - 1, y: py + P.h - 1 } };
        plots.push(rec); I.plotRects.push(rec);
        for (let y = 0; y < P.h; y++) for (let x = 0; x < P.w; x++) {
          const edge = x === 0 || y === 0 || x === P.w - 1 || y === P.h - 1;
          set(px + x, py + y, edge ? TILE.FENCE : TILE.PLOT);
          plot[idx(px + x, py + y)] = pi;
        }
        set(rec.gate.x, rec.gate.y, TILE.GATE); set(rec.gate.x + 1, rec.gate.y, TILE.GATE);
        for (let y = rec.gate.y + 1; y <= I.oy + I.h - 3; y++) { if (tiles[idx(rec.gate.x, y)] === TILE.GROUND) set(rec.gate.x, y, TILE.ROAD); if (tiles[idx(rec.gate.x + 1, y)] === TILE.GROUND) set(rec.gate.x + 1, y, TILE.ROAD); }
        entities.push({ kind: 'sign', x: rec.gate.x - 1, y: rec.gate.y + 1, cluster: I.c.name, ns: P.ns, plot: pi });
        // deployments in 5x5 cells
        P.deps.forEach((dn, k) => {
          const cx = px + 1 + (k % P.dCols) * 5, cy = py + 1 + Math.floor(k / P.dCols) * 5;
          for (let y = 0; y < 2; y++) for (let x = 1; x < 4; x++) set(cx + x, cy + y, TILE.BLOCK);
          entities.push({ kind: 'house', x: cx + 1, y: cy, w: 3, h: 2, cluster: I.c.name, ns: P.ns, name: dn, cell: { x: cx, y: cy } });
          entities.push({ kind: 'lantern', x: cx, y: cy + 1, cluster: I.c.name, ns: P.ns, dep: dn });
          set(cx, cy + 1, TILE.BLOCK);
        });
        const dRows = Math.ceil(P.deps.length / P.dCols);
        P.items.forEach((it, k) => {
          const cx = px + 1 + (k % P.iCols) * 3 + 1, cy = py + 1 + dRows * 5 + Math.floor(k / P.iCols) * 3 + 1;
          set(cx, cy, TILE.BLOCK);
          entities.push({ kind: it.kind, x: cx, y: cy, cluster: I.c.name, ns: P.ns, name: it.name });
        });
        // route portals on the top fence
        const routes = Object.values(I.c.projects[P.ns].routes);
        routes.slice(0, Math.max(1, P.w - 4)).forEach((r, k) => {
          const x = px + 2 + k * 2;
          if (x >= px + P.w - 1) return;
          set(x, py, TILE.PORTAL);
          entities.push({ kind: 'portal', x, y: py, cluster: I.c.name, ns: P.ns, name: r.name });
        });
        if (Object.keys(I.c.projects[P.ns].crs.networkpolicies || {}).length) entities.push({ kind: 'shield', x: px + P.w - 2, y: py + P.h - 1, cluster: I.c.name, ns: P.ns });
        if (Object.keys(I.c.projects[P.ns].crs.egressfirewalls || {}).length) entities.push({ kind: 'tower', x: px + P.w - 1, y: py, cluster: I.c.name, ns: P.ns });
      }
      // scatter trees on free ground (never on roads, next to gates or plots)
      for (let y = 1; y < I.h - 1; y++) for (let x = 1; x < I.w - 1; x++) {
        const gx = I.ox + x, gy = I.oy + y;
        if (tiles[idx(gx, gy)] !== TILE.GROUND) continue;
        let near = false;
        for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1; dx++) { const t = tiles[idx(gx + dx, gy + dy)]; if (t !== TILE.GROUND && t !== TILE.TREE && t !== TILE.SAND) { near = true; break; } }
        if (!near && hash(`${I.c.name}:${x}:${y}`) % 9 === 0) set(gx, gy, TILE.TREE);
      }
      I.dock = { x: I.ox + Math.floor(I.w / 2), y: I.oy + I.h - 2 };
      I.title = { x: I.ox + I.w / 2, y: I.oy + 1.6 };
    });
    // bridges from the hub to each managed island
    const bridges = [];
    if (hub) {
      const H = byName[hub.name];
      for (const I of isl) {
        if (I === H) continue;
        const [r, cc] = cells[I.c.name];
        let a, b2;
        if (r === 1 && cc === 0) { a = { x: H.ox + 1, y: H.oy + Math.floor(H.h / 2) }; b2 = { x: I.ox + I.w - 2, y: a.y }; }
        else if (r === 1 && cc === 2) { a = { x: H.ox + H.w - 2, y: H.oy + Math.floor(H.h / 2) }; b2 = { x: I.ox + 1, y: a.y }; }
        else if (r === 0 && cc === 1) { a = { x: H.ox + Math.floor(H.w / 2), y: H.oy + 1 }; b2 = { x: a.x, y: I.oy + I.h - 2 }; }
        else if (r === 2 && cc === 1) { a = { x: H.ox + Math.floor(H.w / 2), y: H.oy + H.h - 2 }; b2 = { x: a.x, y: I.oy + 1 }; }
        else continue;
        const horiz = a.y === b2.y;
        const [s0, s1] = horiz ? [Math.min(a.x, b2.x), Math.max(a.x, b2.x)] : [Math.min(a.y, b2.y), Math.max(a.y, b2.y)];
        for (let k = s0; k <= s1; k++) for (let w = 0; w < 2; w++) {
          const x = horiz ? k : a.x + w, y = horiz ? a.y + w : k;
          const t = tiles[idx(x, y)];
          if (t === TILE.WATER) set(x, y, TILE.BRIDGE);
          else if (t === TILE.SAND || t === TILE.GROUND || t === TILE.TREE) set(x, y, TILE.ROAD);
        }
        // connect bridge ends to the ring roads
        const ob = horiz ? { x: a.x < b2.x ? H.ox + H.w - 4 : H.ox + 3, y: a.y - 1 } : { x: a.x + 2, y: a.y < b2.y ? H.oy + H.h - 4 : H.oy + 4 };
        bridges.push({ to: I.c.name, a, b: b2, horiz });
        entities.push({ kind: 'obelisk', x: ob.x, y: ob.y, cluster: hub.name, mc: I.c.name });
        set(ob.x, ob.y, TILE.BLOCK);
      }
      entities.push({ kind: 'obelisk', x: H.ox + 3, y: H.oy + 2, cluster: hub.name, mc: 'local-cluster' });
      set(H.ox + 3, H.oy + 2, TILE.BLOCK);
    }
    return { W: WW, H: HH, tiles, island, plot, variant, isl, plots, entities, bridges, byName, idx };
  }

  // ---------- quest atlas: one island per chapter, one shrine per quest, bridges in campaign order ----------
  const ATLAS_BIOMES = ['meadow', 'forest', 'desert', 'tundra', 'desert', 'forest', 'citadel', 'tundra'];
  function buildAtlas(data) {
    const chs = data.chapters, PER = 4, GAP = 6, M = 5;
    const maxQ = Math.max(...chs.map((c) => c.quests.length));
    const w = 22, h = 9 + Math.ceil(maxQ / 3) * 4;
    const cols = Math.min(PER, chs.length), rows = Math.ceil(chs.length / PER);
    const WW = M * 2 + cols * w + (cols - 1) * GAP, HH = M * 2 + rows * h + (rows - 1) * GAP;
    const tiles = new Uint8Array(WW * HH), island = new Int16Array(WW * HH).fill(-1), plot = new Int16Array(WW * HH).fill(-1), variant = new Uint8Array(WW * HH);
    const idx = (x, y) => y * WW + x;
    const set = (x, y, t) => { if (x >= 0 && y >= 0 && x < WW && y < HH) tiles[idx(x, y)] = t; };
    for (let i = 0; i < WW * HH; i++) variant[i] = hash(i) % 7;
    const entities = [], bridges = [];
    const isl = chs.map((ch, k) => {
      const r = Math.floor(k / PER), cc = r % 2 === 0 ? k % PER : PER - 1 - (k % PER); // snake order
      const I = { c: { name: ch.name, online: true, user: ch.locked ? null : 'you' }, chapter: ch, locked: ch.locked, lockText: ch.lockText, short: ch.short,
        w, h, ox: M + cc * (w + GAP), oy: M + r * (h + GAP), biome: ATLAS_BIOMES[k % ATLAS_BIOMES.length], plotRects: [], plots: [] };
      I.dock = { x: I.ox + Math.floor(w / 2), y: I.oy + h - 2 };
      I.title = { x: I.ox + w / 2, y: I.oy + 1.6 };
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const cx = Math.min(x, w - 1 - x), cy = Math.min(y, h - 1 - y);
        if (cx + cy < 2) continue;
        island[idx(I.ox + x, I.oy + y)] = k;
        set(I.ox + x, I.oy + y, cx === 0 || cy === 0 || cx + cy === 2 ? TILE.SAND : TILE.GROUND);
      }
      for (let x = 2; x < w - 2; x++) { set(I.ox + x, I.oy + 3, TILE.ROAD); set(I.ox + x, I.oy + h - 3, TILE.ROAD); }
      for (let y = 3; y < h - 2; y++) { set(I.ox + 2, I.oy + y, TILE.ROAD); set(I.ox + w - 3, I.oy + y, TILE.ROAD); }
      ch.quests.forEach((q, j) => {
        const sx = I.ox + 5 + (j % 3) * 6, sy = I.oy + 5 + Math.floor(j / 3) * 4;
        set(sx, sy, TILE.BLOCK);
        for (let y = sy + 1; y < I.oy + h - 3; y++) set(sx, y, TILE.ROAD);
        entities.push({ kind: 'shrine', x: sx, y: sy, q, chapter: ch.id, locked: ch.locked });
      });
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const gx = I.ox + x, gy = I.oy + y;
        if (tiles[idx(gx, gy)] !== TILE.GROUND) continue;
        let near = false;
        for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1; dx++) { const t = tiles[idx(gx + dx, gy + dy)]; if (t !== TILE.GROUND && t !== TILE.TREE && t !== TILE.SAND) { near = true; break; } }
        if (!near && hash(`${ch.name}:${x}:${y}`) % 7 === 0) set(gx, gy, TILE.TREE);
      }
      return I;
    });
    for (let k = 0; k + 1 < isl.length; k++) {
      const A = isl[k], B = isl[k + 1], horiz = A.oy === B.oy;
      const a = horiz ? { x: Math.min(A.ox, B.ox) + w - 3, y: A.oy + Math.floor(h / 2) } : { x: A.ox + Math.floor(w / 2) - 1, y: A.oy + h - 3 };
      const b = horiz ? { x: Math.max(A.ox, B.ox) + 2, y: a.y } : { x: a.x, y: B.oy + 3 };
      for (let s = horiz ? a.x : a.y; s <= (horiz ? b.x : b.y); s++) for (let t2 = 0; t2 < 2; t2++) {
        const x = horiz ? s : a.x + t2, y = horiz ? a.y + t2 : s;
        const cur = tiles[idx(x, y)];
        set(x, y, cur === TILE.WATER ? TILE.BRIDGE : TILE.ROAD);
      }
      bridges.push({ to: B.c.name, a, b, horiz });
    }
    const byName = Object.fromEntries(isl.map((I) => [I.c.name, I]));
    return { W: WW, H: HH, tiles, island, plot, variant, isl, plots: [], entities, bridges, byName, idx, atlas: true };
  }

  function signature(Wd) {
    return JSON.stringify(Object.values(Wd.clusters).map((c) => [c.name, visibleProjects(c).map((n) => { const p = c.projects[n]; return [n, Object.keys(p.deployments).sort(), Object.keys(p.routes).length, crItems(c, p).map((i) => i.kind + i.name), Object.keys(p.crs.networkpolicies || {}).length > 0, Object.keys(p.crs.egressfirewalls || {}).length > 0]; })]));
  }

  // ---------- map controller ----------
  function createMap(canvas, host) {
    const ctx = canvas.getContext('2d');
    let L = null, sig = '';
    const player = { x: 0, y: 0, dir: 'down', moving: false, anim: 0, target: null };
    const keys = new Set();
    let cam = { x: 0, y: 0 }, last = performance.now(), focused = false, bubble = null, scale = 1;
    let lastIsland = -1, lastPlot = -1, atlas = null, stash = null, snap = true;
    const W0 = () => host.world();

    function relayout(force) {
      if (atlas) return;
      const s = signature(W0());
      if (!force && s === sig && L) return;
      const prevPlot = L && lastPlot >= 0 ? L.plots[lastPlot] : null;
      const rel = prevPlot ? { cluster: prevPlot.cluster, ns: prevPlot.ns, dx: player.x - prevPlot.x, dy: player.y - prevPlot.y } : null;
      const prevIsland = L && lastIsland >= 0 ? L.isl[lastIsland].c.name : null;
      sig = s; L = addDepth(buildLayout(W0()));
      if (rel) {
        const np = L.plots.find((p) => p.cluster === rel.cluster && p.ns === rel.ns);
        if (np) { player.x = np.x + Math.min(rel.dx, np.w - 1.5); player.y = np.y + Math.min(rel.dy, np.h - 1.5); if (!free(player.x, player.y)) spawnAt(rel.cluster, rel.ns); }
        else spawnAt(rel.cluster, null);
      } else if (prevIsland) spawnAt(prevIsland, null);
      else spawnAt(W0().current, W0().clusters[W0().current].project);
      const here = where();
      lastIsland = here.island; lastPlot = here.plot;
    }
    function spawnAt(cluster, ns) {
      const I = L.byName[cluster] || L.isl[0];
      const P = ns && L.plots.find((p) => p.cluster === I.c.name && p.ns === ns);
      if (P) { player.x = P.gate.x + 1; player.y = P.gate.y - 0.6; }
      else { player.x = I.dock.x + 0.5; player.y = I.dock.y - 0.5; }
      player.target = null; player.path = null;
    }
    const tileAt = (x, y) => (x < 0 || y < 0 || x >= L.W || y >= L.H ? TILE.WATER : L.tiles[L.idx(Math.floor(x), Math.floor(y))]);
    const free = (x, y) => { const r = 0.28; return [[-r, -0.05], [r, -0.05], [-r, 0.35], [r, 0.35]].every(([dx, dy]) => WALK.has(tileAt(x + dx, y + dy))); };
    function where(x = player.x, y = player.y) {
      const i = L.idx(Math.floor(x), Math.floor(y));
      return { island: L.island[i], plot: L.tiles[i] === TILE.GATE ? -1 : L.plot[i] };
    }
    function say(text, ms = 2600) { bubble = { text, until: performance.now() + ms }; }

    // Movement with sync checks. Returns false if the move is refused.
    function tryMove(nx, ny) {
      if (!free(nx, ny)) return false;
      const w = where(nx, ny);
      if (atlas) {
        if (w.island >= 0 && w.island !== lastIsland) {
          const I = L.isl[w.island];
          if (I.locked) { say(I.lockText, 2200); return false; }
          lastIsland = w.island;
        }
        player.x = nx; player.y = ny;
        return true;
      }
      if (w.island !== lastIsland && w.island >= 0) {
        const name = L.isl[w.island].c.name;
        const res = host.enterCluster(name);
        if (res !== true) { say(res || `No access to ${name}`); return false; }
        lastIsland = w.island;
      }
      if (w.plot !== lastPlot) {
        if (w.plot >= 0) {
          const P = L.plots[w.plot];
          const res = host.enterProject(P.cluster, P.ns);
          if (res !== true) { say(res || `No access to ${P.ns}`); return false; }
        }
        lastPlot = w.plot;
      }
      player.x = nx; player.y = ny;
      return true;
    }

    function update(dt) {
      relayout(false);
      let dx = 0, dy = 0;
      if (focused) {
        if (keys.has('ArrowLeft') || keys.has('a') || keys.has('A')) dx -= 1;
        if (keys.has('ArrowRight') || keys.has('d') || keys.has('D')) dx += 1;
        if (keys.has('ArrowUp') || keys.has('w') || keys.has('W')) dy -= 1;
        if (keys.has('ArrowDown') || keys.has('s') || keys.has('S')) dy += 1;
      }
      if (dx || dy) { player.target = null; player.path = null; }
      else if (player.target) {
        const tx = player.target.x - player.x, ty = player.target.y - player.y;
        if (Math.abs(tx) < 0.12 && Math.abs(ty) < 0.12 && player.path && player.path.length) { player.target = player.path.shift(); }
        else if (Math.abs(tx) < 0.12 && Math.abs(ty) < 0.12) { player.target = null; if (player.after) { const fn = player.after; player.after = null; fn(); } }
        else { dx = Math.abs(tx) > 0.12 ? Math.sign(tx) : 0; dy = Math.abs(ty) > 0.12 ? Math.sign(ty) : 0; }
      }
      player.moving = !!(dx || dy);
      if (player.moving) {
        const sp = 5.2 * dt / (dx && dy ? Math.SQRT2 : 1);
        if (Math.abs(dx) >= Math.abs(dy)) player.dir = dx > 0 ? 'right' : 'left'; else player.dir = dy > 0 ? 'down' : 'up';
        const okX = dx ? tryMove(player.x + dx * sp, player.y) : true;
        const okY = dy ? tryMove(player.x, player.y + dy * sp) : true;
        if (!okX && !okY && player.target) { player.target = null; player.path = null; player.after = null; }
        player.anim += dt * 8;
      }
      // inside a plot, frame the plot and the player together so houses stay in view
      const wp = where().plot, P = wp >= 0 ? L.plots[wp] : null;
      const fx = P ? (player.x + P.x + P.w / 2) / 2 : player.x, fy = P ? (player.y + P.y + P.h / 2) / 2 - 0.8 : player.y;
      let tx = fx * T - canvas.width / scale / 2, ty = fy * T - canvas.height / scale / 2;
      tx = Math.max(0, Math.min(tx, L.W * T - canvas.width / scale));
      ty = Math.max(0, Math.min(ty, L.H * T - canvas.height / scale));
      if (L.W * T < canvas.width / scale) tx = (L.W * T - canvas.width / scale) / 2;
      if (L.H * T < canvas.height / scale) ty = (L.H * T - canvas.height / scale) / 2;
      // ease toward the target; jump when far away (fast travel, new layout)
      const far = snap || Math.hypot(tx - cam.x, ty - cam.y) > 12 * T, k = far ? 1 : Math.min(1, dt * 9);
      if (snap) { snap = false; parts.length = 0; }
      cam.x += (tx - cam.x) * k; cam.y += (ty - cam.y) * k;
      updateParticles(dt);
    }

    // ---------- drawing ----------
    function podStyle(pod) {
      if (pod.status === 'Terminating') return { body: '#777', eye: '#333', alpha: 0.4, mood: 'sleep' };
      if (pod.status === 'Running' && pod.ready) return { body: '#46c37b', eye: '#0b2a17', mood: 'happy' };
      if (pod.status === 'Running' && pod.crashIn == null) return { body: null, ring: '#46c37b', eye: '#0b2a17', mood: 'wait' };
      if (/Image|Config|Pending/.test(pod.status)) return { body: '#f0a640', eye: '#3a2200', mood: 'lost' };
      if (/CrashLoop|Error|OOM|Running/.test(pod.status)) return { body: '#ff5d5d', eye: '#3a0000', mood: 'dizzy' };
      return { body: '#5aa9e6', eye: '#0b2238', alpha: 0.75, mood: 'spawn' };
    }
    function drawPod(x, y, st, t, small) {
      const s = small ? 0.75 : 1;
      const bob = st.mood === 'happy' ? Math.sin(t * 6 + x) * 1.5 : st.mood === 'dizzy' ? Math.sin(t * 25 + x) * 1.2 : 0;
      ctx.save();
      ctx.globalAlpha = st.alpha || 1;
      ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.beginPath(); ctx.ellipse(x, y + 6 * s, 7 * s, 3 * s, 0, 0, Math.PI * 2); ctx.fill();
      if (st.body) { ctx.fillStyle = OUT; ctx.beginPath(); ctx.ellipse(x + (st.mood === 'dizzy' ? bob : 0), y - 1 + (st.mood === 'happy' ? bob : 0), 9 * s, 8 * s, 0, 0, Math.PI * 2); ctx.fill(); }
      ctx.beginPath(); ctx.ellipse(x + (st.mood === 'dizzy' ? bob : 0), y - 1 + (st.mood === 'happy' ? bob : 0), 8 * s, 7 * s, 0, 0, Math.PI * 2);
      if (st.body) { ctx.fillStyle = st.body; ctx.fill(); ctx.fillStyle = 'rgba(255,255,255,.35)'; ctx.fillRect(x - 4 * s, y - 6 * s, 3 * s, 2 * s); }
      if (st.ring) { ctx.lineWidth = 2; ctx.strokeStyle = st.ring; ctx.stroke(); }
      ctx.fillStyle = st.eye;
      const ex = x + (st.mood === 'dizzy' ? bob : 0), ey = y - 2 + (st.mood === 'happy' ? bob : 0);
      if (st.mood === 'dizzy') { ctx.font = `bold ${7 * s}px monospace`; ctx.fillText('x', ex - 5 * s, ey + 2); ctx.fillText('x', ex + 1 * s, ey + 2); }
      else if (st.mood === 'sleep') { ctx.fillRect(ex - 4 * s, ey, 3 * s, 1); ctx.fillRect(ex + 1 * s, ey, 3 * s, 1); }
      else { ctx.fillRect(ex - 3 * s, ey - 1, 2 * s, 3 * s); ctx.fillRect(ex + 1 * s, ey - 1, 2 * s, 3 * s); }
      if (st.mood === 'lost') { ctx.fillStyle = '#fff'; ctx.font = 'bold 9px monospace'; ctx.fillText('?', ex - 2, ey - 9); }
      ctx.restore();
    }
    function bang(x, y, t, col = '#ff5d5d') {
      const by = y - 6 + Math.sin(t * 5) * 2;
      ctx.fillStyle = col; ctx.fillRect(x - 5, by - 14, 10, 14); ctx.fillStyle = '#fff'; ctx.fillRect(x - 1, by - 12, 2, 7); ctx.fillRect(x - 1, by - 3, 2, 2);
    }
    function label(text, x, y, col = '#fff', size = 10) {
      ctx.font = `bold ${size}px ui-monospace, monospace`;
      const w = ctx.measureText(text).width;
      ctx.fillStyle = 'rgba(10,12,16,.72)'; ctx.fillRect(x - w / 2 - 3, y - size, w + 6, size + 4);
      ctx.fillStyle = col; ctx.fillText(text, x - w / 2, y + 1);
    }
    // Deployment house: plaster walls, shingled roof, chimney smoke while pods run, warm windows when ready.
    function drawHouse(px, py, ready, bad, idle, t, seed) {
      const w = 3 * T, h = 2 * T;
      const roof = bad ? ['#a33a3a', '#7d2626', '#c45555'] : idle ? ['#6d6d74', '#55555c', '#86868e'] : [['#b5473f', '#8b3029', '#d06a5f'], ['#3f6fb5', '#2c5289', '#6b93cf'], ['#4f8a4a', '#386633', '#75ad6f']][seed % 3];
      ctx.fillStyle = 'rgba(15,20,30,.28)'; ctx.fillRect(px + 6, py + h - 3, w - 8, 6);
      // chimney (behind roof)
      ctx.fillStyle = OUT; ctx.fillRect(px + w - 25, py + 1, 10, 16);
      ctx.fillStyle = '#8b8f99'; ctx.fillRect(px + w - 24, py + 2, 8, 14); ctx.fillStyle = '#a9adb6'; ctx.fillRect(px + w - 24, py + 2, 8, 2);
      if (ready && !bad) for (let k = 0; k < 3; k++) {
        const ph = (t * 0.6 + k / 3) % 1;
        ctx.fillStyle = `rgba(235,235,240,${0.45 * (1 - ph)})`; ctx.beginPath(); ctx.arc(px + w - 20 + Math.sin(ph * 6 + k) * 3, py - ph * 18, 3 + ph * 4, 0, Math.PI * 2); ctx.fill();
      }
      // walls
      ctx.fillStyle = OUT; ctx.fillRect(px + 5, py + 21, w - 10, h - 21);
      ctx.fillStyle = '#efe4cc'; ctx.fillRect(px + 6, py + 22, w - 12, h - 24);
      ctx.fillStyle = '#d6c7a6'; ctx.fillRect(px + 6, py + h - 8, w - 12, 6);
      ctx.fillStyle = '#9b7a52'; ctx.fillRect(px + 6, py + 22, 3, h - 24); ctx.fillRect(px + w - 9, py + 22, 3, h - 24);
      // roof with shingle rows
      ctx.fillStyle = OUT; ctx.beginPath(); ctx.moveTo(px - 1, py + 28); ctx.lineTo(px + w / 2, py + 1); ctx.lineTo(px + w + 1, py + 28); ctx.fill();
      ctx.fillStyle = roof[0]; ctx.beginPath(); ctx.moveTo(px + 2, py + 26); ctx.lineTo(px + w / 2, py + 3); ctx.lineTo(px + w - 2, py + 26); ctx.fill();
      ctx.save(); ctx.beginPath(); ctx.moveTo(px + 2, py + 26); ctx.lineTo(px + w / 2, py + 3); ctx.lineTo(px + w - 2, py + 26); ctx.clip();
      ctx.fillStyle = roof[1]; for (let y = py + 8; y < py + 27; y += 5) ctx.fillRect(px, y, w, 1);
      ctx.fillStyle = roof[2]; ctx.beginPath(); ctx.moveTo(px + w / 2, py + 3); ctx.lineTo(px + 8, py + 26); ctx.lineTo(px + 14, py + 26); ctx.lineTo(px + w / 2, py + 9); ctx.fill();
      ctx.restore();
      ctx.fillStyle = 'rgba(0,0,0,.2)'; ctx.fillRect(px + 6, py + 26, w - 12, 3);
      // door + windows
      ctx.fillStyle = OUT; ctx.fillRect(px + w / 2 - 7, py + h - 21, 14, 19);
      ctx.fillStyle = '#7a4f2c'; ctx.fillRect(px + w / 2 - 6, py + h - 20, 12, 18); ctx.fillStyle = '#5c3a1f'; ctx.fillRect(px + w / 2 - 6, py + h - 20, 12, 3);
      ctx.fillStyle = '#ffd166'; ctx.fillRect(px + w / 2 + 3, py + h - 11, 2, 2);
      for (const wx of [px + 15, px + w - 27]) {
        ctx.fillStyle = OUT; ctx.fillRect(wx - 1, py + 31, 14, 11);
        ctx.fillStyle = ready ? `rgba(255,${210 + Math.round(Math.sin(t * 2 + wx) * 10)},120,1)` : '#3e4856'; ctx.fillRect(wx, py + 32, 12, 9);
        ctx.fillStyle = OUT; ctx.fillRect(wx + 5, py + 32, 2, 9); ctx.fillRect(wx, py + 36, 12, 1);
        if (ready) { ctx.fillStyle = 'rgba(255,220,130,.16)'; ctx.fillRect(wx - 3, py + 42, 18, 6); }
      }
    }
    // ---------- scenery ----------
    const OUT = '#1c1a26'; // tinted outline, never pure black
    const CLIFF = { meadow: ['#8a5f36', '#6b4628'], forest: ['#6f4c2c', '#50351d'], desert: ['#c08a4f', '#9a6a36'], tundra: ['#93a8b6', '#6f8594'], citadel: ['#5b606d', '#434753'] };
    const isLand = (t) => t !== TILE.WATER && t !== TILE.BRIDGE;
    // Island edges: a cliff face below the south shore (miniature-world depth) and animated foam on every shore.
    function drawShore(x, y, px, py, t) {
      const up = tileAt(x, y - 1), dn = tileAt(x, y + 1), lf = tileAt(x - 1, y), rt = tileAt(x + 1, y);
      const foam = (fx, fy, w, h, ph) => { ctx.fillStyle = `rgba(235,248,255,${0.35 + Math.sin(t * 2.2 + ph) * 0.18})`; ctx.fillRect(fx, fy, w, h); };
      if (isLand(up) && tileAt(x, y) === TILE.WATER) {
        const ii = L.island[L.idx(x, y - 1)], bk = ii >= 0 ? L.isl[ii].biome : 'meadow', [c1, c2] = CLIFF[bk];
        ctx.fillStyle = c1; ctx.fillRect(px, py, T, 9);
        ctx.fillStyle = c2; ctx.fillRect(px, py + 6, T, 3);
        ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fillRect(px + ((x * 7) % 20), py + 2, 6, 2);
        ctx.fillStyle = 'rgba(0,0,0,.22)'; ctx.fillRect(px, py + 9, T, 4);
        foam(px, py + 12, T, 2, x);
      } else if (isLand(up)) foam(px, py, T, 2, x);
      if (isLand(dn)) foam(px, py + T - 3, T, 3, x + 1);
      if (isLand(lf)) foam(px, py, 3, T, y);
      if (isLand(rt)) foam(px + T - 3, py, 3, T, y + 2);
    }
    function drawTree(kind, px, py, v, t = 0) {
      const g = ctx, sway = Math.sin(t * 1.4 + v * 1.7 + px * 0.01) * 1.2;
      g.fillStyle = 'rgba(15,25,20,.28)'; g.beginPath(); g.ellipse(px + 17, py + 28, 11, 4, 0, 0, Math.PI * 2); g.fill();
      if (kind === 'cactus') {
        const body = (x, y, w, h) => { g.fillStyle = OUT; g.fillRect(px + x - 1, py + y - 1, w + 2, h + 2); };
        const arms = [[13, 5, 7, 23], [6, 12, 7, 4], [6, 7, 4, 9], [20, 15, 6, 4], [23, 10, 4, 9]];
        for (const pp of arms) body(...pp);
        for (const [x, y, w, h] of arms) { g.fillStyle = '#4a9a58'; g.fillRect(px + x, py + y, w, h); g.fillStyle = '#6cc07a'; g.fillRect(px + x, py + y, Math.max(1, Math.floor(w / 3)), h); }
        g.fillStyle = '#f7a8c8'; g.fillRect(px + 15, py + 3, 3, 3);
        return;
      }
      if (kind === 'hedge') {
        g.fillStyle = OUT; g.fillRect(px + 3, py + 9, 26, 20);
        g.fillStyle = '#3f6e45'; g.fillRect(px + 4, py + 10, 24, 18); g.fillStyle = '#548c5b'; g.fillRect(px + 6, py + 12, 20, 5);
        g.fillStyle = '#2f5535'; g.fillRect(px + 4, py + 24, 24, 4);
        return;
      }
      g.fillStyle = OUT; g.fillRect(px + 13, py + 17, 6, 11);
      g.fillStyle = '#7a5232'; g.fillRect(px + 14, py + 18, 4, 9); g.fillStyle = '#5a3a20'; g.fillRect(px + 16, py + 18, 2, 9);
      if (kind === 'oak') {
        const cx = px + 16 + sway, blob = (x, y, rad, col) => { g.fillStyle = col; g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill(); };
        blob(cx, py + 13, 12.5, OUT); blob(cx - 6, py + 15, 7.5, OUT); blob(cx + 6, py + 15, 7.5, OUT);
        const base = v % 2 ? '#2f7a3a' : '#357f3f';
        blob(cx, py + 13, 11.5, base); blob(cx - 6, py + 15, 6.5, base); blob(cx + 6, py + 15, 6.5, base);
        blob(cx - 2, py + 10, 7, '#43934b'); blob(cx - 4, py + 8, 3.5, '#69b56a');
        g.fillStyle = 'rgba(0,0,0,.14)'; g.fillRect(cx - 10, py + 18, 20, 3);
        return;
      }
      const snow = kind === 'snowpine';
      const tiers = [[1, 11, 13], [7, 9, 18], [13, 7, 24]];
      for (const [k, [top, half, bottom]] of tiers.entries()) {
        const sx = sway * (1 - k * 0.3);
        g.fillStyle = OUT; g.beginPath(); g.moveTo(px + 16 + sx, py + top - 1); g.lineTo(px + 16 - half - 1 + sx, py + bottom + 1); g.lineTo(px + 16 + half + 1 + sx, py + bottom + 1); g.fill();
        g.fillStyle = snow ? '#3f6b5a' : '#24583a'; g.beginPath(); g.moveTo(px + 16 + sx, py + top); g.lineTo(px + 16 - half + sx, py + bottom); g.lineTo(px + 16 + half + sx, py + bottom); g.fill();
        g.fillStyle = snow ? '#5b8a76' : '#347548'; g.beginPath(); g.moveTo(px + 16 + sx, py + top + 1); g.lineTo(px + 16 - half + 2 + sx, py + bottom - 1); g.lineTo(px + 16 + sx, py + bottom - 1); g.fill();
        if (snow) { g.fillStyle = '#f4f8fb'; g.fillRect(px + 13 + sx, py + top + 1, 6, 2); g.fillRect(px + 16 - half + 1 + sx, py + bottom - 2, half, 2); }
      }
    }
    // ambient particles per biome: fireflies, falling leaves, snow, desert dust, citadel motes
    const parts = [];
    function updateParticles(dt) {
      if (!L) return;
      const vw = canvas.width / scale, vh = canvas.height / scale;
      while (parts.length < 46) parts.push({ x: cam.x + Math.random() * vw, y: cam.y + Math.random() * vh, ph: Math.random() * 6.3, life: 4 + Math.random() * 6 });
      for (const p of parts) {
        const tx = Math.floor(p.x / T), ty = Math.floor(p.y / T);
        const ii = tx >= 0 && ty >= 0 && tx < L.W && ty < L.H ? L.island[L.idx(tx, ty)] : -1;
        p.kind = ii >= 0 ? L.isl[ii].biome : 'sea';
        const sp = { tundra: [6, 22], desert: [26, 3], forest: [4, 10], sea: [8, -2] }[p.kind] || [3, -4];
        p.x += (sp[0] + Math.sin(p.ph + p.life) * 6) * dt; p.y += (sp[1] + Math.cos(p.ph + p.life * 1.3) * 4) * dt;
        p.life -= dt;
        if (p.life <= 0 || p.x < cam.x - 20 || p.x > cam.x + vw + 20 || p.y < cam.y - 20 || p.y > cam.y + vh + 20) {
          p.x = cam.x + Math.random() * vw; p.y = cam.y + Math.random() * vh; p.life = 4 + Math.random() * 6;
        }
      }
    }
    function drawParticles(t) {
      for (const p of parts) {
        const a = Math.min(1, p.life / 1.5) * (0.5 + 0.5 * Math.sin(t * 3 + p.ph));
        switch (p.kind) {
          case 'tundra': ctx.fillStyle = `rgba(255,255,255,${0.55 + a * 0.4})`; ctx.fillRect(p.x, p.y, 2, 2); break;
          case 'desert': ctx.fillStyle = `rgba(255,236,190,${a * 0.45})`; ctx.fillRect(p.x, p.y, 3, 1); break;
          case 'forest': ctx.fillStyle = `rgba(214,150,60,${0.4 + a * 0.4})`; ctx.fillRect(p.x, p.y, 2, 3); break;
          case 'sea': ctx.fillStyle = `rgba(255,255,255,${a * 0.25})`; ctx.fillRect(p.x, p.y, 2, 1); break;
          default: // meadow and citadel: fireflies / motes
            ctx.fillStyle = `rgba(255,236,120,${a * 0.18})`; ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = `rgba(255,244,170,${a * 0.85})`; ctx.fillRect(p.x - 1, p.y - 1, 2, 2);
        }
      }
    }
    function drawFence(b, px, py, tile, x, y) {
      ctx.fillStyle = b.fence;
      const up = tileAt(x, y - 1), dn = tileAt(x, y + 1), lf = tileAt(x - 1, y), rt = tileAt(x + 1, y);
      const isF = (t) => t === TILE.FENCE || t === TILE.PORTAL;
      if (tile === TILE.GATE) { ctx.fillStyle = 'rgba(0,0,0,.08)'; ctx.fillRect(px, py, T, T); return; }
      ctx.fillRect(px + 13, py + 6, 6, 22);
      if (isF(lf) || lf === TILE.GATE) ctx.fillRect(px, py + 12, 16, 4);
      if (isF(rt) || rt === TILE.GATE) ctx.fillRect(px + 16, py + 12, 16, 4);
      if (isF(up)) ctx.fillRect(px + 14, py, 4, 10);
      if (isF(dn)) ctx.fillRect(px + 14, py + 20, 4, 12);
      ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.fillRect(px + 13, py + 6, 6, 2);
    }

    function render(t) {
      const dpr = window.devicePixelRatio || 1;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = WATER_DEPTH[3]; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(scale, 0, 0, scale, -Math.round(cam.x * scale), -Math.round(cam.y * scale));
      ctx.imageSmoothingEnabled = false;
      const Wd = W0();
      const x0 = Math.max(0, Math.floor(cam.x / T)), y0 = Math.max(0, Math.floor(cam.y / T));
      const x1 = Math.min(L.W - 1, Math.ceil((cam.x + canvas.width / scale) / T)), y1 = Math.min(L.H - 1, Math.ceil((cam.y + canvas.height / scale) / T));
      const wave = Math.floor(t * 2) % 3;
      const trees = [];
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const i = L.idx(x, y), tile = L.tiles[i];
        const isI = L.island[i];
        const bk = isI >= 0 ? L.isl[isI].biome : 'meadow';
        const px = x * T, py = y * T;
        const wet = tile === TILE.WATER || tile === TILE.BRIDGE;
        ctx.drawImage(tileSprite(bk, tile === TILE.BLOCK && L.plot[i] >= 0 ? TILE.PLOT : tile, tile === TILE.WATER ? (L.variant[i] + wave) % 7 : L.variant[i], wet ? L.depth[i] : 3), px, py);
        if (wet) drawShore(x, y, px, py, t);
        if (tile === TILE.FENCE || tile === TILE.GATE) drawFence(BIOMES[bk], px, py, tile, x, y);
        else if (tile === TILE.TREE) trees.push([BIOMES[bk].tree, px, py, L.variant[i], t]);
      }
      for (const tr of trees) drawTree(...tr);
      // entities (sorted by y for overlap)
      const vis = L.entities.filter((e) => e.x >= x0 - 3 && e.x <= x1 + 1 && e.y >= y0 - 3 && e.y <= y1 + 2).sort((a, b) => a.y - b.y);
      for (const e of vis) drawEntity(e, Wd, t);
      drawPlayer(t);
      drawParticles(t);
      // island titles + weather
      for (const I of L.isl) {
        const c = I.c;
        const name = `${c.name}${c.acm ? ' · ACM hub' : ''}${I.chapter && I.chapter.cleared ? ' ✓' : ''}`;
        label(name, I.title.x * T, I.title.y * T, c.online ? '#ffe9a8' : '#ff8d8d', 13);
        if (!c.online) {
          ctx.fillStyle = 'rgba(8,10,25,.45)'; ctx.fillRect(I.ox * T, I.oy * T, I.w * T, I.h * T);
          ctx.strokeStyle = 'rgba(180,200,255,.35)'; ctx.lineWidth = 1;
          for (let k = 0; k < 60; k++) { const rx = I.ox * T + ((hash(k + c.name) + t * 200) % (I.w * T)); const ry = I.oy * T + ((hash(k * 7) + t * 420) % (I.h * T)); ctx.beginPath(); ctx.moveTo(rx, ry); ctx.lineTo(rx - 4, ry + 10); ctx.stroke(); }
          if (Math.floor(t * 1.3 + hash(c.name)) % 9 === 0) { ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fillRect(I.ox * T, I.oy * T, I.w * T, I.h * T); }
          label('UNREACHABLE', I.title.x * T, (I.title.y + 1.2) * T, '#ff8d8d', 11);
        } else if (!c.user) {
          ctx.fillStyle = 'rgba(15,17,21,.55)'; ctx.fillRect(I.ox * T, I.oy * T, I.w * T, I.h * T);
          label(I.lockText || '🔒 log in to explore', I.title.x * T, (I.title.y + 1.2) * T, '#c3c9d4', 11);
        }
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      // soft vignette keeps the eye on the player in the middle
      const vg = ctx.createRadialGradient(canvas.width / 2, canvas.height / 2, Math.min(canvas.width, canvas.height) * 0.35, canvas.width / 2, canvas.height / 2, Math.max(canvas.width, canvas.height) * 0.75);
      vg.addColorStop(0, 'rgba(10,20,40,0)'); vg.addColorStop(1, 'rgba(10,20,40,.38)');
      ctx.fillStyle = vg; ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (bubble && performance.now() < bubble.until) {
        const bx = (player.x * T - cam.x) * scale, by = (player.y * T - cam.y) * scale - 46 * scale;
        ctx.font = `${12 * dpr}px system-ui, sans-serif`;
        const lines = wrap(bubble.text, 34);
        const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 16 * dpr;
        const h = lines.length * 16 * dpr + 10 * dpr;
        ctx.fillStyle = 'rgba(255,255,255,.96)'; roundRect(bx - w / 2, by - h, w, h, 6 * dpr); ctx.fill();
        ctx.fillStyle = '#1a1d24'; lines.forEach((l, k) => ctx.fillText(l, bx - w / 2 + 8 * dpr, by - h + (k + 1) * 16 * dpr));
      }
      drawMinimap(t, dpr);
      if (focused) { ctx.strokeStyle = 'rgba(229,72,77,.9)'; ctx.lineWidth = 3 * dpr; ctx.strokeRect(1.5 * dpr, 1.5 * dpr, canvas.width - 3 * dpr, canvas.height - 3 * dpr); }
    }
    // ---------- minimap (top-right); click an island to fast-travel ----------
    let mm = null;
    function drawMinimap(t, dpr) {
      const maxW = 170 * dpr, maxH = 130 * dpr;
      const k = Math.min(maxW / L.W, maxH / L.H);
      const w = L.W * k, h = L.H * k, x0 = canvas.width - w - 10 * dpr, y0 = 10 * dpr;
      mm = { x0, y0, w, h, k };
      ctx.fillStyle = 'rgba(16,40,66,.85)'; ctx.fillRect(x0 - 3 * dpr, y0 - 3 * dpr, w + 6 * dpr, h + 6 * dpr);
      const cols = { meadow: '#62a450', forest: '#3f7a3b', desert: '#d1ad66', tundra: '#dde6ec', citadel: '#868b99' };
      for (const b of L.bridges) {
        ctx.strokeStyle = '#a9794a'; ctx.lineWidth = 2 * dpr;
        ctx.beginPath(); ctx.moveTo(x0 + (b.a.x + 1) * k, y0 + (b.a.y + 1) * k); ctx.lineTo(x0 + (b.b.x + 1) * k, y0 + (b.b.y + 1) * k); ctx.stroke();
      }
      for (const I of L.isl) {
        ctx.fillStyle = cols[I.biome]; ctx.fillRect(x0 + I.ox * k, y0 + I.oy * k, I.w * k, I.h * k);
        if (!I.c.online || I.locked) { ctx.fillStyle = 'rgba(10,10,30,.55)'; ctx.fillRect(x0 + I.ox * k, y0 + I.oy * k, I.w * k, I.h * k); }
        if (atlas ? I.chapter.quests.some((q) => q.current) : I.c.name === W0().current) { ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 2 * dpr; ctx.strokeRect(x0 + I.ox * k, y0 + I.oy * k, I.w * k, I.h * k); }
        ctx.fillStyle = 'rgba(0,0,0,.25)';
        for (const P of I.plotRects) ctx.fillRect(x0 + P.x * k, y0 + P.y * k, P.w * k, P.h * k);
        ctx.font = `bold ${9 * dpr}px ui-monospace, monospace`;
        ctx.fillStyle = I.c.online ? '#fff' : '#ff9d9d';
        const mmName = I.short || I.c.name;
        const tw = ctx.measureText(mmName).width;
        ctx.fillText(mmName, x0 + (I.ox + I.w / 2) * k - tw / 2, y0 + (I.oy + I.h / 2) * k + 3 * dpr);
      }
      if (Math.floor(t * 3) % 2 === 0) { ctx.fillStyle = '#fff'; ctx.fillRect(x0 + player.x * k - 2 * dpr, y0 + player.y * k - 2 * dpr, 4 * dpr, 4 * dpr); }
    }
    function minimapHit(px, py) {
      if (!mm || px < mm.x0 || py < mm.y0 || px > mm.x0 + mm.w || py > mm.y0 + mm.h) return false;
      const tx = (px - mm.x0) / mm.k, ty = (py - mm.y0) / mm.k;
      const I = L.isl.find((i) => tx >= i.ox && tx < i.ox + i.w && ty >= i.oy && ty < i.oy + i.h);
      if (!I) return true;
      const here = where();
      if (here.island >= 0 && L.isl[here.island] === I) { say(`You are already on ${I.c.name}.`, 1400); return true; }
      const res = atlas ? (I.locked ? I.lockText : true) : host.enterCluster(I.c.name);
      if (res !== true) { say(res || `No access to ${I.c.name}`); return true; }
      const sh = atlas && L.entities.find((e) => e.kind === 'shrine' && e.chapter === I.chapter.id);
      if (sh) { player.x = sh.x + 0.5; player.y = sh.y + 1.6; player.target = null; player.path = null; } else spawnAt(I.c.name, null);
      const h = where(); lastIsland = h.island; lastPlot = h.plot;
      say(`Fast travel to ${I.c.name}`, 1400);
      return true;
    }
    function roundRect(x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
    function wrap(s, n) { const out = []; let cur = ''; for (const wd of String(s).split(' ')) { if ((cur + ' ' + wd).trim().length > n) { out.push(cur.trim()); cur = wd; } else cur += ' ' + wd; } if (cur.trim()) out.push(cur.trim()); return out; }

    function drawEntity(e, Wd, t) {
      const c = Wd.clusters[e.cluster];
      const p = c && e.ns ? c.projects[e.ns] : null;
      const px = e.x * T, py = e.y * T;
      switch (e.kind) {
        case 'shrine': {
          const q = e.q, done = q.stars !== undefined;
          const col = e.locked ? '#7b8190' : done ? '#ffd166' : '#7fd1ff';
          if (q.current) { // "you are here": red ring on the ground + bouncing marker
            ctx.strokeStyle = `rgba(229,72,77,${0.6 + Math.sin(t * 4) * 0.3})`; ctx.lineWidth = 2; ctx.beginPath(); ctx.ellipse(px + 16, py + 27, 15, 5, 0, 0, Math.PI * 2); ctx.stroke();
            const my = py - 34 + Math.sin(t * 4) * 2; ctx.fillStyle = OUT; ctx.beginPath(); ctx.moveTo(px + 9, my - 1); ctx.lineTo(px + 23, my - 1); ctx.lineTo(px + 16, my + 8); ctx.fill();
            ctx.fillStyle = '#e5484d'; ctx.beginPath(); ctx.moveTo(px + 11, my); ctx.lineTo(px + 21, my); ctx.lineTo(px + 16, my + 6); ctx.fill();
          }
          ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.fillRect(px + 3, py + 26, 26, 5);
          ctx.fillStyle = '#8b909c'; ctx.fillRect(px + 4, py + 20, 24, 9); ctx.fillStyle = '#a7acb8'; ctx.fillRect(px + 7, py + 17, 18, 4);
          const bob = e.locked ? 0 : Math.sin(t * 2.2 + e.x) * 2;
          if (!e.locked && !done) { ctx.fillStyle = `rgba(127,209,255,${0.18 + Math.sin(t * 3 + e.x) * 0.08})`; ctx.beginPath(); ctx.arc(px + 16, py + 9 + bob, 14, 0, Math.PI * 2); ctx.fill(); }
          ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(px + 16, py - 2 + bob); ctx.lineTo(px + 24, py + 9 + bob); ctx.lineTo(px + 16, py + 17 + bob); ctx.lineTo(px + 8, py + 9 + bob); ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,.45)'; ctx.fillRect(px + 13, py + 4 + bob, 3, 6);
          label(`${q.n}. ${q.title}`, px + 16, py - 6, e.locked ? '#9aa3b2' : q.current ? '#ffb3b5' : '#fff');
          label(done ? '★'.repeat(q.stars) + '☆'.repeat(3 - q.stars) : e.locked ? '🔒' : 'new', px + 16, py - 19, done ? '#ffd166' : '#bfe9ff', 10);
          break;
        }
        case 'sign': {
          ctx.fillStyle = '#6b4628'; ctx.fillRect(px + 14, py + 10, 4, 20);
          ctx.fillStyle = '#c9a46a'; ctx.fillRect(px + 2, py + 3, 28, 12); ctx.fillStyle = '#8a6a3e'; ctx.fillRect(px + 2, py + 13, 28, 2);
          const cur = Wd.current === e.cluster && c.project === e.ns;
          label(e.ns, px + 16, py - 2, cur ? '#ffd166' : '#fff');
          break;
        }
        case 'house': {
          const d = p && p.deployments[e.name];
          if (!d) return;
          const ready = S.readyCount(d), bad = d.pods.some((x) => x.hash === d.hash && /BackOff|Error|ConfigError|OOM|Image/.test(x.status));
          drawHouse(px, py, ready, bad, d.replicas === 0, t, hash(e.name));
          const w = 3 * T;
          label(`${e.name} ${ready}/${d.replicas}`, px + w / 2, py - 2, bad ? '#ff9d9d' : ready === d.replicas && d.replicas ? '#b9f5cf' : '#ffd166');
          // pods wander in the yard below the house
          const pods = d.pods.filter((x) => !x.gone).slice().sort((a, b) => a.name.localeCompare(b.name));
          const cx = e.cell.x * T, cy = (e.cell.y + 2) * T;
          pods.forEach((pod, k) => {
            const slot = k % 10, sx = cx + 12 + (slot % 5) * 30, sy = cy + 14 + Math.floor(slot / 5) * 28 + (k >= 10 ? 10 : 0);
            const wob = Math.sin(t * 1.3 + hash(pod.name) % 10) * 3;
            const st = podStyle(pod);
            drawPod(sx + wob, sy, st, t, k >= 10);
          });
          if (bad || (d.replicas === 0 && Object.values(p.services).some((s) => s.selector === d.name))) bang(px + w - 6, py + 4, t);
          break;
        }
        case 'lantern': {
          const svc = p && Object.values(p.services).find((s) => s.selector === e.dep);
          if (!svc) return;
          const eps = S.endpoints(c, p, svc).length;
          ctx.fillStyle = '#2b2f38'; ctx.fillRect(px + 14, py + 8, 4, 22); ctx.fillRect(px + 10, py + 28, 12, 3);
          ctx.fillStyle = eps ? `rgba(255,214,102,${0.55 + Math.sin(t * 3) * 0.2})` : 'rgba(120,120,120,.8)';
          ctx.fillRect(px + 9, py + 1, 14, 10);
          if (eps) { ctx.fillStyle = 'rgba(255,214,102,.15)'; ctx.beginPath(); ctx.arc(px + 16, py + 6, 16, 0, Math.PI * 2); ctx.fill(); }
          break;
        }
        case 'portal': {
          const r = p && p.routes[e.name];
          if (!r) return;
          const ok = !!p.services[r.service] && S.endpoints(c, p, p.services[r.service]).length > 0;
          ctx.fillStyle = '#5b5f6b'; ctx.fillRect(px + 2, py + 2, 6, 28); ctx.fillRect(px + 24, py + 2, 6, 28); ctx.fillRect(px + 2, py, 28, 6);
          ctx.fillStyle = ok ? `rgba(110,190,255,${0.5 + Math.sin(t * 4 + e.x) * 0.25})` : 'rgba(60,60,70,.9)';
          ctx.fillRect(px + 8, py + 6, 16, 24);
          if (r.tls) { ctx.fillStyle = '#ffd166'; ctx.fillRect(px + 13, py + 12, 6, 6); ctx.fillRect(px + 14, py + 9, 4, 4); }
          if (!ok) bang(px + 16, py - 2, t, '#f0a640');
          break;
        }
        case 'shield': { ctx.fillStyle = '#7d5cff'; ctx.beginPath(); ctx.moveTo(px + 16, py + 4); ctx.lineTo(px + 27, py + 9); ctx.lineTo(px + 24, py + 22); ctx.lineTo(px + 16, py + 29); ctx.lineTo(px + 8, py + 22); ctx.lineTo(px + 5, py + 9); ctx.fill(); ctx.fillStyle = '#c7b8ff'; ctx.fillRect(px + 14, py + 10, 4, 12); break; }
        case 'tower': { ctx.fillStyle = '#4a5160'; ctx.fillRect(px + 9, py + 2, 14, 28); ctx.fillStyle = '#ff7a7e'; ctx.fillRect(px + 7, py, 18, 5); ctx.fillStyle = `rgba(255,90,90,${0.5 + Math.sin(t * 6) * 0.4})`; ctx.fillRect(px + 13, py + 8, 6, 5); break; }
        case 'policy': {
          const o = C.get(c, 'policies', e.ns, e.name);
          const st = o && o.status && o.status.compliant;
          const col = st === 'Compliant' ? '#46c37b' : st === 'NonCompliant' ? '#ff5d5d' : '#9aa3b2';
          ctx.fillStyle = '#8b909c'; ctx.fillRect(px + 6, py + 22, 20, 8);
          ctx.fillStyle = col; ctx.fillRect(px + 10, py + 4, 12, 18); ctx.beginPath(); ctx.arc(px + 16, py + 5, 6, 0, Math.PI * 2); ctx.fill();
          label(e.name, px + 16, py - 4, col);
          if (st === 'NonCompliant') bang(px + 26, py + 2, t);
          break;
        }
        case 'placement': {
          const o = C.get(c, 'placements', e.ns, e.name);
          const n = o && o.status ? o.status.numberOfSelectedClusters || 0 : 0;
          ctx.fillStyle = '#5a3d22'; ctx.fillRect(px + 6, py + 2, 3, 28);
          ctx.fillStyle = n ? '#5aa9e6' : '#9aa3b2'; ctx.beginPath(); ctx.moveTo(px + 9, py + 3); ctx.lineTo(px + 28, py + 8); ctx.lineTo(px + 9, py + 15); ctx.fill();
          label(`${e.name} → ${n}`, px + 16, py - 4, n ? '#bfe0ff' : '#ffd166');
          if (!n) bang(px + 26, py + 2, t, '#f0a640');
          break;
        }
        case 'appset': {
          ctx.fillStyle = '#5a3d22'; ctx.fillRect(px + 14, py + 16, 4, 14);
          ctx.fillStyle = `hsl(${(t * 40) % 360},70%,65%)`; ctx.beginPath(); ctx.moveTo(px + 16, py + 1); ctx.lineTo(px + 25, py + 12); ctx.lineTo(px + 16, py + 20); ctx.lineTo(px + 7, py + 12); ctx.fill();
          label(e.name, px + 16, py - 4, '#e9d5ff');
          break;
        }
        case 'addon': { ctx.fillStyle = '#3b4250'; ctx.fillRect(px + 14, py + 8, 4, 22); ctx.strokeStyle = '#7fd1ff'; ctx.lineWidth = 2; for (let k = 1; k <= 2; k++) { ctx.beginPath(); ctx.arc(px + 16, py + 8, 5 * k + (t * 6 % 4), -2.4, -0.7); ctx.stroke(); } label(e.name, px + 16, py - 4, '#bfe9ff'); break; }
        case 'obelisk': {
          const mc = C.get(c, 'managedclusters', null, e.mc);
          const up = mc && (mc.status.conditions || []).some((x) => x.type === 'ManagedClusterConditionAvailable' && x.status === 'True');
          ctx.fillStyle = '#3d4250'; ctx.fillRect(px + 8, py + 24, 16, 6);
          ctx.fillStyle = '#596070'; ctx.beginPath(); ctx.moveTo(px + 11, py + 24); ctx.lineTo(px + 13, py + 2); ctx.lineTo(px + 19, py + 2); ctx.lineTo(px + 21, py + 24); ctx.fill();
          ctx.fillStyle = up ? `rgba(70,195,123,${0.6 + Math.sin(t * 3) * 0.3})` : `rgba(255,93,93,${0.5 + Math.sin(t * 8) * 0.4})`;
          ctx.fillRect(px + 14, py + 6, 4, 8);
          label(e.mc, px + 16, py - 4, up ? '#b9f5cf' : '#ff9d9d');
          if (!up) bang(px + 26, py + 2, t);
          break;
        }
      }
    }
    // Player: platform engineer in a red fedora with a black band. Drawn outline-first, then fills.
    function drawPlayer(t) {
      const px = Math.round(player.x * T), py = Math.round(player.y * T);
      const step = player.moving ? Math.sin(player.anim * 1.6) : 0;
      const bob = player.moving ? Math.abs(step) * -1.5 : Math.sin(t * 2) * 0.5;
      const dir = player.dir, side = dir === 'left' ? -1 : dir === 'right' ? 1 : 0;
      const y0 = py + bob;
      const R = [], E = [];
      const rect = (x, y, w, h, col) => R.push([x, y, w, h, col]);
      const ell = (x, y, rx, ry, col) => E.push([x, y, rx, ry, col]);
      // shadow
      ctx.fillStyle = 'rgba(15,20,30,.32)'; ctx.beginPath(); ctx.ellipse(px, py + 10, 9, 3.5, 0, 0, Math.PI * 2); ctx.fill();
      // legs + shoes
      const lA = Math.round(step * 2), lB = -lA;
      rect(px - 5, y0 + 2 + (side ? 0 : lA), 4, 7 - (side ? 0 : lA), '#2b3247'); rect(px + 1, y0 + 2 + (side ? 0 : lB), 4, 7 - (side ? 0 : lB), '#2b3247');
      if (side) { rect(px - 3 + lA, y0 + 2, 4, 7, '#2b3247'); }
      rect(px - 6, y0 + 8, 5, 2, '#17171f'); rect(px + 1, y0 + 8, 5, 2, '#17171f');
      // arms swing
      const aS = Math.round(step * 2);
      if (!side || side < 0) rect(px + 6, y0 - 7 + aS, 3, 9, '#39425a');
      if (!side || side > 0) rect(px - 9, y0 - 7 - aS, 3, 9, '#39425a');
      // torso: charcoal jacket over a white shirt, ID badge
      rect(px - 7, y0 - 8, 14, 12, '#3b445c');
      if (dir === 'down') { rect(px - 2, y0 - 8, 4, 8, '#eef1f6'); rect(px + 3, y0 - 5, 3, 4, '#ffffff'); rect(px + 3, y0 - 6, 3, 1, '#e5484d'); }
      if (side) rect(px - 7 + (side > 0 ? 9 : 0), y0 - 8, 5, 12, '#323a50');
      rect(px - 7, y0 + 2, 14, 2, '#2b3247');
      // hands
      if (!side || side < 0) rect(px + 6, y0 + 1 + aS, 3, 2, '#f1c27d');
      if (!side || side > 0) rect(px - 9, y0 + 1 - aS, 3, 2, '#f1c27d');
      // head + hair
      rect(px - 6, y0 - 17, 12, 10, '#f1c27d');
      if (dir === 'up') rect(px - 6, y0 - 17, 12, 8, '#5a3a24');
      else if (side) { rect(px - 6 + (side > 0 ? 0 : 8), y0 - 17, 4, 7, '#5a3a24'); rect(px + side * 6 - (side > 0 ? 1 : 0), y0 - 12, 1, 2, '#e3ad68'); }
      else { rect(px - 6, y0 - 17, 2, 5, '#5a3a24'); rect(px + 4, y0 - 17, 2, 5, '#5a3a24'); }
      // hat: wide red brim, red crown with a center pinch, black band
      const hx = px + side * 1;
      ell(hx + side * 2, y0 - 17, side ? 10 : 11, 3.2, '#c8102e');
      // drawing pass: outlines, then fills
      ctx.fillStyle = OUT;
      for (const [x, y, w, h] of R) ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
      for (const [x, y, rx, ry] of E) { ctx.beginPath(); ctx.ellipse(x, y, rx + 1, ry + 1, 0, 0, Math.PI * 2); ctx.fill(); }
      const hatTop = (fill, grow) => { ctx.fillStyle = fill; ctx.beginPath(); ctx.moveTo(hx - 7 - grow, y0 - 17); ctx.lineTo(hx - 6 - grow, y0 - 25 - grow); ctx.quadraticCurveTo(hx, y0 - 22.5 - grow, hx + 6 + grow, y0 - 25 - grow); ctx.lineTo(hx + 7 + grow, y0 - 17); ctx.closePath(); ctx.fill(); };
      hatTop(OUT, 1);
      for (const [x, y, w, h, col] of R) { ctx.fillStyle = col; ctx.fillRect(x, y, w, h); }
      // face (after head fill)
      ctx.fillStyle = '#1c1a26';
      if (dir === 'down') { ctx.fillRect(px - 3, y0 - 12, 2, 2); ctx.fillRect(px + 1, y0 - 12, 2, 2); ctx.fillStyle = '#e59a7a'; ctx.fillRect(px - 5, y0 - 10, 2, 1); ctx.fillRect(px + 3, y0 - 10, 2, 1); ctx.fillStyle = '#b46a4a'; ctx.fillRect(px - 1, y0 - 9, 2, 1); }
      else if (side) ctx.fillRect(px + side * 3 - (side > 0 ? 0 : 1), y0 - 12, 2, 2);
      // brim: underside shadow, top
      for (const [x, y, rx, ry, col] of E) {
        ctx.fillStyle = '#8f0b20'; ctx.beginPath(); ctx.ellipse(x, y + 1, rx, ry, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = col; ctx.beginPath(); ctx.ellipse(x, y, rx, ry - 0.6, 0, 0, Math.PI * 2); ctx.fill();
      }
      hatTop('#e01b2f', 0);
      ctx.fillStyle = '#ff5a5f'; ctx.fillRect(hx - 5, y0 - 23, 2, 4); // crown highlight
      ctx.fillStyle = '#151318'; ctx.fillRect(hx - 7, y0 - 20, 14, 3); // band
      ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.fillRect(hx - 7, y0 - 20, 14, 1);
    }

    // ---------- interaction ----------
    function nearestEntity(range = 1.7) {
      let best = null, bd = 1e9;
      for (const e of L.entities) {
        const ex = e.x + (e.w || 1) / 2, ey = e.y + (e.h || 1) / 2;
        const d = Math.hypot(ex - player.x, ey - player.y) - ((e.w || 1) - 1) / 2;
        if (d < range && d < bd) { bd = d; best = e; }
      }
      return best;
    }
    function entityAt(tx, ty) {
      return L.entities.slice().reverse().find((e) => tx >= e.x && tx < e.x + (e.w || 1) && ty >= e.y - (e.kind === 'house' ? 0 : e.kind === 'shrine' ? 1.2 : 0.2) && ty < e.y + (e.h || 1) + (e.kind === 'house' ? 2 : 0)) || null;
    }
    function podAt(tx, ty) {
      for (const e of L.entities) {
        if (e.kind !== 'house') continue;
        const c = W0().clusters[e.cluster], d = c.projects[e.ns] && c.projects[e.ns].deployments[e.name];
        if (!d) continue;
        const pods = d.pods.filter((x) => !x.gone).slice().sort((a, b) => a.name.localeCompare(b.name));
        for (let k = 0; k < pods.length; k++) {
          const slot = k % 10, sx = e.cell.x + (12 + (slot % 5) * 30) / T, sy = e.cell.y + 2 + (14 + Math.floor(slot / 5) * 28) / T;
          if (Math.abs(sx - tx) < 0.4 && Math.abs(sy - ty) < 0.4) return { e, pod: pods[k] };
        }
      }
      return null;
    }
    function inspect(e, pod) { host.inspect(e, pod); }

    function onKey(ev, down) {
      if (!focused) return;
      const k = ev.key;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(k)) ev.preventDefault();
      if (down) {
        keys.add(k);
        if (k === 'e' || k === 'E' || k === ' ') { const hit = nearestEntity(); if (hit) inspect(hit); else say(atlas ? 'Walk up to a shrine to open its quest.' : 'Nothing here. Walk up to a house, sign, portal or statue.', 1800); }
        if (k === 'Enter') { ev.preventDefault(); host.focusTerminal(); }
      } else keys.delete(k);
    }
    window.addEventListener('keydown', (e) => onKey(e, true));
    window.addEventListener('keyup', (e) => onKey(e, false));
    window.addEventListener('blur', () => keys.clear());
    canvas.addEventListener('pointerdown', (ev) => {
      setFocus(true);
      const r = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      if (minimapHit((ev.clientX - r.left) * dpr, (ev.clientY - r.top) * dpr)) return;
      const tx = ((ev.clientX - r.left) * dpr / scale + cam.x) / T, ty = ((ev.clientY - r.top) * dpr / scale + cam.y) / T;
      const pd = podAt(tx, ty);
      if (pd) { inspect(pd.e, pd.pod); return; }
      const e = entityAt(tx, ty);
      if (e) { inspect(e); return; }
      player.after = null;
      player.path = findPath(Math.floor(player.x), Math.floor(player.y), Math.floor(tx), Math.floor(ty));
      player.target = player.path ? player.path.shift() || null : { x: tx, y: ty };
    });

    // BFS over walkable tiles so click-to-walk goes around fences and water.
    function findPath(sx, sy, gx, gy) {
      const ok = (i, j) => i >= 0 && j >= 0 && i < L.W && j < L.H && WALK.has(tileAt(i + 0.5, j + 0.5));
      if (!ok(gx, gy) || (sx === gx && sy === gy)) return null;
      const prev = new Map([[sy * L.W + sx, -1]]), q = [sy * L.W + sx];
      for (let h = 0; h < q.length && q.length < 40000; h++) {
        const k = q[h], i = k % L.W, j = (k - i) / L.W;
        if (i === gx && j === gy) {
          const out = [];
          for (let c = k; c !== -1; c = prev.get(c)) out.unshift({ x: c % L.W + 0.5, y: Math.floor(c / L.W) + 0.5 });
          return out;
        }
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const ni = i + di, nj = j + dj, nk = nj * L.W + ni;
          if (!prev.has(nk) && ok(ni, nj)) { prev.set(nk, k); q.push(nk); }
        }
      }
      return null;
    }

    function setFocus(v) {
      focused = v;
      if (v && document.activeElement && document.activeElement.blur) document.activeElement.blur();
      if (!v) keys.clear();
      host.onFocus && host.onFocus(v);
    }
    function resize() {
      const dpr = window.devicePixelRatio || 1;
      const r = canvas.getBoundingClientRect();
      canvas.width = Math.max(100, Math.round(r.width * dpr));
      canvas.height = Math.max(100, Math.round(r.height * dpr));
      scale = dpr * (r.width < 520 ? 0.85 : 1.25);
    }
    new ResizeObserver(resize).observe(canvas);
    resize();

    function frame(now) {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (W0()) { update(dt); render(now / 1000); }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);

    return {
      reset() { atlas = null; stash = null; L = null; sig = ''; lastIsland = -1; lastPlot = -1; bubble = null; snap = true; relayout(true); },
      // Quest atlas: walk between chapter islands and step up to a quest shrine. Keeps the player in place on refresh.
      showAtlas(data) {
        const again = !!atlas, px = player.x, py = player.y;
        // remember where the player stood on the quest map, to come back to the same spot
        if (!again && L) stash = { L, sig, x: player.x, y: player.y, lastIsland, lastPlot, dir: player.dir };
        if (!again) { snap = true; bubble = null; }
        atlas = data; L = addDepth(buildAtlas(data)); lastPlot = -1;
        const sh = L.entities.find((e) => e.kind === 'shrine' && e.q.id === data.focus) || L.entities.find((e) => e.kind === 'shrine' && !e.locked);
        if (again && free(px, py)) { player.x = px; player.y = py; }
        else if (sh) { player.x = sh.x + 0.5; player.y = sh.y + 1.6; }
        else { player.x = L.isl[0].dock.x + 0.5; player.y = L.isl[0].dock.y - 0.5; }
        player.target = null; player.path = null;
        lastIsland = where().island;
      },
      hideAtlas() {
        if (!atlas) return;
        if (!stash) { this.reset(); return; }
        atlas = null; ({ L, sig, lastIsland, lastPlot } = stash);
        player.x = stash.x; player.y = stash.y; player.dir = stash.dir; player.target = null; player.path = null;
        stash = null; bubble = null; snap = true;
        relayout(false); // picks up anything the terminal changed meanwhile
      },
      inAtlas: () => !!atlas,
      // CLI changed context/project: move the player there unless already inside
      sync(cluster, ns) {
        if (!L || atlas) return;
        relayout(false);
        const w = where();
        const curPlot = w.plot >= 0 ? L.plots[w.plot] : null;
        const curIsland = w.island >= 0 ? L.isl[w.island].c.name : null;
        if (ns && curPlot && curPlot.cluster === cluster && curPlot.ns === ns) return;
        if (!ns && curIsland === cluster) return;
        spawnAt(cluster, ns);
        const h = where();
        lastIsland = h.island; lastPlot = h.plot;
        say(ns ? `${cluster} · ${ns}` : `Arrived at ${cluster}`, 1400);
      },
      setFocus, say, isFocused: () => focused,
      dpad(dir, on) { const k = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' }[dir]; if (on) { focused = true; keys.add(k); } else keys.delete(k); },
      interact() { const hit = nearestEntity(); if (hit) inspect(hit); else say(atlas ? 'Walk up to a shrine to open its quest.' : 'Nothing here. Walk up to a house, sign, portal or statue.', 1800); },
      location() {
        if (!L) return null;
        const w = where();
        return { atlas: !!atlas, cluster: w.island >= 0 ? L.isl[w.island].c.name : null, ns: w.plot >= 0 ? L.plots[w.plot].ns : null, biome: w.island >= 0 ? BIOMES[L.isl[w.island].biome].name : 'Sea' };
      },
    };
  }

  G.GameMap = { createMap, buildLayout, buildAtlas, TILE };
})(typeof window !== 'undefined' ? window : globalThis);
