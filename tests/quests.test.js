// Plays every quest's intended solution against the simulator and checks all objectives complete.
// Run: node tests/quests.test.js
const path = require('path');
const dir = path.join(__dirname, '..', 'game');
globalThis.btoa = (s) => Buffer.from(s, 'binary').toString('base64');
globalThis.atob = (s) => Buffer.from(s, 'base64').toString('binary');
for (const f of ['sim.js', 'yaml.js', 'net.js', 'crd.js', 'acm.js', 'oc.js', 'quests.js', 'quests-net.js', 'quests-fleet.js']) { try { require(path.join(dir, f)); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; } }
const { Sim: S, OC, Quests } = globalThis;

function play(q, script, opts = {}) {
  const W = S.worldOf(q.setup());
  Object.assign(W.files, q.files || {});
  const game = { W, get c() { return this.W.clusters[this.W.current]; }, events: [], done: {}, emit(type, d) { this.events.push({ type, ...d }); } };
  const h = {
    ev: (t, p) => game.events.some((e) => e.type === t && (!p || p(e))),
    evAfter: (id, t, p) => game.done[id] !== undefined && game.events.slice(game.done[id]).some((e) => e.type === t && (!p || p(e))),
  };
  const check = () => { for (const o of q.objectives) if (game.done[o.id] === undefined && (!o.after || game.done[o.after] !== undefined) && o.check(game.c, h, game.W)) game.done[o.id] = game.events.length; };
  const log = [];
  for (let step of script) {
    if (typeof step === 'number') { for (let i = 0; i < step; i++) { S.tick(game.W); check(); } continue; }
    if (typeof step === 'object') { game.W.files[step.fill] = Quests.fillTodos(game.W.files[step.fill], step.with); continue; }
    step = step.replace(/\$POD:(\w+)/g, (_, o) => { const p = game.c.projects[game.c.project]; const d = p.deployments[o]; return S.live(d)[0].name; }).replace(/\$POD@(\w+):(\w+):(\w+)/g, (_, cl, ns, o) => S.live(game.W.clusters[cl].projects[ns].deployments[o])[0].name);
    let r = OC.run(game, step);
    const answers = (opts.answers || []).slice();
    while (r.ask) r = r.ask.onAnswer(answers.shift() || '');
    log.push('$ ' + step, ...r.lines.map((l) => (l.cls === 'err' ? '!! ' : '   ') + l.t));
    check();
  }
  const missing = q.objectives.filter((o) => game.done[o.id] === undefined).map((o) => o.id);
  return { missing, log, game };
}


