'use strict';
/*
 * Command interpreter for the simulated terminal: oc (and kubectl alias), curl, echo,
 * plus pipes into grep / base64 -d / wc -l. Output mimics real oc wording where practical.
 */
(function (G) {
  const S = G.Sim;

  // ---------- tokenizing & argument parsing ----------
  function splitPipes(str) {
    const segs = []; let cur = '', q = null;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (q) { if (ch === q) q = null; cur += ch; continue; }
      if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
      if (ch === '|') { segs.push(cur); cur = ''; continue; }
      cur += ch;
    }
    segs.push(cur);
    return { segs: segs.map((s) => s.trim()), open: q };
  }
  function tokenize(str) {
    const out = []; let cur = '', q = null, has = false;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (q) { if (ch === q) q = null; else cur += ch; continue; }
      if (ch === '"' || ch === "'") { q = ch; has = true; continue; }
      if (ch === '\\' && i + 1 < str.length) { cur += str[++i]; has = true; continue; }
      if (/\s/.test(ch)) { if (has || cur) out.push(cur); cur = ''; has = false; continue; }
      cur += ch;
    }
    if (has || cur) out.push(cur);
    return out;
  }

  const VALUE_FLAGS = new Set(['n', 'namespace', 'o', 'output', 'u', 'username', 'p', 'password', 'l', 'selector', 'e', 'env', 'image', 'docker-image', 'name',
    'replicas', 'from', 'from-literal', 'to', 'to-revision', 'revision', 'get-url', 'open-tcp', 'port', 'target-port', 'initial-delay-seconds', 'period-seconds',
    'limits', 'requests', 'min', 'max', 'cpu-percent', 'claim-name', 'claim-size', 'claim-mode', 'mount-path', 'type', 't', 'm', 'hostname', 'display-name',
    'description', 'as', 'server', 'token', 'c', 'container', 'strategy', 'tail', 'service', 'path', 'context-dir', 'labels', 'from-file', 'timeout', 'insecure-policy', 'cluster']);

  function parseArgs(tokens, extraValueFlags) {
    const valueFlag = (k) => VALUE_FLAGS.has(k) || (extraValueFlags && extraValueFlags.includes(k));
    const pos = [], flags = {}, rest = [];
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t === '--') { rest.push(...tokens.slice(i + 1)); break; }
      let m;
      if ((m = /^--?([A-Za-z][\w-]*)=(.*)$/s.exec(t))) { (flags[m[1]] = flags[m[1]] || []).push(m[2]); continue; }
      if ((m = /^--([A-Za-z][\w-]*)$/.exec(t)) || (m = /^-([A-Za-z])$/.exec(t))) {
        const k = m[1];
        if (valueFlag(k) && i + 1 < tokens.length) (flags[k] = flags[k] || []).push(tokens[++i]);
        else (flags[k] = flags[k] || []).push(true);
        continue;
      }
      if ((m = /^-([A-Za-z])(.+)$/.exec(t)) && valueFlag(m[1])) { (flags[m[1]] = flags[m[1]] || []).push(m[2]); continue; }
      pos.push(t);
    }
    const a = { pos, flags, rest };
    a.get = (...names) => { for (const n of names) if (flags[n]) return flags[n][flags[n].length - 1]; return undefined; };
    a.all = (...names) => names.flatMap((n) => flags[n] || []);
    a.has = (...names) => names.some((n) => flags[n]);
    return a;
  }

  // ---------- resource kinds ----------
  const KINDS = {
    pods: { al: ['pod', 'pods', 'po'], api: 'pods', one: 'pod', res: 'pods' },
    deployments: { al: ['deployment', 'deployments', 'deploy', 'deployment.apps', 'deployments.apps'], api: 'deployments.apps', one: 'deployment.apps', res: 'deployments' },
    replicasets: { al: ['rs', 'replicaset', 'replicasets'], api: 'replicasets.apps', one: 'replicaset.apps', res: 'replicasets' },
    services: { al: ['service', 'services', 'svc'], api: 'services', one: 'service', res: 'services' },
    routes: { al: ['route', 'routes', 'route.route.openshift.io'], api: 'routes.route.openshift.io', one: 'route.route.openshift.io', res: 'routes' },
    configmaps: { al: ['configmap', 'configmaps', 'cm'], api: 'configmaps', one: 'configmap', res: 'configmaps' },
    secrets: { al: ['secret', 'secrets'], api: 'secrets', one: 'secret', res: 'secrets' },
    pvcs: { al: ['pvc', 'pvcs', 'persistentvolumeclaim', 'persistentvolumeclaims'], api: 'persistentvolumeclaims', one: 'persistentvolumeclaim', res: 'persistentvolumeclaims' },
    hpas: { al: ['hpa', 'horizontalpodautoscaler', 'horizontalpodautoscalers'], api: 'horizontalpodautoscalers.autoscaling', one: 'horizontalpodautoscaler.autoscaling', res: 'horizontalpodautoscalers' },
    bcs: { al: ['bc', 'buildconfig', 'buildconfigs'], api: 'buildconfigs.build.openshift.io', one: 'buildconfig.build.openshift.io', res: 'buildconfigs' },
    builds: { al: ['build', 'builds'], api: 'builds.build.openshift.io', one: 'build.build.openshift.io', res: 'builds' },
    imagestreams: { al: ['is', 'imagestream', 'imagestreams'], api: 'imagestreams.image.openshift.io', one: 'imagestream.image.openshift.io', res: 'imagestreams' },
    events: { al: ['event', 'events', 'ev'], api: 'events', one: 'event', res: 'events' },
    rolebindings: { al: ['rolebinding', 'rolebindings'], api: 'rolebindings.rbac.authorization.k8s.io', one: 'rolebinding.rbac.authorization.k8s.io', res: 'rolebindings' },
    projects: { al: ['project', 'projects'], api: 'projects.project.openshift.io', one: 'project.project.openshift.io', res: 'projects' },
    nodes: { al: ['node', 'nodes', 'no'], api: 'nodes', one: 'node', res: 'nodes', cluster: true },
    namespaces: { al: ['namespace', 'namespaces', 'ns'], api: 'namespaces', one: 'namespace', res: 'namespaces', cluster: true },
    pvs: { al: ['pv', 'persistentvolume', 'persistentvolumes'], api: 'persistentvolumes', one: 'persistentvolume', res: 'persistentvolumes', cluster: true },
    all: { al: ['all'], api: 'all', one: 'all', res: 'all' },
  };
  KINDS.endpoints = { al: ['ep', 'endpoint', 'endpoints'], api: 'endpoints', one: 'endpoints', res: 'endpoints' };
  // Custom resources (NetworkPolicy, EgressFirewall, RHACM, Argo CD, Submariner) come from the CRD registry.
  for (const k of Object.values(G.CRD ? G.CRD.K : {})) KINDS['cr:' + k.res] = { al: k.short, api: k.res + (k.group ? '.' + k.group : ''), one: k.disp, res: k.res, cr: k, cluster: !k.ns };
  const ALIAS = {};
  for (const [k, v] of Object.entries(KINDS)) for (const a of v.al) ALIAS[a] = k;
  const kindOf = (w) => ALIAS[String(w || '').toLowerCase()] || null;

  // "deployment/x" or "deployment x y"; returns { kind, names } or { error }
  function target(pos, i = 0) {
    const w = pos[i];
    if (!w) return { error: 'missing' };
    if (w.includes('/')) {
      const out = { kind: null, names: [] };
      for (const t of pos.slice(i)) {
        if (!t.includes('/') || t.includes('=')) break;
        const [k, n] = t.split('/');
        const kind = kindOf(k);
        if (!kind) return { error: `error: the server doesn't have a resource type "${k}"` };
        out.kind = out.kind || kind; out.names.push(n);
      }
      return out;
    }
    const kind = kindOf(w.split(',')[0]);
    if (!kind) return { error: `error: the server doesn't have a resource type "${w}"` };
    return { kind, names: pos.slice(i + 1), multi: w.includes(',') ? w.split(',').map(kindOf) : null };
  }

  // ---------- output helpers ----------
  function table(rows) {
    if (!rows.length) return [];
    const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i] ?? '').length)));
    return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? String(c ?? '') : String(c ?? '').padEnd(w[i] + 3))).join('').trimEnd());
  }
  function yaml(v, ind = 0) {
    const pad = ' '.repeat(ind);
    const scalar = (x) => {
      if (x === null || x === undefined) return 'null';
      if (typeof x === 'number' || typeof x === 'boolean') return String(x);
      const s = String(x);
      return /^[\w./@~:+-]+$/.test(s) && !/^(true|false|null|yes|no|\d+(\.\d+)?)$/i.test(s) && !/: /.test(s) ? s : JSON.stringify(s);
    };
    const lines = [];
    if (Array.isArray(v)) {
      for (const it of v) {
        if (it && typeof it === 'object') {
          const sub = yaml(it, ind + 2);
          lines.push(pad + '- ' + sub[0].trimStart(), ...sub.slice(1));
        } else lines.push(pad + '- ' + scalar(it));
      }
    } else {
      for (const [k, x] of Object.entries(v)) {
        if (x === undefined) continue;
        const key = /^[\w./-]+$/.test(k) ? k : JSON.stringify(k);
        if (x && typeof x === 'object' && (Array.isArray(x) ? x.length : Object.keys(x).length)) {
          lines.push(pad + key + ':', ...yaml(x, Array.isArray(x) ? ind : ind + 2));
        } else if (x && typeof x === 'object') lines.push(pad + key + ': ' + (Array.isArray(x) ? '[]' : '{}'));
        else lines.push(pad + key + ': ' + scalar(x));
      }
    }
    return lines;
  }
  const b64 = (s) => { try { return btoa(unescape(encodeURIComponent(s))); } catch { return s; } };
  const unb64 = (s) => decodeURIComponent(escape(atob(s)));
  const lev = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  };
  const closest = (w, list) => list.map((x) => [x, lev(w, x)]).filter(([, d]) => d <= 2).sort((a, b) => a[1] - b[1]).map(([x]) => x);

  class Ctx {
    constructor(game) { this.g = game; this.c = game.c; this.lines = []; this.ask = null; }
    out(t, cls) { for (const l of String(t).split('\n')) this.lines.push({ t: l, cls }); }
    err(t) { this.out(t, 'err'); }
    ok(t) { this.out(t, 'ok'); }
    dim(t) { this.out(t, 'dim'); }
    emit(type, data) { this.g.emit(type, data || {}); }
  }

  // ---------- shared guards ----------
  const FORBIDDEN_DEFAULT = (u, res) => `Error from server (Forbidden): ${res} is forbidden: User "${u}" cannot list resource "${res}" in API group "" in the namespace "default"`;
  function needLogin(x) {
    if (!x.c.user) { x.err('error: You must be logged in to the server (Unauthorized)'); return false; }
    return true;
  }
  function nsOf(x, a) { return a.get('n', 'namespace') || x.c.project; }
  function needProject(x, a, verb, res) {
    if (!needLogin(x)) return null;
    const ns = nsOf(x, a);
    if (!ns) {
      x.err(FORBIDDEN_DEFAULT(x.c.user, res || 'pods'));
      x.dim("hint: you don't have a project yet - create one with: oc new-project <name>");
      return null;
    }
    const p = x.c.projects[ns];
    if (!p || !S.isMember(x.c, x.c.user, ns)) {
      x.err(`Error from server (Forbidden): ${res || 'pods'} is forbidden: User "${x.c.user}" cannot ${verb || 'list'} resource "${res || 'pods'}" in API group "" in the namespace "${ns}"`);
      return null;
    }
    if (verb && res && !S.can(x.c, x.c.user, ns, verb, res)) {
      x.err(`Error from server (Forbidden): ${res} is forbidden: User "${x.c.user}" cannot ${verb} resource "${res}" in API group "" in the namespace "${ns}"`);
      x.emit('forbidden', { user: x.c.user, verb, res, ns });
      return null;
    }
    return p;
  }
  const allPods = (p) => {
    const pods = Object.values(p.deployments).flatMap((d) => d.pods.filter((x) => !x.gone));
    for (const b of Object.values(p.builds)) {
      const st = { New: 'Pending', Pending: 'Init:0/2', Running: 'Running', Complete: 'Completed', Failed: 'Error' }[b.phase];
      pods.push({ name: b.name + '-build', build: b, status: st, ready: b.phase === 'Running', restarts: 0, created: b.created, ip: '10.131.0.' + (20 + b.n), node: 'worker-1', events: [] });
    }
    return pods;
  };
  const findPod = (p, name) => allPods(p).find((x) => x.name === name);
  const ownerOf = (p, name) => { const pod = findPod(p, name); return pod ? pod.owner || (pod.build && pod.build.bc) : null; };
  function notFound(x, kind, name) { x.err(`Error from server (NotFound): ${KINDS[kind].api} "${name}" not found`); }
  function store(p, kind) {
    return { deployments: p.deployments, services: p.services, routes: p.routes, configmaps: p.configmaps, secrets: p.secrets, pvcs: p.pvcs, hpas: p.hpas, bcs: p.bcs, builds: p.builds, imagestreams: p.imagestreams }[kind];
  }
  function podReady(pod) { return pod.build ? (pod.ready ? '1/1' : '0/1') : `${pod.ready ? 1 : 0}/1`; }
  function podStatus(pod) { return pod.status === 'ContainerCreating' && pod.t === 0 && pod.wait > 3 ? 'Pending' : pod.status; }
  const imgShort = (img) => String(img).replace(S.REGISTRY + '/', '');

  // ---------- get ----------
  function rowsFor(x, p, kind, names, wide) {
    const c = x.c;
    const pick = (objs) => (names.length ? names.map((n) => objs.find((o) => o.name === n) || { missing: n }) : objs);
    let objs, head, row;
    switch (kind) {
      case 'pods':
        objs = pick(allPods(p).sort((a, b) => a.name.localeCompare(b.name)));
        head = ['NAME', 'READY', 'STATUS', 'RESTARTS', 'AGE'].concat(wide ? ['IP', 'NODE'] : []).concat(x.showLabels ? ['LABELS'] : []);
        row = (o) => [o.name, podReady(o), podStatus(o), o.restarts + (o.lastState && o.restarts ? ` (${S.age(c, o.lastState.at)} ago)` : ''), S.age(c, o.created)].concat(wide ? [o.ip, o.node] : []).concat(x.showLabels ? [o.build ? 'openshift.io/build.name=' + o.build.name : labelStr(G.Net.podLabels(p, o))] : []);
        break;
      case 'deployments':
        objs = pick(Object.values(p.deployments));
        head = ['NAME', 'READY', 'UP-TO-DATE', 'AVAILABLE', 'AGE'].concat(wide ? ['CONTAINERS', 'IMAGES', 'SELECTOR'] : []);
        row = (d) => [d.name, `${S.readyCount(d)}/${d.replicas}`, S.live(d).filter((x) => x.hash === d.hash).length, S.readyCount(d), S.age(c, d.created)].concat(wide ? [d.name, imgShort(d.template.image), 'app=' + d.name] : []);
        break;
      case 'replicasets': {
        objs = [];
        for (const d of Object.values(p.deployments)) for (const h of d.history) {
          const pods = d.pods.filter((x) => x.hash === h.hash && x.status !== 'Terminating');
          objs.push({ name: `${d.name}-${h.hash}`, desired: h.hash === d.hash ? d.replicas : pods.length, cur: pods.length, ready: pods.filter((x) => x.ready).length, created: h.created });
        }
        objs = pick(objs);
        head = ['NAME', 'DESIRED', 'CURRENT', 'READY', 'AGE'];
        row = (o) => [o.name, o.desired, o.cur, o.ready, S.age(c, o.created)];
        break;
      }
      case 'services':
        objs = pick(Object.values(p.services));
        head = ['NAME', 'TYPE', 'CLUSTER-IP', 'EXTERNAL-IP', 'PORT(S)', 'AGE'].concat(wide ? ['SELECTOR'] : []);
        row = (s) => [s.name, 'ClusterIP', s.ip, '<none>', s.port + '/TCP', S.age(c, s.created)].concat(wide ? ['app=' + s.selector] : []);
        break;
      case 'routes':
        objs = pick(Object.values(p.routes));
        head = ['NAME', 'HOST/PORT', 'PATH', 'SERVICES', 'PORT', 'TERMINATION', 'WILDCARD'];
        row = (r) => [r.name, r.host, r.path, r.service, p.services[r.service] ? p.services[r.service].port + '-tcp' : '<all>', r.tls ? r.tls + '/Redirect' : '', 'None'];
        break;
      case 'configmaps':
        objs = pick(Object.values(p.configmaps));
        head = ['NAME', 'DATA', 'AGE'];
        row = (o) => [o.name, Object.keys(o.data).length, S.age(c, o.created)];
        break;
      case 'secrets':
        objs = pick(Object.values(p.secrets));
        head = ['NAME', 'TYPE', 'DATA', 'AGE'];
        row = (o) => [o.name, o.type, Object.keys(o.data).length, S.age(c, o.created)];
        break;
      case 'pvcs':
        objs = pick(Object.values(p.pvcs));
        head = ['NAME', 'STATUS', 'VOLUME', 'CAPACITY', 'ACCESS MODES', 'STORAGECLASS', 'AGE'];
        row = (o) => [o.name, o.status, o.volume, o.size, o.mode, o.sc, S.age(c, o.created)];
        break;
      case 'hpas':
        objs = pick(Object.values(p.hpas));
        head = ['NAME', 'REFERENCE', 'TARGETS', 'MINPODS', 'MAXPODS', 'REPLICAS', 'AGE'];
        row = (h) => {
          const d = p.deployments[h.target];
          const req = d && d.template.resources.requests && d.template.resources.requests.cpu;
          return [h.name, 'Deployment/' + h.target, (req ? `cpu: ${12 + (c.tick % 7)}%` : 'cpu: <unknown>') + `/${h.cpu}%`, h.min, h.max, d ? d.replicas : 0, S.age(c, h.created)];
        };
        break;
      case 'bcs':
        objs = pick(Object.values(p.bcs));
        head = ['NAME', 'TYPE', 'FROM', 'LATEST'];
        row = (b) => [b.name, 'Source', 'Git', b.last];
        break;
      case 'builds':
        objs = pick(Object.values(p.builds));
        head = ['NAME', 'TYPE', 'FROM', 'STATUS', 'STARTED', 'DURATION'];
        row = (b) => [b.name, 'Source', 'Git@' + ((S.REPOS[S.repoKey(p.bcs[b.bc] ? p.bcs[b.bc].repo : '')] || {}).commit || '0000000'), b.phase, b.started ? S.age(c, b.started) + ' ago' : '', b.done ? Math.max(1, Math.floor((b.done - b.started) / 2)) + 's' : ''];
        break;
      case 'imagestreams':
        objs = pick(Object.values(p.imagestreams));
        head = ['NAME', 'IMAGE REPOSITORY', 'TAGS', 'UPDATED'];
        row = (o) => [o.name, `default-route-openshift-image-registry.${c.domain}/${p.name}/${o.name}`, Object.keys(o.tags).join(','), S.age(c, o.created) + ' ago'];
        break;
      case 'rolebindings':
        objs = pick(p.rolebindings);
        head = ['NAME', 'ROLE', 'AGE', 'USERS'];
        row = (r) => [r.name, 'ClusterRole/' + r.role, S.age(c, r.created), r.system ? '' : r.subjects.join(',')];
        break;
      case 'endpoints':
        objs = pick(Object.values(p.services));
        head = ['NAME', 'ENDPOINTS', 'AGE'];
        row = (s) => { const eps = S.endpoints(c, p, s); return [s.name, eps.length ? eps.slice(0, 3).map((e) => `${e.ip}:${s.targetPort}`).join(',') + (eps.length > 3 ? ` + ${eps.length - 3} more...` : '') : '<none>', S.age(c, s.created)]; };
        break;
      case 'events':
        objs = p.events.slice(-30);
        head = ['LAST SEEN', 'TYPE', 'REASON', 'OBJECT', 'MESSAGE'];
        row = (e) => [S.age(c, e.tick), e.type, e.reason, e.obj, e.msg + (e.count > 1 ? ` (x${e.count})` : '')];
        break;
      default: return null;
    }
    return { objs, head, row };
  }

  function manifest(x, p, kind, o) {
    const meta = (extra) => ({ name: o.name, namespace: p.name, ...extra, creationTimestamp: '2026-12-26T09:' + String(10 + (o.created % 49)).padStart(2, '0') + ':00Z' });
    const envList = (tpl) => Object.entries(tpl.env).map(([k, v]) => (typeof v === 'string' ? { name: k, value: v } : { name: k, valueFrom: { [v.ref === 'secret' ? 'secretKeyRef' : 'configMapKeyRef']: { name: v.name, key: v.key } } }));
    const probe = (pr) => pr && (pr.type === 'tcp' ? { tcpSocket: { port: Number(pr.port) }, initialDelaySeconds: pr.delay || 0, periodSeconds: 10 } : { httpGet: { path: pr.path, port: Number(pr.port), scheme: 'HTTP' }, initialDelaySeconds: pr.delay || 0, periodSeconds: 10 });
    const container = (name, tpl) => ({
      name, image: tpl.image, ports: [{ containerPort: tpl.port, protocol: 'TCP' }], env: envList(tpl).length ? envList(tpl) : undefined,
      readinessProbe: probe(tpl.readiness) || undefined, livenessProbe: probe(tpl.liveness) || undefined,
      resources: tpl.resources, volumeMounts: tpl.volumes.length ? tpl.volumes.map((v) => ({ name: v.name, mountPath: v.mountPath })) : undefined,
    });
    const vols = (tpl) => (tpl.volumes.length ? tpl.volumes.map((v) => (v.type === 'pvc' ? { name: v.name, persistentVolumeClaim: { claimName: v.claim } } : { name: v.name, emptyDir: {} })) : undefined);
    switch (kind) {
      case 'deployments':
        return { apiVersion: 'apps/v1', kind: 'Deployment', metadata: meta({ labels: o.labels, annotations: { 'deployment.kubernetes.io/revision': String(o.revision) } }),
          spec: { replicas: o.replicas, selector: { matchLabels: { app: o.name } }, strategy: { type: 'RollingUpdate', rollingUpdate: { maxSurge: '25%', maxUnavailable: '25%' } },
            template: { metadata: { labels: { app: o.name }, annotations: o.template.restartedAt ? { 'kubectl.kubernetes.io/restartedAt': o.template.restartedAt } : undefined }, spec: { containers: [container(o.name, o.template)], volumes: vols(o.template) } } },
          status: { replicas: S.live(o).length, readyReplicas: S.readyCount(o), updatedReplicas: S.live(o).filter((y) => y.hash === o.hash).length, availableReplicas: S.readyCount(o) } };
      case 'pods': {
        if (o.build) return { apiVersion: 'v1', kind: 'Pod', metadata: meta({}), status: { phase: o.status } };
        const d = p.deployments[o.owner];
        const tpl = S.tplFor(d, o.hash);
        return { apiVersion: 'v1', kind: 'Pod', metadata: meta({ labels: { app: o.owner, 'pod-template-hash': o.hash }, ownerReferences: [{ kind: 'ReplicaSet', name: `${o.owner}-${o.hash}` }] }),
          spec: { containers: [container(o.owner, tpl)], nodeName: o.node, securityContext: { runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } }, volumes: vols(tpl) },
          status: { phase: o.status === 'Running' ? 'Running' : 'Pending', podIP: o.ip, containerStatuses: [{ name: o.owner, ready: o.ready, restartCount: o.restarts, image: tpl.image }] } };
      }
      case 'services':
        return { apiVersion: 'v1', kind: 'Service', metadata: meta({ labels: { app: o.selector } }), spec: { type: 'ClusterIP', clusterIP: o.ip, selector: { app: o.selector }, ports: [{ name: o.port + '-tcp', port: o.port, protocol: 'TCP', targetPort: o.targetPort }] } };
      case 'routes':
        return { apiVersion: 'route.openshift.io/v1', kind: 'Route', metadata: meta({}), spec: { host: o.host, path: o.path || undefined, to: { kind: 'Service', name: o.service, weight: 100 }, port: { targetPort: (p.services[o.service] || {}).port ? p.services[o.service].port + '-tcp' : undefined }, tls: o.tls ? { termination: o.tls, insecureEdgeTerminationPolicy: 'Redirect' } : undefined, wildcardPolicy: 'None' }, status: { ingress: [{ host: o.host, routerName: 'default', conditions: [{ type: 'Admitted', status: 'True' }] }] } };
      case 'configmaps': return { apiVersion: 'v1', kind: 'ConfigMap', metadata: meta({}), data: o.data };
      case 'secrets': return { apiVersion: 'v1', kind: 'Secret', type: o.type, metadata: meta({}), data: Object.fromEntries(Object.entries(o.data).map(([k, v]) => [k, b64(v)])) };
      case 'pvcs': return { apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: meta({}), spec: { accessModes: [{ RWO: 'ReadWriteOnce', RWX: 'ReadWriteMany', ROX: 'ReadOnlyMany' }[o.mode] || o.mode], resources: { requests: { storage: o.size } }, storageClassName: o.sc, volumeName: o.volume }, status: { phase: o.status } };
      case 'hpas': return { apiVersion: 'autoscaling/v2', kind: 'HorizontalPodAutoscaler', metadata: meta({}), spec: { scaleTargetRef: { apiVersion: 'apps/v1', kind: 'Deployment', name: o.target }, minReplicas: o.min, maxReplicas: o.max, metrics: [{ type: 'Resource', resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: o.cpu } } }] } };
      case 'bcs': return { apiVersion: 'build.openshift.io/v1', kind: 'BuildConfig', metadata: meta({}), spec: { source: { type: 'Git', git: { uri: o.repo } }, strategy: { type: 'Source', sourceStrategy: { from: { kind: 'ImageStreamTag', namespace: 'openshift', name: o.builder + ':latest' } } }, output: { to: { kind: 'ImageStreamTag', name: o.name + ':latest' } } } };
      case 'rolebindings': return { apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding', metadata: meta({}), roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: o.role }, subjects: o.subjects.map((s) => ({ kind: s.startsWith('system:serviceaccounts') ? 'Group' : s.startsWith('system:serviceaccount:') ? 'ServiceAccount' : 'User', name: s })) };
    }
    return { kind, metadata: meta({}) };
  }

  // ---------- custom resources (NetworkPolicy, EgressFirewall, ACM, Argo CD, Submariner) ----------
  const isAdmin = (x) => x.c.admins.includes(x.c.user);
  function labelFilter(sel) {
    if (!sel) return () => true;
    const terms = String(sel).split(',').map((t) => t.trim()).filter(Boolean);
    return (labels) => terms.every((t) => {
      let m;
      labels = labels || {};
      if ((m = /^([^!=]+)!=(.*)$/.exec(t))) return labels[m[1]] !== m[2];
      if ((m = /^([^=]+)==?(.*)$/.exec(t))) return labels[m[1]] === m[2];
      if (t.startsWith('!')) return !(t.slice(1) in labels);
      return t in labels;
    });
  }
  const labelStr = (l) => Object.entries(l || {}).map(([k, v]) => `${k}=${v}`).join(',') || '<none>';
  // Resolve which namespaces a CR command addresses. Returns array (null entry = cluster scope) or null after printing an error.
  function crScope(x, a, kk, verb) {
    const k = kk.cr, c = x.c;
    if (!G.CRD.available(c, k)) {
      x.err(`error: the server doesn't have a resource type "${kk.al[kk.al.length - 1]}"`);
      if (k.hub) x.dim(`hint: ${k.kind} lives on the ACM hub cluster. Current context: ${x.g.W.current} (switch with: oc config use-context hub)`);
      else if (k.submariner) x.dim('hint: this API is installed by the Submariner add-on, which is not enabled for this cluster');
      return null;
    }
    if (!k.ns || a.has('A', 'all-namespaces')) {
      if (!isAdmin(x)) { x.err(`Error from server (Forbidden): ${k.res}.${k.group} is forbidden: User "${c.user}" cannot ${verb} resource "${k.res}" in API group "${k.group}" at the cluster scope`); return null; }
      return k.ns ? Object.keys(c.projects).sort() : [null];
    }
    const p = needProject(x, a, verb, k.res);
    return p ? [p.name] : null;
  }
  function getCR(x, a, t) {
    const kk = KINDS[t.kind], k = kk.cr, c = x.c;
    const nss = crScope(x, a, kk, 'list');
    if (!nss) return;
    const keep = labelFilter(a.get('l', 'selector'));
    let rows = nss.flatMap((ns) => G.CRD.list(c, k.res, ns).map((o) => ({ o, ns })));
    for (const n of t.names) if (!rows.some((r) => r.o.metadata.name === n)) x.err(`Error from server (NotFound): ${kk.api} "${n}" not found`);
    if (t.names.length) rows = rows.filter((r) => t.names.includes(r.o.metadata.name));
    rows = rows.filter((r) => keep(r.o.metadata.labels));
    const o = a.get('o', 'output');
    if (o === 'yaml' || o === 'json') {
      rows.forEach((r, i) => { const m = G.CRD.clean(r.o); x.out(o === 'json' ? JSON.stringify(m, null, 2) : yaml(m).join('\n')); if (i < rows.length - 1) x.out('---'); });
    } else if (o === 'name') rows.forEach((r) => x.out(`${kk.one}/${r.o.metadata.name}`));
    else if (rows.length) {
      const tb = G.CRD.table(c, k.res, rows.map((r) => r.o));
      const all = nss.length > 1;
      const out = tb.map((row, i) => { let rr = all ? [i ? rows[i - 1].ns : 'NAMESPACE', ...row] : row; if (a.has('show-labels')) rr = rr.concat(i ? labelStr(rows[i - 1].o.metadata.labels) : 'LABELS'); return rr; });
      x.out(table(out).join('\n'));
    } else if (!t.names.length) x.out(nss[0] === null || nss.length > 1 ? 'No resources found' : `No resources found in ${nss[0]} namespace.`);
    x.emit('get', { kind: k.res, ns: nss.length === 1 ? nss[0] : '*', names: t.names, output: o || '', cluster: c.name });
  }
  function describeCR(x, a, t) {
    const kk = KINDS[t.kind], k = kk.cr, c = x.c;
    const nss = crScope(x, a, kk, 'get');
    if (!nss) return;
    const objs = nss.flatMap((ns) => G.CRD.list(c, k.res, ns)).filter((o) => !t.names.length || t.names.includes(o.metadata.name));
    for (const n of t.names) if (!objs.some((o) => o.metadata.name === n)) x.err(`Error from server (NotFound): ${kk.api} "${n}" not found`);
    objs.forEach((o, i) => {
      if (i) x.out('');
      const m = G.CRD.clean(o);
      const L = [`Name:         ${m.metadata.name}`];
      if (k.ns) L.push(`Namespace:    ${m.metadata.namespace}`);
      L.push(`Labels:       ${Object.entries(m.metadata.labels || {}).map(([a1, b1]) => `${a1}=${b1}`).join('\n              ') || '<none>'}`, 'Annotations:  <none>', `API Version:  ${m.apiVersion}`, `Kind:         ${m.kind}`);
      for (const key of Object.keys(m)) if (!['apiVersion', 'kind', 'metadata', 'status'].includes(key)) L.push(`${key[0].toUpperCase() + key.slice(1)}:`, ...yaml(m[key], 2));
      if (m.status && Object.keys(m.status).length) L.push('Status:', ...yaml(m.status, 2));
      if (o.status && o.status.details) for (const [cn, msgs] of Object.entries(o.status.details)) L.push(`  Cluster ${cn}:`, ...msgs.map((mm) => '    - ' + mm));
      L.push('Events:       <none>');
      x.out(L.join('\n'));
      x.emit('describe', { kind: k.res, ns: m.metadata.namespace, name: m.metadata.name, cluster: c.name });
    });
  }
  function deleteCR(x, a, t) {
    const kk = KINDS[t.kind], k = kk.cr, c = x.c;
    const nss = crScope(x, a, kk, 'delete');
    if (!nss) return;
    if (k.readonly) { x.err(`Error from server (Forbidden): ${k.res} are owned by a controller; delete the object that generates them instead`); return; }
    if (!t.names.length) { x.err('error: resource(s) were provided, but no name was specified'); return; }
    if ((k.hub || !k.ns || k.admin) && !isAdmin(x)) { x.err(`Error from server (Forbidden): ${k.res}.${k.group} is forbidden: User "${c.user}" cannot delete resource "${k.res}"`); return; }
    for (const n of t.names) {
      if (G.CRD.remove(c, k.res, nss[0], n)) { x.out(`${k.disp} "${n}" deleted`); x.emit('delete', { kind: k.res, ns: nss[0], name: n, cluster: c.name }); }
      else x.err(`Error from server (NotFound): ${kk.api} "${n}" not found`);
    }
  }
  function getAllNamespaces(x, a, kind) {
    const rowsAll = [];
    let head = null;
    for (const ns of Object.keys(x.c.projects).sort()) {
      const r = rowsFor(x, x.c.projects[ns], kind, [], a.get('o', 'output') === 'wide');
      if (!r) { x.err(`error: the server doesn't have a resource type "${kind}"`); return; }
      head = r.head;
      for (const ob of r.objs) rowsAll.push([ns, ...r.row(ob)]);
    }
    if (!rowsAll.length) { x.out('No resources found'); return; }
    x.out(table([['NAMESPACE', ...head], ...rowsAll]).join('\n'));
    x.emit('get', { kind, ns: '*', names: [], output: '', cluster: x.c.name });
  }
  function getClusterScoped(x, a, kind) {
    const c = x.c;
    if (kind === 'namespaces') {
      const rows = Object.values(c.projects).filter((p) => labelFilter(a.get('l', 'selector'))(p.labels)).map((p) => [p.name, 'Active', S.age(c, p.created)].concat(a.has('show-labels') ? [labelStr(p.labels)] : []));
      x.out(table([['NAME', 'STATUS', 'AGE'].concat(a.has('show-labels') ? ['LABELS'] : []), ...rows]).join('\n'));
    } else if (kind === 'nodes') {
      const nodes = ['master-0', 'master-1', 'master-2', 'worker-0', 'worker-1', 'worker-2'];
      x.out(table([['NAME', 'STATUS', 'ROLES', 'AGE', 'VERSION'], ...nodes.map((n) => [n, 'Ready', n.startsWith('master') ? 'control-plane,master' : 'worker', '41d', 'v1.30.5'])]).join('\n'));
    } else x.out('No resources found');
    x.emit('get', { kind, ns: null, names: [], output: a.get('o', 'output') || '', cluster: c.name });
  }

  function cmdGet(x, a) {
    if (!needLogin(x)) return;
    x.showLabels = a.has('show-labels');
    const t = target(a.pos);
    if (t.error === 'missing') {
      x.err('You must specify the type of resource to get. Use "oc api-resources" for a complete list of supported resources.');
      x.dim('Common types: pods, deployments, services (svc), routes, configmaps (cm), secrets, pvc, hpa, bc, builds, events, all');
      return;
    }
    if (t.error) { x.err(t.error); return; }
    const kinds = t.multi || [t.kind];
    if (kinds.includes(null)) { x.err(`error: the server doesn't have a resource type "${a.pos[0]}"`); return; }
    if (kinds[0] === 'projects') { listProjects(x, true); return; }
    if (kinds[0].startsWith('cr:')) { getCR(x, a, t); return; }
    if (['nodes', 'namespaces', 'pvs'].includes(kinds[0]) && isAdmin(x)) { getClusterScoped(x, a, kinds[0]); return; }
    if (['nodes', 'namespaces', 'pvs'].includes(kinds[0])) {
      x.err(`Error from server (Forbidden): ${KINDS[kinds[0]].res} is forbidden: User "${x.c.user}" cannot list resource "${KINDS[kinds[0]].res}" in API group "" at the cluster scope`);
      x.dim('hint: cluster-scoped resources need cluster-admin. As a developer, work inside your projects.');
      return;
    }
    if (a.has('A', 'all-namespaces') && isAdmin(x)) { getAllNamespaces(x, a, kinds[0]); return; }
    if (a.has('A', 'all-namespaces')) {
      x.err(`Error from server (Forbidden): ${KINDS[kinds[0]].res} is forbidden: User "${x.c.user}" cannot list resource "${KINDS[kinds[0]].res}" in API group "" at the cluster scope`);
      return;
    }
    const p = needProject(x, a, 'list', KINDS[kinds[0]].res === 'all' ? 'pods' : KINDS[kinds[0]].res);
    if (!p) return;
    const o = a.get('o', 'output');
    const sel = a.get('l', 'selector');
    const list = kinds[0] === 'all' ? ['pods', 'services', 'deployments', 'replicasets', 'bcs', 'builds', 'imagestreams', 'routes'] : kinds;
    let printed = 0;
    for (const kind of list) {
      const r = rowsFor(x, p, kind, kinds[0] === 'all' ? [] : t.names, o === 'wide');
      if (!r) { x.err(`error: the server doesn't have a resource type "${kind}"`); return; }
      let objs = r.objs;
      if (sel) {
        const [k, v] = sel.split('=');
        objs = objs.filter((ob) => k === 'app' && (ob.owner === v || ob.selector === v || ob.name === v || (ob.labels && ob.labels.app === v) || ob.name.startsWith(v + '-')));
      }
      const missing = objs.filter((ob) => ob.missing);
      objs = objs.filter((ob) => !ob.missing);
      if (kind === 'configmaps' || kind === 'secrets') { /* system objects stay visible, like a real project */ }
      if (o === 'yaml' || o === 'json') {
        for (const ob of objs) {
          const m = manifest(x, p, kind, ob);
          if (o === 'json') x.out(JSON.stringify(m, null, 2)); else x.out(yaml(m).join('\n'));
          if (objs.length > 1) x.out('---');
        }
        if (kind === 'secrets') x.dim('# note: Secret data is base64-encoded, not encrypted. Decode with: echo <value> | base64 -d');
      } else if (o === 'name') {
        for (const ob of objs) x.out(`${KINDS[kind].one.split('.')[0] === 'deployment' ? 'deployment.apps' : KINDS[kind].one}/${ob.name}`);
      } else if (o && o !== 'wide' && !String(o).startsWith('jsonpath')) {
        x.err(`error: unable to match a printer suitable for the output format "${o}", allowed formats are: json,name,wide,yaml`);
        return;
      } else if (o && String(o).startsWith('jsonpath')) {
        const path = String(o).replace(/^jsonpath=/, '').replace(/^\{|\}$/g, '').replace(/^\./, '').split('.');
        x.out(objs.map((ob) => { let v = manifest(x, p, kind, ob); for (const k of path) v = v == null ? v : v[k.replace(/\[\d+\]$/, '')] && /\[(\d+)\]$/.test(k) ? v[k.replace(/\[\d+\]$/, '')][+/\[(\d+)\]$/.exec(k)[1]] : v[k]; return typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''); }).join(' '));
      } else if (objs.length) {
        if (printed && kinds[0] === 'all') x.out('');
        const prefix = kinds[0] === 'all' ? KINDS[kind].one + '/' : '';
        const rows = [r.head.map((h, i) => (i === 0 && prefix ? 'NAME' : h))].concat(objs.map((ob) => { const row = r.row(ob); if (prefix) row[0] = prefix + row[0]; return row; }));
        x.out(table(rows).join('\n'));
        printed++;
      }
      for (const m of missing) notFound(x, kind, m.missing);
      x.emit('get', { kind, ns: p.name, names: t.names, output: o || '' });
    }
    if (!printed && !o && !t.names.length) x.out(`No resources found in ${p.name} namespace.`);
  }

  // ---------- describe ----------
  function envLines(tpl, pod) {
    const e = Object.entries(tpl.env);
    if (!e.length) return ['      Environment:    <none>'];
    return ['      Environment:'].concat(e.map(([k, v]) => `        ${k}:  ${typeof v === 'string' ? v : `<set to the key '${v.key}' in ${v.ref} '${v.name}'>  Optional: false`}`));
  }
  function probeLine(label, pr) {
    if (!pr) return [];
    return [`      ${label}:   ${pr.type === 'tcp' ? `tcp-socket :${pr.port}` : `http-get http://:${pr.port}${pr.path}`} delay=${pr.delay || 0}s timeout=1s period=10s #success=1 #failure=3`];
  }
  function resLines(tpl) {
    const r = tpl.resources, L = [];
    if (r.limits) L.push('      Limits:', ...Object.entries(r.limits).map(([k, v]) => `        ${k}:     ${v}`));
    if (r.requests) L.push('      Requests:', ...Object.entries(r.requests).map(([k, v]) => `        ${k}:     ${v}`));
    return L;
  }
  function eventTable(c, evs) {
    if (!evs.length) return ['Events:  <none>'];
    return ['Events:'].concat(table([['  Type', 'Reason', 'Age', 'From', 'Message'], ['  ----', '------', '----', '----', '-------']].concat(evs.slice(-10).map((e) => ['  ' + e.type, e.reason, S.age(c, e.tick) + (e.count > 1 ? ` (x${e.count} over ${S.age(c, e.first)})` : ''), e.from || 'deployment-controller', e.msg]))));
  }
  function cmdDescribe(x, a) {
    if (!needLogin(x)) return;
    const t = target(a.pos);
    if (t.error === 'missing') { x.err('error: You must specify the type of resource to describe. Use "oc api-resources" for a complete list of supported resources.'); return; }
    if (t.error) { x.err(t.error); return; }
    if (t.kind.startsWith('cr:')) { describeCR(x, a, t); return; }
    const p = needProject(x, a, 'get', KINDS[t.kind].res);
    if (!p) return;
    const c = x.c;
    let names = t.names;
    if (!names.length) {
      const r = rowsFor(x, p, t.kind, [], false);
      names = r ? r.objs.map((o) => o.name).filter((n) => !(t.kind === 'configmaps' || t.kind === 'secrets') || !store(p, t.kind)[n].system) : [];
      if (!names.length) { x.out(`No resources found in ${p.name} namespace.`); return; }
    }
    names.forEach((name, idx) => {
      if (idx) x.out('');
      const L = [];
      if (t.kind === 'pods') {
        const pod = findPod(p, name);
        if (!pod) return notFound(x, 'pods', name);
        if (pod.build) {
          L.push(`Name:         ${pod.name}`, `Namespace:    ${p.name}`, `Status:       ${pod.status}`, `Controlled By:  Build/${pod.build.name}`);
          x.out(L.join('\n'));
          x.emit('describe', { kind: 'pods', ns: p.name, name, owner: pod.build.bc });
          return;
        }
        const d = p.deployments[pod.owner];
        const tpl = S.tplFor(d, pod.hash);
        const state = {
          Running: pod.crashIn !== null ? ['Terminated', 'Error'] : ['Running'], Terminating: ['Running'], CrashLoopBackOff: ['Waiting', 'CrashLoopBackOff'], Error: ['Terminated', 'Error'], OOMKilled: ['Terminated', 'OOMKilled'],
          ContainerCreating: ['Waiting', 'ContainerCreating'], ErrImagePull: ['Waiting', 'ErrImagePull'], ImagePullBackOff: ['Waiting', 'ImagePullBackOff'], CreateContainerConfigError: ['Waiting', 'CreateContainerConfigError'], Pending: ['Waiting', 'ContainerCreating'],
        }[pod.status] || ['Waiting', pod.status];
        L.push(`Name:             ${pod.name}`, `Namespace:        ${p.name}`, `Priority:         0`, `Service Account:  default`, `Node:             ${pod.status === 'Pending' ? '<none>' : pod.node + '/10.0.1.' + (pod.node.slice(-1) * 1 + 10)}`,
          `Labels:           app=${pod.owner}`, `                  pod-template-hash=${pod.hash}`, `Annotations:      openshift.io/scc: restricted-v2`, `Status:           ${pod.status === 'Running' || pod.status === 'CrashLoopBackOff' ? 'Running' : pod.status === 'Terminating' ? 'Terminating' : 'Pending'}`,
          `IP:               ${pod.status === 'Pending' ? '' : pod.ip}`, `Controlled By:    ReplicaSet/${pod.owner}-${pod.hash}`, 'Containers:', `  ${pod.owner}:`, `    Image:          ${tpl.image}`, `    Port:           ${tpl.port}/TCP`,
          `    State:          ${state[0]}`, ...(state[1] ? [`      Reason:       ${state[1]}`] : []), ...(state[0] === 'Running' && pod.started !== null ? [`      Started:      ${S.age(c, pod.started)} ago`] : []));
        if (pod.lastState) L.push('    Last State:     Terminated', `      Reason:       ${pod.lastState.reason}`, `      Exit Code:    ${pod.lastState.exitCode}`);
        L.push(`    Ready:          ${pod.ready ? 'True' : 'False'}`, `    Restart Count:  ${pod.restarts}`);
        L.push(...resLines(tpl).map((l) => l.slice(2)), ...probeLine('Liveness', tpl.liveness).map((l) => l.slice(2)), ...probeLine('Readiness', tpl.readiness).map((l) => l.slice(2)), ...envLines(tpl).map((l) => l.slice(2)));
        L.push('    Mounts:', ...tpl.volumes.map((v) => `      ${v.mountPath} from ${v.name} (rw)`), '      /var/run/secrets/kubernetes.io/serviceaccount from kube-api-access (ro)');
        L.push('Conditions:', '  Type              Status', `  Initialized       True`, `  Ready             ${pod.ready ? 'True' : 'False'}`, `  ContainersReady   ${pod.ready ? 'True' : 'False'}`, `  PodScheduled      ${pod.status === 'Pending' ? 'False' : 'True'}`);
        if (tpl.volumes.length) L.push('Volumes:', ...tpl.volumes.map((v) => `  ${v.name}:\n    Type:       ${v.type === 'pvc' ? 'PersistentVolumeClaim (a reference to a PersistentVolumeClaim in the same namespace)' : 'EmptyDir (a temporary directory that shares a pod\'s lifetime)'}${v.type === 'pvc' ? '\n    ClaimName:  ' + v.claim : ''}`));
        L.push(...eventTable(c, pod.events));
        x.out(L.join('\n'));
        x.emit('describe', { kind: 'pods', ns: p.name, name, owner: pod.owner, status: pod.status });
        return;
      }
      const obj = t.kind === 'rolebindings' ? p.rolebindings.find((r) => r.name === name) : (store(p, t.kind) || {})[name];
      if (!obj) return notFound(x, t.kind, name);
      switch (t.kind) {
        case 'deployments': {
          const d = obj, tpl = d.template, l = S.live(d);
          L.push(`Name:                   ${d.name}`, `Namespace:              ${p.name}`, `Labels:                 app=${d.name}`, `Annotations:            deployment.kubernetes.io/revision: ${d.revision}`, `Selector:               app=${d.name}`,
            `Replicas:               ${d.replicas} desired | ${l.filter((y) => y.hash === d.hash).length} updated | ${l.length} total | ${S.readyCount(d)} available | ${Math.max(0, l.length - S.readyCount(d))} unavailable`,
            'StrategyType:           RollingUpdate', 'RollingUpdateStrategy:  25% max unavailable, 25% max surge', 'Pod Template:', `  Labels:  app=${d.name}`, '  Containers:', `   ${d.name}:`, `    Image:      ${tpl.image}`, `    Port:       ${tpl.port}/TCP`,
            ...resLines(tpl).map((y) => y.slice(2)), ...probeLine('Liveness', tpl.liveness).map((y) => y.slice(2)), ...probeLine('Readiness', tpl.readiness).map((y) => y.slice(2)), ...envLines(tpl).map((y) => y.slice(2)),
            '    Mounts:' + (tpl.volumes.length ? '' : '     <none>'), ...tpl.volumes.map((v) => `      ${v.mountPath} from ${v.name} (rw)`), '  Volumes:' + (tpl.volumes.length ? '' : '      <none>'), ...tpl.volumes.map((v) => `   ${v.name}:  ${v.type === 'pvc' ? 'PersistentVolumeClaim ' + v.claim : 'EmptyDir'}`),
            'Conditions:', '  Type           Status  Reason', `  Available      ${S.readyCount(d) >= Math.max(1, d.replicas - Math.floor(d.replicas / 4)) || d.replicas === 0 ? 'True ' : 'False'}   ${S.readyCount(d) ? 'MinimumReplicasAvailable' : 'MinimumReplicasUnavailable'}`,
            `  Progressing    True    ${S.rolloutComplete(d) ? 'NewReplicaSetAvailable' : 'ReplicaSetUpdated'}`, `NewReplicaSet:   ${d.name}-${d.hash} (${l.filter((y) => y.hash === d.hash).length}/${d.replicas} replicas created)`,
            ...eventTable(c, p.events.filter((e) => e.obj === 'deployment/' + d.name).map((e) => ({ ...e, first: e.tick }))));
          break;
        }
        case 'services': {
          const eps = S.endpoints(c, p, obj);
          L.push(`Name:              ${obj.name}`, `Namespace:         ${p.name}`, `Labels:            app=${obj.selector}`, `Selector:          app=${obj.selector}`, 'Type:              ClusterIP', `IP:                ${obj.ip}`,
            `Port:              ${obj.port}-tcp  ${obj.port}/TCP`, `TargetPort:        ${obj.targetPort}/TCP`, `Endpoints:         ${eps.length ? eps.map((e) => e.ip + ':' + obj.targetPort).join(',') : '<none>'}`, 'Session Affinity:  None', 'Events:            <none>');
          break;
        }
        case 'routes': {
          const svc = p.services[obj.service];
          const eps = svc ? S.endpoints(c, p, svc) : [];
          L.push(`Name:                   ${obj.name}`, `Namespace:              ${p.name}`, `Requested Host:         ${obj.host}`, `                          exposed on router default (host router-default.${c.domain}) ${S.age(c, obj.created)} ago`,
            `Path:                   ${obj.path || '<none>'}`, `TLS Termination:        ${obj.tls || '<none>'}`, 'Insecure Policy:        <none>', `Endpoint Port:          ${svc ? svc.port + '-tcp' : '<all endpoint ports>'}`, '',
            `Service:                ${obj.service}`, 'Weight:                 100 (100%)', `Endpoints:              ${svc ? (eps.length ? eps.map((e) => e.ip + ':' + svc.targetPort).join(', ') : '<none>') : `<error: endpoints "${obj.service}" not found>`}`);
          break;
        }
        case 'configmaps': case 'secrets':
          L.push(`Name:         ${obj.name}`, `Namespace:    ${p.name}`, 'Labels:       <none>', 'Annotations:  <none>', ...(t.kind === 'secrets' ? ['', `Type:  ${obj.type}`] : []), '', 'Data', '====');
          for (const [k, v] of Object.entries(obj.data)) L.push(t.kind === 'secrets' ? `${k}:  ${String(v).length} bytes` : `${k}:\n----\n${v}\n`);
          break;
        case 'pvcs':
          L.push(`Name:          ${obj.name}`, `Namespace:     ${p.name}`, `StorageClass:  ${obj.sc}`, `Status:        ${obj.status}`, `Volume:        ${obj.volume}`, `Capacity:      ${obj.size}`, `Access Modes:  ${obj.mode}`, 'VolumeMode:    Filesystem',
            `Used By:       ${Object.values(p.deployments).flatMap((d) => (d.template.volumes.some((v) => v.claim === obj.name) ? d.pods.filter((y) => y.status !== 'Terminating').map((y) => y.name) : [])).join('\n               ') || '<none>'}`);
          break;
        case 'hpas': {
          const d = p.deployments[obj.target];
          const req = d && d.template.resources.requests && d.template.resources.requests.cpu;
          L.push(`Name:                                                  ${obj.name}`, `Namespace:                                             ${p.name}`, `Reference:                                             Deployment/${obj.target}`,
            `Metrics:                                               ( current / target )`, `  resource cpu on pods  (as a percentage of request):  ${req ? 12 + (c.tick % 7) + '%' : '<unknown>'} / ${obj.cpu}%`,
            `Min replicas:                                          ${obj.min}`, `Max replicas:                                          ${obj.max}`, `Deployment pods:                                       ${d ? S.readyCount(d) + ' current / ' + d.replicas + ' desired' : '0 current / 0 desired'}`, 'Conditions:',
            req ? '  ScalingActive  True   ValidMetricFound  the HPA was able to successfully calculate a replica count from cpu resource utilization'
              : '  ScalingActive  False  FailedGetResourceMetric  the HPA was unable to compute the replica count: failed to get cpu utilization: missing request for cpu in container ' + obj.target);
          break;
        }
        case 'bcs':
          L.push(`Name:           ${obj.name}`, `Namespace:      ${p.name}`, 'Strategy:       Source', `URL:            ${obj.repo}`, `From Image:     ImageStreamTag openshift/${obj.builder}:latest`, `Output to:      ImageStreamTag ${obj.name}:latest`, '',
            'Build    Status    Duration', ...Object.values(p.builds).filter((b) => b.bc === obj.name).map((b) => `${b.name.padEnd(8)} ${b.phase.padEnd(9)} ${b.done ? Math.max(1, Math.floor((b.done - b.started) / 2)) + 's' : 'running'}`));
          break;
        case 'builds':
          L.push(`Name:      ${obj.name}`, `Namespace: ${p.name}`, `Status:    ${obj.phase}`, `Build Config: ${obj.bc}`, `Strategy:  Source`, `URL:       ${p.bcs[obj.bc] ? p.bcs[obj.bc].repo : ''}`, `Log Tail:  ${obj.lines[Math.max(0, obj.shown - 1)] || ''}`);
          break;
        case 'rolebindings':
          L.push(`Name:         ${obj.name}`, 'Labels:       <none>', 'Annotations:  <none>', 'Role:', '  Kind:  ClusterRole', `  Name:  ${obj.role}`, 'Subjects:', '  Kind  Name', '  ----  ----', ...obj.subjects.map((s) => '  User  ' + s));
          break;
        default:
          L.push(...yaml(manifest(x, p, t.kind, obj)));
      }
      x.out(L.join('\n'));
      x.emit('describe', { kind: t.kind, ns: p.name, name });
    });
  }

  // ---------- logs / exec ----------
  function cmdLogs(x, a) {
    if (!needLogin(x)) return;
    if (a.flags.p && typeof a.flags.p[0] === 'string') { a.pos.unshift(a.flags.p[0]); a.flags.previous = [true]; }
    let ref = a.pos[0];
    if (!ref) { x.err('error: expected POD or TYPE/NAME is a required argument for the logs command'); x.dim('See: oc logs -h'); return; }
    if (a.pos[1] && !ref.includes('/')) ref = ref + '/' + a.pos[1];
    const p = needProject(x, a, 'get', 'pods');
    if (!p) return;
    const follow = a.has('f', 'follow');
    let pod;
    if (ref.includes('/')) {
      const [k, n] = ref.split('/');
      const kind = kindOf(k);
      if (kind === 'bcs' || kind === 'builds') {
        const b = kind === 'builds' ? p.builds[n] : Object.values(p.builds).filter((y) => y.bc === n).sort((u, v) => v.n - u.n)[0];
        if (!b) { if (kind === 'bcs' && p.bcs[n]) x.err(`Error from server (BadRequest): no builds found for "${n}"`); else notFound(x, kind, n); return; }
        if (b.phase === 'New' || b.phase === 'Pending') {
          if (!follow) { x.err(`Error from server (BadRequest): container "sti-build" in pod "${b.name}-build" is waiting to start: PodInitializing`); x.dim('hint: add -f to follow the build as it runs'); return; }
        }
        if (follow && b.phase !== 'Complete' && b.phase !== 'Failed') S.finishBuild(x.c, p, b);
        x.out(b.lines.slice(0, b.shown).join('\n'));
        x.emit('logs', { ns: p.name, build: b.name, owner: b.bc });
        return;
      }
      if (kind === 'deployments') {
        const d = p.deployments[n];
        if (!d) return notFound(x, 'deployments', n);
        const pods = S.live(d).sort((u, v) => (u.hash === d.hash) - (v.hash === d.hash) || 0).reverse();
        pod = pods[0];
        if (!pod) { x.err(`error: timed out waiting for the condition`); x.dim(`(deployment/${n} has no pods — is it scaled to 0?)`); return; }
        if (pods.length > 1) x.dim(`Found ${pods.length} pods, using pod/${pod.name}`);
      } else if (kind === 'pods') {
        pod = findPod(p, n);
        if (!pod) return notFound(x, 'pods', n);
      } else { x.err(`error: cannot get the logs from ${KINDS[kind] ? KINDS[kind].one : k}`); return; }
    } else {
      pod = findPod(p, ref);
      if (!pod) return notFound(x, 'pods', ref);
    }
    if (pod.build) { x.out(pod.build.lines.slice(0, pod.build.shown).join('\n')); x.emit('logs', { ns: p.name, build: pod.build.name, owner: pod.build.bc }); return; }
    const waiting = { ContainerCreating: 'ContainerCreating', Pending: 'ContainerCreating', ErrImagePull: 'trying and failing to pull image', ImagePullBackOff: 'trying and failing to pull image', CreateContainerConfigError: 'CreateContainerConfigError' }[pod.status];
    if (a.has('previous')) {
      if (!pod.prevLogs) { x.err(`Error from server (BadRequest): previous terminated container "${pod.owner}" in pod "${pod.name}" not found`); return; }
      x.out(pod.prevLogs.join('\n'));
    } else if (waiting && !pod.logs.length) {
      x.err(`Error from server (BadRequest): container "${pod.owner}" in pod "${pod.name}" is waiting to start: ${waiting}`);
      if (waiting !== 'ContainerCreating') x.dim(`hint: the container never started, so there are no logs. Try: oc describe pod ${pod.name}`);
      return;
    } else x.out(pod.logs.join('\n'));
    x.emit('logs', { ns: p.name, pod: pod.name, owner: pod.owner, status: pod.status });
  }

  function cmdExec(x, a, isRsh) {
    if (!needLogin(x)) return;
    const name = a.pos[0];
    const cmd = a.rest.length ? a.rest : a.pos.slice(1);
    if (!name) { x.err(`error: expected 'exec (POD | TYPE/NAME) [-c CONTAINER] [flags] -- COMMAND [args...]'`); return; }
    if (!cmd.length) {
      if (isRsh) { x.err('This training terminal cannot open an interactive shell.'); x.dim(`Run a single command instead, e.g.: oc exec ${name} -- env`); }
      else x.err('error: you must specify at least one command for the container');
      return;
    }
    const p = needProject(x, a, 'create', 'pods');
    if (!p) return;
    let pod = findPod(p, name);
    if (!pod && name.includes('/')) { const d = p.deployments[name.split('/')[1]]; pod = d && S.live(d).find((y) => y.status === 'Running'); }
    if (!pod) return notFound(x, 'pods', name);
    if (pod.status !== 'Running' || pod.build) { x.err(`error: unable to upgrade connection: container not found ("${pod.owner || 'sti-build'}")`); return; }
    const d = p.deployments[pod.owner], tpl = S.tplFor(d, pod.hash);
    const prog = cmd[0];
    const env = { PATH: '/opt/app-root/src/bin:/usr/local/bin:/usr/bin', HOSTNAME: pod.name, HOME: '/opt/app-root/src', ...pod.env, KUBERNETES_SERVICE_HOST: '172.30.0.1', KUBERNETES_SERVICE_PORT: '443' };
    switch (prog) {
      case 'env': case 'printenv':
        if (cmd[1]) { if (env[cmd[1]] !== undefined) x.out(env[cmd[1]]); } else x.out(Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n'));
        break;
      case 'hostname': x.out(pod.name); break;
      case 'whoami': x.out('1000680000'); x.dim('# OpenShift runs containers as an arbitrary non-root UID from the project range (restricted-v2 SCC).'); break;
      case 'id': x.out('uid=1000680000(1000680000) gid=0(root) groups=0(root),1000680000'); break;
      case 'df': x.out(['Filesystem      Size  Used Avail Use% Mounted on', 'overlay         120G   38G   82G  32% /', ...tpl.volumes.map((v) => `${v.type === 'pvc' ? '/dev/nvme2n1' : 'tmpfs'}    ${v.type === 'pvc' ? (p.pvcs[v.claim] || {}).size || '1Gi' : '7.6G'}  48M  ...  5% ${v.mountPath}`)].join('\n')); break;
      case 'ls': {
        const path = cmd[cmd.length - 1] === 'ls' ? '/opt/app-root/src' : cmd[cmd.length - 1];
        const vol = tpl.volumes.find((v) => v.mountPath === path.replace(/\/$/, ''));
        if (vol) x.out(vol.type === 'pvc' && p.pvcs[vol.claim] && p.pvcs[vol.claim].initialized ? 'userdata' : '');
        else if (path.startsWith('/var/lib/pgsql/data')) x.out('userdata');
        else x.out('node_modules  package.json  server.js');
        break;
      }
      case 'cat':
        if (cmd[1] === '/etc/os-release') x.out('NAME="Red Hat Enterprise Linux"\nVERSION="9.4 (Plow)"\nID="rhel"');
        else x.err(`cat: ${cmd[1] || ''}: No such file or directory`), x.out('command terminated with exit code 1', 'dim');
        break;
      case 'curl': case 'wget': {
        const ca = parseArgs(cmd.slice(1));
        const u = ca.pos[0];
        if (!u) { x.err("curl: try 'curl --help' for more information"); x.dim('command terminated with exit code 2'); return; }
        const r = G.Net.connect(x.c, p, pod, u);
        if (r.err) { x.err(r.err); x.dim(`command terminated with exit code ${(/\((\d+)\)/.exec(r.err) || [0, 1])[1]}`); }
        else {
          if (ca.has('I', 'i', 'v')) x.out(`HTTP/1.1 ${r.status} ${r.status === 200 ? 'OK' : ''}`, r.status === 200 ? 'ok' : 'err');
          if (!ca.has('I')) x.out((r.body || []).join('\n'));
        }
        x.emit('exec-curl', { ns: p.name, pod: pod.name, owner: pod.owner, url: u, ok: !r.err && r.status === 200, status: r.status || 0, cluster: x.c.name, target: r.app, targetCluster: r.cluster });
        break;
      }
      case 'nslookup': case 'dig': case 'getent': {
        const h = cmd[cmd.length - 1];
        const r = G.Net.connect(x.c, p, pod, 'http://' + h + ':1');
        if (/resolve host/.test(r.err || '')) { x.err(`** server can't find ${h}: NXDOMAIN`); x.dim('command terminated with exit code 1'); }
        else x.out(`Server:\t\t172.30.0.10\nAddress:\t172.30.0.10#53\n\nName:\t${h}${/\./.test(h) ? '' : '.' + p.name + '.svc.cluster.local'}\nAddress: 172.30.${h.length * 7 % 250}.${h.length * 13 % 250}`);
        break;
      }
      default:
        x.err(`error: Internal error occurred: error executing command in container: exec: "${prog}": executable file not found in $PATH`);
        x.dim('Available in this simulator: env, printenv, hostname, whoami, id, ls, df, cat /etc/os-release, curl URL, nslookup HOST');
        return;
    }
    x.emit('exec', { ns: p.name, pod: pod.name, owner: pod.owner, cmd: cmd.join(' ') });
  }

  // ---------- auth & projects ----------
  function normalizeServer(s) {
    if (!s) return null;
    let u = s.replace(/\/$/, '');
    if (!/^https?:\/\//.test(u)) u = 'https://' + u;
    if (!/:\d+$/.test(u)) u += ':6443';
    return u;
  }
  function finishLogin(x, user, cl) {
    const W = x.g.W;
    if (W) W.current = cl.name;
    cl.user = user; cl.server = cl.api; cl.token = 'sha256~' + S.suffix(22) + S.suffix(21);
    const projs = S.projectsOf(cl, user);
    x.ok('Login successful.');
    x.out('');
    if (!projs.length) { cl.project = null; x.out("You don't have any projects. You can try to create a new project, by running\n\n    oc new-project <projectname>\n"); }
    else {
      if (!projs.includes(cl.project)) cl.project = projs[0];
      if (projs.length === 1) x.out(`You have one project on this server: "${projs[0]}"\n`);
      else if (projs.length > 8) x.out(`You have access to ${projs.length} projects, the list has been suppressed. You can list all projects with 'oc projects'\n`);
      else x.out(`You have access to the following projects and can switch between them with 'oc project <projectname>':\n\n${projs.map((n) => (n === cl.project ? '  * ' : '    ') + n).join('\n')}\n`);
      x.out(`Using project "${cl.project}".`);
    }
    x.emit('login', { user, cluster: cl.name });
    x.emit('context-switch', { cluster: cl.name });
  }
  function cmdLogin(x, a) {
    const W = x.g.W;
    const srvArg = a.get('server');
    const server = normalizeServer(typeof srvArg === 'string' ? srvArg : a.pos[0]) || x.c.server || (Object.keys(W.clusters).length === 1 ? x.c.api : null);
    const token = a.get('token');
    const userArg = a.get('u', 'username');
    const passArg = a.get('p', 'password');
    const fresh = () => new Ctx(x.g);
    const attempt = (cl, user, pass) => {
      const y = fresh();
      if (S.USERS[user] !== pass) y.err('Login failed (401 Unauthorized)\nVerify you have provided the correct credentials.');
      else finishLogin(y, user, cl);
      return y;
    };
    const needPass = (cl, user) => {
      if (typeof passArg === 'string') return attempt(cl, user, passArg);
      const y = fresh();
      y.ask = { label: 'Password: ', secret: true, onAnswer: (pw) => attempt(cl, user, pw) };
      return y;
    };
    const go = (srv) => {
      const y = fresh();
      const cl = S.clusterByApi(W, srv);
      if (!cl) {
        const host = srv.replace(/^https?:\/\//, '').replace(/:\d+$/, '');
        y.err(`error: dial tcp: lookup ${host} on 10.0.0.2:53: no such host - verify you have provided the correct host and port and that the server is currently running.`);
        y.dim('hint: known API servers: ' + Object.values(W.clusters).map((c) => c.api).join(', '));
        return y;
      }
      if (!cl.online) { y.err(`error: dial tcp 10.0.${Object.keys(W.clusters).indexOf(cl.name)}.10:6443: i/o timeout - verify you have provided the correct host and port and that the server is currently running.`); return y; }
      if (token) {
        if (cl.token && token === cl.token && cl.user) { W.current = cl.name; y.ok(`Logged into "${srv}" as "${cl.user}" using the token provided.`); y.emit('context-switch', { cluster: cl.name }); }
        else y.err('error: The token provided is invalid or expired.');
        return y;
      }
      if (typeof userArg === 'string') return needPass(cl, userArg);
      y.out(`Authentication required for ${srv} (openshift)`);
      y.ask = { label: 'Username: ', onAnswer: (u) => needPass(cl, u.trim()) };
      return y;
    };
    if (!server) {
      x.ask = { label: 'Server [https://localhost:8443]: ', onAnswer: (sv) => go(normalizeServer(sv.trim()) || 'https://localhost:8443') };
      return;
    }
    const y = go(server);
    x.lines.push(...y.lines);
    x.ask = y.ask;
  }

  function listProjects(x, table_) {
    const c = x.c;
    if (!needLogin(x)) return;
    const projs = S.projectsOf(c, c.user);
    if (table_) {
      if (!projs.length) x.out('No resources found');
      else x.out(table([['NAME', 'DISPLAY NAME', 'STATUS']].concat(projs.map((n) => [n, c.projects[n].display, 'Active']))).join('\n'));
    } else if (!projs.length) x.out("You are not a member of any projects. You can request a project to be created with the 'new-project' command.");
    else {
      x.out(`You have access to the following projects and can switch between them with ' project <projectname>':\n\n${projs.map((n) => (n === c.project ? '  * ' : '    ') + n + (c.projects[n].display ? ' - ' + c.projects[n].display : '')).join('\n')}\n`);
      if (c.project) x.out(`Using project "${c.project}" on server "${c.server}".`);
    }
    x.emit('projects', {});
  }

  // ---------- mutating helpers ----------
  function depTarget(x, a, p, verbWord) {
    const t = target(a.pos);
    if (t.error === 'missing') { x.err(`error: one or more resources must be specified as <resource> <name> or <resource>/<name>`); return null; }
    if (t.error) { x.err(t.error); return null; }
    if (t.kind !== 'deployments') {
      x.err(t.kind === 'pods' ? `error: ${verbWord || 'this command'} works on the controller, not on individual pods — use deployment/<name>` : `error: ${verbWord || 'this command'} is not supported on ${KINDS[t.kind].res} here; use deployment/<name>`);
      return null;
    }
    const d = p.deployments[t.names[0]];
    if (!d) { notFound(x, 'deployments', t.names[0] || ''); return null; }
    return d;
  }
  const validName = (n) => /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(n) && n.length <= 63;
  function badName(x, kindLabel, n) {
    x.err(`The ${kindLabel} "${n}" is invalid: metadata.name: Invalid value: "${n}": a lowercase RFC 1123 label must consist of lower case alphanumeric characters or '-', and must start and end with an alphanumeric character (e.g. 'my-name',  or '123-abc')`);
  }

  // ---------- new-project / new-app ----------
  function cmdNewProject(x, a) {
    if (!needLogin(x)) return;
    const c = x.c, n = a.pos[0];
    if (!n) { x.err('error: must have exactly one argument'); x.dim('Usage: oc new-project NAME [--display-name=DISPLAYNAME] [--description=DESCRIPTION]'); return; }
    if (!validName(n)) return badName(x, 'ProjectRequest', n);
    if (/^(openshift|kube)(-|$)/.test(n) || n === 'default') { x.err(`Error from server (Forbidden): cannot request a project starting with "${n.split('-')[0]}"`); return; }
    if (c.projects[n]) { x.err(`Error from server (AlreadyExists): project.project.openshift.io "${n}" already exists`); return; }
    S.mkProject(c, n, c.user, a.get('display-name'));
    c.project = n;
    x.ok(`Now using project "${n}" on server "${c.server}".`);
    x.out(`\nYou can add applications to this project with the 'new-app' command. For example, try:\n\n    oc new-app --image=quay.io/northwind/frontend:v1 --name=frontend\n`);
    x.emit('new-project', { ns: n });
  }

  function cmdNewApp(x, a) {
    const p = needProject(x, a, 'create', 'deployments');
    if (!p) return;
    const c = x.c;
    let image = a.get('image', 'docker-image');
    let src = null, builder = null;
    for (const pos of a.pos) {
      if (pos.includes('~')) { [builder, src] = pos.split('~'); }
      else if (/^(https?:\/\/|git@)/.test(pos) || /^github\.com\//.test(pos)) src = pos;
      else if (!image) image = pos;
    }
    if (!image && !src) {
      x.err('error: You must specify one or more images, image streams, templates, or source code locations to create an application.');
      x.dim('Examples:\n  oc new-app --image=quay.io/northwind/frontend:v1 --name=frontend\n  oc new-app nodejs~https://github.com/northwind/catalog.git --name=catalog');
      return;
    }
    const envs = {};
    for (const kv of a.all('e', 'env')) { const i = String(kv).indexOf('='); if (i < 1) { x.err(`error: environment variables must be of the form key=value: ${kv}`); return; } envs[kv.slice(0, i)] = kv.slice(i + 1); }
    if (src) {
      const key = S.repoKey(src);
      const repo = S.REPOS[key];
      if (!repo) { x.err(`error: git ls-remote failed with: remote: Repository not found.; fatal: repository '${src}' not found`); return; }
      if (builder && !S.BUILDERS.includes(builder)) { x.err(`error: unable to locate any images in image streams with name "${builder}"`); x.dim('Builder images available: ' + S.BUILDERS.join(', ')); return; }
      const name = a.get('name') || key.split('/').pop();
      if (!validName(name)) return badName(x, 'Deployment', name);
      if (p.deployments[name] || p.bcs[name]) { x.err(`error: buildconfigs.build.openshift.io "${name}" already exists`); return; }
      const b = builder || repo.lang;
      if (!builder) x.out(`--> Found language "${repo.lang}" in the repository (detected from package.json), using builder image "openshift/${b}:latest"`);
      x.out(`--> Found image ${S.suffix(7)} (3 weeks old) in image stream "openshift/${b}" under tag "latest" for "${b}"\n\n    Builder image: Red Hat build of ${b}\n\n    Tags: builder, ${b}\n\n    * The source repository appears to match: ${b}\n    * A source build using source code from ${src} will be created\n      * The resulting image will be pushed to image stream tag "${name}:latest"\n      * Use 'oc start-build' to trigger a new build\n`);
      x.out('--> Creating resources ...');
      const bc = S.mkBuildConfig(c, p, name, b, src);
      S.mkImageStream(c, p, name, 'latest', null);
      const img = `${S.REGISTRY}/${p.name}/${name}:latest`;
      S.mkDeployment(c, p, name, img, { env: envs, port: 8080 });
      S.mkService(c, p, name, name, 8080);
      S.startBuild(c, p, bc);
      x.out(`    imagestream.image.openshift.io "${name}" created\n    buildconfig.build.openshift.io "${name}" created\n    deployment.apps "${name}" created\n    service "${name}" created`);
      x.ok('--> Success');
      x.out(`    Build scheduled, use 'oc logs -f buildconfig/${name}' to track its progress.\n    Application is not exposed. You can expose services to the outside world by executing one or more of the commands below:\n     'oc expose service/${name}'\n    Run 'oc status' to view your app.`);
      x.emit('new-app', { ns: p.name, name, source: src, builder: b });
      return;
    }
    const info = S.imageInfo(c, image);
    if (!info) {
      x.err(`error: unable to locate any images in image streams, templates loaded in accessible projects, template files, local docker images with name "${image}"`);
      x.dim(`\nArgument '${image}' was classified as an image, image~source, or loaded template reference.\nCheck the registry, repository and tag (images are case-sensitive and a missing tag means ":latest").`);
      return;
    }
    const name = a.get('name') || image.split('/').pop().split(':')[0].replace(/[^a-z0-9-]/g, '-');
    if (!validName(name)) return badName(x, 'Deployment', name);
    if (p.deployments[name]) { x.err(`error: deployments.apps "${name}" already exists`); return; }
    const tagged = /:[^/]+$/.test(image) ? image : image + ':latest';
    x.out(`--> Found container image ${S.suffix(7)} (${info.age} old) from ${image.split('/')[0]} for "${tagged}"\n\n    * An image stream tag will be created as "${name}:${tagged.split(':').pop()}" that will track this image\n`);
    x.out('--> Creating resources ...');
    S.mkImageStream(c, p, name, tagged.split(':').pop(), tagged);
    S.mkDeployment(c, p, name, tagged, { env: envs });
    S.mkService(c, p, name, name, info.port);
    x.out(`    imagestream.image.openshift.io "${name}" created\n    deployment.apps "${name}" created\n    service "${name}" created`);
    x.ok('--> Success');
    x.out(`    Application is not exposed. You can expose services to the outside world by executing one or more of the commands below:\n     'oc expose service/${name}'\n    Run 'oc status' to view your app.`);
    x.emit('new-app', { ns: p.name, name, image: tagged });
  }

  // ---------- scale / expose / create / delete ----------
  function cmdScale(x, a) {
    const p = needProject(x, a, 'patch', 'deployments');
    if (!p) return;
    const r = a.get('replicas');
    if (r === undefined) { x.err('error: --replicas=COUNT is required, and COUNT must be greater than or equal to 0'); return; }
    if (!/^\d+$/.test(r)) { x.err(`error: invalid argument "${r}" for "--replicas" flag: strconv.ParseInt: parsing "${r}": invalid syntax`); return; }
    const d = depTarget(x, a, p, 'scale');
    if (!d) return;
    d.replicas = Math.min(+r, 20);
    if (+r > 20) x.dim('(this training cluster caps deployments at 20 replicas)');
    S.event(x.c, p, 'Normal', 'ScalingReplicaSet', 'deployment/' + d.name, `Scaled replica set ${d.name}-${d.hash} to ${d.replicas}`);
    x.ok(`deployment.apps/${d.name} scaled`);
    const hpa = S.hpaFor(p, d);
    if (hpa && (d.replicas < hpa.min || d.replicas > hpa.max)) x.dim(`note: horizontalpodautoscaler/${hpa.name} manages this deployment (min ${hpa.min}, max ${hpa.max}) and will override manual scaling.`);
    x.emit('scale', { ns: p.name, name: d.name, replicas: d.replicas });
  }

  function cmdExpose(x, a) {
    const c = x.c;
    const t = target(a.pos);
    if (t.error === 'missing') { x.err('error: You must provide one or more resources by argument or filename.'); x.dim('Examples:\n  oc expose service/frontend          # creates a route\n  oc expose deployment/web --port=8080 # creates a service'); return; }
    if (t.error) { x.err(t.error); return; }
    const p = needProject(x, a, 'create', t.kind === 'services' ? 'routes' : 'services');
    if (!p) return;
    const n = t.names[0];
    if (t.kind === 'services') {
      const svc = p.services[n];
      if (!svc) return notFound(x, 'services', n);
      const name = a.get('name') || n;
      if (p.routes[name]) { x.err(`Error from server (AlreadyExists): routes.route.openshift.io "${name}" already exists`); return; }
      const host = a.get('hostname');
      if (host && S.routeByHost(c, host)) { x.err(`Error from server: route "${name}" is invalid: spec.host: Invalid value: "${host}": host already claimed`); return; }
      S.mkRoute(c, p, name, n, { host, path: a.get('path') });
      x.ok(`route.route.openshift.io/${name} exposed`);
      x.emit('expose', { ns: p.name, kind: 'route', name, service: n });
    } else if (t.kind === 'deployments') {
      const d = p.deployments[n];
      if (!d) return notFound(x, 'deployments', n);
      const port = Number(a.get('port') || d.template.port);
      const name = a.get('name') || n;
      if (p.services[name]) { x.err(`Error from server (AlreadyExists): services "${name}" already exists`); return; }
      S.mkService(c, p, name, d.name, port, Number(a.get('target-port') || port));
      x.ok(`service/${name} exposed`);
      x.emit('expose', { ns: p.name, kind: 'service', name });
    } else if (t.kind === 'pods') {
      x.err('error: exposing single pods is discouraged here — expose the deployment instead: oc expose deployment/<name> --port=8080');
    } else x.err(`error: cannot expose a ${KINDS[t.kind].one}`);
  }

  function literals(x, a) {
    const data = {};
    for (const kv of a.all('from-literal')) {
      const i = String(kv).indexOf('=');
      if (i < 1) { x.err(`error: invalid literal source ${kv}, expected key=value`); return null; }
      data[kv.slice(0, i)] = kv.slice(i + 1);
    }
    if (a.has('from-file')) { x.err('error: --from-file needs a local file; this training terminal has no file system. Use --from-literal=KEY=VALUE.'); return null; }
    return data;
  }
  function cmdCreate(x, a) {
    const c = x.c;
    const sub = a.pos[0];
    if (a.has('f', 'filename')) { applyFile(x, a, 'create'); return; }
    if (!sub) { x.err('error: must specify one of -f and -k, or a resource type: configmap, secret, deployment, route'); return; }
    if (sub === 'configmap' || sub === 'cm') {
      const p = needProject(x, a, 'create', 'configmaps'); if (!p) return;
      const n = a.pos[1];
      if (!n) { x.err('error: exactly one NAME is required, got 0'); return; }
      if (!validName(n)) return badName(x, 'ConfigMap', n);
      if (p.configmaps[n]) { x.err(`error: failed to create configmap: configmaps "${n}" already exists`); return; }
      const data = literals(x, a); if (!data) return;
      p.configmaps[n] = { name: n, data, created: c.tick };
      x.ok(`configmap/${n} created`);
      x.emit('create', { ns: p.name, kind: 'configmaps', name: n });
    } else if (sub === 'secret') {
      const p = needProject(x, a, 'create', 'secrets'); if (!p) return;
      const type = a.pos[1], n = a.pos[2];
      if (type !== 'generic') { x.err(type ? `error: secret type "${type}" needs certificate or registry files; use: oc create secret generic NAME --from-literal=KEY=VALUE` : 'error: specify a secret type: generic | docker-registry | tls'); return; }
      if (!n) { x.err('error: exactly one NAME is required, got 0'); return; }
      if (!validName(n)) return badName(x, 'Secret', n);
      if (p.secrets[n]) { x.err(`error: failed to create secret secrets "${n}" already exists`); return; }
      const data = literals(x, a); if (!data) return;
      p.secrets[n] = { name: n, type: 'Opaque', data, created: c.tick };
      x.ok(`secret/${n} created`);
      x.emit('create', { ns: p.name, kind: 'secrets', name: n });
    } else if (sub === 'deployment' || sub === 'deploy') {
      const p = needProject(x, a, 'create', 'deployments'); if (!p) return;
      const n = a.pos[1], img = a.get('image');
      if (!n || !img) { x.err('error: required flag(s) "image" not set\nUsage: oc create deployment NAME --image=IMAGE [--replicas=N]'); return; }
      if (!validName(n)) return badName(x, 'Deployment', n);
      if (p.deployments[n]) { x.err(`error: failed to create deployment: deployments.apps "${n}" already exists`); return; }
      S.mkDeployment(c, p, n, img, { replicas: Number(a.get('replicas') || 1), port: Number(a.get('port') || 0) || undefined });
      x.ok(`deployment.apps/${n} created`);
      x.emit('create', { ns: p.name, kind: 'deployments', name: n });
    } else if (sub === 'route') {
      const p = needProject(x, a, 'create', 'routes'); if (!p) return;
      const tls = a.pos[1], n = a.pos[2] || a.get('service');
      if (!n) { x.err('error: NAME is required (oc create route edge NAME --service=SVC)'); return; }
      if (!['edge', 'passthrough', 'reencrypt'].includes(tls)) { x.err('error: specify a route type: edge | passthrough | reencrypt\nExample: oc create route edge --service=frontend'); return; }
      const svc = a.get('service') || n;
      if (!svc || !p.services[svc]) return notFound(x, 'services', svc || '');
      if (p.routes[n]) { x.err(`Error from server (AlreadyExists): routes.route.openshift.io "${n}" already exists`); return; }
      const ins = a.get('insecure-policy') || 'None';
      if (!['None', 'Allow', 'Redirect'].includes(ins)) { x.err(`error: --insecure-policy must be one of None, Allow, Redirect (got "${ins}")`); return; }
      S.mkRoute(c, p, n, svc, { tls, host: a.get('hostname'), insecure: ins });
      x.ok(`route.route.openshift.io/${n} created`);
      x.emit('expose', { ns: p.name, kind: 'route', name: n, service: svc, tls });
    } else if (sub === 'namespace' || sub === 'ns' || sub === 'project') {
      x.err(`Error from server (Forbidden): namespaces is forbidden: User "${c.user}" cannot create resource "namespaces" in API group "" at the cluster scope`);
      x.dim('hint: developers request projects with: oc new-project <name>');
    } else x.err(`error: unknown resource "${sub}" for "oc create" in this simulator (try: configmap, secret generic, deployment, route edge)`);
  }

  function cmdDelete(x, a) {
    const c = x.c;
    if (a.has('f', 'filename')) { applyFile(x, a, 'delete'); return; }
    const t = target(a.pos);
    if (t.error === 'missing') { x.err('error: You must provide one or more resources by argument or filename.'); return; }
    if (t.error) { x.err(t.error); return; }
    if (t.kind.startsWith('cr:')) { deleteCR(x, a, t); return; }
    if (t.kind === 'projects') {
      const n = t.names[0];
      if (!n) { x.err('error: resource(s) were provided, but no name was specified'); return; }
      if (!c.projects[n] || !S.isMember(c, c.user, n)) { x.err(`Error from server (Forbidden): projects.project.openshift.io "${n}" is forbidden: User "${c.user}" cannot delete resource "projects" in API group "project.openshift.io" in the namespace "${n}"`); return; }
      if (!S.can(c, c.user, n, 'delete', 'projects')) { x.err(`Error from server (Forbidden): User "${c.user}" cannot delete project "${n}"`); return; }
      delete c.projects[n];
      if (c.project === n) c.project = null;
      x.ok(`project.project.openshift.io "${n}" deleted`);
      x.emit('delete', { kind: 'projects', name: n });
      return;
    }
    const p = needProject(x, a, 'delete', KINDS[t.kind].res === 'all' ? 'pods' : KINDS[t.kind].res);
    if (!p) return;
    const sel = a.get('l', 'selector');
    if (t.kind === 'all') {
      if (!sel && !a.has('all')) { x.err('error: resource(s) were provided, but no name was specified'); x.dim('hint: oc delete all -l app=<name>'); return; }
      const app = sel ? sel.split('=')[1] : null;
      const match = (n, lbl) => !app || lbl === app || n === app;
      for (const d of Object.values(p.deployments)) if (match(d.name, d.labels.app)) { delete p.deployments[d.name]; x.out(`deployment.apps "${d.name}" deleted`); }
      for (const s of Object.values(p.services)) if (match(s.name, s.selector)) { delete p.services[s.name]; x.out(`service "${s.name}" deleted`); }
      for (const r of Object.values(p.routes)) if (match(r.name, r.service)) { delete p.routes[r.name]; x.out(`route.route.openshift.io "${r.name}" deleted`); }
      for (const b of Object.values(p.bcs)) if (match(b.name)) { delete p.bcs[b.name]; x.out(`buildconfig.build.openshift.io "${b.name}" deleted`); }
      for (const b of Object.values(p.builds)) if (match(b.bc)) { delete p.builds[b.name]; x.out(`build.build.openshift.io "${b.name}" deleted`); }
      for (const i of Object.values(p.imagestreams)) if (match(i.name)) { delete p.imagestreams[i.name]; x.out(`imagestream.image.openshift.io "${i.name}" deleted`); }
      x.emit('delete', { ns: p.name, kind: 'all', name: app });
      return;
    }
    let names = t.names;
    if (!names.length && (a.has('all') || sel)) {
      const r = rowsFor(x, p, t.kind, [], false);
      names = r.objs.filter((o) => !sel || o.owner === sel.split('=')[1] || o.name.startsWith(sel.split('=')[1])).map((o) => o.name);
    }
    if (!names.length) { x.err('error: resource(s) were provided, but no name was specified'); return; }
    for (const n of names) {
      if (t.kind === 'pods') {
        const pod = findPod(p, n);
        if (!pod) { notFound(x, 'pods', n); continue; }
        if (pod.build) { delete p.builds[pod.build.name]; x.out(`pod "${n}" deleted`); continue; }
        S.terminate(c, p, pod);
        x.out(`pod "${n}" deleted`);
        x.emit('delete', { ns: p.name, kind: 'pods', name: n, owner: pod.owner });
        continue;
      }
      if (t.kind === 'rolebindings') {
        const i = p.rolebindings.findIndex((r) => r.name === n);
        if (i < 0) { notFound(x, t.kind, n); continue; }
        p.rolebindings.splice(i, 1); x.out(`rolebinding.rbac.authorization.k8s.io "${n}" deleted`); continue;
      }
      const st = store(p, t.kind);
      if (!st) { x.err(`error: deleting ${KINDS[t.kind].res} is not supported in this simulator`); return; }
      if (!st[n]) { notFound(x, t.kind, n); continue; }
      if ((t.kind === 'configmaps' || t.kind === 'secrets') && st[n].system) { x.err(`Error from server (Forbidden): ${KINDS[t.kind].res} "${n}" is managed by the platform`); continue; }
      delete st[n];
      x.out(`${KINDS[t.kind].one} "${n}" deleted`);
      x.emit('delete', { ns: p.name, kind: t.kind, name: n });
    }
  }

  // ---------- set ----------
  function cmdSet(x, a) {
    const sub = a.pos.shift();
    const subs = ['env', 'image', 'probe', 'resources', 'volume', 'volumes', 'route-backends', 'data', 'selector'];
    if (!subs.includes(sub)) { x.err(sub ? `error: unknown command "${sub}" for "oc set"` : 'error: specify what to set'); x.dim('Available: oc set ' + subs.join(' | ')); return; }
    const c = x.c;
    if (sub === 'route-backends') {
      const p = needProject(x, a, 'patch', 'routes'); if (!p) return;
      const rn = (a.pos[0] || '').replace(/^routes?\//, '');
      const r = p.routes[rn];
      if (!r) return notFound(x, 'routes', rn);
      const be = a.pos.slice(1);
      if (!be.length) { x.out(table([['NAME', 'KIND', 'TO', 'WEIGHT'], [`routes/${r.name}`, 'Service', r.service, '100']]).join('\n')); return; }
      const svc = be[0].split('=')[0];
      r.service = svc;
      x.ok(`route.route.openshift.io/${r.name} backends updated`);
      if (!p.services[svc]) x.dim(`warning: service "${svc}" does not exist in project ${p.name}`);
      x.emit('route-update', { ns: p.name, name: r.name, service: svc });
      return;
    }
    if (sub === 'selector') {
      const p = needProject(x, a, 'patch', 'services'); if (!p) return;
      const t = target(a.pos);
      if (t.error) { x.err(t.error === 'missing' ? 'error: specify service/NAME and a selector, e.g. oc set selector svc/payments app=payments' : t.error); return; }
      if (t.kind !== 'services') { x.err('error: oc set selector works on services here'); return; }
      const svc = p.services[t.names[0]];
      if (!svc) return notFound(x, 'services', t.names[0]);
      const kv = a.pos.find((y) => y.includes('=') && !y.includes('/'));
      if (!kv) { x.err('error: a selector is required, e.g. app=payments'); return; }
      const [k, v] = kv.split('=');
      if (k !== 'app') { x.err('error: this simulator selects pods by the "app" label (app=NAME)'); return; }
      svc.selector = v;
      x.ok(`service/${svc.name} selector updated`);
      x.emit('set-selector', { ns: p.name, name: svc.name, selector: v });
      return;
    }
    if (sub === 'data') {
      const t = target(a.pos);
      if (t.error) { x.err(t.error === 'missing' ? 'error: specify configmap/NAME or secret/NAME' : t.error); return; }
      const p = needProject(x, a, 'patch', KINDS[t.kind].res); if (!p) return;
      const st = store(p, t.kind);
      if (!['configmaps', 'secrets'].includes(t.kind)) { x.err('error: oc set data works on configmaps and secrets'); return; }
      const n = t.names[0], o = st[n];
      if (!o) return notFound(x, t.kind, n);
      for (const kv of a.pos.slice(a.pos[0].includes('/') ? 1 : 2)) {
        if (kv.endsWith('-')) delete o.data[kv.slice(0, -1)];
        else { const i = kv.indexOf('='); if (i > 0) o.data[kv.slice(0, i)] = kv.slice(i + 1); }
      }
      x.ok(`${KINDS[t.kind].one}/${n} data updated`);
      x.emit('set-data', { ns: p.name, kind: t.kind, name: n });
      return;
    }
    const p = needProject(x, a, 'patch', 'deployments'); if (!p) return;
    const t0 = target(a.pos);
    if (t0.error === 'missing') { x.err(`error: one or more resources must be specified as <resource> <name> or <resource>/<name>`); return; }
    const d = depTarget(x, a, p, 'oc set ' + sub);
    if (!d) return;
    const tpl = d.template;
    const extras = a.pos.slice(a.pos[0].includes('/') ? 1 : 2);
    const done = (cause, evData) => {
      const changed = S.commit(c, p, d, cause);
      if (changed) x.ok(`deployment.apps/${d.name} updated`);
      else x.dim(`info: deployment.apps/${d.name} was not changed`);
      x.emit('set-' + sub, { ns: p.name, name: d.name, changed, ...evData });
    };
    switch (sub) {
      case 'env': {
        if (a.has('list')) {
          x.out(`# deployments/${d.name}, container ${d.name}`);
          for (const [k, v] of Object.entries(tpl.env)) x.out(typeof v === 'string' ? `${k}=${v}` : `# ${k} from ${v.ref} ${v.name}, key ${v.key}`);
          x.emit('env-list', { ns: p.name, name: d.name });
          return;
        }
        const from = a.get('from');
        if (from) {
          const [k, n] = String(from).split('/');
          const kind = kindOf(k);
          if (kind !== 'configmaps' && kind !== 'secrets') { x.err('error: --from must be configmap/<name> or secret/<name>'); return; }
          const obj = store(p, kind)[n];
          if (!obj) { x.err(`error: ${KINDS[kind].res} "${n}" not found`); return; }
          const prefix = a.get('prefix') || '';
          for (const key of Object.keys(obj.data)) {
            const envName = (prefix + key).toUpperCase().replace(/[^A-Z0-9_]/g, '_');
            tpl.env[envName] = { ref: kind === 'secrets' ? 'secret' : 'configmap', name: n, key };
          }
          if (kind === 'secrets') x.dim('Warning: key names are used as environment variable names; secret values are referenced, not copied.');
        }
        const pairs = extras.concat(a.all('e', 'env'));
        for (const kv of pairs) {
          if (kv.endsWith('-') && !kv.includes('=')) { delete tpl.env[kv.slice(0, -1)]; continue; }
          const i = kv.indexOf('=');
          if (i < 1) { x.err(`error: environment variables must be of the form key=value or key-: ${kv}`); return; }
          tpl.env[kv.slice(0, i)] = kv.slice(i + 1);
        }
        if (!from && !pairs.length) { x.err('error: at least one environment variable must be provided'); x.dim(`Examples:\n  oc set env deployment/${d.name} KEY=value\n  oc set env deployment/${d.name} --from=configmap/<name>\n  oc set env deployment/${d.name} --list`); return; }
        return done(`oc set env deployment/${d.name} ${pairs.join(' ')}${from ? ' --from=' + from : ''}`.trim(), { from: from || null, keys: pairs.map((y) => y.split('=')[0]) });
      }
      case 'image': {
        const spec = extras[0];
        if (!spec || !spec.includes('=')) { x.err('error: you must specify CONTAINER=IMAGE, e.g. oc set image deployment/' + d.name + ' ' + d.name + '=quay.io/northwind/frontend:v1'); return; }
        const [cn, img] = [spec.slice(0, spec.indexOf('=')), spec.slice(spec.indexOf('=') + 1)];
        if (cn !== d.name && cn !== '*') { x.err(`error: unable to find container named "${cn}"`); x.dim(`(the container in deployment/${d.name} is named "${d.name}")`); return; }
        tpl.image = img;
        return done(`oc set image deployment/${d.name} ${d.name}=${img}`, { image: img });
      }
      case 'probe': {
        const kinds = ['readiness', 'liveness'].filter((k) => a.has(k));
        if (!kinds.length) { x.err('error: you must specify one of --readiness, --liveness or both'); return; }
        if (a.has('remove')) { for (const k of kinds) tpl[k] = null; return done('remove probe', { kinds }); }
        let pr;
        if (a.get('get-url')) {
          const m = /^https?:\/\/[^:/]*:(\d+)(\/.*)?$/.exec(a.get('get-url'));
          if (!m) { x.err(`error: --get-url must be a URL like http://:8080/healthz (got "${a.get('get-url')}")`); return; }
          pr = { type: 'http', port: Number(m[1]), path: m[2] || '/' };
        } else if (a.get('open-tcp')) pr = { type: 'tcp', port: Number(a.get('open-tcp')), path: '' };
        else { x.err('error: you must specify a probe handler: --get-url=http://:PORT/PATH or --open-tcp=PORT'); return; }
        pr.delay = Number(a.get('initial-delay-seconds') || 0);
        for (const k of kinds) tpl[k] = { ...pr };
        return done(`set ${kinds.join('+')} probe ${a.get('get-url') || 'tcp:' + pr.port}`, { kinds, probe: pr });
      }
      case 'resources': {
        const parse = (s) => {
          const o = {};
          for (const kv of String(s).split(',')) {
            const [k, v] = kv.split('=');
            if (!['cpu', 'memory'].includes(k) || !v) return { err: `error: invalid resource spec "${kv}" (use cpu=<millicores like 250m> or memory=<size like 256Mi>)` };
            if (k === 'cpu' && isNaN(S.parseCpu(v))) return { err: `error: quantities must match the regular expression '^([+-]?[0-9.]+)([eEinumkKMGTP]*[-+]?[0-9]*)$' (cpu=${v})` };
            if (k === 'memory' && isNaN(S.parseMem(v))) return { err: `error: quantities must match the regular expression '^([+-]?[0-9.]+)([eEinumkKMGTP]*[-+]?[0-9]*)$' (memory=${v})` };
            o[k] = v;
          }
          return { o };
        };
        if (!a.has('limits', 'requests')) { x.err('error: you must specify an update to requests or limits (in the form of --requests/--limits)'); return; }
        const res = clone2(tpl.resources);
        for (const which of ['limits', 'requests']) {
          if (!a.get(which)) continue;
          const r = parse(a.get(which));
          if (r.err) { x.err(r.err); return; }
          res[which] = { ...(res[which] || {}), ...r.o };
        }
        for (const k of ['cpu', 'memory']) {
          const lim = res.limits && res.limits[k], req = res.requests && res.requests[k];
          const f = k === 'cpu' ? S.parseCpu : S.parseMem;
          if (lim && req && f(req) > f(lim)) { x.err(`The Deployment "${d.name}" is invalid: spec.template.spec.containers[0].resources.requests: Invalid value: "${req}": must be less than or equal to ${k} limit of ${lim}`); return; }
        }
        tpl.resources = res;
        return done('set resources', { resources: res });
      }
      case 'volume': case 'volumes': {
        if (!a.has('add', 'remove')) {
          x.out(` deployments/${d.name}`);
          if (!tpl.volumes.length) x.out('  (no volumes)');
          for (const v of tpl.volumes) x.out(`  ${v.type === 'pvc' ? `pvc/${v.claim} (allocated ${(p.pvcs[v.claim] || {}).size || '?'}) as ${v.name}` : `empty directory as ${v.name}`}\n    mounted at ${v.mountPath}`);
          x.emit('volume-list', { ns: p.name, name: d.name });
          return;
        }
        const vname = a.get('name') || 'volume-' + S.suffix(5);
        if (a.has('remove')) {
          const before = tpl.volumes.length;
          tpl.volumes = tpl.volumes.filter((v) => v.name !== vname);
          if (before === tpl.volumes.length) { x.err(`error: volume "${vname}" not found`); return; }
          return done('remove volume ' + vname, {});
        }
        let type = String(a.get('type', 't') || 'emptyDir').toLowerCase();
        type = { persistentvolumeclaim: 'pvc', pvc: 'pvc', emptydir: 'emptyDir' }[type];
        if (!type) { x.err('error: --type must be one of: pvc (persistentVolumeClaim), emptyDir'); return; }
        const mp = a.get('mount-path', 'm');
        if (!mp) { x.err('error: you must specify --mount-path when adding a volume'); return; }
        if (!mp.startsWith('/')) { x.err(`error: --mount-path must be an absolute path (got "${mp}")`); return; }
        if (tpl.volumes.some((v) => v.name === vname) && !a.has('overwrite')) { x.err(`error: volume "${vname}" already exists, use --overwrite to replace it`); return; }
        const vol = { name: vname, type, mountPath: mp.replace(/\/$/, '') || '/' };
        if (type === 'pvc') {
          const claim = a.get('claim-name') || 'pvc-' + S.suffix(5);
          vol.claim = claim;
          if (!p.pvcs[claim]) {
            const size = a.get('claim-size');
            if (size) {
              if (isNaN(S.parseMem(size))) { x.err(`error: invalid --claim-size "${size}" (use e.g. 1Gi)`); return; }
              const mode = String(a.get('claim-mode') || 'rwo').toUpperCase().replace('READWRITEONCE', 'RWO').replace('READWRITEMANY', 'RWX');
              S.mkPvc(c, p, claim, size, mode);
              x.ok(`persistentvolumeclaim/${claim} created`);
            } else x.dim(`warning: persistentvolumeclaim "${claim}" does not exist — add --claim-size=1Gi to create it`);
          }
        }
        tpl.volumes = tpl.volumes.filter((v) => v.name !== vname).concat([vol]);
        return done(`add volume ${vname} at ${vol.mountPath}`, { volume: vol });
      }
    }
  }
  const clone2 = (o) => JSON.parse(JSON.stringify(o || {}));

  function cmdAutoscale(x, a) {
    const p = needProject(x, a, 'create', 'horizontalpodautoscalers'); if (!p) return;
    const d = depTarget(x, a, p, 'autoscale'); if (!d) return;
    const max = a.get('max');
    if (!max) { x.err('error: --max=MAXPODS is required and must be at least 1'); return; }
    const min = Number(a.get('min') || 1), mx = Number(max), cpu = Number(a.get('cpu-percent') || 80);
    if (min > mx) { x.err(`error: --max=MAXPODS must be larger or equal to --min=MINPODS, got max=${mx} < min=${min}`); return; }
    const name = a.get('name') || d.name;
    if (p.hpas[name]) { x.err(`Error from server (AlreadyExists): horizontalpodautoscalers.autoscaling "${name}" already exists`); return; }
    p.hpas[name] = { name, target: d.name, min, max: Math.min(mx, 20), cpu, created: x.c.tick };
    x.ok(`horizontalpodautoscaler.autoscaling/${name} autoscaled`);
    if (!(d.template.resources.requests && d.template.resources.requests.cpu)) x.dim(`note: deployment/${d.name} has no CPU request, so the autoscaler cannot compute utilization yet.`);
    x.emit('autoscale', { ns: p.name, name: d.name });
  }

  function cmdRollout(x, a) {
    const sub = a.pos.shift();
    const subs = ['status', 'history', 'undo', 'restart', 'latest'];
    if (!subs.includes(sub)) { x.err(sub ? `error: unknown command "${sub}" for "oc rollout"` : 'error: specify a rollout subcommand'); x.dim('Available: oc rollout status | history | undo | restart'); return; }
    const p = needProject(x, a, sub === 'status' || sub === 'history' ? 'get' : 'patch', 'deployments'); if (!p) return;
    const d = depTarget(x, a, p, 'oc rollout ' + sub); if (!d) return;
    const c = x.c;
    switch (sub) {
      case 'status': {
        const l = S.live(d), upd = l.filter((y) => y.hash === d.hash);
        if (S.rolloutComplete(d)) x.ok(`deployment "${d.name}" successfully rolled out`);
        else if (upd.length < d.replicas || l.length > upd.length) x.out(`Waiting for deployment "${d.name}" rollout to finish: ${upd.filter((y) => y.ready).length} of ${d.replicas} updated replicas are available...`);
        else x.out(`Waiting for deployment "${d.name}" rollout to finish: ${S.readyCount(d)} of ${d.replicas} updated replicas are available...`);
        if (!S.rolloutComplete(d) && upd.some((y) => /BackOff|Error|ConfigError/.test(y.status))) x.dim(`(new pods are in ${upd.find((y) => /BackOff|Error|ConfigError/.test(y.status)).status} — the rollout will not finish on its own)`);
        x.emit('rollout-status', { ns: p.name, name: d.name });
        return;
      }
      case 'history': {
        const rev = a.get('revision');
        if (rev) {
          const h = d.history.find((y) => y.revision === Number(rev));
          if (!h) { x.err(`error: unable to find the specified revision`); return; }
          x.out([`deployment.apps/${d.name} with revision #${rev}`, 'Pod Template:', `  Labels:  app=${d.name}`, `          pod-template-hash=${h.hash}`, '  Containers:', `   ${d.name}:`, `    Image:      ${h.template.image}`, ...envLines(h.template).map((y) => y.slice(2))].join('\n'));
        } else {
          x.out(`deployment.apps/${d.name}`);
          x.out(table([['REVISION', 'CHANGE-CAUSE']].concat(d.history.map((h) => [h.revision, h.cause || '<none>']))).join('\n'));
        }
        x.emit('rollout-history', { ns: p.name, name: d.name });
        return;
      }
      case 'undo': {
        const to = a.get('to-revision');
        const prevs = d.history.filter((h) => h.hash !== d.hash);
        const h = to ? d.history.find((y) => y.revision === Number(to)) : prevs[prevs.length - 1];
        if (!h) { x.err(to ? `error: unable to find specified revision ${to} in history` : `error: no rollout history found for deployment "${d.name}"`); return; }
        if (h.hash === d.hash) { x.dim(`deployment.apps/${d.name} skipped rollback (current template already matches revision ${h.revision})`); return; }
        d.template = clone2(h.template);
        S.commit(c, p, d, h.cause);
        x.ok(`deployment.apps/${d.name} rolled back`);
        x.emit('rollout-undo', { ns: p.name, name: d.name, to: h.revision });
        return;
      }
      case 'restart': case 'latest':
        d.template.restartedAt = new Date(Date.UTC(2026, 11, 26, 10, 0, c.tick)).toISOString();
        S.commit(c, p, d, 'oc rollout restart');
        x.ok(`deployment.apps/${d.name} restarted`);
        x.emit('rollout-restart', { ns: p.name, name: d.name });
    }
  }

  function mergePatch(obj, patch) {
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete obj[k];
      else if (v && typeof v === 'object' && !Array.isArray(v) && obj[k] && typeof obj[k] === 'object' && !Array.isArray(obj[k])) mergePatch(obj[k], v);
      else obj[k] = JSON.parse(JSON.stringify(v));
    }
    return obj;
  }
  function patchCR(x, a, t) {
    const kk = KINDS[t.kind], k = kk.cr;
    const nss = crScope(x, a, kk, 'patch'); if (!nss) return;
    if (k.readonly) { x.err(`Error from server (Forbidden): ${k.res} are owned by a controller`); return; }
    const n = t.names[0];
    const obj = G.CRD.get(x.c, k.res, nss[0], n);
    if (!obj) { x.err(`Error from server (NotFound): ${kk.api} "${n}" not found`); return; }
    const raw = a.get('p', 'patch');
    if (!raw) { x.err('error: must specify -p to patch'); return; }
    let patch;
    try { patch = JSON.parse(raw); } catch { x.err(`error: unable to parse "${raw}": invalid JSON`); x.dim(`Wrap the JSON in single quotes, e.g. -p '{"spec":{"remediationAction":"enforce"}}'`); return; }
    const next = mergePatch(G.CRD.clean(obj), patch);
    const err = G.CRD.validate(next, k.kind);
    if (err) { x.err(`The ${k.kind} "${n}" is invalid: ${err}`); return; }
    const before = JSON.stringify(G.CRD.clean(obj));
    for (const key of Object.keys(next)) if (key !== 'status') obj[key] = next[key];
    x.ok(`${k.disp}/${n} ${before === JSON.stringify(G.CRD.clean(obj)) ? 'patched (no change)' : 'patched'}`);
    x.emit('patch', { kind: k.res, ns: nss[0], name: n, cluster: x.c.name });
    if (G.Fleet) G.Fleet.reconcile(x.g.W, true);
  }
  function cmdPatch(x, a) {
    const t = target(a.pos);
    if (t.error) { x.err(t.error === 'missing' ? 'error: resource(s) were provided, but no name was specified' : t.error); return; }
    if (t.kind.startsWith('cr:')) { patchCR(x, a, t); return; }
    const p = needProject(x, a, 'patch', KINDS[t.kind].res); if (!p) return;
    const raw = a.get('p', 'patch');
    if (!raw) { x.err('error: must specify -p to patch'); return; }
    let patch;
    try { patch = JSON.parse(raw); } catch { x.err(`error: unable to parse "${raw}": yaml: did not find expected node content`); x.dim(`Wrap the JSON in single quotes, e.g. -p '{"spec":{"replicas":2}}'`); return; }
    const n = t.names[0];
    const obj = (store(p, t.kind) || {})[n];
    if (!obj) return notFound(x, t.kind, n);
    const spec = patch.spec || {};
    let changed = false;
    if (t.kind === 'routes' && spec.to && spec.to.name) { obj.service = spec.to.name; changed = true; }
    if (t.kind === 'routes' && spec.host) { obj.host = spec.host; changed = true; }
    if (t.kind === 'routes' && spec.tls !== undefined) {
      if (spec.tls === null) { obj.tls = null; obj.insecure = null; }
      else {
        if (spec.tls.termination && !['edge', 'passthrough', 'reencrypt'].includes(spec.tls.termination)) { x.err(`The Route "${n}" is invalid: spec.tls.termination: Unsupported value: "${spec.tls.termination}": supported values: "edge", "passthrough", "reencrypt"`); return; }
        if (spec.tls.insecureEdgeTerminationPolicy && !['None', 'Allow', 'Redirect'].includes(spec.tls.insecureEdgeTerminationPolicy)) { x.err(`The Route "${n}" is invalid: spec.tls.insecureEdgeTerminationPolicy: Unsupported value: "${spec.tls.insecureEdgeTerminationPolicy}": supported values: "None", "Allow", "Redirect"`); return; }
        obj.tls = spec.tls.termination || obj.tls || 'edge';
        obj.insecure = spec.tls.insecureEdgeTerminationPolicy || obj.insecure || 'None';
      }
      changed = true;
    }
    if (t.kind === 'deployments' && spec.template && spec.template.metadata && spec.template.metadata.labels) {
      const l = spec.template.metadata.labels;
      if (l.app && l.app !== obj.labels.app) { x.err(`The Deployment "${n}" is invalid: spec.template.metadata.labels: Invalid value: map[string]string{"app":"${l.app}"}: \`selector\` does not match template \`labels\``); return; }
      for (const [k, v] of Object.entries(l)) { if (v === null) delete obj.labels[k]; else obj.labels[k] = String(v); }
      S.commit(x.c, p, obj, 'oc patch (template labels)');
      changed = true;
    }
    if (t.kind === 'services' && Array.isArray(spec.ports) && spec.ports[0]) {
      if (spec.ports[0].port !== undefined) obj.port = Number(spec.ports[0].port);
      if (spec.ports[0].targetPort !== undefined) obj.targetPort = Number(spec.ports[0].targetPort);
      changed = true;
    }
    if (t.kind === 'deployments' && spec.replicas !== undefined) { obj.replicas = Number(spec.replicas); changed = true; }
    if (t.kind === 'services' && spec.selector && spec.selector.app) { obj.selector = spec.selector.app; changed = true; }
    if (!changed) { x.err('error: this simulator patches route spec.to/host/tls, deployment spec.replicas and spec.template.metadata.labels, service spec.selector.app and spec.ports'); x.dim('For anything else: oc get TYPE NAME -o yaml > file.yaml, edit file.yaml, oc apply -f file.yaml'); return; }
    x.ok(`${KINDS[t.kind].one}/${n} patched`);
    x.emit('patch', { ns: p.name, kind: t.kind, name: n });
    if (t.kind === 'routes') x.emit('route-update', { ns: p.name, name: n, service: obj.service });
  }

  // ---------- manifests: apply / create / delete -f ----------
  function applyFile(x, a, verb) {
    if (!needLogin(x)) return;
    const W = x.g.W;
    const files = a.all('f', 'filename').filter((f) => typeof f === 'string');
    if (!files.length) { x.err('error: must specify one of -f and -k'); return; }
    const dry = a.get('dry-run');
    const dryRun = dry !== undefined && dry !== 'none' && dry !== false;
    for (const f of files) {
      if (f === '-') { x.err('error: stdin is not available here - save the manifest to a file (edit FILE) and use -f FILE'); continue; }
      if (/^https?:\/\//.test(f)) { x.err('error: remote URLs are not reachable from this terminal - write the manifest locally with: edit FILE'); continue; }
      if (!(f in W.files)) { x.err(`error: the path "${f}" does not exist`); if (Object.keys(W.files).length) x.dim('files here: ' + Object.keys(W.files).sort().join('  ')); continue; }
      const text = W.files[f];
      const todo = G.CRD.todos(text);
      if (todo.length) { x.err(`error: ${f} still contains placeholders: ${todo.map((td) => `<TODO:${td.id}> (line ${td.line})`).join(', ')}`); x.dim(`Fill them in with: edit ${f}`); x.emit('apply', { file: f, ok: false, todo: true, cluster: x.c.name }); continue; }
      let docs;
      try { docs = YAML.parse(text); } catch (e) { x.err(`error: error parsing ${f}: error converting YAML to JSON: ${e.message}`); x.emit('apply', { file: f, ok: false, cluster: x.c.name }); continue; }
      if (!docs.length) { x.err(`error: no objects passed to ${verb}`); continue; }
      const lines = G.CRD.applyDocs(x.c, docs, { file: f, verb, ns: a.get('n', 'namespace') || x.c.project, user: x.c.user, dryRun });
      for (const l of lines) x.out(l.t, l.cls);
      x.emit(verb === 'delete' ? 'delete-f' : 'apply', { file: f, cluster: x.c.name, ok: !lines.some((l) => l.cls === 'err'), dryRun, kinds: docs.map((d) => d && d.kind), names: docs.map((d) => d && d.metadata && d.metadata.name) });
    }
    if (G.Fleet && !dryRun) G.Fleet.reconcile(W, true);
  }

  // ---------- labels ----------
  function cmdLabel(x, a) {
    if (!needLogin(x)) return;
    const t = target(a.pos);
    if (t.error) { x.err(t.error === 'missing' ? 'error: one or more resources must be specified as <resource> <name> or <resource>/<name>' : t.error); return; }
    const pairs = a.pos.slice(1).filter((y) => y.includes('=') || /[^-]-$/.test(y));
    const names = t.names.filter((n) => !pairs.includes(n));
    if (!pairs.length) { x.err('error: at least one label update is required (key=value or key-)'); return; }
    if (!names.length) { x.err('error: resource(s) were provided, but no name was specified'); return; }
    const c = x.c;
    const apply = (labels, disp) => {
      for (const pr of pairs) {
        if (pr.endsWith('-') && !pr.includes('=')) { delete labels[pr.slice(0, -1)]; continue; }
        const i = pr.indexOf('=');
        const k = pr.slice(0, i), v = pr.slice(i + 1);
        if (!/^([a-z0-9.-]+\/)?[A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?$/.test(k)) { x.err(`error: invalid label spec: ${pr}`); return false; }
        if (k in labels && labels[k] !== v && !a.has('overwrite')) { x.err(`error: '${k}' already has a value (${labels[k]}), and --overwrite is false`); return false; }
        labels[k] = v;
      }
      x.out(`${disp} ${pairs.every((pr) => !pr.includes('=')) ? 'unlabeled' : 'labeled'}`);
      return true;
    };
    for (const n of names) {
      let labels, disp;
      if (t.kind.startsWith('cr:')) {
        const kk = KINDS[t.kind];
        const nss = crScope(x, a, kk, 'patch'); if (!nss) return;
        const o = G.CRD.get(c, kk.res, nss[0], n);
        if (!o) { x.err(`Error from server (NotFound): ${kk.api} "${n}" not found`); continue; }
        labels = o.metadata.labels = o.metadata.labels || {}; disp = `${kk.one}/${n}`;
      } else if (t.kind === 'namespaces' || t.kind === 'projects') {
        if (!isAdmin(x)) { x.err(`Error from server (Forbidden): namespaces "${n}" is forbidden: User "${c.user}" cannot patch resource "namespaces" in API group "" in the namespace "${n}"`); x.dim('hint: namespace labels need cluster-admin; ask your platform team'); return; }
        if (!c.projects[n]) { x.err(`Error from server (NotFound): namespaces "${n}" not found`); continue; }
        labels = c.projects[n].labels; disp = `namespace/${n}`;
      } else if (t.kind === 'deployments') {
        const p = needProject(x, a, 'patch', 'deployments'); if (!p) return;
        const d = p.deployments[n]; if (!d) { notFound(x, 'deployments', n); continue; }
        labels = d.metaLabels = d.metaLabels || { app: d.name }; disp = `deployment.apps/${n}`;
        x.dim('note: this labels the Deployment object only. Pods get labels from spec.template.metadata.labels - patch the template to change what NetworkPolicies match.');
      } else if (t.kind === 'pods') {
        const p = needProject(x, a, 'patch', 'pods'); if (!p) return;
        const pod = findPod(p, n); if (!pod || pod.build) { notFound(x, 'pods', n); continue; }
        labels = pod.labels = pod.labels || {}; disp = `pod/${n}`;
        x.dim('note: labels set directly on a pod vanish when the Deployment replaces it.');
      } else if (t.kind === 'nodes') {
        if (!isAdmin(x)) { x.err(`Error from server (Forbidden): nodes "${n}" is forbidden: User "${c.user}" cannot patch resource "nodes"`); return; }
        labels = {}; disp = `node/${n}`;
      } else { x.err(`error: labeling ${KINDS[t.kind].res} is not supported in this simulator`); return; }
      if (!apply(labels, disp)) return;
      x.emit('label', { kind: t.kind.replace(/^cr:/, ''), name: n, labels: { ...labels }, cluster: c.name });
    }
    if (G.Fleet) G.Fleet.reconcile(x.g.W, true);
  }

  // ---------- kubeconfig contexts ----------
  const ctxCluster = (c) => c.api.replace(/^https:\/\//, '').replace(/\./g, '-');
  function cmdConfig(x, a) {
    const W = x.g.W;
    const sub = a.pos[0];
    const ctxs = Object.values(W.clusters).filter((c) => c.user);
    switch (sub) {
      case 'get-contexts':
        x.out(table([['CURRENT', 'NAME', 'CLUSTER', 'AUTHINFO', 'NAMESPACE'], ...ctxs.map((c) => [c.name === W.current ? '*' : '', c.name, ctxCluster(c), `${c.user}/${ctxCluster(c)}`, c.project || ''])]).join('\n'));
        x.emit('get-contexts', {});
        return;
      case 'current-context':
        if (!W.clusters[W.current].user) { x.err('error: current-context is not set'); return; }
        x.out(W.current); x.emit('current-context', {}); return;
      case 'use-context': {
        const n = a.pos[1];
        if (!n) { x.err('error: Unexpected args: []\nUsage: oc config use-context CONTEXT_NAME'); return; }
        const c = W.clusters[n];
        if (!c || !c.user) { x.err(`error: no context exists with the name: "${n}"`); if (ctxs.length) x.dim('contexts: ' + ctxs.map((y) => y.name).join(', ')); return; }
        W.current = n;
        x.ok(`Switched to context "${n}".`);
        if (!c.online) x.dim(`warning: cluster ${n} is not answering - commands will time out`);
        x.emit('context-switch', { cluster: n });
        return;
      }
      case 'view':
        x.out(yaml({ apiVersion: 'v1', kind: 'Config', clusters: ctxs.map((c) => ({ name: ctxCluster(c), cluster: { server: c.api } })), contexts: ctxs.map((c) => ({ name: c.name, context: { cluster: ctxCluster(c), user: `${c.user}/${ctxCluster(c)}`, namespace: c.project || undefined } })), 'current-context': W.current, users: ctxs.map((c) => ({ name: `${c.user}/${ctxCluster(c)}`, user: { token: 'REDACTED' } })) }).join('\n'));
        return;
      default:
        x.err(sub ? `error: unknown command "${sub}" for "oc config"` : 'error: specify a config subcommand');
        x.dim('Available: oc config get-contexts | current-context | use-context NAME | view');
    }
  }

  // ---------- Submariner CLI ----------
  function runSubctl(game, args, x) {
    const a = parseArgs(args);
    const c = game.c, W = game.W;
    const [verb, obj, name0] = a.pos;
    if (!c.user) { x.err('subctl: no kubeconfig context - log in with oc first'); return; }
    if (!c.online) { x.err(`subctl: Unable to connect to the server ${c.api}: i/o timeout`); return; }
    if (verb === 'version') { x.out('subctl version: v0.18.1'); return; }
    if (verb === 'show' && (obj === 'connections' || obj === 'all' || obj === 'gateways')) {
      if (!G.CRD.submarinerOn(c)) { x.err(`✗ Submariner is not installed on cluster "${c.name}"`); return; }
      const peers = Object.values(W.clusters).filter((o) => o !== c && G.CRD.submarinerOn(o));
      if (!peers.length) { x.out('No connections found - Submariner runs on this cluster only'); return; }
      x.out(table([['GATEWAY', 'CLUSTER', 'REMOTE IP', 'NAT', 'CABLE DRIVER', 'SUBNETS', 'STATUS', 'RTT avg.'], ...peers.map((o, i) => [`ip-10-0-${20 + i}-7`, o.name, `52.${20 + i}.14.${9 + i}`, 'yes', 'libreswan', `172.3${i + 1}.0.0/16, 10.13${i + 2}.0.0/14`, o.online ? 'connected' : 'error', o.online ? `${1.2 + i * 0.9}ms` : '-'])]).join('\n'));
      x.emit('subctl-show', { cluster: c.name });
      return;
    }
    if ((verb === 'export' || verb === 'unexport') && obj === 'service') {
      const ns = a.get('namespace', 'n') || c.project;
      const name = name0;
      if (!name) { x.err(`subctl: usage: subctl ${verb} service --namespace NS NAME`); return; }
      if (!G.CRD.submarinerOn(c)) { x.err(`✗ Submariner is not installed on cluster "${c.name}" - enable the submariner ManagedClusterAddOn from the hub first`); return; }
      const p = c.projects[ns];
      if (!p || !p.services[name]) { x.err(`✗ Unable to find the Service "${name}" in namespace "${ns}"`); return; }
      if (verb === 'unexport') { G.CRD.remove(c, 'serviceexports', ns, name); x.ok(`✓ Service unexported successfully`); x.emit('unexport', { cluster: c.name, ns, name }); return; }
      if (G.CRD.get(c, 'serviceexports', ns, name)) { x.out(`✓ Service already exported`); return; }
      G.CRD.putCR(c, G.CRD.K.ServiceExport, ns, { apiVersion: G.CRD.K.ServiceExport.av, kind: 'ServiceExport', metadata: { name, namespace: ns } });
      x.ok('✓ Service exported successfully');
      x.dim(`Other clusters in the clusterset can now reach it at ${name}.${ns}.svc.clusterset.local`);
      x.emit('export', { cluster: c.name, ns, name });
      G.Fleet && G.Fleet.reconcile(W, true);
      return;
    }
    x.err(`subctl: unknown command "${a.pos.join(' ')}"`);
    x.dim('Available here: subctl export service --namespace NS NAME | subctl unexport service ... | subctl show connections | subctl version');
  }

  // ---------- virtual files ----------
  function fileCommand(game, bin, args, x) {
    const W = game.W, F = W.files;
    switch (bin) {
      case 'ls': {
        const names = Object.keys(F).sort();
        if (!names.length) { x.dim('(no files yet - create one with: edit FILE.yaml, or: oc get ... -o yaml > FILE.yaml)'); return true; }
        if (args.includes('-l') || args.includes('-la')) x.out(names.map((n) => `-rw-r--r--. 1 developer developer ${String(F[n].length).padStart(5)} Dec 26 09:00 ${n}`).join('\n'));
        else x.out(names.join('  '));
        return true;
      }
      case 'cat':
        if (!args.length) { x.err('cat: missing file operand'); return true; }
        for (const f of args) { if (f in F) x.out(F[f].replace(/\n$/, '')); else x.err(`cat: ${f}: No such file or directory`); }
        return true;
      case 'rm':
        for (const f of args.filter((y) => !y.startsWith('-'))) { if (f in F) delete F[f]; else x.err(`rm: cannot remove '${f}': No such file or directory`); }
        return true;
      case 'cp': case 'mv': {
        const [src, dst] = args.filter((y) => !y.startsWith('-'));
        if (!(src in F)) { x.err(`${bin}: cannot stat '${src}': No such file or directory`); return true; }
        if (!dst) { x.err(`${bin}: missing destination file operand after '${src}'`); return true; }
        F[dst] = F[src];
        if (bin === 'mv') delete F[src];
        return true;
      }
      case 'edit': case 'vi': case 'vim': case 'nano': case 'code': {
        const f = args.filter((y) => !y.startsWith('-'))[0];
        if (!f) { x.err(`${bin}: give a file name, e.g. ${bin} policy.yaml`); return true; }
        if (/[\s/]/.test(f)) { x.err(`${bin}: use a plain file name without folders: ${f}`); return true; }
        x.edit = f;
        return true;
      }
    }
    return false;
  }

  function cmdClusterInfo(x) {
    x.out(`Kubernetes control plane is running at ${x.c.api}`);
    x.dim("To further debug and diagnose cluster problems, use 'kubectl cluster-info dump'.");
  }

  // ---------- policy ----------
  function cmdPolicy(x, a, isAdm) {
    const sub = a.pos.shift();
    const c = x.c;
    if (sub === 'who-can') {
      const p = needProject(x, a, 'get', 'rolebindings'); if (!p) return;
      const [verb, res0] = a.pos;
      if (!verb || !res0) { x.err('error: you must specify two arguments: verb resource'); return; }
      const res = KINDS[kindOf(res0)] ? KINDS[kindOf(res0)].res : res0;
      const users = [...new Set(p.rolebindings.flatMap((rb) => rb.subjects))].filter((u) => !u.startsWith('system:') && S.can(c, u, p.name, verb, res)).sort();
      x.out(`resourceaccessreviewresponse.authorization.openshift.io/<unknown>\n\nNamespace: ${p.name}\nVerb:      ${verb}\nResource:  ${res}\n\nUsers:  ${users.concat(['system:admin', `system:serviceaccount:${p.name}:deployer`]).join('\n        ')}\n\nGroups: system:cluster-admins\n        system:masters`);
      x.emit('who-can', { ns: p.name, verb, res });
      return;
    }
    if (sub !== 'add-role-to-user' && sub !== 'remove-role-from-user') {
      x.err(sub ? `error: unknown command "${sub}" for "oc ${isAdm ? 'adm ' : ''}policy"` : 'error: specify a policy subcommand');
      x.dim('Available: add-role-to-user ROLE USER | remove-role-from-user ROLE USER | who-can VERB RESOURCE');
      return;
    }
    const p = needProject(x, a, 'create', 'rolebindings'); if (!p) return;
    const [role, ...users] = a.pos;
    if (!role || !users.length) { x.err('error: you must specify at least two arguments: <role> <user> [user]...'); return; }
    if (!S.ROLE_VERBS[role]) x.dim(`Warning: role '${role}' not found in this simulator (known: view, edit, admin)`);
    for (const u of users) if (!S.USERS[u]) x.dim(`Warning: User '${u}' not found`);
    if (sub === 'add-role-to-user') {
      let rb = p.rolebindings.find((r) => r.role === role && !r.system);
      if (!rb) { rb = { name: role, role, subjects: [], created: c.tick }; if (p.rolebindings.some((r) => r.name === role)) rb.name = role + '-' + S.suffix(1) + S.suffix(1); p.rolebindings.push(rb); }
      for (const u of users) if (!rb.subjects.includes(u)) rb.subjects.push(u);
      x.ok(`clusterrole.rbac.authorization.k8s.io/${role} added: ${users.map((u) => `"${u}"`).join(', ')}`);
    } else {
      for (const rb of p.rolebindings) if (rb.role === role) rb.subjects = rb.subjects.filter((u) => !users.includes(u));
      p.rolebindings = p.rolebindings.filter((rb) => rb.subjects.length);
      x.ok(`clusterrole.rbac.authorization.k8s.io/${role} removed: ${users.map((u) => `"${u}"`).join(', ')}`);
    }
    x.emit('policy', { ns: p.name, sub, role, users });
  }

  function cmdAuth(x, a) {
    const sub = a.pos.shift();
    if (sub !== 'can-i') { x.err('error: available: oc auth can-i VERB RESOURCE'); return; }
    if (!needLogin(x)) return;
    const c = x.c;
    if (a.get('as')) {
      x.err(`Error from server (Forbidden): users "${a.get('as')}" is forbidden: User "${c.user}" cannot impersonate resource "users" in API group "" at the cluster scope`);
      x.dim(`hint: as project admin, ask the reverse question instead: oc policy who-can ${a.pos[0] || 'delete'} ${a.pos[1] || 'pods'}`);
      return;
    }
    const ns = nsOf(x, a);
    const [verb, res0] = a.pos;
    if (!verb || !res0) { x.err('error: you must specify two arguments: verb resource'); return; }
    const res = KINDS[kindOf(res0)] ? KINDS[kindOf(res0)].res : res0;
    x.out(S.can(c, c.user, ns, verb, res) ? 'yes' : 'no');
    x.emit('can-i', { ns, verb, res, user: c.user });
  }

  function cmdStartBuild(x, a) {
    const p = needProject(x, a, 'create', 'builds'); if (!p) return;
    const n = (a.pos[0] || '').replace(/^(bc|buildconfig)\//, '');
    if (!n) { x.err('error: must provide a build config name'); return; }
    const bc = p.bcs[n];
    if (!bc) return notFound(x, 'bcs', n);
    const b = S.startBuild(x.c, p, bc);
    x.ok(`build.build.openshift.io/${b.name} started`);
    if (a.has('follow', 'F')) { S.finishBuild(x.c, p, b); x.out(b.lines.join('\n')); x.emit('logs', { ns: p.name, build: b.name, owner: bc.name }); }
    x.emit('start-build', { ns: p.name, name: n });
  }

  function cmdStatus(x, a) {
    const p = needProject(x, a, 'list', 'pods'); if (!p) return;
    const c = x.c;
    x.out(`In project ${p.display ? p.display + ' (' + p.name + ')' : p.name} on server ${c.server}\n`);
    const deps = Object.values(p.deployments);
    const used = new Set();
    for (const s of Object.values(p.services)) {
      const routes = Object.values(p.routes).filter((r) => r.service === s.name);
      for (const r of routes) x.out(`${r.tls ? 'https' : 'http'}://${r.host} to pod port ${s.targetPort}-tcp (svc/${s.name})`);
      if (!routes.length) x.out(`svc/${s.name} - ${s.ip}:${s.port}`);
      for (const d of deps.filter((y) => y.labels.app === s.selector)) {
        used.add(d.name);
        x.out(`  deployment/${d.name} deploys ${imgShort(d.template.image)}`);
        x.out(`    deployment #${d.revision} running for ${S.age(c, d.created)} - ${S.readyCount(d)}/${d.replicas} pod${d.replicas === 1 ? '' : 's'}`);
      }
      x.out('');
    }
    for (const r of Object.values(p.routes)) if (!p.services[r.service]) x.out(`${r.tls ? 'https' : 'http'}://${r.host} to svc/${r.service} (svc missing)\n`);
    for (const d of deps.filter((y) => !used.has(y.name))) x.out(`deployment/${d.name} deploys ${imgShort(d.template.image)}\n  deployment #${d.revision} running for ${S.age(c, d.created)} - ${S.readyCount(d)}/${d.replicas} pods\n`);
    const errs = [];
    for (const d of deps) {
      const bad = S.live(d).find((y) => /BackOff|Error|ConfigError|OOM/.test(y.status));
      if (bad) errs.push(`  pod/${bad.name} is ${bad.status === 'CrashLoopBackOff' ? 'crash-looping' : 'failing: ' + bad.status}`);
      if (d.replicas === 0) errs.push(`  deployment/${d.name} is scaled to 0 replicas`);
    }
    for (const r of Object.values(p.routes)) if (!p.services[r.service]) errs.push(`  route/${r.name} is routing traffic to svc/${r.service}, but that service doesn't exist`);
    for (const b of Object.values(p.builds)) if (b.phase === 'Failed') errs.push(`  build/${b.name} has failed`);
    if (errs.length) { x.err(`${errs.length} error${errs.length > 1 ? 's' : ''}, 0 warnings identified, use 'oc status --suggest' to see details.`); if (a.has('suggest')) x.out(errs.join('\n')); }
    else x.dim("0 errors, 0 warnings identified, use 'oc status --suggest' to see details.");
    x.emit('status', { ns: p.name });
  }

  function cmdProject(x, a) {
    if (!needLogin(x)) return;
    const c = x.c, n = a.pos[0];
    if (!n) {
      if (!c.project) { x.err('error: no project has been set'); x.dim('hint: oc new-project <name>'); return; }
      x.out(a.has('q', 'short') ? c.project : `Using project "${c.project}" on server "${c.server}".`);
      x.emit('project-show', {});
      return;
    }
    if (!S.isMember(c, c.user, n)) {
      const mine = S.projectsOf(c, c.user);
      x.err(`error: You are not a member of project "${n}".\n${mine.length ? `You have ${mine.length === 1 ? 'one project' : 'access to these projects'} on this server: ${mine.map((m) => `"${m}"`).join(', ')}` : "You are not a member of any projects. You can request a project to be created with the 'new-project' command."}`);
      return;
    }
    c.project = n;
    x.ok(`Now using project "${n}" on server "${c.server}".`);
    x.emit('project-switch', { ns: n });
  }

  // ---------- help ----------
  const HELP = {
    login: ['oc login [URL] -u USER [-p PASSWORD]', 'Log in to a cluster.', 'oc login -u developer -p developer https://api.cluster.example.com:6443'],
    logout: ['oc logout', 'End the current session.'],
    whoami: ['oc whoami [-t | --show-server | --show-console]', 'Show the current user (or token, API server, console URL).'],
    'new-project': ['oc new-project NAME [--display-name=TEXT]', 'Request a new project and switch to it.', 'oc new-project shop'],
    project: ['oc project [NAME]', 'Show the current project, or switch to another.', 'oc project shop'],
    projects: ['oc projects', 'List the projects you can access.'],
    'new-app': ['oc new-app (--image=IMAGE | BUILDER~GIT_URL | GIT_URL) [--name=NAME] [-e KEY=VALUE]', 'Create a deployment + service from an image, or a build + deployment + service from source (S2I).', 'oc new-app --image=quay.io/northwind/frontend:v1 --name=frontend\noc new-app nodejs~https://github.com/northwind/catalog.git --name=catalog'],
    get: ['oc get TYPE [NAME] [-o wide|yaml|json|name] [-l app=NAME] [-n PROJECT]', 'List resources. TYPE: pods, deploy, svc, routes, cm, secrets, pvc, hpa, bc, builds, is, rs, events, rolebindings, all', 'oc get pods\noc get deployment frontend -o yaml'],
    describe: ['oc describe TYPE NAME', 'Show details and recent events for a resource. Best first stop when a pod is not Running.', 'oc describe pod frontend-6d8f-x2k9p'],
    logs: ['oc logs (POD | deployment/NAME | bc/NAME) [-f] [--previous]', 'Print container (or build) logs.', 'oc logs deployment/api\noc logs -f bc/catalog'],
    exec: ['oc exec POD -- COMMAND [args]', 'Run a command inside a running container.', 'oc exec frontend-6d8f-x2k9p -- env'],
    rsh: ['oc rsh POD [COMMAND]', 'Open a remote shell (interactive shells are not available here; pass a command).'],
    scale: ['oc scale deployment/NAME --replicas=N', 'Set the number of pods.', 'oc scale deployment/frontend --replicas=3'],
    expose: ['oc expose (service/NAME | deployment/NAME --port=PORT) [--name=NAME] [--hostname=HOST]', 'Expose a service as a route, or a deployment as a service.', 'oc expose service/frontend'],
    create: ['oc create (configmap NAME | secret generic NAME) --from-literal=KEY=VALUE ...\noc create deployment NAME --image=IMAGE\noc create route edge NAME --service=SVC', 'Create resources imperatively.', 'oc create configmap app-config --from-literal=THEME=dark'],
    delete: ['oc delete TYPE NAME | oc delete all -l app=NAME', 'Delete resources.', 'oc delete pod frontend-6d8f-x2k9p'],
    set: ['oc set (env|image|probe|resources|volume|route-backends|data) ...', 'Update a deployment (or route/configmap/secret) in place.', 'oc set env deployment/api KEY=value\noc set env deployment/frontend --from=configmap/app-config\noc set image deployment/web web=quay.io/northwind/frontend:v1\noc set probe deployment/frontend --readiness --get-url=http://:8080/healthz\noc set resources deployment/frontend --requests=cpu=100m --limits=memory=256Mi\noc set volume deployment/db --add --name=data --type=pvc --claim-name=data --claim-size=1Gi --mount-path=/data\noc set route-backends shop frontend=100'],
    autoscale: ['oc autoscale deployment/NAME --min=N --max=M --cpu-percent=P', 'Create a HorizontalPodAutoscaler.', 'oc autoscale deployment/frontend --min=2 --max=8 --cpu-percent=70'],
    rollout: ['oc rollout (status|history|undo|restart) deployment/NAME [--to-revision=N]', 'Manage rollouts.', 'oc rollout history deployment/frontend\noc rollout undo deployment/frontend'],
    patch: ['oc patch TYPE/NAME -p JSON', 'Apply a JSON merge patch.', `oc patch route/shop -p '{"spec":{"to":{"name":"frontend"}}}'`],
    policy: ['oc policy (add-role-to-user ROLE USER | remove-role-from-user ROLE USER | who-can VERB RESOURCE)', 'Manage project role bindings.', 'oc policy add-role-to-user view alice\noc policy who-can delete pods'],
    adm: ['oc adm policy add-role-to-user ROLE USER', 'Administrative commands (policy subset available).'],
    auth: ['oc auth can-i VERB RESOURCE', 'Check whether you can perform an action.', 'oc auth can-i delete pods'],
    'start-build': ['oc start-build NAME [--follow]', 'Start a new build from a BuildConfig.', 'oc start-build catalog --follow'],
    status: ['oc status [--suggest]', 'Summarize the current project and spot problems.'],
    version: ['oc version', 'Print client and server versions.'],
  };
  function helpFor(x, sub) {
    const h = HELP[sub];
    if (!h) return false;
    x.out(h[1]);
    x.out('\nUsage:\n  ' + h[0].split('\n').join('\n  '), 'cmd');
    if (h[2]) x.out('\nExamples:\n  ' + h[2].split('\n').join('\n  '), 'dim');
    return true;
  }
  function ocHelp(x) {
    x.out('OpenShift Client (training simulator)\n\nBasic commands:', 'ok');
    const groups = [
      ['Getting started', ['login', 'logout', 'whoami', 'new-project', 'project', 'projects', 'status']],
      ['Build & deploy', ['new-app', 'start-build', 'expose', 'scale', 'autoscale', 'rollout']],
      ['Inspect & troubleshoot', ['get', 'describe', 'logs', 'exec', 'rsh']],
      ['Change things', ['create', 'set', 'patch', 'delete']],
      ['Access control', ['policy', 'adm', 'auth']],
    ];
    for (const [g, cmds] of groups) {
      x.out('\n' + g + ':');
      for (const k of cmds) x.out(`  ${k.padEnd(12)} ${HELP[k][1]}`);
    }
    x.dim("\nUse 'oc <command> --help' for usage and examples.");
  }

  // ---------- dispatcher ----------
  const OC = {
    login: cmdLogin,
    logout: (x) => { if (!needLogin(x)) return; x.ok(`Logged "${x.c.user}" out on "${x.c.server}"`); x.c.user = null; x.c.token = null; x.emit('logout', {}); },
    whoami: (x, a) => {
      if (!needLogin(x)) return;
      if (a.has('t', 'show-token')) x.out(x.c.token);
      else if (a.has('show-server')) x.out(x.c.api);
      else if (a.has('show-console')) x.out('https://console-openshift-console.' + x.c.domain);
      else x.out(x.c.user);
      x.emit('whoami', { user: x.c.user });
    },
    'new-project': cmdNewProject, project: cmdProject, projects: (x) => listProjects(x, false),
    'new-app': cmdNewApp, get: cmdGet, describe: cmdDescribe, logs: cmdLogs, exec: (x, a) => cmdExec(x, a, false), rsh: (x, a) => cmdExec(x, a, true),
    scale: cmdScale, expose: cmdExpose, create: cmdCreate, delete: cmdDelete, set: cmdSet, autoscale: cmdAutoscale, rollout: cmdRollout,
    patch: cmdPatch, policy: (x, a) => cmdPolicy(x, a, false), adm: (x, a) => { if (a.pos.shift() !== 'policy') { x.err('error: only "oc adm policy" is available to developers in this cluster'); return; } cmdPolicy(x, a, true); },
    auth: cmdAuth, 'start-build': cmdStartBuild, status: cmdStatus,
    version: (x) => x.out(`Client Version: 4.17.3\nKustomize Version: v5.0.4-0.20230601165947-6ce0bf390ce3\n${x.c.user ? 'Server Version: 4.17.3\nKubernetes Version: v1.30.5' : ''}`.trim()),
    edit: (x) => { x.err('error: no interactive editor in this training terminal.'); x.dim('Change resources with oc set env|image|probe|resources|volume, oc scale, oc patch.'); },
    apply: (x, a) => applyFile(x, a, 'apply'),
    label: cmdLabel, config: cmdConfig, 'cluster-info': cmdClusterInfo,
    explain: (x, a) => x.out(`KIND: ${a.pos[0] || '?'}\nDESCRIPTION:\n  See the OpenShift API reference. (Not modelled in this simulator — try oc describe or oc get -o yaml.)`),
    'api-resources': (x) => x.out(table([['NAME', 'SHORTNAMES', 'APIVERSION', 'KIND']].concat([['pods', 'po', 'v1', 'Pod'], ['services', 'svc', 'v1', 'Service'], ['configmaps', 'cm', 'v1', 'ConfigMap'], ['secrets', '', 'v1', 'Secret'], ['persistentvolumeclaims', 'pvc', 'v1', 'PersistentVolumeClaim'], ['events', 'ev', 'v1', 'Event'], ['deployments', 'deploy', 'apps/v1', 'Deployment'], ['replicasets', 'rs', 'apps/v1', 'ReplicaSet'], ['horizontalpodautoscalers', 'hpa', 'autoscaling/v2', 'HorizontalPodAutoscaler'], ['buildconfigs', 'bc', 'build.openshift.io/v1', 'BuildConfig'], ['builds', '', 'build.openshift.io/v1', 'Build'], ['imagestreams', 'is', 'image.openshift.io/v1', 'ImageStream'], ['routes', '', 'route.openshift.io/v1', 'Route'], ['rolebindings', '', 'rbac.authorization.k8s.io/v1', 'RoleBinding']])).join('\n')),
    help: (x, a) => { if (!a.pos[0] || !helpFor(x, a.pos[0])) ocHelp(x); },
  };

  function runOc(x, args, binName) {
    const sub = args[0];
    if (!sub || sub === '--help' || sub === '-h') { ocHelp(x); return; }
    const a = parseArgs(args.slice(1), ['apply', 'create', 'delete', 'replace'].includes(sub) ? ['f', 'filename'] : null);
    if (a.has('help', 'h') && OC[sub]) { if (!helpFor(x, sub)) ocHelp(x); return; }
    const fn = OC[sub];
    if (fn && x.c && x.c.user && x.c.online === false && !['config', 'help', 'version', 'logout', 'login'].includes(sub)) {
      x.err(`Unable to connect to the server: dial tcp ${x.c.api.replace(/^https:\/\//, '').replace(/:\d+$/, '')}:6443: i/o timeout`);
      x.dim('hint: this cluster is not answering. Check it from the hub (oc get managedclusters) or switch context.');
      x.emit('timeout', { cluster: x.c.name });
      return;
    }
    if (!fn) {
      x.err(`error: unknown command "${sub}" for "${binName}"`);
      const sugg = closest(sub, Object.keys(OC));
      if (sugg.length) x.out(`\nDid you mean this?\n\t${sugg[0]}\n`);
      x.dim(`Run '${binName} --help' for usage.`);
      return;
    }
    fn(x, a);
  }

  function runSegment(game, seg, x) {
    const tokens = tokenize(seg);
    const bin = tokens[0];
    const args = tokens.slice(1);
    switch (bin) {
      case 'oc': case 'kubectl': return runOc(x, args, bin);
      case 'curl': {
        const a = parseArgs(args);
        let url = a.pos[0];
        if (!url) { x.err("curl: try 'curl --help' or 'curl --manual' for more information"); return; }
        let r = S.http(game.W, url);
        const hops = [];
        if (r.status === 302 && a.has('L', 'location')) { hops.push(r); url = r.location; r = S.http(game.W, url); }
        const host = url.replace(/^https?:\/\//, '').split(/[/:]/)[0];
        if (r.err) { x.err(r.err); game.emit('curl', { url, host, status: 0, scheme: r.scheme }); return; }
        const reason = { 200: 'OK', 302: 'Found', 502: 'Bad Gateway', 503: 'Service Unavailable', 403: 'Forbidden' }[r.status];
        const head = (rr) => `HTTP/1.1 ${rr.status} ${{ 200: 'OK', 302: 'Found', 502: 'Bad Gateway', 503: 'Service Unavailable', 403: 'Forbidden' }[rr.status]}${rr.location ? '\nlocation: ' + rr.location : ''}\ncontent-type: text/html\nset-cookie: 1a2b3c…; path=/; HttpOnly${rr.tls ? '\nstrict-transport-security: max-age=31536000' : ''}`;
        if (a.has('I', 'head') || a.has('i', 'include') || a.has('v')) { for (const hp of hops) x.out(head(hp) + '\n', 'dim'); x.out(head(r), r.status === 200 ? 'ok' : r.status === 302 ? 'cmd' : 'err'); }
        if (!a.has('I', 'head')) {
          if (r.status === 302) x.dim(`(HTTP 302 ${reason}: redirected to ${r.location} - add -L to follow, or -I to see headers)`);
          else x.out(r.body.join('\n'), r.status === 200 ? undefined : 'err');
        }
        game.emit('curl', { url, host, status: r.status, location: r.location, body: (r.body || []).join('\n'), route: r.route, ns: r.ns, app: r.app, cluster: r.cluster, tls: r.tls, scheme: r.scheme, followed: hops.length > 0 });
        return;
      }
      case 'subctl': runSubctl(game, args, x); return;
      case 'ls': case 'cat': case 'rm': case 'cp': case 'mv': case 'edit': case 'vi': case 'vim': case 'nano': case 'code':
        fileCommand(game, bin, args, x); return;
      case 'echo': x.out(args.join(' ')); return;
      case 'clear': game.clear && game.clear(); return;
      case 'kubeadmin': case 'sudo': x.err(`${bin}: permission denied — this lab gives you a developer account, like most real users.`); return;
      case 'podman': case 'docker': x.err(`${bin}: not available in this terminal — on OpenShift, let the cluster build images (oc new-app, oc start-build).`); return;
      default: {
        if (game.gameCommand && game.gameCommand(bin, args, x)) return;
        x.err(`bash: ${bin}: command not found`);
        const sugg = closest(bin, ['oc', 'curl', 'kubectl', 'help', 'hint', 'clear']);
        if (sugg.length) x.dim(`did you mean: ${sugg[0]}?`);
      }
    }
  }

  function applyFilter(seg, lines, x) {
    const t = tokenize(seg);
    const cmd = t[0];
    if (cmd === 'grep') {
      const a = parseArgs(t.slice(1));
      const pat = a.pos[0] || '';
      const flagsI = a.has('i');
      const re = (() => { try { return new RegExp(pat, flagsI ? 'i' : ''); } catch { return { test: (s) => s.includes(pat) }; } })();
      return lines.filter((l) => (a.has('v') ? !re.test(l.t) : re.test(l.t)));
    }
    if (cmd === 'base64' && (t.includes('-d') || t.includes('--decode'))) {
      try { return [{ t: unb64(lines.map((l) => l.t).join('').trim()) }]; } catch { return [{ t: 'base64: invalid input', cls: 'err' }]; }
    }
    if (cmd === 'base64') return [{ t: b64(lines.map((l) => l.t).join('\n')) }];
    if (cmd === 'wc' && t.includes('-l')) return [{ t: String(lines.length) }];
    if (cmd === 'head' || cmd === 'tail') {
      const a = parseArgs(t.slice(1));
      const n = Number(a.get('n') || 10);
      return cmd === 'head' ? lines.slice(0, n) : lines.slice(-n);
    }
    if (cmd === 'less' || cmd === 'more' || cmd === 'cat') return lines;
    x.lines = lines;
    return lines.concat([{ t: `bash: ${cmd}: not available in this terminal (pipes support grep, base64 -d, wc -l, head, tail)`, cls: 'err' }]);
  }

  // Run one command line. Returns { lines, ask }.
  function run(game, raw) {
    const x = new Ctx(game);
    const line = raw.trim();
    if (!line || line.startsWith('#')) return x;
    const { segs, open } = splitPipes(line);
    if (open) { x.err(`bash: unexpected EOF while looking for matching \`${open}'`); return x; }
    // output redirection: CMD > file  /  CMD >> file
    let redirect = null;
    const last = segs[segs.length - 1];
    const rm = /^(.*?[^>])\s*(>>?)\s*([^\s>'"]+)\s*$/.exec(last);
    if (rm && !/['"][^'"]*>[^'"]*['"]/.test(last)) { segs[segs.length - 1] = rm[1].trim(); redirect = { append: rm[2] === '>>', file: rm[3] }; }
    try {
      runSegment(game, segs[0], x);
      let lines = x.lines;
      for (const seg of segs.slice(1)) lines = applyFilter(seg, lines, x);
      x.lines = lines;
      if (redirect && game.W) {
        const outText = lines.filter((l) => l.cls !== 'err').map((l) => l.t).join('\n') + '\n';
        game.W.files[redirect.file] = (redirect.append ? game.W.files[redirect.file] || '' : '') + outText;
        x.lines = lines.filter((l) => l.cls === 'err');
        game.emit('file-write', { file: redirect.file });
      }
    } catch (e) {
      x.err('simulator error: ' + e.message);
      if (typeof console !== 'undefined') console.error(e);
    }
    return x;
  }

  // Tab completion candidates for the partial command line
  function complete(game, line) {
    const toks = tokenize(line);
    if (/\s$/.test(line) || !line) toks.push('');
    const cur = toks[toks.length - 1];
    const c = game.c;
    const p = c.project && c.projects[c.project];
    let cands = [];
    const files = Object.keys((game.W && game.W.files) || {});
    if (toks.length === 1) cands = ['oc', 'curl', 'kubectl', 'help', 'hint', 'clear', 'echo', 'ls', 'cat', 'edit', 'subctl'];
    else if (['cat', 'edit', 'vi', 'vim', 'nano', 'rm', 'cp', 'mv'].includes(toks[0]) || ['-f', '--filename'].includes(toks[toks.length - 2])) cands = files;
    else if (toks[1] === 'config' && toks.length === 3) cands = ['get-contexts', 'use-context', 'current-context', 'view'];
    else if (toks[1] === 'config' && toks[2] === 'use-context' && toks.length === 4) cands = Object.values(game.W.clusters).filter((y) => y.user).map((y) => y.name);
    else if (toks[0] === 'subctl') cands = toks.length === 2 ? ['export', 'unexport', 'show', 'version'] : toks.length === 3 ? ['service', 'connections'] : [];
    else if ((toks[0] === 'oc' || toks[0] === 'kubectl') && toks.length === 2) cands = Object.keys(OC);
    else if (toks[0] === 'curl') cands = Object.values(game.W ? game.W.clusters : { c }).flatMap((cl) => Object.values(cl.projects).flatMap((pr) => Object.values(pr.routes).map((r) => (r.tls ? 'https://' : 'http://') + r.host)));
    else if (toks[1] === 'set' && toks.length === 3) cands = ['env', 'image', 'probe', 'resources', 'volume', 'route-backends', 'data'];
    else if (toks[1] === 'rollout' && toks.length === 3) cands = ['status', 'history', 'undo', 'restart'];
    else if (toks[1] === 'policy' && toks.length === 3) cands = ['add-role-to-user', 'remove-role-from-user', 'who-can'];
    else if (toks[1] === 'project' && toks.length === 3) cands = S.projectsOf(c, c.user);
    else if (p) {
      const kinds = ['pods', 'deployment', 'service', 'route', 'configmap', 'secret', 'pvc', 'hpa', 'bc', 'builds', 'events', 'endpoints', 'all'];
      const names = { pod: allPods(p).map((y) => y.name), deployment: Object.keys(p.deployments), service: Object.keys(p.services), svc: Object.keys(p.services), route: Object.keys(p.routes), configmap: Object.keys(p.configmaps), cm: Object.keys(p.configmaps), secret: Object.keys(p.secrets), pvc: Object.keys(p.pvcs), bc: Object.keys(p.bcs), build: Object.keys(p.builds), hpa: Object.keys(p.hpas) };
      for (const k of Object.values(G.CRD.K)) if (G.CRD.available(c, k)) { const nm = (k.ns ? G.CRD.list(c, k.res, p.name) : G.CRD.list(c, k.res)).map((o) => o.metadata.name); names[k.short[0]] = nm; kinds.push(k.short[0]); }
      names.namespace = Object.keys(c.projects);
      if (cur.includes('/')) {
        const [k] = cur.split('/');
        const key = Object.keys(names).find((n) => kindOf(n) === kindOf(k));
        cands = key ? names[key].map((n) => k + '/' + n) : [];
      } else {
        const prev = toks[toks.length - 2];
        const pk = kindOf(prev);
        const key = pk && Object.keys(names).find((n) => kindOf(n) === pk);
        if (key) cands = names[key];
        else cands = kinds.concat(names.pod, Object.keys(p.deployments).map((n) => 'deployment/' + n), Object.keys(p.services).map((n) => 'service/' + n));
      }
    }
    return { cur, cands: [...new Set(cands)].filter((y) => y.startsWith(cur)) };
  }

  G.OC = { run, complete, tokenize, parseArgs, HELP };
})(typeof window !== 'undefined' ? window : globalThis);
