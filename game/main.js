'use strict';
/* UI controller: terminal, quest panel, overworld map, YAML editor, progress & rewards. */
(function () {
  const S = window.Sim, OC = window.OC, C = window.CRD, { CHAPTERS, QUESTS, SANDBOX, fillTodos, chapterState } = window.Quests;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const STORE = 'cluster-quest-v1';
  const RANKS = [[0, 'Cadet'], [450, 'Operator'], [1150, 'Engineer'], [2150, 'Architect'], [3200, 'Cluster Admin'], [4900, 'Network Wizard'], [7000, 'Fleet Commander']];
  const MAX_XP = QUESTS.reduce((s, q) => s + q.xp, 0);

  let prog = load();
  function load() {
    const d = { done: {}, xp: 0, intro: false, sound: true };
    try { return Object.assign(d, JSON.parse(localStorage.getItem(STORE) || '{}')); } catch { return d; }
  }
  function save() { try { localStorage.setItem(STORE, JSON.stringify(prog)); } catch { /* private mode */ } }

  // ---------- game state ----------
  const game = {
    W: null, quest: null, events: [], done: {}, hintLevel: 0, formUsed: false, started: 0, finished: false, history: [], hIdx: 0, ask: null,
    get c() { return this.W.clusters[this.W.current]; },
    emit(type, data) {
      this.events.push({ type, ...data });
      if (['project-switch', 'context-switch', 'login', 'new-project'].includes(type) && map) setTimeout(() => map.sync(this.W.current, this.c.project), 0);
    },
    clear() { $('term').innerHTML = ''; },
    gameCommand(bin, args, x) {
      switch (bin) {
        case 'help':
          x.out('Game commands', 'ok');
          x.out('  hint            reveal the next hint for this quest\n  quests, atlas   open the quest atlas (jump to any unlocked quest)\n  restart         restart the current quest from scratch\n  clear           clear the terminal (or Ctrl+L)\n  objectives      list objectives in the terminal\n  map             walk the world map (or press Esc)');
          x.out('\nFiles (for YAML manifests)', 'ok');
          x.out('  ls · cat FILE · edit FILE · rm FILE · cp A B\n  oc apply -f FILE   oc create -f FILE   oc delete -f FILE   (--dry-run=client to validate)\n  oc get TYPE NAME -o yaml > FILE   export an object, edit it, apply it back');
          x.out('\nTerminal', 'ok');
          x.out('  Tab completes commands, names and files · ↑/↓ history · Esc switches to the map\n  Pipes: | grep PATTERN, | base64 -d, | wc -l, | head, | tail\n  curl http://<route-host> tests an app from outside the cluster');
          x.out('\nStart with: oc help   or   oc <command> --help', 'dim');
          return true;
        case 'hint': revealHint(x); return true;
        case 'quests': case 'atlas': setTimeout(openAtlas, 0); x.dim('Quest atlas: walk to a shrine and press E, or pick a quest in the side panel.'); return true;
        case 'map': setTimeout(() => map.setFocus(true), 0); x.dim('Walking mode: WASD/arrows, E to inspect, Enter to come back here.'); return true;
        case 'restart': setTimeout(() => startQuest(game.quest), 0); return true;
        case 'objectives':
          for (const o of game.quest.objectives) x.out(`${game.done[o.id] !== undefined ? '[x]' : '[ ]'} ${o.text.replace(/<[^>]+>/g, '')}`, game.done[o.id] !== undefined ? 'ok' : undefined);
          if (!game.quest.objectives.length) x.dim('Sandbox: no objectives.');
          return true;
        case 'pwd': x.out('/home/' + (game.c.user || 'guest')); return true;
        case 'whoami': x.out(game.c.user || 'guest'); x.dim('(for your cluster identity use: oc whoami)'); return true;
      }
      return false;
    },
  };
  const H = {
    ev: (t, p) => game.events.some((e) => e.type === t && (!p || p(e))),
    evAfter: (id, t, p) => game.done[id] !== undefined && game.events.slice(game.done[id]).some((e) => e.type === t && (!p || p(e))),
  };

  // ---------- audio ----------
  let actx = null;
  function beep(freqs, dur = 0.09, type = 'triangle', vol = 0.06) {
    if (!prog.sound) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      freqs.forEach((f, i) => {
        const o = actx.createOscillator(), g = actx.createGain();
        o.type = type; o.frequency.value = f;
        const t0 = actx.currentTime + i * dur;
        g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur * 1.6);
        o.connect(g).connect(actx.destination); o.start(t0); o.stop(t0 + dur * 1.7);
      });
    } catch { /* audio unavailable */ }
  }
  const sfx = { obj: () => beep([660, 880]), win: () => beep([523, 659, 784, 1046], 0.12), err: () => beep([180], 0.08, 'square', 0.025), hint: () => beep([440], 0.07), step: () => beep([300, 420], 0.05, 'sine', 0.03) };

  // ---------- terminal ----------
  const term = $('term');
  function print(text, cls) {
    const frag = document.createDocumentFragment();
    for (const line of String(text).split('\n')) {
      const d = document.createElement('div');
      d.className = 'l' + (cls ? ' ' + cls : '');
      d.textContent = line;
      frag.appendChild(d);
    }
    term.appendChild(frag);
    while (term.childElementCount > 1500) term.firstChild.remove();
    term.scrollTop = term.scrollHeight;
  }
  function promptText() {
    if (game.ask) return game.ask.label;
    const c = game.c;
    const multi = Object.keys(game.W.clusters).length > 1;
    return c.user ? `[${c.user}@${multi ? c.name + ':' : ''}${c.project || '~'}]$` : '[guest]$';
  }
  function echo(cmd, tag) {
    const d = document.createElement('div');
    d.className = 'l echo';
    const ps = document.createElement('span');
    ps.className = 'ps'; ps.textContent = (tag ? tag + ' ' : '') + promptText() + ' ';
    d.append(ps, document.createTextNode(cmd));
    term.appendChild(d);
  }
  function refreshPrompt() {
    $('prompt').textContent = promptText();
    $('cmd').type = game.ask && game.ask.secret ? 'password' : 'text';
  }

  function submit(raw, tag) {
    if (game.ask) {
      const ask = game.ask;
      const d = document.createElement('div'); d.className = 'l echo';
      d.textContent = ask.label + (ask.secret ? '' : raw);
      term.appendChild(d);
      game.ask = null;
      handle(ask.onAnswer(raw));
      return;
    }
    if (game.atlas && raw.trim() && !/^\s*(quests|atlas|help|clear)\b/.test(raw)) closeAtlas(true);
    echo(raw, tag);
    if (!tag && raw.trim()) { game.history.push(raw); if (game.history.length > 200) game.history.shift(); }
    game.hIdx = game.history.length;
    if (raw.trim() === 'clear') { game.clear(); refreshPrompt(); return; }
    handle(OC.run(game, raw));
  }
  function handle(res) {
    let hadErr = false;
    for (const l of res.lines) { print(l.t, l.cls); if (l.cls === 'err') hadErr = true; }
    if (hadErr) sfx.err();
    game.ask = res.ask || null;
    refreshPrompt();
    if (res.edit) openEditor(res.edit);
    checkObjectives();
    renderHud();
    renderFiles();
  }

  const input = $('cmd');
  $('cmdForm').addEventListener('submit', (e) => { e.preventDefault(); const v = input.value; input.value = ''; submit(v); });
  function onKey(e) {
    if (e.key === 'Tab') { e.preventDefault(); complete(); }
    else if (e.key === 'Escape') { e.preventDefault(); map.setFocus(true); }
    else if (e.key === 'ArrowUp' && !game.ask) { e.preventDefault(); if (game.hIdx > 0) { game.hIdx--; input.value = game.history[game.hIdx]; moveEnd(); } }
    else if (e.key === 'ArrowDown' && !game.ask) { e.preventDefault(); if (game.hIdx < game.history.length - 1) { game.hIdx++; input.value = game.history[game.hIdx]; } else { game.hIdx = game.history.length; input.value = ''; } moveEnd(); }
    else if (e.key === 'l' && e.ctrlKey) { e.preventDefault(); game.clear(); }
    else if (e.key === 'c' && e.ctrlKey && !window.getSelection().toString()) { e.preventDefault(); echo(input.value + '^C'); input.value = ''; game.ask = null; refreshPrompt(); }
  }
  input.addEventListener('keydown', onKey);
  input.addEventListener('focus', () => map && map.isFocused() && map.setFocus(false));
  const moveEnd = () => requestAnimationFrame(() => input.setSelectionRange(input.value.length, input.value.length));
  function complete() {
    if (game.ask) return;
    const line = input.value;
    const { cur, cands } = OC.complete(game, line);
    if (!cands.length) return;
    const head = line.slice(0, line.length - cur.length);
    if (cands.length === 1) { input.value = head + cands[0] + (cands[0].endsWith('/') ? '' : ' '); moveEnd(); return; }
    let pre = cands[0];
    for (const cnd of cands) while (!cnd.startsWith(pre)) pre = pre.slice(0, -1);
    if (pre.length > cur.length) { input.value = head + pre; moveEnd(); return; }
    echo(line);
    print(cands.slice(0, 40).join('   '), 'dim');
  }
  term.addEventListener('mouseup', () => { if (!window.getSelection().toString()) input.focus(); });
  function insert(text, replace) {
    if (replace) input.value = text;
    else {
      const s = input.selectionStart ?? input.value.length;
      const pre = input.value.slice(0, s);
      const sep = pre && !/\s$/.test(pre) && !/[/=]$/.test(pre) ? ' ' : '';
      input.value = pre + sep + text + input.value.slice(input.selectionEnd ?? s);
    }
    input.focus(); moveEnd();
  }
  $('touchbar').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.key) { onKey({ key: b.dataset.key, preventDefault() {}, ctrlKey: false }); input.focus(); }
    else if (b.dataset.ins) { input.value += b.dataset.ins; input.focus(); moveEnd(); }
  });

  // ---------- map ----------
  const map = window.GameMap.createMap($('map'), {
    world: () => game.W,
    enterCluster(name) {
      const W = game.W, c = W.clusters[name];
      if (name === W.current) return true;
      if (!c.user) return `No credentials for ${name}. Log in first: oc login -u <user> ${c.api}`;
      submit(`oc config use-context ${name}`, '[map]');
      sfx.step();
      return true;
    },
    enterProject(cluster, ns) {
      const c = game.W.clusters[cluster];
      if (cluster !== game.W.current) return true;
      if (!c.user) return 'The gates are locked. Log in first with oc login.';
      if (c.project === ns) return true;
      if (!S.isMember(c, c.user, ns)) return `Forbidden: ${c.user} is not a member of project ${ns}.`;
      if (!c.online) return `${cluster} is not answering. You cannot switch projects there.`;
      submit(`oc project ${ns}`, '[map]');
      sfx.step();
      return true;
    },
    inspect: showCard,
    focusTerminal: () => input.focus(),
    onFocus: renderHelp,
  });
  function renderHelp(walking) {
    if (map && map.inAtlas()) { $('mapHelp').innerHTML = '<b>Quest atlas</b> · walk to a shrine and press <b>E</b>, or click it · islands = chapters'; return; }
    $('mapHelp').innerHTML = walking ? '<b>Walking</b> · WASD/arrows move · <b>E</b> inspect · click to walk · <b>Enter</b> back to terminal' : 'Click the map or press <b>Esc</b> to walk · islands = clusters, plots = projects';
  }
  document.querySelectorAll('#dpad button').forEach((b) => {
    const on = (e) => { e.preventDefault(); if (b.dataset.act) map.interact(); else map.dpad(b.dataset.dir, true); };
    const off = () => b.dataset.dir && map.dpad(b.dataset.dir, false);
    b.addEventListener('pointerdown', on); b.addEventListener('pointerup', off); b.addEventListener('pointerleave', off);
  });

  // info card for whatever the player inspects on the map
  function showCard(e, pod) {
    const W = game.W, c = W.clusters[e.cluster], p = c && e.ns ? c.projects[e.ns] : null;
    const nsf = e.ns ? ` -n ${e.ns}` : '';
    let kind = '', title = '', rows = [], cmds = [];
    const row = (t, cls) => rows.push(`<span class="${cls || ''}">${esc(t)}</span>`);
    if (e.kind === 'shrine') return showShrine(e);
    if (pod) {
      kind = 'Pod'; title = pod.name;
      row(`status   ${pod.status}${pod.ready ? ' (ready)' : ''}`, pod.ready ? 'good' : /BackOff|Error|OOM/.test(pod.status) ? 'bad' : 'warn');
      row(`restarts ${pod.restarts}`); row(`node     ${pod.node}   ip ${pod.ip}`);
      cmds = [`oc logs ${pod.name}${nsf}`, `oc describe pod ${pod.name}${nsf}`, `oc exec ${pod.name}${nsf} -- env`];
    } else switch (e.kind) {
      case 'sign': {
        kind = 'Project'; title = e.ns;
        const deps = Object.values(p.deployments);
        row(`cluster      ${c.name}`); row(`deployments  ${deps.length}   pods ready ${deps.reduce((s, d) => s + S.readyCount(d), 0)}/${deps.reduce((s, d) => s + d.replicas, 0)}`);
        row(`routes       ${Object.keys(p.routes).length}   services ${Object.keys(p.services).length}`);
        const nps = Object.keys(p.crs.networkpolicies || {});
        if (nps.length) row(`networkpolicies ${nps.join(', ')}`, 'good');
        cmds = [`oc project ${e.ns}`, `oc get all -n ${e.ns}`, `oc get events -n ${e.ns}`];
        break;
      }
      case 'house': {
        const d = p.deployments[e.name];
        kind = 'Deployment'; title = e.name;
        row(`image    ${d.template.image}`); row(`revision ${d.revision}   ready ${S.readyCount(d)}/${d.replicas}`, S.rolloutComplete(d) && d.replicas ? 'good' : 'warn');
        const by = {}; for (const x of d.pods) by[x.status] = (by[x.status] || 0) + 1;
        row(`pods     ${Object.entries(by).map(([k, v]) => `${v}× ${k}`).join(', ') || 'none'}`);
        cmds = [`oc describe deployment ${e.name}${nsf}`, `oc logs deployment/${e.name}${nsf}`, `oc rollout status deployment/${e.name}${nsf}`];
        break;
      }
      case 'lantern': {
        const svc = Object.values(p.services).find((s) => s.selector === e.dep);
        kind = 'Service'; title = svc.name;
        const eps = S.endpoints(c, p, svc).length;
        row(`selector app=${svc.selector}`); row(`port ${svc.port} → targetPort ${svc.targetPort}`); row(`endpoints ${eps}`, eps ? 'good' : 'bad');
        row(`dns ${svc.name}.${e.ns}.svc.cluster.local`);
        cmds = [`oc describe svc ${svc.name}${nsf}`, `oc get endpoints ${svc.name}${nsf}`];
        break;
      }
      case 'portal': {
        const r = p.routes[e.name];
        kind = 'Route'; title = r.name;
        row(`host    ${r.host}`); row(`service ${r.service}${p.services[r.service] ? '' : ' (missing!)'}`, p.services[r.service] ? '' : 'bad'); row(`tls     ${r.tls ? r.tls + ' / insecure: ' + r.insecure : 'none (plain HTTP)'}`, r.tls ? 'good' : 'warn');
        cmds = [`curl ${r.tls ? 'https' : 'http'}://${r.host}`, `oc describe route ${r.name}${nsf}`];
        break;
      }
      case 'shield': kind = 'NetworkPolicies'; title = e.ns; for (const n of Object.keys(p.crs.networkpolicies || {})) row(n); cmds = [`oc get networkpolicy${nsf}`, `oc describe networkpolicy${nsf}`]; break;
      case 'tower': kind = 'EgressFirewall'; title = e.ns; for (const r of (p.crs.egressfirewalls.default.spec.egress || [])) row(`${r.type.padEnd(5)} ${(r.to || {}).dnsName || (r.to || {}).cidrSelector}`, r.type === 'Allow' ? 'good' : 'bad'); cmds = [`oc get egressfirewall default${nsf} -o yaml`]; break;
      case 'policy': {
        const o = C.get(c, 'policies', e.ns, e.name);
        kind = 'Policy'; title = e.name;
        row(`remediation ${o.spec.remediationAction || 'inform'}`); row(`compliance  ${o.status.compliant || '(no clusters yet)'}`, o.status.compliant === 'Compliant' ? 'good' : o.status.compliant === 'NonCompliant' ? 'bad' : 'warn');
        for (const s of o.status.status || []) row(`  ${s.clustername}: ${s.compliant}`, s.compliant === 'Compliant' ? 'good' : 'bad');
        cmds = [`oc describe policy ${e.name}${nsf}`, 'oc get policy -A'];
        break;
      }
      case 'placement': {
        const o = C.get(c, 'placements', e.ns, e.name);
        kind = 'Placement'; title = e.name;
        const cond = (o.status.conditions || []).find((x) => x.type === 'PlacementSatisfied') || {};
        row(`selected ${o.status.numberOfSelectedClusters || 0}`, o.status.numberOfSelectedClusters ? 'good' : 'warn'); row(`decision ${window.Fleet.decisions(c, e.ns, e.name).join(', ') || 'none'}`); if (cond.message) row(cond.message);
        cmds = [`oc describe placement ${e.name}${nsf}`, `oc get placementdecisions${nsf}`];
        break;
      }
      case 'appset': kind = 'ApplicationSet'; title = e.name; for (const a of C.list(c, 'applications', e.ns)) row(`${a.metadata.name}: ${a.status.sync.status}/${a.status.health.status}`, a.status.health.status === 'Healthy' ? 'good' : 'warn'); cmds = [`oc get applications${nsf}`, `oc describe applicationset ${e.name}${nsf}`]; break;
      case 'addon': kind = 'Add-on'; title = `${e.name} on ${e.ns}`; cmds = [`oc get managedclusteraddons${nsf}`]; break;
      case 'obelisk': {
        const o = C.get(c, 'managedclusters', null, e.mc);
        const av = (o.status.conditions || []).find((x) => x.type === 'ManagedClusterConditionAvailable') || {};
        kind = 'ManagedCluster'; title = e.mc;
        row(`available ${av.status}`, av.status === 'True' ? 'good' : 'bad'); if (av.message) row(av.message);
        row(`labels ${Object.entries(o.metadata.labels || {}).filter(([k]) => !['vendor', 'name', 'openshiftVersion'].includes(k)).map(([k, v]) => `${k.replace('cluster.open-cluster-management.io/', '…/')}=${v}`).join('  ')}`);
        cmds = [`oc describe managedcluster ${e.mc}`].concat(W.clusters[e.mc] && W.clusters[e.mc].user ? [`oc config use-context ${e.mc}`] : []);
        break;
      }
      default: return;
    }
    const other = e.cluster !== W.current;
    $('mapCard').innerHTML = `<button type="button" class="x" data-close aria-label="Close">×</button><div class="kind">${esc(kind)} · ${esc(e.cluster)}</div><h4>${esc(title)}</h4><div class="rows">${rows.join('\n')}</div>
      ${other ? `<div class="rows warn">You are in context ${esc(W.current)}. Switch first: oc config use-context ${esc(e.cluster)}</div>` : ''}
      <div class="cmds">${cmds.map((cm) => `<button type="button" data-cmd="${esc(cm)}" title="Paste into the terminal">› ${esc(cm)}</button>`).join('')}</div>`;
    $('mapCard').hidden = false;
  }
  function showShrine(e) {
    const q = QUESTS.find((x) => x.id === e.q.id), ch = CHAPTERS.find((x) => x.id === q.chapter);
    const st = prog.done[q.id], cur = game.quest === q;
    const brief = q.brief.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    const acts = e.locked ? `<div class="rows warn">${esc(e.q.lockText || 'Locked')}</div>`
      : cur ? '<button type="button" class="primary" data-resume>▶ Resume quest</button><button type="button" data-quest="' + q.id + '">↺ Restart quest</button>'
        : `<button type="button" class="primary" data-quest="${q.id}">▶ ${st ? 'Replay' : 'Start'} quest</button>`;
    $('mapCard').innerHTML = `<button type="button" class="x" data-close aria-label="Close">×</button><div class="kind">${esc(ch.name)} · Quest ${QUESTS.indexOf(q) + 1}</div><h4>${esc(q.title)}</h4>
      <div class="rows"><span class="${st ? 'good' : ''}">${st ? '★'.repeat(st) + '☆'.repeat(3 - st) + ' best rating' : 'not played yet'} · ${q.xp} XP${q.timed ? ' · timed' : ''}</span>\n<span>${esc(brief.length > 190 ? brief.slice(0, 187) + '…' : brief)}</span></div>
      <div class="cmds">${acts}</div>`;
    $('mapCard').hidden = false;
  }
  $('mapCard').addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.close !== undefined) { $('mapCard').hidden = true; return; }
    if (b.dataset.quest) { startQuest(QUESTS.find((x) => x.id === b.dataset.quest)); return; }
    if (b.dataset.resume !== undefined) { closeAtlas(); return; }
    if (b.dataset.cmd) { insert(b.dataset.cmd, true); $('mapCard').hidden = true; }
  });

  let lastHud = '';
  function renderHud() {
    const W = game.W, c = game.c;
    const loc = map.location();
    if (loc && loc.atlas) {
      const hud = `🗺 Quest atlas${loc.cluster ? ' · ' + loc.cluster : ''}|current quest: ${game.quest.title}`;
      if (hud !== lastHud) { const [a, b] = hud.split('|'); $('hudLoc').textContent = a; $('hudCtx').textContent = b; lastHud = hud; }
      $('mapEvents').innerHTML = '';
      return;
    }
    const hud = `${loc && loc.cluster ? `🏝 ${loc.cluster} (${loc.biome})${loc.ns ? ' · ⛺ ' + loc.ns : ''}` : '🌊 at sea'}|${c.user ? `oc context: ${W.current}${c.project ? ' / ' + c.project : ''}` : 'not logged in'}`;
    if (hud !== lastHud) { const [a, b] = hud.split('|'); $('hudLoc').textContent = a; $('hudCtx').textContent = b; lastHud = hud; }
    const p = c.project && c.projects[c.project];
    const evs = p ? p.events.slice(-3).reverse() : [];
    $('mapEvents').innerHTML = evs.map((e) => `<div class="${e.type === 'Warning' ? 'w' : ''}">${esc(e.reason)} ${esc(e.obj)}: ${esc(e.msg)}</div>`).join('');
    renderTimer();
  }

  // ---------- editor ----------
  let edFile = null, edDirty = false;
  function openEditor(name) {
    edFile = name; edDirty = false;
    const text = game.W.files[name] ?? '';
    $('edName').textContent = name + (name in game.W.files ? '' : ' (new file)');
    $('edText').value = text;
    $('edForm').hidden = true;
    const forms = (game.quest.forms || {})[name];
    $('edFormBtn').hidden = !forms || game.quest.sandbox;
    $('editor').hidden = false;
    validate();
    $('edText').focus();
    $('edText').setSelectionRange(0, 0);
    const first = text.indexOf('<TODO:');
    if (first >= 0) $('edText').setSelectionRange(first, text.indexOf('>', first) + 1);
  }
  function closeEditor(saveIt) {
    if (saveIt) {
      game.W.files[edFile] = $('edText').value.replace(/\s*$/, '\n');
      print(`(saved ${edFile}, ${game.W.files[edFile].split('\n').length - 1} lines)`, 'dim');
      game.emit('file-write', { file: edFile });
      renderFiles();
    } else if (edDirty && !confirm('Discard your changes?')) return;
    $('editor').hidden = true;
    input.focus();
  }
  function validate() {
    const text = $('edText').value;
    const st = $('edStatus');
    const todo = C.todos(text);
    try {
      const docs = window.YAML.parse(text);
      const kinds = docs.map((d) => (d && d.kind) || '?').join(', ');
      if (todo.length) { st.className = 'warn'; st.textContent = `YAML OK · ${docs.length} doc(s): ${kinds} · ${todo.length} placeholder(s) left: ${todo.map((t) => t.id).join(', ')}`; }
      else { st.className = 'ok'; st.textContent = `✓ YAML OK · ${docs.length} document(s): ${kinds}`; }
    } catch (e) { st.className = 'err'; st.textContent = '✗ ' + e.message; }
  }
  $('edText').addEventListener('input', () => { edDirty = true; validate(); });
  $('edText').addEventListener('keydown', (e) => {
    if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '  '); }
    else if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); closeEditor(true); }
    else if (e.key === 'Escape') { e.preventDefault(); closeEditor(false); }
  });
  $('edSave').addEventListener('click', () => closeEditor(true));
  $('edCancel').addEventListener('click', () => closeEditor(false));
  $('edFormBtn').addEventListener('click', () => {
    if (!game.formUsed && !confirm('The form helper fills the blanks from multiple-choice questions.\nUsing it costs one star for this quest. Continue?')) return;
    if (!game.formUsed) { const before = ratingNow(); game.formUsed = true; renderHints(); starLost(before); }
    const forms = (game.quest.forms || {})[edFile] || {};
    const ids = [...new Set(C.todos($('edText').value).map((t) => t.id))];
    $('edForm').innerHTML = ids.length ? ids.map((id) => { const f = forms[id]; return `<label for="ff-${id}">${esc(f ? f.q : id)}</label>${f ? `<select id="ff-${id}" data-id="${id}"><option value="">choose…</option>${f.options.map((o) => `<option>${esc(o)}</option>`).join('')}</select>` : `<input id="ff-${id}" data-id="${id}" placeholder="${esc(id)}">`}`; }).join('') + '<p><button type="button" class="primary" id="ffApply">Fill in</button></p>' : '<p>No placeholders left in this file.</p>';
    $('edForm').hidden = false;
    const btn = $('ffApply');
    if (btn) btn.addEventListener('click', () => {
      const vals = {};
      $('edForm').querySelectorAll('[data-id]').forEach((el) => { if (el.value) vals[el.dataset.id] = el.value; });
      $('edText').value = fillTodos($('edText').value, vals);
      edDirty = true; validate();
      $('edForm').hidden = true;
    });
  });
  function renderFiles() {
    const names = Object.keys(game.W.files).sort();
    $('qFiles').hidden = !names.length;
    $('qFiles').innerHTML = names.length ? `<h3>Files</h3>${names.map((n) => `<button type="button" data-file="${esc(n)}" title="Open in the editor">📄 ${esc(n)}${C.todos(game.W.files[n]).length ? ' ✎' : ''}</button>`).join('')}` : '';
  }
  $('qFiles').addEventListener('click', (e) => { const b = e.target.closest('[data-file]'); if (b) { echo('edit ' + b.dataset.file); openEditor(b.dataset.file); } });

  // ---------- quests ----------
  const chapters = () => chapterState(prog.done, prog.skipAhead);
  const chapterOpen = (id) => { const s = chapters().find((x) => x.id === id); return !!s && s.unlocked; };
  const isUnlocked = (i) => chapterOpen(QUESTS[i].chapter);
  const shortName = (ch) => ch.name.split(' · ')[0].replace('Chapter ', 'Ch ');
  function lockText(k) { const prev = CHAPTERS.find((c) => c.id === chapters()[k - 1].id); return `🔒 Clear ${prev.name.split(' · ')[0]} to open`; }
  function startQuest(q) {
    if (game.atlas) { game.atlas = false; $('atlasPanel').hidden = true; $('questBody').hidden = false; renderHelp(false); }
    game.quest = q; game.W = S.worldOf(q.setup()); game.events = []; game.done = {}; game.hintLevel = 0; game.formUsed = false;
    game.started = Date.now(); game.finished = false; game.ask = null; game.finishedAt = 0;
    Object.assign(game.W.files, JSON.parse(JSON.stringify(q.files || {})));
    prog.current = q.id; save();
    const ch = CHAPTERS.find((x) => x.id === q.chapter);
    $('qChapter').textContent = q.sandbox ? 'Free play' : `${ch.name} · Quest ${QUESTS.indexOf(q) + 1}/${QUESTS.length}`;
    $('qTitle').textContent = q.title;
    $('qBrief').innerHTML = q.brief;
    $('objHead').hidden = q.sandbox;
    $('qTimer').hidden = !q.timed;
    $('mapCard').hidden = true;
    renderObjectives(); renderHints(); renderFiles();
    game.clear();
    print(`── ${q.sandbox ? 'Sandbox' : 'Quest: ' + q.title} ──`, 'sys');
    const c = game.c;
    if (!c.user) print("You are not logged in. Type 'help' for game commands or 'oc help' for the CLI.", 'dim');
    else print(`Logged in as ${c.user} on ${c.name}. Current project: ${c.project || '(none)'}.  Type 'hint' if you get stuck.`, 'dim');
    if (Object.keys(q.files || {}).length) print(`Files for this quest: ${Object.keys(q.files).join(', ')}  (ls · edit FILE · oc apply -f FILE)`, 'dim');
    if (q.timed) print('A loss counter is running. Restore service fast for the best rating.', 'err');
    map.reset();
    refreshPrompt(); renderHud(); input.focus();
  }

  function renderObjectives() {
    const q = game.quest;
    $('qObjs').innerHTML = q.objectives.map((o) => {
      const done = game.done[o.id] !== undefined;
      const locked = !done && o.after && game.done[o.after] === undefined;
      return `<li data-id="${o.id}" class="${done ? 'done' : ''} ${locked ? 'locked' : ''}"><span class="box">${done ? '✓' : ''}</span><span class="txt">${o.text}</span></li>`;
    }).join('');
  }
  // Stars for this run: hint 1 is free, hints 2 and 3 cost a star each, the form helper costs one; never below 1.
  function ratingNow() {
    let st = game.hintLevel >= 3 ? 1 : game.hintLevel === 2 ? 2 : 3;
    if (game.formUsed) st = Math.max(1, st - 1);
    return st;
  }
  const starStr = (n) => '★'.repeat(n) + `<i>${'★'.repeat(3 - n)}</i>`;
  function renderRating(drop) {
    const q = game.quest, el = $('qRating');
    el.hidden = !q || q.sandbox;
    if (el.hidden) return;
    const now = ratingNow(), best = prog.done[q.id];
    el.innerHTML = `This run: <span class="st">${starStr(now)}</span> · ${Math.round(q.xp * now / 3)} XP${q.timed ? ' · finish fast (time also counts)' : ''}${best ? ` · best ${'★'.repeat(best)}` : ''}`;
    if (drop) { el.classList.remove('drop'); void el.offsetWidth; el.classList.add('drop'); }
  }
  function starLost(before) {
    const after = ratingNow();
    if (after < before) { toast(`−1★ · this run now pays at most ${'★'.repeat(after)}`); renderRating(true); }
  }
  function renderHints() {
    renderRating(false);
    const q = game.quest, n = game.hintLevel;
    $('hints').innerHTML = q.hints.slice(0, n).map((h, i) => `<li class="${i === 2 ? 'exact' : ''}">${esc(h)}</li>`).join('');
    $('btnHint').disabled = n >= q.hints.length;
    const cost = q.sandbox || n === 0 || ratingNow() === 1 ? '' : ' · −1★';
    $('btnHint').textContent = n >= q.hints.length ? '💡 No more hints' : `💡 Hint ${n + 1}/${q.hints.length}${cost}`;
    const note = q.sandbox ? '' : n === 0 ? 'First hint is free' : n === 1 ? 'The next hint costs a star' : n === 2 ? 'The last hint shows the answer and costs a star' : '';
    $('hintNote').textContent = note + (game.formUsed ? ' · form helper used (−1★)' : '');
  }
  function revealHint(x) {
    const q = game.quest;
    if (game.hintLevel >= q.hints.length) { (x ? x.dim.bind(x) : (t) => print(t, 'dim'))('No more hints for this quest.'); return; }
    const before = ratingNow();
    const h = q.hints[game.hintLevel++];
    if (x) x.out('hint: ' + h, 'win'); else print('hint: ' + h, 'win');
    sfx.hint();
    renderHints();
    if (!q.sandbox) starLost(before);
  }
  $('btnHint').addEventListener('click', () => { revealHint(); input.focus(); });
  $('btnRestart').addEventListener('click', () => startQuest(game.quest));

  function checkObjectives() {
    const q = game.quest;
    if (!q || game.finished || q.sandbox) return;
    let changed = false;
    for (const o of q.objectives) {
      if (game.done[o.id] !== undefined) continue;
      if (o.after && game.done[o.after] === undefined) continue;
      let ok = false;
      try { ok = o.check(game.c, H, game.W); } catch (e) { console.error(e); }
      if (ok) {
        game.done[o.id] = game.events.length;
        changed = true;
        toast('✓ ' + o.text.replace(/<[^>]+>/g, ''));
        sfx.obj();
      }
    }
    if (changed) {
      renderObjectives();
      const lastId = Object.keys(game.done).pop();
      const li = document.querySelector(`#qObjs li[data-id="${lastId}"]`);
      if (li) li.classList.add('flash');
    }
    if (q.objectives.every((o) => game.done[o.id] !== undefined)) {
      game.finished = true;
      game.finishedAt = Date.now();
      setTimeout(completeQuest, 900);
    }
  }

  function completeQuest() {
    const q = game.quest;
    let stars = ratingNow();
    const secs = Math.round((game.finishedAt - game.started) / 1000);
    if (q.timed) stars = Math.min(stars, secs <= 360 ? 3 : secs <= 720 ? 2 : 1);
    const prev = prog.done[q.id] || 0;
    const openBefore = chapters().filter((s) => s.unlocked).map((s) => s.id);
    const gain = Math.max(0, Math.round(q.xp * (stars - prev) / 3));
    const rankBefore = rankOf(prog.xp)[1];
    if (stars > prev || prog.done[q.id] === undefined) prog.done[q.id] = Math.max(stars, prev);
    prog.xp += gain;
    save(); renderRank(); renderRating(false);
    const rankAfter = rankOf(prog.xp)[1];
    sfx.win();
    print(`\n★ Quest complete: ${q.title}  (+${gain} XP)`, 'win');
    const opened = chapters().filter((s) => s.unlocked && !openBefore.includes(s.id) && s.id !== q.chapter).map((s) => CHAPTERS.find((c) => c.id === s.id).name);
    const allDone = QUESTS.every((x) => prog.done[x.id] !== undefined);
    const todo = (x, i) => isUnlocked(i) && prog.done[x.id] === undefined;
    const next = QUESTS.find((x, i) => x.chapter === q.chapter && todo(x, i)) || QUESTS.find((x, i) => i > QUESTS.indexOf(q) && todo(x, i)) || QUESTS.find(todo);
    for (const n of opened) toast(`🔓 Unlocked ${n}`);
    const parts = [];
    if (q.timed) parts.push(`Restored in ${Math.floor(secs / 60)}m ${secs % 60}s · losses $${(secs * 137).toLocaleString()}`);
    parts.push(game.hintLevel ? `${game.hintLevel} hint${game.hintLevel > 1 ? 's' : ''} used` : 'No hints used');
    if (game.formUsed) parts.push('form helper used');
    modal(`<h2>Quest complete: ${esc(q.title)}</h2>
      <div class="stars">${[1, 2, 3].map((i) => `<span class="${i <= stars ? 'on' : ''}">★</span>`).join('')}</div>
      <p>${parts.join(' · ')} · <b>+${gain} XP</b>${prev && stars <= prev ? ' (best rating already earned)' : ''}${rankAfter !== rankBefore ? ` · <b style="color:var(--accent2)">Promoted to ${rankAfter}!</b>` : ''}</p>
      <h3>What you learned</h3><ul class="learn">${q.learn.map((l) => `<li>${l}</li>`).join('')}</ul>
      ${opened.length ? `<p class="unlock">🔓 <b>Chapter cleared!</b> Now open: ${opened.map(esc).join(', ')}. Find the new island in the quest atlas.</p>` : ''}
      ${allDone ? '<p><b>You finished the campaign.</b> The sandbox stays open for practice.</p>' : ''}
      <div class="actions"><button type="button" data-act="replay">↺ Replay</button><button type="button" ${next ? '' : 'class="primary"'} data-act="map">🗺 Quest atlas</button>
      ${next ? `<button type="button" class="primary" data-act="next">Next: ${esc(next.title)} →</button>` : allDone ? '<button type="button" class="primary" data-act="sandbox">Open sandbox</button>' : ''}</div>`, {
      replay: () => startQuest(q), map: openAtlas, next: () => startQuest(next), sandbox: () => startQuest(SANDBOX),
    });
  }

  function rankOf(xp) { let r = RANKS[0]; for (const x of RANKS) if (xp >= x[0]) r = x; return r; }
  function renderRank() {
    const r = rankOf(prog.xp);
    const i = RANKS.indexOf(r), nxt = RANKS[i + 1];
    $('rankName').textContent = r[1];
    $('xpText').textContent = `${prog.xp} XP`;
    $('xpFill').style.width = (nxt ? ((prog.xp - r[0]) / (nxt[0] - r[0])) * 100 : 100) + '%';
    $('xpText').title = nxt ? `${nxt[0] - prog.xp} XP to ${nxt[1]}` : `Max rank · ${MAX_XP} XP available`;
  }

  // ---------- modal / toasts ----------
  let modalActs = {};
  function modal(html, acts) {
    $('modalCard').innerHTML = html;
    modalActs = acts || {};
    $('modal').hidden = false;
    const first = $('modalCard').querySelector('.primary') || $('modalCard').querySelector('button');
    if (first) first.focus();
  }
  function closeModal() { $('modal').hidden = true; input.focus(); }
  $('modalCard').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act;
    if (act === 'close') return closeModal();
    if (modalActs[act]) { const fn = modalActs[act]; closeModal(); fn(); }
  });
  $('modal').addEventListener('click', (e) => { if (e.target.id === 'modal' && !game.introOpen) closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('modal').hidden && !game.introOpen) closeModal(); });

  function toast(text) {
    const t = document.createElement('div');
    t.className = 'toast'; t.textContent = text;
    $('toasts').appendChild(t);
    setTimeout(() => t.classList.add('out'), 2600);
    setTimeout(() => t.remove(), 3100);
  }

  // ---------- quest atlas: chapters are islands on the map, quests are shrines; the side panel lists the same ----------
  function atlasData() {
    const st = chapters();
    return {
      focus: game.quest && game.quest.id,
      chapters: st.map((s, k) => {
        const ch = CHAPTERS.find((c) => c.id === s.id), lt = k ? lockText(k) : '';
        return { id: s.id, name: ch.name, short: shortName(ch), locked: !s.unlocked, cleared: s.cleared, lockText: lt,
          quests: s.quests.map((q) => ({ id: q.id, title: q.title, n: QUESTS.indexOf(q) + 1, stars: prog.done[q.id], current: game.quest === q, lockText: lt })) };
      }),
    };
  }
  function openAtlas() {
    if (!game.atlas) game.atlasAt = Date.now();
    game.atlas = true;
    $('mapCard').hidden = true;
    map.showAtlas(atlasData());
    renderAtlasPanel();
    $('questBody').hidden = true; $('atlasPanel').hidden = false;
    renderHelp(true); renderHud();
    map.setFocus(true);
  }
  function closeAtlas(keepFocus) {
    if (!game.atlas) return;
    if (game.quest.timed && !game.finished) game.started += Date.now() - game.atlasAt; // the outage clock pauses while you browse
    game.atlas = false;
    $('mapCard').hidden = true;
    map.hideAtlas();
    $('atlasPanel').hidden = true; $('questBody').hidden = false;
    renderHelp(false); renderHud();
    if (!keepFocus) input.focus();
  }
  function renderAtlasPanel() {
    const st = chapters();
    const done = QUESTS.filter((q) => prog.done[q.id] !== undefined).length;
    const html = st.map((s, k) => {
      const ch = CHAPTERS.find((c) => c.id === s.id);
      return `<div class="map-ch ${s.unlocked ? '' : 'locked'}"><h3>${esc(ch.name)}${s.cleared ? ' ✓' : ''}</h3><p>${esc(s.unlocked ? ch.blurb : lockText(k).replace('🔒 ', '🔒 ') + '.')}</p><div class="qgrid">${s.quests.map((q) => {
        const i = QUESTS.indexOf(q), stars = prog.done[q.id];
        return `<button type="button" class="qbtn ${s.unlocked ? '' : 'locked'} ${game.quest === q ? 'current' : ''}" ${s.unlocked ? `data-q="${q.id}"` : 'disabled'}>${i + 1}. ${esc(q.title)}<small>${stars ? '★'.repeat(stars) + '☆'.repeat(3 - stars) : s.unlocked ? 'new' : '🔒'}</small></button>`;
      }).join('')}</div></div>`;
    }).join('');
    const allOpen = st.every((s) => s.unlocked);
    $('atlasPanel').innerHTML = `<div class="chapter">Quest atlas · ${done}/${QUESTS.length} quests done</div><h2>Choose a quest</h2>
      <p class="brief">Every island is a chapter and every shrine a quest. Play a chapter's quests in any order. Clear them all to open the next island.</p>
      <div class="qactions"><button type="button" class="primary" data-a="back">▶ Back to ${esc(game.quest.title)}</button></div>
      ${html}
      <div class="qactions">${allOpen ? '' : '<button type="button" data-a="skip" title="For players who already know the basics">⏭ Unlock all chapters</button>'}<button type="button" data-a="sandbox">Sandbox</button><button type="button" data-a="reset">Reset progress</button></div>`;
  }
  $('atlasPanel').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.q) return startQuest(QUESTS.find((x) => x.id === b.dataset.q));
    switch (b.dataset.a) {
      case 'back': return closeAtlas();
      case 'sandbox': return startQuest(SANDBOX);
      case 'skip':
        if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = '⏭ Sure? Click again to unlock everything'; return; }
        prog.skipAhead = true; save(); toast('🔓 All chapters unlocked'); return openAtlas();
      case 'reset':
        if (!confirm('Erase all stars and XP? This cannot be undone.')) return;
        prog = { done: {}, xp: 0, intro: true, sound: prog.sound }; save(); renderRank(); return startQuest(QUESTS[0]);
    }
  });
  function openHelp(first) {
    game.introOpen = !!first;
    modal(`<h2>${first ? 'Welcome to Cluster Quest' : 'How to play'}</h2>
      <p>You are the newest engineer on the platform team at <b>Northwind Outfitters</b>. Learn to run apps on <b>Red Hat OpenShift Container Platform</b>, from your first <code>oc login</code> to managing a whole fleet of clusters the way <b>Red Hat Advanced Cluster Management</b> does. Everything runs on a simulated cluster that reacts the way a real one does.</p>
      <ul class="learn">
        <li><b>The map</b> is your cluster, drawn as a world. Each <b>island</b> is a cluster and each fenced <b>plot</b> is a project. <b>Houses</b> are deployments, the little <b>creatures</b> are pods (<span class="legend"><span><i class="pod s-ready"></i>ready</span> <span><i class="pod s-notready"></i>not ready</span> <span><i class="pod s-creating"></i>starting</span> <span><i class="pod s-crash"></i>crashing</span> <span><i class="pod s-pull"></i>can't start</span></span>), <b>lanterns</b> are services, <b>portals</b> are routes, <b>statues</b> are policies.</li>
        <li><b>Walk</b> with WASD or the arrow keys, or click where you want to go. Press <b>E</b> to inspect what's in front of you. Walking into a plot or onto another island switches your <code>oc</code> project or context, and typing <code>oc project</code> or <code>oc config use-context</code> moves you there.</li>
        <li><b>The terminal</b> takes real commands like <code>oc get pods</code>. <span class="kbd">Esc</span> switches to the map and <span class="kbd">Enter</span> on the map comes back. <span class="kbd">Tab</span> completes and <code>help</code> lists game commands.</li>
        <li><b>YAML quests</b> come with template files. <code>edit FILE</code> opens the editor, where you replace each <code>&lt;TODO:…&gt;</code>, then run <code>oc apply -f FILE</code>. Stuck? The form helper fills the blanks from multiple choice, for one star.</li>
        <li><b>☰ Quests</b> opens the <b>quest atlas</b>: each island is a chapter and each shrine a quest. Play a chapter's quests in any order. Clearing every quest in a chapter opens the next island. If you already know the basics, use <b>Unlock all chapters</b>.</li>
        <li><b>Stars:</b> every run starts at ★★★. The first hint is free; the second and third (which shows the answer) and the form helper cost a star each. Stars set the XP a quest pays (★★★ = full XP), and your best rating shows on the quest atlas. Replay a quest to raise it.</li>
      </ul>
      <p style="color:var(--dim);font-size:12px">Nothing here touches a real cluster. Northwind, its images, repositories and clusters are fictional training props. Commands and output follow OpenShift 4.x and RHACM 2.x APIs closely, in a simplified model.</p>
      <div class="actions"><button type="button" class="primary" data-act="go">${first ? 'Start the first quest →' : 'Got it'}</button></div>`, {
      go: () => { game.introOpen = false; if (first) { prog.intro = true; save(); } },
    });
  }
  $('btnMap').addEventListener('click', () => (game.atlas ? closeAtlas() : openAtlas()));
  $('btnAtlas').addEventListener('click', openAtlas);
  $('btnHelp').addEventListener('click', () => openHelp(false));
  $('btnSound').addEventListener('click', () => { prog.sound = !prog.sound; save(); $('btnSound').setAttribute('aria-pressed', String(prog.sound)); });

  function renderTimer() {
    const q = game.quest;
    if (!q || !q.timed) return;
    const end = game.finished ? game.finishedAt : Date.now();
    const secs = Math.floor((end - game.started) / 1000);
    const t = $('qTimer');
    t.textContent = `${game.finished ? '✓ Restored' : '⏱ Outage'} ${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')} · losses $${(secs * 137).toLocaleString()}`;
    t.classList.toggle('fixed', game.finished);
  }

  // ---------- clock ----------
  setInterval(() => {
    if (!game.W) return;
    S.tick(game.W);
    checkObjectives();
    renderHud();
  }, 500);

  // debug/test hook
  window.__cq = { game, run: (cmd) => submit(cmd), start: (id) => startQuest(QUESTS.find((q) => q.id === id) || SANDBOX), map };

  // ---------- boot ----------
  $('btnSound').setAttribute('aria-pressed', String(prog.sound));
  renderRank(); renderHelp(false);
  const hp = new URLSearchParams(location.search || location.hash.slice(1));
  const resume = QUESTS.find((q) => q.id === (hp.get('quest') || prog.current)) || ((hp.get('quest') || prog.current) === 'sandbox' ? SANDBOX : null);
  const firstOpen = QUESTS.findIndex((q, i) => isUnlocked(i) && prog.done[q.id] === undefined);
  startQuest(resume || QUESTS[Math.max(0, firstOpen)]);
  // Debug: ?quest=<id>&demo=1 replays the reference solution (numbers wait N ticks; ?demo=N stops after N steps).
  const script = hp.get('demo') ? (game.quest.solution || []).slice(0, Number(hp.get('demo')) > 1 ? Number(hp.get('demo')) : undefined) : null;
  if (script) {
    let at = 600;
    for (const step of script) {
      if (typeof step === 'number') { at += step * 500; continue; }
      setTimeout(() => {
        if (typeof step === 'object') { game.W.files[step.fill] = fillTodos(game.W.files[step.fill], step.with); print(`(filled ${step.fill})`, 'dim'); renderFiles(); return; }
        const cmd = step.replace(/\$POD:(\w+)/g, (_, o) => { const p = game.c.projects[game.c.project]; const d = p && p.deployments[o]; const pod = d && S.live(d)[0]; return pod ? pod.name : o; });
        input.value = ''; submit(cmd);
      }, at);
      at += 900;
    }
  } else if (hp.get('walk')) setTimeout(() => map.setFocus(true), 300);
  else if (!prog.intro) openHelp(true);
})();