let fail = 0;
for (const q of Quests.QUESTS) {
  const r = play(q, q.solution);
  const ok = !r.missing.length;
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${q.id}${ok ? '' : ' missing=' + r.missing.join(',')}`);
  if (!ok || process.env.VERBOSE) console.log(r.log.join('\n'));
}
// Negative checks: wrong answers must NOT complete objectives
const neg = [
  ['crashloop', ['oc set env deployment/api DATABASE_URL=postgresql://postgres:5432/orders', 20], 'fix'],
  ['probes', ['oc set probe deployment/frontend --readiness --liveness --get-url=http://:8080/health', 24], 'ok'],
  ['autoscale', ['oc set resources deployment/frontend --requests=cpu=100m --limits=memory=64Mi', 24], 'lim'],
  ['config', ['oc set env deployment/frontend THEME=dark', 20], 'inj'],
  ['netpol', [{ fill: 'deny-all.yaml', with: { 'select-all': '{}' } }, 'oc apply -f deny-all.yaml', { fill: 'allow-router.yaml', with: { 'router-ns-label': 'openshift.io/router' } }, 'oc apply -f allow-router.yaml', 4], 'router'],
  ['egress', [{ fill: 'egress.yaml', with: { name: 'default', 'allowed-host': 'payments.example.com', 'last-rule-type': 'Deny', 'everything-else': '0.0.0.0/0' } }, 'cat egress.yaml', 4], 'leak'],
  ['egress', [{ fill: 'egress.yaml', with: { name: 'checkout', 'allowed-host': 'payments.example.com', 'last-rule-type': 'Deny', 'everything-else': '0.0.0.0/0' } }, 'oc apply -f egress.yaml', 4], 'fw'],
  ['sets', [{ fill: 'clusterset.yaml', with: { 'binding-name': 'prod-binding' } }, 'oc apply -f clusterset.yaml', 4], 'bind'],
  ['gitops', [{ fill: 'appset.yaml', with: { env: 'prod', 'placement-name': 'storefront-prod', 'repo-path': 'storefront', 'sync-option': 'Prune=true' } }, 'oc apply -f appset.yaml', 20], 'healthy'],
  ['regiondown', [`oc patch placement storefront-prod -n openshift-gitops --type=merge -p '{"spec":{"predicates":[{"requiredClusterSelector":{"labelSelector":{"matchLabels":{"env":"prod"}}}}]}}'`, 20], 'west'],
  ['governance', [{ fill: 'policy.yaml', with: { 'compliance-type': 'musthave', placement: 'prod-clusters' } }, 'oc config use-context prod-east', 'oc apply -f policy.yaml', 6], 'inform'],
];
for (const [id, script, obj] of neg) {
  const q = Quests.QUESTS.find((x) => x.id === id);
  const r = play(q, script);
  const ok = r.missing.includes(obj);
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} negative ${id}/${obj}`);
  if (!ok) console.log(r.log.join('\n'));
}
// Manifest validation produces kubectl-style errors
{
  const q = Quests.QUESTS.find((x) => x.id === 'placement');
  const bad = q.files['placement.yaml'].replace('predicates:', 'predicate:');
  const r = play({ ...q, files: { 'placement.yaml': Quests.fillTodos(bad, { 'cluster-set': 'prod', 'label-key': 'env', 'label-value': 'prod' }) } }, ['oc apply -f placement.yaml']);
  const ok = r.log.some((l) => /strict decoding error: unknown field "spec.predicate"/.test(l));
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} validation unknown field`);
  const r2 = play(q, ['oc apply -f placement.yaml']);
  const ok2 = r2.log.some((l) => /still contains placeholders/.test(l));
  if (!ok2) fail++;
  console.log(`${ok2 ? 'PASS' : 'FAIL'} validation placeholders`);
}
// Chapter unlocks: a whole chapter opens once the previous one is cleared
{
  const check = (name, cond) => { if (!cond) fail++; console.log(`${cond ? 'PASS' : 'FAIL'} chapters ${name}`); };
  const ids = (ch) => Quests.QUESTS.filter((q) => q.chapter === ch).map((q) => q.id);
  const stateOf = (done, all) => Object.fromEntries(Quests.chapterState(done, all).map((s) => [s.id, s]));
  let st = stateOf({});
  check('fresh: only chapter 0 open', st[0].unlocked && !st[1].unlocked && !st[7].unlocked);
  const partial = Object.fromEntries(ids(0).slice(0, -1).map((id) => [id, 3]));
  st = stateOf(partial);
  check('partial chapter keeps next locked', !st[0].cleared && !st[1].unlocked);
  const full = Object.fromEntries(ids(0).map((id) => [id, 1]));
  st = stateOf(full);
  check('cleared chapter opens the next whole chapter', st[0].cleared && st[1].unlocked && !st[2].unlocked);
  st = stateOf({ [ids(5)[0]]: 2 });
  check('a chapter with progress stays open (older saves)', st[5].unlocked && !st[4].unlocked);
  st = stateOf({}, true);
  check('skip ahead opens every chapter', Object.values(st).every((s) => s.unlocked));
  check('every quest belongs to a listed chapter', Quests.QUESTS.every((q) => Quests.CHAPTERS.some((c) => c.id === q.chapter)));
}
process.exit(fail ? 1 : 0);
