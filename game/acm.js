'use strict';
/*
 * Fleet management in the spirit of Red Hat Advanced Cluster Management (open-cluster-management APIs):
 * ManagedCluster status, ManagedClusterSets, Placement -> PlacementDecision, governance Policies
 * (ConfigurationPolicy musthave/mustnothave, inform/enforce, replicated per-cluster policies),
 * Argo CD ApplicationSets fed by placement decisions, and the Submariner add-on.
 */
(function (G) {
  const S = G.Sim, C = G.CRD, N = G.Net;
  const OCM = 'cluster.open-cluster-management.io';
  const SET_LABEL = OCM + '/clusterset';
  const PLACEMENT_LABEL = OCM + '/placement';
  const UNREACHABLE = OCM + '/unreachable';
  const FLEET_REPO = 'https://github.com/northwind/fleet-apps.git';
  const REPO_PATHS = {
    storefront: [{ name: 'storefront', image: 'quay.io/northwind/storefront:3.0', replicas: 2, env: { INVENTORY_URL: 'http://inventory.stock.svc.clusterset.local:8080' }, port: 8080, route: true }],
    inventory: [{ name: 'inventory', image: 'quay.io/northwind/inventory:1.2', replicas: 1, port: 8080 }],
  };

  const mcTarget = (W, hub, name) => (name === 'local-cluster' ? hub : W.clusters[name]) || null;
  const mcName = (W, hub, c) => (c === hub ? 'local-cluster' : c.name);
  const labelsOf = (mc) => (mc.metadata.labels = mc.metadata.labels || {});
  const tag = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: false, writable: true, configurable: true });
  const mkCR = (c, kind, ns, body) => { const r = C.putCR(c, C.K[kind], ns, { apiVersion: C.K[kind].av, kind, ...body }); return { r, obj: C.get(c, C.K[kind].res, ns, body.metadata.name) }; };

  // ---- fleet builder for quests ----
  // spec.managed: [{ name, region, cloud, labels, set, online }]
  function mkFleet(spec) {
    const hub = S.cluster('hub', { admins: ['admin'], region: 'us-east-1' });
    hub.acm = { version: '2.12.1' };
    const mcs = spec.managed.map((m) => { const c = S.cluster(m.name, { admins: ['admin'], region: m.region, cloud: m.cloud }); c.online = m.online !== false; return c; });
    const W = S.world([hub, ...mcs], 'hub');
    for (const c of [hub, ...mcs]) {
      c.user = 'admin'; c.server = c.api; c.token = 'sha256~' + S.suffix(30);
      S.mkProject(c, 'default', 'admin'); c.project = 'default';
    }
    for (const ns of ['open-cluster-management', 'openshift-gitops', 'policies'].concat(spec.hubNamespaces || [])) S.mkProject(hub, ns, 'admin');
    mkCR(hub, 'ManagedClusterSet', null, { metadata: { name: 'default' }, spec: { clusterSelector: { selectorType: 'ExclusiveClusterSetLabel' } } });
    mkCR(hub, 'ManagedClusterSet', null, { metadata: { name: 'global' }, spec: { clusterSelector: { selectorType: 'LabelSelector', labelSelector: {} } } });
    mkCR(hub, 'ManagedClusterSetBinding', 'openshift-gitops', { metadata: { name: 'global' }, spec: { clusterSet: 'global' } });
    const addMc = (name, c, labels) => {
      S.mkProject(hub, name, 'admin');
      mkCR(hub, 'ManagedCluster', null, { metadata: { name, labels: { cloud: c.cloud, vendor: 'OpenShift', name, region: c.region, openshiftVersion: c.version, [SET_LABEL]: 'default', ...labels } }, spec: { hubAcceptsClient: true, leaseDurationSeconds: 60 } });
    };
    addMc('local-cluster', hub, { 'local-cluster': 'true' });
    spec.managed.forEach((m, i) => { addMc(m.name, mcs[i], m.labels || {}); if (m.set) labelsOf(C.get(hub, 'managedclusters', null, m.name))[SET_LABEL] = m.set; });
    for (const s of spec.sets || []) mkCR(hub, 'ManagedClusterSet', null, { metadata: { name: s }, spec: { clusterSelector: { selectorType: 'ExclusiveClusterSetLabel' } } });
    reconcile(W, true);
    return W;
  }

  // ---- membership & placement ----
  function setMembers(hub, setName) {
    const set = C.get(hub, 'managedclustersets', null, setName);
    if (!set) return [];
    const sel = set.spec && set.spec.clusterSelector;
    return C.list(hub, 'managedclusters').filter((mc) => (sel && sel.selectorType === 'LabelSelector' ? N.selMatch(sel.labelSelector || {}, labelsOf(mc)) : labelsOf(mc)[SET_LABEL] === setName)).map((mc) => mc.metadata.name);
  }
  const available = (mc) => ((mc.status && mc.status.conditions) || []).some((x) => x.type === 'ManagedClusterConditionAvailable' && x.status === 'True');
  function claims(mc) { const o = {}; for (const cl of (mc.status && mc.status.clusterClaims) || []) o[cl.name] = cl.value; return o; }

  function placeOne(W, hub, p, pl) {
    const spec = pl.spec || {};
    const conds = [];
    const bound = C.list(hub, 'managedclustersetbindings', p.name).filter((b) => b.spec && b.metadata.name === b.spec.clusterSet && C.get(hub, 'managedclustersets', null, b.spec.clusterSet)).map((b) => b.spec.clusterSet);
    let sets = spec.clusterSets && spec.clusterSets.length ? spec.clusterSets.filter((s) => bound.includes(s)) : bound;
    let chosen = [];
    if (!bound.length) {
      conds.push({ type: 'PlacementMisconfigured', status: 'True', reason: 'NoManagedClusterSetBindings', message: `No valid ManagedClusterSetBindings found in placement namespace "${p.name}"` });
      conds.push({ type: 'PlacementSatisfied', status: 'False', reason: 'NoManagedClusterSetBindings', message: 'No valid ManagedClusterSetBindings found in placement namespace' });
    } else {
      const names = [...new Set(sets.flatMap((s) => setMembers(hub, s)))];
      let mcs = names.map((n) => C.get(hub, 'managedclusters', null, n)).filter(Boolean);
      const preds = spec.predicates || [];
      if (preds.length) mcs = mcs.filter((mc) => preds.some((pr) => { const r = pr.requiredClusterSelector || {}; return (!r.labelSelector || N.selMatch(r.labelSelector, labelsOf(mc))) && (!r.claimSelector || N.selMatch(r.claimSelector, claims(mc))); }));
      const tolerates = (spec.tolerations || []).some((t) => t.key === UNREACHABLE && (t.operator === 'Exists' || t.operator === undefined || t.operator === 'Equal'));
      const feasible = mcs.filter((mc) => available(mc) || tolerates).sort((a, b) => a.metadata.name.localeCompare(b.metadata.name));
      chosen = (spec.numberOfClusters !== undefined && spec.numberOfClusters !== null ? feasible.slice(0, spec.numberOfClusters) : feasible).map((mc) => mc.metadata.name);
      const want = spec.numberOfClusters ?? chosen.length;
      const ok = chosen.length > 0 && chosen.length >= want;
      conds.push({ type: 'PlacementMisconfigured', status: 'False', reason: 'Succeedconfigured', message: 'Placement configurations check pass' });
      conds.push({ type: 'PlacementSatisfied', status: ok ? 'True' : 'False', reason: ok ? 'AllDecisionsScheduled' : 'NotAllDecisionsScheduled', message: ok ? 'All cluster decisions scheduled' : `${chosen.length} cluster(s) selected${spec.numberOfClusters ? ` of ${spec.numberOfClusters} requested` : ''}${mcs.length > feasible.length ? `; ${mcs.length - feasible.length} matching cluster(s) are unreachable` : ''}` });
    }
    pl.status = { numberOfSelectedClusters: chosen.length, conditions: conds };
    const dname = `${pl.metadata.name}-decision-1`;
    let dec = C.get(hub, 'placementdecisions', p.name, dname);
    if (!dec) dec = mkCR(hub, 'PlacementDecision', p.name, { metadata: { name: dname, labels: { [PLACEMENT_LABEL]: pl.metadata.name }, ownerReferences: [{ kind: 'Placement', name: pl.metadata.name }] } }).obj;
    dec.status = { decisions: chosen.map((n) => ({ clusterName: n, reason: '' })) };
  }
  function decisions(hub, ns, placementName) {
    const d = C.list(hub, 'placementdecisions', ns).find((x) => (x.metadata.labels || {})[PLACEMENT_LABEL] === placementName);
    return d ? (d.status.decisions || []).map((x) => x.clusterName) : [];
  }

  // ---- governance ----
  const NAMESPACED = (kind) => kind !== 'Namespace' && !(C.K[kind] && !C.K[kind].ns);
  function findObj(tgt, kind, ns, name) {
    if (C.K[kind]) return C.get(tgt, C.K[kind].res, ns, name);
    return C.coreToObj(tgt, ns ? tgt.projects[ns] : null, kind, name);
  }
  function putObj(tgt, obj, ns) {
    const doc = { ...obj, metadata: { ...obj.metadata, ...(ns ? { namespace: ns } : {}) } };
    if (C.K[obj.kind]) return C.putCR(tgt, C.K[obj.kind], ns, doc);
    return C.putCore(tgt, ns ? tgt.projects[ns] : null, doc, 'system:admin');
  }
  function delObj(tgt, kind, ns, name) {
    if (C.K[kind]) return C.remove(tgt, C.K[kind].res, ns, name);
    const p = ns && tgt.projects[ns];
    if (kind === 'Namespace') return delete tgt.projects[name];
    const m = { ConfigMap: p && p.configmaps, Secret: p && p.secrets, Service: p && p.services, Route: p && p.routes, Deployment: p && p.deployments }[kind];
    if (m && m[name]) { delete m[name]; return true; }
    return false;
  }
  const want = (obj) => { const o = C.clean(obj); delete o.apiVersion; delete o.kind; o.metadata = o.metadata && o.metadata.labels ? { labels: o.metadata.labels } : undefined; return o; };

  function evalPolicy(tgt, pol) {
    const top = (pol.spec.remediationAction || '').toLowerCase();
    const msgs = [];
    let ok = true;
    for (const t of pol.spec['policy-templates'] || []) {
      const cp = t.objectDefinition || {};
      const ra = top || String((cp.spec || {}).remediationAction || 'inform').toLowerCase();
      const include = ((cp.spec || {}).namespaceSelector || {}).include || [];
      for (const ot of (cp.spec || {})['object-templates'] || []) {
        const od = ot.objectDefinition || {};
        const kind = od.kind, name = (od.metadata || {}).name;
        const res = C.K[kind] ? C.K[kind].res : String(kind).toLowerCase() + 's';
        const nss = NAMESPACED(kind) ? ((od.metadata || {}).namespace ? [od.metadata.namespace] : include) : [null];
        if (NAMESPACED(kind) && !nss.length) { ok = false; msgs.push(`namespaced object ${name} of kind ${kind} has no namespace specified from the policy namespaceSelector nor the object metadata`); continue; }
        for (const ns of nss) {
          const where = ns ? ` in namespace ${ns}` : '';
          const have = findObj(tgt, kind, ns, name);
          if (ot.complianceType === 'mustnothave') {
            if (!have) { msgs.push(`${res} [${name}] missing as expected${where}`); continue; }
            if (ra === 'enforce') { delObj(tgt, kind, ns, name); msgs.push(`${res} [${name}] was deleted successfully${where}`); continue; }
            ok = false; msgs.push(`${res} [${name}] found but should not exist${where}`); continue;
          }
          if (have && C.deepSubset(want(od), have)) { msgs.push(`${res} [${name}] found as specified${where}`); continue; }
          if (ra !== 'enforce') { ok = false; msgs.push(`${res} [${name}] ${have ? 'found but not as specified' : 'not found'}${where}`); continue; }
          if (ns && !tgt.projects[ns]) { ok = false; msgs.push(`namespaces [${ns}] not found - add a Namespace object-template before ${kind} ${name}`); continue; }
          try { putObj(tgt, od, ns); msgs.push(`${res} [${name}] was ${have ? 'updated' : 'created'} successfully${where}`); if (ns) S.event(tgt, tgt.projects[ns], 'Normal', 'PolicyEnforced', `${kind.toLowerCase()}/${name}`, `${kind} ${name} ${have ? 'updated' : 'created'} by policy ${pol.metadata.namespace}.${pol.metadata.name}`); } catch (e) { ok = false; msgs.push(`${res} [${name}] could not be enforced: ${e.message}`); }
        }
      }
    }
    return { compliant: ok ? 'Compliant' : 'NonCompliant', msgs };
  }

  function governOne(W, hub, p, pol, evaluate) {
    const name = pol.metadata.name;
    const pbs = C.list(hub, 'placementbindings', p.name).filter((pb) => (pb.subjects || []).some((s) => s.name === name && (s.kind || 'Policy') === 'Policy'));
    const clusters = [...new Set(pbs.flatMap((pb) => ((pb.placementRef || {}).kind || 'Placement') === 'Placement' ? decisions(hub, p.name, pb.placementRef.name) : []))];
    const prev = {};
    for (const s of (pol.status && pol.status.status) || []) prev[s.clustername] = s;
    const status = [];
    const details = {};
    for (const cn of clusters) {
      const tgt = mcTarget(W, hub, cn);
      let res;
      if (pol.spec.disabled) res = { compliant: '', msgs: ['policy is disabled'] };
      else if (!tgt || !tgt.online) res = { compliant: (prev[cn] && prev[cn].compliant) || 'Pending', msgs: ['cluster unreachable - showing last known status'] };
      else if (evaluate || !prev[cn]) res = evalPolicy(tgt, pol);
      else res = { compliant: prev[cn].compliant, msgs: (pol.status.details || {})[cn] || [] };
      status.push({ clustername: cn, clusternamespace: cn, compliant: res.compliant });
      details[cn] = res.msgs;
      // replicated policy in the cluster namespace on the hub
      if (hub.projects[cn]) {
        const rname = `${p.name}.${name}`;
        const st = C.store(hub, C.K.Policy, cn, true);
        if (!st[rname]) { st[rname] = { apiVersion: C.K.Policy.av, kind: 'Policy', metadata: { name: rname, namespace: cn, labels: { 'policy.open-cluster-management.io/root-policy': rname, 'policy.open-cluster-management.io/cluster-name': cn } }, spec: pol.spec }; tag(st[rname], '_t', W.tick); tag(st[rname], '_replica', true); }
        st[rname].spec = pol.spec;
        st[rname].status = { compliant: res.compliant, details: [{ compliant: res.compliant, history: res.msgs.slice(0, 4).map((m) => ({ message: `${res.compliant}; ${m}` })) }] };
      }
    }
    // drop replicas for clusters no longer selected
    for (const mcObj of C.list(hub, 'managedclusters')) {
      const cn = mcObj.metadata.name;
      if (!clusters.includes(cn) && hub.projects[cn] && hub.projects[cn].crs.policies) delete hub.projects[cn].crs.policies[`${p.name}.${name}`];
    }
    const vals = status.map((s) => s.compliant);
    const overall = pol.spec.disabled || !vals.length ? '' : vals.includes('NonCompliant') ? 'NonCompliant' : vals.includes('Pending') ? 'Pending' : 'Compliant';
    pol.status = { compliant: overall, placement: pbs.map((pb) => ({ placementBinding: pb.metadata.name, placement: (pb.placementRef || {}).name })), status, details };
  }

  // ---- GitOps (ApplicationSet + clusterDecisionResource generator) ----
  function deploy(tgt, ns, items, appName) {
    const p = tgt.projects[ns] || S.mkProject(tgt, ns, 'admin');
    for (const it of items) {
      if (!p.deployments[it.name]) {
        const d = S.mkDeployment(tgt, p, it.name, it.image, { replicas: it.replicas, env: it.env });
        tag(d, 'managedBy', appName);
        S.event(tgt, p, 'Normal', 'Synced', 'deployment/' + it.name, `Argo CD application ${appName} created deployment ${it.name}`);
      }
      if (!p.services[it.name]) { tag(S.mkService(tgt, p, it.name, it.name, it.port), 'managedBy', appName); }
      if (it.route && !p.routes[it.name]) { tag(S.mkRoute(tgt, p, it.name, it.name), 'managedBy', appName); }
    }
    return p;
  }
  function undeploy(tgt, ns, appName) {
    const p = tgt && tgt.projects[ns];
    if (!p) return;
    for (const m of [p.deployments, p.services, p.routes]) for (const [k, v] of Object.entries(m)) if (v.managedBy === appName) delete m[k];
  }
  const render = (s, vars) => String(s || '').replace(/\{\{\s*\.?([\w.]+)\s*\}\}/g, (_, k) => vars[k] ?? vars[k.split('.').pop()] ?? '');

  function syncAppSet(W, hub, p, as) {
    const gen = ((as.spec || {}).generators || [])[0] || {};
    const cdr = gen.clusterDecisionResource;
    const conds = [];
    let clusters = [];
    if (!cdr) conds.push({ type: 'ErrorOccurred', status: 'True', message: 'only the clusterDecisionResource generator is simulated here' });
    else if (cdr.configMapRef !== 'acm-placement') conds.push({ type: 'ErrorOccurred', status: 'True', message: `configmaps "${cdr.configMapRef}" not found (ACM provides "acm-placement")` });
    else {
      const plName = ((cdr.labelSelector || {}).matchLabels || {})[PLACEMENT_LABEL];
      if (!plName) conds.push({ type: 'ErrorOccurred', status: 'True', message: `labelSelector must match ${PLACEMENT_LABEL}: <placement-name>` });
      else clusters = decisions(hub, p.name, plName);
      if (plName && !C.get(hub, 'placements', p.name, plName)) conds.push({ type: 'ErrorOccurred', status: 'True', message: `no PlacementDecisions found for placement "${plName}" in namespace ${p.name}` });
    }
    const registered = new Set(C.list(hub, 'gitopsclusters', p.name).flatMap((g) => decisions(hub, p.name, ((g.spec || {}).placementRef || {}).name)));
    const tmpl = (as.spec || {}).template || {};
    const tspec = tmpl.spec || {};
    const keep = new Set();
    for (const cn of clusters) {
      const tgt = mcTarget(W, hub, cn);
      const vars = { name: cn, server: tgt ? tgt.api : '', clusterName: cn };
      const appName = render((tmpl.metadata || {}).name || '{{name}}-app', vars);
      keep.add(appName);
      const dest = tspec.destination || {};
      const ns = render(dest.namespace, vars);
      const src = tspec.source || {};
      let app = C.get(hub, 'applications', p.name, appName);
      if (!app) { app = mkCR(hub, 'Application', p.name, { metadata: { name: appName, labels: { 'app.kubernetes.io/instance': as.metadata.name } } }).obj; tag(app, '_cluster', cn); tag(app, '_ns', ns); }
      app.spec = { project: tspec.project || 'default', source: src, destination: { server: vars.server, namespace: ns }, syncPolicy: tspec.syncPolicy };
      const set = (sync, health, msg) => { app.status = { sync: { status: sync }, health: { status: health }, conditions: msg ? [{ type: sync === 'Unknown' ? 'ComparisonError' : 'SyncError', message: msg }] : [] }; };
      if (!registered.has(cn)) { set('Unknown', 'Unknown', `cluster ${cn} is not registered with Argo CD - create a GitOpsCluster whose placement selects it`); continue; }
      if (!tgt || !tgt.online) { set('Unknown', 'Unknown', `cluster ${cn} is unreachable`); continue; }
      if (src.repoURL !== FLEET_REPO) { set('Unknown', 'Unknown', `rpc error: repository not found: ${src.repoURL}`); continue; }
      const items = REPO_PATHS[String(src.path || '').replace(/^\.?\/|\/$/g, '')];
      if (!items) { set('Unknown', 'Unknown', `${src.path}: app path does not exist`); continue; }
      const auto = tspec.syncPolicy && tspec.syncPolicy.automated;
      if (!auto) { set('OutOfSync', 'Missing', 'automated sync is disabled - add syncPolicy.automated'); continue; }
      if (!ns) { set('OutOfSync', 'Missing', 'destination.namespace is empty'); continue; }
      if (!tgt.projects[ns] && !((tspec.syncPolicy.syncOptions || []).includes('CreateNamespace=true'))) { set('OutOfSync', 'Missing', `namespaces "${ns}" not found (add syncOptions: [CreateNamespace=true])`); continue; }
      const tp = deploy(tgt, ns, items, appName);
      const ds = items.map((i) => tp.deployments[i.name]).filter(Boolean);
      const healthy = ds.every((d) => S.rolloutComplete(d));
      const bad = ds.some((d) => d.pods.some((x) => /BackOff|Error|ConfigError/.test(x.status)));
      set('Synced', healthy ? 'Healthy' : bad ? 'Degraded' : 'Progressing');
    }
    for (const app of C.list(hub, 'applications', p.name)) {
      if ((app.metadata.labels || {})['app.kubernetes.io/instance'] !== as.metadata.name || keep.has(app.metadata.name)) continue;
      undeploy(mcTarget(W, hub, app._cluster), app._ns, app.metadata.name);
      C.remove(hub, 'applications', p.name, app.metadata.name);
    }
    as.status = { conditions: conds.length ? conds : [{ type: 'ResourcesUpToDate', status: 'True', message: `${keep.size} application(s) generated` }] };
  }

  // ---- reconcile loop ----
  function reconcile(W, evaluateAll) {
    const hub = C.hubOf(W);
    if (!hub) return;
    for (const mc of C.list(hub, 'managedclusters')) {
      const tgt = mcTarget(W, hub, mc.metadata.name);
      const up = !!tgt && tgt.online;
      mc.spec.taints = up ? [] : [{ key: UNREACHABLE, effect: 'NoSelect' }];
      mc.status = {
        url: tgt ? tgt.api : '', version: { kubernetes: 'v1.30.5' },
        clusterClaims: tgt ? [{ name: 'region.open-cluster-management.io', value: tgt.region }, { name: 'platform.open-cluster-management.io', value: tgt.cloud === 'Amazon' ? 'AWS' : tgt.cloud }, { name: 'version.openshift.io', value: tgt.version }] : [],
        conditions: [{ type: 'HubAcceptedManagedCluster', status: 'True', reason: 'HubClusterAdminAccepted' }, { type: 'ManagedClusterJoined', status: 'True', reason: 'ManagedClusterJoined' },
          { type: 'ManagedClusterConditionAvailable', status: up ? 'True' : 'Unknown', reason: up ? 'ManagedClusterAvailable' : 'ManagedClusterLeaseUpdateStopped', message: up ? 'Managed cluster is available' : 'Registration agent stopped updating its lease.' }],
      };
    }
    for (const set of C.list(hub, 'managedclustersets')) set.status = { members: setMembers(hub, set.metadata.name).length };
    for (const p of Object.values(hub.projects)) {
      for (const pl of C.list(hub, 'placements', p.name)) placeOne(W, hub, p, pl);
      for (const d of C.list(hub, 'placementdecisions', p.name)) if (!C.get(hub, 'placements', p.name, d.metadata.labels[PLACEMENT_LABEL])) C.remove(hub, 'placementdecisions', p.name, d.metadata.name);
    }
    const evaluate = evaluateAll || W.tick % 6 === 0;
    for (const p of Object.values(hub.projects)) {
      for (const pol of C.list(hub, 'policies', p.name)) if (!pol._replica) governOne(W, hub, p, pol, evaluate);
      for (const as of C.list(hub, 'applicationsets', p.name)) syncAppSet(W, hub, p, as);
      for (const a of C.list(hub, 'managedclusteraddons', p.name)) {
        const tgt = mcTarget(W, hub, p.name);
        a.status = { conditions: [{ type: 'Available', status: tgt && tgt.online ? 'True' : 'Unknown', reason: 'AddonAvailable' }] };
      }
    }
    // Submariner: exports are valid when the add-on runs on that cluster; imports appear on peers in the same clusterset
    for (const c of Object.values(W.clusters)) {
      for (const p of Object.values(c.projects)) {
        for (const ex of C.list(c, 'serviceexports', p.name)) {
          const ok = C.submarinerOn(c) && !!p.services[ex.metadata.name];
          ex.status = { conditions: [{ type: 'Valid', status: ok ? 'True' : 'False', reason: ok ? '' : p.services[ex.metadata.name] ? 'SubmarinerNotInstalled' : 'ServiceUnavailable', message: ok ? 'Service export is valid' : p.services[ex.metadata.name] ? 'the Submariner add-on is not installed on this cluster' : `Service ${ex.metadata.name} not found` }, { type: 'Synced', status: ok ? 'True' : 'False' }] };
        }
      }
    }
    for (const c of Object.values(W.clusters)) {
      if (!C.submarinerOn(c)) continue;
      for (const src of Object.values(W.clusters)) {
        if (!src.online || !C.submarinerOn(src)) continue;
        for (const sp of Object.values(src.projects)) {
          for (const ex of C.list(src, 'serviceexports', sp.name)) {
            const tp = c.projects[sp.name];
            if (!tp || !ex.status || ex.status.conditions[0].status !== 'True') continue;
            const st = C.store(c, C.K.ServiceImport, sp.name, true);
            if (!st[ex.metadata.name]) { st[ex.metadata.name] = { apiVersion: C.K.ServiceImport.av, kind: 'ServiceImport', metadata: { name: ex.metadata.name, namespace: sp.name }, spec: { type: 'ClusterSetIP', ports: [{ port: sp.services[ex.metadata.name].port, protocol: 'TCP' }] }, status: { clusters: [] } }; tag(st[ex.metadata.name], '_t', W.tick); }
            const cl = st[ex.metadata.name].status.clusters;
            if (!cl.some((x) => x.cluster === src.name)) cl.push({ cluster: src.name });
          }
        }
      }
    }
  }

  G.Fleet = { mkFleet, reconcile, setMembers, decisions, mcTarget, mcName, evalPolicy, SET_LABEL, PLACEMENT_LABEL, UNREACHABLE, FLEET_REPO, REPO_PATHS };
})(typeof window !== 'undefined' ? window : globalThis);
