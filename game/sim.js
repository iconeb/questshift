'use strict';
/*
 * Simulated OpenShift cluster. Nothing here talks to a real cluster:
 * it models projects, deployments, pods, services, routes, config, storage,
 * builds and RBAC closely enough to practise the oc CLI.
 * One simulation tick = 0.5 s of cluster time.
 */
(function (G) {
  const DOMAIN = 'apps.cluster.example.com';
  const API_URL = 'https://api.cluster.example.com:6443';
  const CONSOLE_URL = 'https://console-openshift-console.' + DOMAIN;
  const REGISTRY = 'image-registry.openshift-image-registry.svc:5000';
  const USERS = { developer: 'developer', alice: 'alice', bob: 'bob', admin: 'admin' };
  const NODES = ['worker-0', 'worker-1', 'worker-2'];
  const SAFE = 'bcdfghjklmnpqrstvwxz2456789';

  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const suffix = (n) => Array.from({ length: n }, () => pick(SAFE)).join('');
  const clone = (o) => JSON.parse(JSON.stringify(o));

  function fnv(s, salt) {
    let h = (2166136261 ^ salt) >>> 0;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h;
  }
  function tplHash(t) {
    const s = JSON.stringify(t);
    let o = '';
    for (let k = 0; k < 10; k++) o += SAFE[fnv(s, k * 7919 + 1) % SAFE.length];
    return o;
  }

  // ---- Container images known to the simulated registries ----
  const IMAGES = {
    'quay.io/northwind/frontend:v1': { app: 'frontend', version: '1.0.3', port: 8080, health: '/healthz', minMemMi: 96, age: '2 weeks' },
    'quay.io/northwind/frontend:v2': { app: 'frontend', version: '2.0.0', port: 8080, health: '/healthz', minMemMi: 96, broken: true, age: '2 days' },
    'quay.io/northwind/api:1.4': { app: 'api', version: '1.4.2', port: 8080, health: '/healthz', minMemMi: 64, age: '5 weeks' },
    'quay.io/northwind/checkout:2.0': { app: 'checkout', version: '2.0.1', port: 8080, health: '/healthz', minMemMi: 64, age: '3 weeks' },
    'registry.redhat.io/rhel9/postgresql-15:latest': { app: 'postgresql', version: '15.6', port: 5432, health: null, minMemMi: 128, age: '6 days' },
    'quay.io/northwind/storefront:3.0': { app: 'storefront', version: '3.0.2', port: 8080, health: '/healthz', minMemMi: 64, age: '4 days' },
    'quay.io/northwind/inventory:1.2': { app: 'inventory', version: '1.2.0', port: 8080, health: '/healthz', minMemMi: 64, age: '3 weeks' },
    'quay.io/northwind/payments:1.0': { app: 'payments', version: '1.0.7', port: 8080, health: '/healthz', minMemMi: 64, age: '2 months' },
    'registry.redhat.io/rhel9/support-tools:latest': { app: 'toolbox', version: '9.4', port: null, health: null, minMemMi: 16, age: '1 week' },
  };
  const REPOS = {
    'github.com/northwind/catalog': { lang: 'nodejs', app: 'catalog', commit: '9f2c1e7', msg: 'Add inventory endpoint' },
  };
  const BUILDERS = ['nodejs', 'python', 'java', 'ruby', 'php', 'golang', 'dotnet', 'perl', 'httpd'];
  const ROLE_VERBS = {
    view: ['get', 'list', 'watch'],
    edit: ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete'],
    admin: ['*'],
  };

  const repoKey = (u) => String(u).replace(/^https?:\/\//, '').replace(/^git@github\.com:/, 'github.com/').replace(/\.git$/, '').replace(/\/$/, '');

  function parseMem(v) {
    if (!v) return 0;
    const m = /^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|k|K|M|G)?$/.exec(String(v));
    if (!m) return NaN;
    const n = +m[1];
    return { Ki: n / 1024, Mi: n, Gi: n * 1024, Ti: n * 1048576, k: n / 1048.576, K: n / 1048.576, M: n / 1.048576, G: n * 953.674 }[m[2]] ?? n / 1048576;
  }
  function parseCpu(v) {
    if (!v) return 0;
    const m = /^(\d+(?:\.\d+)?)(m)?$/.exec(String(v));
    if (!m) return NaN;
    return m[2] ? +m[1] : +m[1] * 1000;
  }

  // ---- Cluster & objects ----
  // A cluster. name 'cluster' keeps the legacy single-cluster URLs (api.cluster.example.com / apps.cluster.example.com).
  function cluster(name = 'cluster', o = {}) {
    return {
      name, api: `https://api.${name}.example.com:6443`, domain: `apps.${name}.example.com`, online: true, version: o.version || '4.17.3',
      region: o.region || 'us-east-1', cloud: o.cloud || 'Amazon', admins: o.admins || [], crs: {},
      user: null, token: null, server: null, project: null, projects: {}, tick: 0, registry: {}, ipSeq: 11, ipSvc: 40,
    };
  }
  // A world (fleet) holds one or more clusters; W.current names the active oc context.
  function world(clusters, current) {
    const W = { clusters: {}, current: current || clusters[0].name, files: {}, tick: 0 };
    for (const c of clusters) W.clusters[c.name] = c;
    for (const c of clusters) Object.defineProperty(c, 'world', { value: W, enumerable: false, writable: true });
    return W;
  }
  const worldOf = (x) => (x && x.clusters ? x : world([x]));
  const clusterByApi = (W, url) => Object.values(W.clusters).find((c) => c.api === url) || null;

  function event(c, p, type, reason, obj, msg) {
    const last = p.events[p.events.length - 1];
    if (last && last.reason === reason && last.obj === obj && last.msg === msg) { last.count++; last.tick = c.tick; return; }
    p.events.push({ type, reason, obj, msg, tick: c.tick, count: 1 });
    if (p.events.length > 250) p.events.shift();
  }
  function podEvent(c, p, pod, type, reason, from, msg) {
    const last = pod.events[pod.events.length - 1];
    if (last && last.reason === reason && last.msg === msg) { last.count++; last.tick = c.tick; }
    else {
      pod.events.push({ type, reason, from, msg, tick: c.tick, first: c.tick, count: 1 });
      if (pod.events.length > 24) pod.events.shift();
    }
    event(c, p, type, reason, 'pod/' + pod.name, msg);
  }

  function mkProject(c, name, owner, display) {
    const p = {
      name, display: display || '', owner, created: c.tick,
      deployments: {}, services: {}, routes: {}, configmaps: {}, secrets: {}, pvcs: {}, hpas: {}, bcs: {}, builds: {}, imagestreams: {},
      rolebindings: [
        { name: 'admin', role: 'admin', subjects: [owner], created: c.tick },
        { name: 'system:deployers', role: 'system:deployer', subjects: ['system:serviceaccount:' + name + ':deployer'], system: true, created: c.tick },
        { name: 'system:image-builders', role: 'system:image-builder', subjects: ['system:serviceaccount:' + name + ':builder'], system: true, created: c.tick },
        { name: 'system:image-pullers', role: 'system:image-puller', subjects: ['system:serviceaccounts:' + name], system: true, created: c.tick },
      ],
      events: [], labels: { 'kubernetes.io/metadata.name': name }, crs: {},
    };
    p.configmaps['kube-root-ca.crt'] = { name: 'kube-root-ca.crt', data: { 'ca.crt': '-----BEGIN CERTIFICATE-----\nMIIDMjCCAhqgAwIBAgIIQ…\n-----END CERTIFICATE-----' }, system: true, created: c.tick };
    p.configmaps['openshift-service-ca.crt'] = { name: 'openshift-service-ca.crt', data: { 'service-ca.crt': '-----BEGIN CERTIFICATE-----\nMIIDUTCCAjmgAwIBAgII…\n-----END CERTIFICATE-----' }, system: true, created: c.tick };
    for (const sa of ['builder', 'default', 'deployer']) {
      const n = `${sa}-dockercfg-${suffix(5)}`;
      p.secrets[n] = { name: n, type: 'kubernetes.io/dockercfg', data: { '.dockercfg': '{"image-registry.openshift-image-registry.svc:5000":{"auth":"…"}}' }, system: true, created: c.tick };
    }
    c.projects[name] = p;
    return p;
  }

  function imageInfo(c, ref) {
    if (!ref) return null;
    const tagged = /:[^/]+$/.test(ref) ? ref : ref + ':latest';
    return IMAGES[tagged] || c.registry[tagged] || null;
  }
  function imageRepoKnown(c, ref) {
    const repo = ref.replace(/:[^/:]+$/, '');
    return Object.keys(IMAGES).concat(Object.keys(c.registry)).some((k) => k.replace(/:[^/:]+$/, '') === repo);
  }
  function pullError(c, ref) {
    const tagged = /:[^/]+$/.test(ref) ? ref : ref + ':latest';
    const repo = tagged.replace(/:[^/:]+$/, '');
    const tag = tagged.slice(repo.length + 1);
    if (imageRepoKnown(c, ref)) return `Failed to pull image "${tagged}": reading manifest ${tag} in ${repo}: manifest unknown`;
    return `Failed to pull image "${tagged}": initializing source docker://${tagged}: reading manifest ${tag} in ${repo}: name unknown: repository not found`;
  }

  function mkDeployment(c, p, name, image, o = {}) {
    const info = imageInfo(c, image);
    const d = {
      name, labels: { app: name }, replicas: o.replicas ?? 1, created: c.tick,
      template: { image, port: o.port || (info && info.port) || 8080, env: o.env ? clone(o.env) : {}, readiness: null, liveness: null, resources: {}, volumes: [], restartedAt: null },
      revision: 0, hash: null, history: [], pods: [],
    };
    p.deployments[name] = d;
    commit(c, p, d, o.cause || null);
    return d;
  }

  // Record a new pod template revision if the template changed. Returns true when a rollout starts.
  function commit(c, p, d, cause) {
    const h = tplHash(d.template);
    if (h === d.hash) return false;
    const prev = d.history.findIndex((x) => x.hash === h);
    if (prev >= 0) d.history.splice(prev, 1);
    d.revision = d.history.reduce((m, x) => Math.max(m, x.revision), 0) + 1;
    d.hash = h;
    d.history.push({ revision: d.revision, hash: h, template: clone(d.template), cause: cause || null, created: c.tick });
    if (d.history.length > 10) d.history.shift();
    event(c, p, 'Normal', 'ScalingReplicaSet', 'deployment/' + d.name, `Scaled up replica set ${d.name}-${h} to ${d.replicas}`);
    return true;
  }
  const tplFor = (d, hash) => { const h = d.history.find((x) => x.hash === hash); return h ? h.template : d.template; };

  function mkService(c, p, name, selector, port, targetPort) {
    const s = { name, selector, port, targetPort: targetPort || port, ip: `172.30.${Math.floor(rnd() * 250)}.${(c.ipSvc++ % 250) + 2}`, created: c.tick };
    p.services[name] = s;
    return s;
  }
  function mkRoute(c, p, name, service, o = {}) {
    const r = { name, service, host: o.host || `${name}-${p.name}.${c.domain}`, tls: o.tls || null, insecure: o.insecure || (o.tls ? 'None' : null), path: o.path || '', created: c.tick };
    p.routes[name] = r;
    return r;
  }
  function mkImageStream(c, p, name, tag, from) {
    p.imagestreams[name] = p.imagestreams[name] || { name, tags: {}, created: c.tick };
    p.imagestreams[name].tags[tag] = from;
  }
  function mkPvc(c, p, name, size, mode) {
    const pvc = { name, size: size || '1Gi', mode: mode || 'RWO', status: 'Bound', volume: 'pvc-' + suffix(8) + '-' + suffix(4) + '-' + suffix(4), sc: 'gp3-csi', created: c.tick, initialized: false };
    p.pvcs[name] = pvc;
    event(c, p, 'Normal', 'ProvisioningSucceeded', 'persistentvolumeclaim/' + name, `Successfully provisioned volume ${pvc.volume}`);
    return pvc;
  }

  // ---- RBAC ----
  function can(c, user, ns, verb, resource) {
    if (user && c.admins.includes(user)) return true;
    const p = c.projects[ns];
    if (!p || !user) return false;
    for (const rb of p.rolebindings) {
      if (!rb.subjects.includes(user)) continue;
      const verbs = ROLE_VERBS[rb.role] || [];
      if (verbs.includes('*')) return true;
      if (resource === 'rolebindings' && verb !== 'get' && verb !== 'list') continue;
      if (rb.role === 'view' && (resource === 'secrets' || resource === 'rolebindings')) continue;
      if (verbs.includes(verb)) return true;
    }
    return false;
  }
  const isMember = (c, user, ns) => !!c.projects[ns] && (c.admins.includes(user) || c.projects[ns].rolebindings.some((rb) => rb.subjects.includes(user) && ROLE_VERBS[rb.role]));
  const projectsOf = (c, user) => Object.keys(c.projects).filter((n) => isMember(c, user, n)).sort();

  // ---- Pods ----
  function mkPod(c, p, d) {
    const pod = {
      name: `${d.name}-${d.hash}-${suffix(5)}`, owner: d.name, hash: d.hash, status: 'ContainerCreating', ready: false,
      restarts: 0, t: 0, wait: 2 + Math.floor(rnd() * 3), logs: [], prevLogs: null, events: [], node: pick(NODES),
      ip: `10.128.${Math.floor(rnd() * 3) * 2}.${(c.ipSeq++ % 250) + 2}`, created: c.tick, started: null, lastState: null,
      probeFails: 0, crashIn: null, env: {},
    };
    podEvent(c, p, pod, 'Normal', 'Scheduled', 'default-scheduler', `Successfully assigned ${p.name}/${pod.name} to ${pod.node}`);
    return pod;
  }

  function resolveEnv(c, p, tpl) {
    const env = {};
    for (const [k, v] of Object.entries(tpl.env)) {
      if (typeof v === 'string') { env[k] = v; continue; }
      const obj = (v.ref === 'secret' ? p.secrets : p.configmaps)[v.name];
      if (!obj) return { error: `${v.ref} "${v.name}" not found` };
      if (!(v.key in obj.data)) return { error: `couldn't find key ${v.key} in ${v.ref === 'secret' ? 'Secret' : 'ConfigMap'} ${p.name}/${v.name}` };
      env[k] = obj.data[v.key];
    }
    return { env };
  }

  function findDbBackend(c, p, host) {
    const short = host.replace(new RegExp(`\\.${p.name}(\\.svc(\\.cluster\\.local)?)?$`), '');
    const svc = p.services[short];
    if (!svc || short.includes('.')) return { notFound: true };
    const eps = endpoints(c, p, svc);
    if (!eps.length) return { svc, refused: true };
    const pod = eps[0];
    const info = imageInfo(c, tplFor(p.deployments[pod.owner], pod.hash).image);
    if (!info || info.app !== 'postgresql') return { svc, refused: true };
    return { svc, pod };
  }

  function bootApi(c, p, env, img) {
    const head = [`northwind-api ${img.version} starting (node v20.11.1)`];
    const url = env.DATABASE_URL;
    if (!url) return { ok: false, logs: head.concat(['ERROR: environment variable DATABASE_URL is not set', '  expected format: postgresql://<host>:<port>/<database>', 'process exited with code 1']) };
    const m = /^postgres(?:ql)?:\/\/(?:[^@/]+@)?([a-z0-9.-]+)(?::(\d+))?\/([A-Za-z0-9_]+)$/.exec(url);
    if (!m) return { ok: false, logs: head.concat([`ERROR: invalid DATABASE_URL "${url}"`, '  expected format: postgresql://<host>:<port>/<database>', 'process exited with code 1']) };
    const [, host, port = '5432', db] = m;
    head.push(`connecting to postgresql://${host}:${port}/${db} ...`);
    const be = findDbBackend(c, p, host);
    if (be.notFound) return { ok: false, logs: head.concat([`Error: getaddrinfo ENOTFOUND ${host}`, '    at GetAddrInfoReqWrap.onlookup [as oncomplete] (node:dns:107:26)', 'process exited with code 1']) };
    if (be.refused || Number(port) !== be.svc.port) return { ok: false, logs: head.concat([`Error: connect ECONNREFUSED ${be.svc.ip}:${port}`, 'process exited with code 1']) };
    const dbTpl = tplFor(p.deployments[be.pod.owner], be.pod.hash);
    const dbName = (resolveEnv(c, p, dbTpl).env || {}).POSTGRESQL_DATABASE;
    if (db !== dbName) return { ok: false, logs: head.concat([`error: database "${db}" does not exist`, 'process exited with code 1']) };
    return { ok: true, logs: head.concat(['connected, schema version 12', 'health check endpoint: GET /healthz', 'listening on :8080']) };
  }

  function boot(c, p, d, tpl, img, env) {
    const mem = parseMem(tpl.resources.limits && tpl.resources.limits.memory);
    if (mem && mem < img.minMemMi) return { ok: false, oom: true, logs: [`[info] starting ${img.app} ${img.version}`, '[info] loading assets into memory…'] };
    switch (img.app) {
      case 'frontend': {
        const L = [`> northwind-frontend@${img.version} start`, '> node server.js'];
        if (img.broken) return { ok: false, logs: L.concat(['/opt/app-root/src/server.js:88', '    const theme = config.ui.theme;', '                            ^', "TypeError: Cannot read properties of undefined (reading 'theme')", '    at renderHeader (/opt/app-root/src/server.js:88:29)', '    at Object.<anonymous> (/opt/app-root/src/server.js:141:1)', 'Node.js v20.11.1'] ) };
        L.push(`[info] theme=${env.THEME || 'light'}`);
        L.push(env.API_KEY ? `[info] partner API key loaded (…${String(env.API_KEY).slice(-4)})` : '[warn] API_KEY not set - partner widgets disabled');
        L.push('[info] health check endpoint: GET /healthz', '[info] listening on 0.0.0.0:8080');
        return { ok: true, logs: L };
      }
      case 'api': return bootApi(c, p, env, img);
      case 'checkout': {
        const L = [`checkout ${img.version} booting`];
        if (!env.PAYMENT_TOKEN) return { ok: false, logs: L.concat(['FATAL: PAYMENT_TOKEN missing in environment', 'exit status 1']) };
        return { ok: true, logs: L.concat(['payment gateway handshake OK', 'health check endpoint: GET /healthz', 'listening on :8080']) };
      }
      case 'postgresql': {
        if (!env.POSTGRESQL_ADMIN_PASSWORD && !(env.POSTGRESQL_USER && env.POSTGRESQL_PASSWORD && env.POSTGRESQL_DATABASE)) {
          return { ok: false, logs: ['You must either specify the following environment variables:', '  POSTGRESQL_USER', '  POSTGRESQL_PASSWORD', '  POSTGRESQL_DATABASE', 'Or the following environment variable:', '  POSTGRESQL_ADMIN_PASSWORD', 'For more information, see https://github.com/sclorg/postgresql-container'] };
        }
        const vol = tpl.volumes.find((v) => v.mountPath.replace(/\/$/, '') === '/var/lib/pgsql/data');
        const pvc = vol && vol.type === 'pvc' ? p.pvcs[vol.claim] : null;
        const L = ['---> Running PostgreSQL ' + img.version + ' with data directory /var/lib/pgsql/data'];
        if (pvc && pvc.initialized) L.push('---> Existing database found on persistent volume, skipping initdb', `LOG:  database "${env.POSTGRESQL_DATABASE}" restored: 18421 orders`);
        else {
          L.push('---> Initializing empty database cluster (initdb)…', `---> Creating database "${env.POSTGRESQL_DATABASE || 'postgres'}"`);
          if (pvc) pvc.initialized = true;
        }
        if (!vol) L.push('WARNING: nothing is mounted at /var/lib/pgsql/data - data lives in the container layer and is lost when the pod is deleted');
        else if (vol.type !== 'pvc') L.push(`WARNING: /var/lib/pgsql/data is an ${vol.type} volume - data is lost when the pod is deleted`);
        L.push('LOG:  database system is ready to accept connections');
        return { ok: true, logs: L };
      }
      case 'catalog':
        return { ok: true, logs: ['> catalog@0.3.0 start', '> node index.js', 'catalog: loaded 2 products', 'health check endpoint: GET /healthz', 'catalog listening on :8080'] };
    }
    return { ok: true, logs: ['started'] };
  }

  function start(c, p, d, pod) {
    const tpl = tplFor(d, pod.hash);
    pod.t = 0;
    const img = imageInfo(c, tpl.image);
    if (!img) {
      pod.status = 'ErrImagePull';
      podEvent(c, p, pod, 'Normal', 'Pulling', 'kubelet', `Pulling image "${tpl.image}"`);
      podEvent(c, p, pod, 'Warning', 'Failed', 'kubelet', pullError(c, tpl.image));
      return;
    }
    for (const v of tpl.volumes) {
      if (v.type === 'pvc' && !p.pvcs[v.claim]) {
        pod.status = 'Pending';
        podEvent(c, p, pod, 'Warning', 'FailedScheduling', 'default-scheduler', `0/3 nodes are available: persistentvolumeclaim "${v.claim}" not found. preemption: 0/3 nodes are available.`);
        return;
      }
    }
    const r = resolveEnv(c, p, tpl);
    if (r.error) {
      pod.status = 'CreateContainerConfigError';
      podEvent(c, p, pod, 'Warning', 'Failed', 'kubelet', 'Error: ' + r.error);
      return;
    }
    if (pod.logs.length) pod.prevLogs = pod.logs;
    if (pod.started === null) podEvent(c, p, pod, 'Normal', 'Pulled', 'kubelet', `Successfully pulled image "${tpl.image}"`);
    podEvent(c, p, pod, 'Normal', 'Created', 'kubelet', `Created container ${d.name}`);
    podEvent(c, p, pod, 'Normal', 'Started', 'kubelet', `Started container ${d.name}`);
    const res = boot(c, p, d, tpl, img, r.env);
    pod.started = c.tick;
    pod.env = r.env;
    pod.logs = res.logs;
    pod.status = 'Running';
    pod.probeFails = 0;
    pod.ready = res.ok && !tpl.readiness;
    pod.crashIn = res.ok ? null : 1;
    pod.oom = !!res.oom;
  }

  const ticks = (sec) => Math.max(1, Math.ceil((sec || 0) / 2));
  function probeResult(pr, img, pod) {
    if (!img) return 'image missing';
    if (pr.type === 'tcp') return Number(pr.port) === img.port ? null : `dial tcp ${pod.ip}:${pr.port}: connect: connection refused`;
    if (Number(pr.port) !== img.port) return `Get "http://${pod.ip}:${pr.port}${pr.path}": dial tcp ${pod.ip}:${pr.port}: connect: connection refused`;
    if (!img.health) return `Get "http://${pod.ip}:${pr.port}${pr.path}": net/http: HTTP/1.x transport connection broken: malformed HTTP response`;
    return pr.path === img.health ? null : 'HTTP probe failed with statuscode: 404';
  }

  function crash(c, p, d, pod, reason) {
    pod.lastState = { reason, exitCode: reason === 'OOMKilled' || reason === 'Liveness' ? 137 : 1, at: c.tick };
    if (reason === 'Liveness') pod.lastState.reason = 'Error';
    pod.status = reason === 'OOMKilled' ? 'OOMKilled' : 'Error';
    pod.ready = false;
    pod.crashIn = null;
    pod.t = 0;
  }

  function stepPod(c, p, d, pod) {
    pod.t++;
    const tpl = tplFor(d, pod.hash);
    switch (pod.status) {
      case 'Terminating': if (pod.t >= 2) pod.gone = true; return;
      case 'ContainerCreating': if (pod.t >= pod.wait) start(c, p, d, pod); return;
      case 'ErrImagePull': if (pod.t >= 2) { pod.status = 'ImagePullBackOff'; pod.t = 0; podEvent(c, p, pod, 'Normal', 'BackOff', 'kubelet', `Back-off pulling image "${tpl.image}"`); } return;
      case 'ImagePullBackOff': if (pod.t >= 6) start(c, p, d, pod); return;
      case 'CreateContainerConfigError': case 'Pending': if (pod.t >= 2) start(c, p, d, pod); return;
      case 'Error': case 'OOMKilled':
        if (pod.t >= 1) { pod.status = 'CrashLoopBackOff'; pod.t = 0; podEvent(c, p, pod, 'Warning', 'BackOff', 'kubelet', `Back-off restarting failed container ${d.name} in pod ${pod.name}`); }
        return;
      case 'CrashLoopBackOff':
        if (pod.t >= Math.min(4 + pod.restarts * 2, 12)) { pod.restarts++; start(c, p, d, pod); }
        return;
      case 'Running': {
        if (pod.crashIn !== null) { if (pod.t >= pod.crashIn) crash(c, p, d, pod, pod.oom ? 'OOMKilled' : 'Error'); return; }
        const img = imageInfo(c, tpl.image);
        if (tpl.readiness && !pod.ready && pod.t >= ticks(tpl.readiness.delay)) {
          const err = probeResult(tpl.readiness, img, pod);
          if (!err) pod.ready = true;
          else if (pod.t % 2 === 0) podEvent(c, p, pod, 'Warning', 'Unhealthy', 'kubelet', 'Readiness probe failed: ' + err);
        }
        if (tpl.liveness && pod.t >= ticks(tpl.liveness.delay) && pod.t % 2 === 0) {
          const err = probeResult(tpl.liveness, img, pod);
          if (err) {
            pod.probeFails++;
            podEvent(c, p, pod, 'Warning', 'Unhealthy', 'kubelet', 'Liveness probe failed: ' + err);
            if (pod.probeFails >= 3) {
              podEvent(c, p, pod, 'Normal', 'Killing', 'kubelet', `Container ${d.name} failed liveness probe, will be restarted`);
              crash(c, p, d, pod, 'Liveness');
            }
          } else pod.probeFails = 0;
        }
      }
    }
  }

  function terminate(c, p, pod) {
    if (pod.status === 'Terminating') return;
    pod.status = 'Terminating'; pod.ready = false; pod.t = 0;
    event(c, p, 'Normal', 'Killing', 'pod/' + pod.name, `Stopping container ${pod.owner}`);
  }
  const live = (d) => d.pods.filter((x) => x.status !== 'Terminating' && !x.gone);
  const readyCount = (d) => live(d).filter((x) => x.ready).length;
  const rolloutComplete = (d) => { const l = live(d); return l.length === d.replicas && l.every((x) => x.hash === d.hash && x.ready); };

  function hpaFor(p, d) { return Object.values(p.hpas).find((h) => h.target === d.name); }

  function reconcile(c, p, d) {
    const hpa = hpaFor(p, d);
    if (hpa) {
      const want = Math.min(hpa.max, Math.max(hpa.min, d.replicas));
      if (want !== d.replicas) {
        event(c, p, 'Normal', 'SuccessfulRescale', 'horizontalpodautoscaler/' + hpa.name, `New size: ${want}; reason: ${want > d.replicas ? 'Current number of replicas below Spec.MinReplicas' : 'Current number of replicas above Spec.MaxReplicas'}`);
        d.replicas = want;
      }
    }
    const l = live(d);
    const cur = l.filter((x) => x.hash === d.hash);
    const old = l.filter((x) => x.hash !== d.hash);
    while (cur.length < d.replicas) { const pod = mkPod(c, p, d); d.pods.push(pod); cur.push(pod); }
    if (cur.length > d.replicas) {
      cur.sort((a, b) => (a.ready - b.ready) || (b.created - a.created));
      cur.splice(0, cur.length - d.replicas).forEach((x) => terminate(c, p, x));
    }
    const readyCur = cur.filter((x) => x.ready).length;
    const keepOld = Math.max(0, d.replicas - readyCur);
    old.sort((a, b) => (a.ready - b.ready) || (b.created - a.created));
    if (old.length > keepOld) old.slice(0, old.length - keepOld).forEach((x) => terminate(c, p, x));
    d.pods = d.pods.filter((x) => !x.gone);
  }

  function endpoints(c, p, svc) {
    const out = [];
    for (const d of Object.values(p.deployments)) {
      if (d.labels.app !== svc.selector) continue;
      for (const pod of d.pods) if (pod.status === 'Running' && pod.ready) out.push(pod);
    }
    return out;
  }

  // ---- Builds (Source-to-Image) ----
  function mkBuildConfig(c, p, name, builder, repo) {
    const bc = { name, builder, repo, lang: (REPOS[repoKey(repo)] || {}).lang || null, last: 0, created: c.tick };
    p.bcs[name] = bc;
    return bc;
  }
  function buildLog(c, p, bc, n) {
    const info = REPOS[repoKey(bc.repo)] || {};
    const out = `${REGISTRY}/${p.name}/${bc.name}`;
    const L = [`Cloning "${bc.repo}" ...`, `\tCommit:\t${info.commit || '0000000'} (${info.msg || 'initial'})`, '\tAuthor:\tNorthwind Dev <dev@northwind.example>',
      `STEP 1/9: FROM ${REGISTRY}/openshift/${bc.builder}@sha256:6b1c…`, 'STEP 2/9: LABEL "io.openshift.build.image"=… "io.openshift.build.source-location"=…',
      'STEP 3/9: USER root', 'STEP 4/9: COPY upload/src /tmp/src', 'STEP 5/9: RUN chown -R 1001:0 /tmp/src', 'STEP 6/9: USER 1001', 'STEP 7/9: RUN /usr/libexec/s2i/assemble'];
    if (bc.builder !== bc.lang) {
      const why = {
        python: "ERROR: Could not open requirements file: [Errno 2] No such file or directory: 'requirements.txt'",
        java: '[ERROR] The goal you specified requires a project to execute but there is no POM in this directory (/tmp/src).',
        ruby: 'Could not locate Gemfile',
        php: 'Composer could not find a composer.json file in /tmp/src',
        golang: 'go: go.mod file not found in current directory or any parent directory',
      }[bc.builder] || `assemble: no ${bc.builder} project found in /tmp/src (found package.json)`;
      return { ok: false, lines: L.concat(['---> Installing application source ...', why, 'error: build error: error building at STEP "RUN /usr/libexec/s2i/assemble": exit status 1']) };
    }
    return {
      ok: true,
      lines: L.concat(['---> Installing application source ...', '---> Installing all dependencies', 'added 112 packages, and audited 113 packages in 6s', 'found 0 vulnerabilities',
        '---> Building in production mode', '---> Pruning the development dependencies', 'STEP 8/9: CMD /usr/libexec/s2i/run',
        `STEP 9/9: COMMIT temp.builder.openshift.io/${p.name}/${bc.name}-${n}:${suffix(8)}`, `Pushing image ${out}:latest ...`,
        `Successfully pushed ${out}@sha256:${suffix(12)}…`, 'Push successful']),
    };
  }
  function startBuild(c, p, bc) {
    const n = ++bc.last;
    const b = { name: `${bc.name}-${n}`, bc: bc.name, n, phase: 'New', t: 0, shown: 0, created: c.tick, started: null, done: null, ...buildLog(c, p, bc, n) };
    p.builds[b.name] = b;
    event(c, p, 'Normal', 'BuildStarted', 'build/' + b.name, `Build ${p.name}/${b.name} is now running`);
    return b;
  }
  function finishBuild(c, p, b) {
    b.shown = b.lines.length;
    b.done = c.tick;
    if (!b.started) b.started = c.tick;
    if (!b.ok) { b.phase = 'Failed'; event(c, p, 'Warning', 'BuildFailed', 'build/' + b.name, `Build ${p.name}/${b.name} failed`); return; }
    b.phase = 'Complete';
    const ref = `${REGISTRY}/${p.name}/${b.bc}:latest`;
    c.registry[ref] = { app: (REPOS[repoKey(p.bcs[b.bc].repo)] || {}).app || b.bc, version: '0.3.0', port: 8080, health: '/healthz', minMemMi: 64, age: 'seconds' };
    mkImageStream(c, p, b.bc, 'latest', ref);
    event(c, p, 'Normal', 'BuildCompleted', 'build/' + b.name, `Build ${p.name}/${b.name} completed`);
    for (const d of Object.values(p.deployments)) {
      if (d.template.image !== ref) continue;
      for (const pod of d.pods) if (pod.status === 'ImagePullBackOff' || pod.status === 'ErrImagePull') { pod.status = 'ImagePullBackOff'; pod.t = 99; }
    }
  }
  function stepBuild(c, p, b) {
    b.t++;
    if (b.phase === 'New' && b.t >= 1) { b.phase = 'Pending'; b.t = 0; }
    else if (b.phase === 'Pending' && b.t >= 2) { b.phase = 'Running'; b.t = 0; b.started = c.tick; }
    else if (b.phase === 'Running') {
      b.shown = Math.min(b.lines.length, b.shown + 2);
      if (b.shown >= b.lines.length) finishBuild(c, p, b);
    }
  }

  // ---- HTTP through the router ----
  const NOT_AVAILABLE = ['<html><body>', '<h1>Application is not available</h1>', '<p>The application is currently not serving requests at this endpoint. It may not have been started or is still starting.</p>', '</body></html>'];
  const clustersOf = (x) => (x && x.clusters ? Object.values(x.clusters) : x && x.world ? Object.values(x.world.clusters) : [x]);
  function routeByHost(x, host) {
    for (const c of clustersOf(x)) for (const p of Object.values(c.projects)) for (const r of Object.values(p.routes)) if (r.host === host) return { c, p, r };
    return null;
  }
  const BAD_GATEWAY = ['<html><body><h1>502 Bad Gateway</h1><p>The server returned an invalid or incomplete response.</p></body></html>'];
  // HTTP request from outside the cluster(s), through the OpenShift router.
  function http(x, url) {
    const m = /^(?:(https?):\/\/)?([^/:\s]+)(?::(\d+))?(\/[^\s]*)?$/.exec(url || '');
    if (!m) return { err: 'curl: (3) URL rejected: Malformed input to a URL function' };
    const scheme = m[1] || 'http', host = m[2], path = m[4] || '/';
    const hit = routeByHost(x, host);
    if (!hit) {
      for (const c of clustersOf(x)) {
        if (host === c.api.replace(/^https:\/\//, '').replace(/:\d+$/, '')) return { status: 403, body: ['{"kind":"Status","status":"Failure","message":"forbidden: User \\"system:anonymous\\" cannot get path \\"' + path + '\\"","code":403}'] };
        if (host.endsWith('.' + c.domain)) return c.online ? { status: 503, body: NOT_AVAILABLE } : { err: `curl: (28) Failed to connect to ${host} port ${scheme === 'https' ? 443 : 80} after 30001 ms: Timeout was reached` };
      }
      return { err: `curl: (6) Could not resolve host: ${host}` };
    }
    const { c, p, r } = hit;
    const base0 = { route: r.name, ns: p.name, cluster: c.name, tls: r.tls, scheme };
    if (!c.online) return { ...base0, err: `curl: (28) Failed to connect to ${host} port ${scheme === 'https' ? 443 : 80} after 30001 ms: Timeout was reached` };
    if (r.tls && scheme === 'http') {
      if (r.insecure === 'Redirect') return { ...base0, status: 302, location: `https://${host}${path}`, body: [] };
      if (r.insecure !== 'Allow') return { ...base0, status: 503, body: NOT_AVAILABLE };
    }
    const svc = p.services[r.service];
    let eps = svc ? endpoints(c, p, svc) : [];
    if (G.Net && eps.length) eps = eps.filter((pod) => G.Net.allows(c, p, pod, G.Net.ROUTER, tplFor(p.deployments[pod.owner], pod.hash).port));
    if (!eps.length) return { ...base0, status: 503, body: NOT_AVAILABLE };
    const pod = eps[c.tick % eps.length];
    const img = imageInfo(c, tplFor(p.deployments[pod.owner], pod.hash).image);
    if (svc.targetPort !== img.port || !img.health) return { ...base0, status: 502, body: BAD_GATEWAY };
    return { ...base0, status: 200, pod: pod.name, app: img.app, body: appBody(c, p, pod, img, path) };
  }

  // What an app answers on an HTTP path. Some apps call other services, so the answer depends on the network.
  function appBody(c, p, pod, img, path) {
    if (path === img.health) return ['ok'];
    const e = pod.env || {};
    const call = (url) => (G.Net ? G.Net.connect(c, p, pod, url) : { err: 'network unavailable' });
    switch (img.app) {
      case 'frontend':
        return ['<!doctype html>', '<title>Northwind Shop</title>', `<body class="theme-${e.THEME || 'light'}">`, '  <h1>Northwind Shop</h1>',
          `  <!-- version ${img.version} | theme: ${e.THEME || 'light'} | partner widgets: ${e.API_KEY ? 'enabled' : 'disabled'} | served by ${pod.name} -->`, '</body>'];
      case 'api': return [`{"service":"northwind-api","version":"${img.version}","db":"connected","pod":"${pod.name}"}`];
      case 'checkout': {
        const gw = e.PAYMENT_GATEWAY || 'https://payments.example.com/v1/health';
        const r = call(gw);
        const why = String(r.err || r.status).replace(/"/g, "'");
        return [`{"service":"checkout","status":"${r.status === 200 ? 'ready' : 'degraded'}","payment_gateway":"${r.status === 200 ? 'reachable' : 'unreachable: ' + why}","pod":"${pod.name}"}`];
      }
      case 'catalog': return ['{"items":[{"sku":"NW-001","name":"Trail mug"},{"sku":"NW-002","name":"Canvas tote"}]}'];
      case 'inventory': return [`{"service":"inventory","cluster":"${c.name}","sku_count":42}`];
      case 'payments': return [`{"service":"payments","status":"ok","cluster":"${c.name}"}`];
      case 'storefront': {
        let inv;
        if (!e.INVENTORY_URL) inv = 'not configured (INVENTORY_URL is empty)';
        else {
          const r = call(e.INVENTORY_URL);
          inv = r.status === 200 && /sku_count/.test((r.body || []).join('')) ? `42 items in stock (from ${JSON.parse(r.body.join('')).cluster})` : `unavailable - ${r.err || 'HTTP ' + r.status}`;
        }
        return ['<!doctype html>', '<title>Northwind Storefront</title>', '  <h1>Northwind Storefront</h1>', `  <!-- storefront ${img.version} | cluster: ${c.name} | inventory: ${inv} | served by ${pod.name} -->`];
      }
    }
    return ['ok'];
  }

  // ---- Clock ----
  function tickCluster(c) {
    c.tick++;
    if (!c.online) return;
    for (const p of Object.values(c.projects)) {
      for (const b of Object.values(p.builds)) if (b.phase !== 'Complete' && b.phase !== 'Failed') stepBuild(c, p, b);
      for (const d of Object.values(p.deployments)) {
        for (const pod of d.pods) stepPod(c, p, d, pod);
        reconcile(c, p, d);
      }
    }
  }
  function tick(x) {
    if (!x.clusters) return tickCluster(x);
    x.tick++;
    for (const c of Object.values(x.clusters)) tickCluster(c);
    if (G.Fleet) G.Fleet.reconcile(x);
  }
  function settle(x, n) { for (let i = 0; i < (n || 30); i++) tick(x); }

  function age(c, created) {
    const s = Math.max(0, Math.floor((c.tick - created) / 2));
    if (s < 120) return s + 's';
    const m = Math.floor(s / 60);
    if (m < 10) return `${m}m${s % 60}s`;
    if (m < 180) return m + 'm';
    return Math.floor(m / 60) + 'h';
  }

  G.Sim = {
    DOMAIN, API_URL, CONSOLE_URL, REGISTRY, USERS, IMAGES, REPOS, BUILDERS, ROLE_VERBS, NOT_AVAILABLE,
    cluster, world, worldOf, clusterByApi, clustersOf, appBody, mkProject, mkDeployment, mkService, mkRoute, mkPvc, mkImageStream, mkBuildConfig, startBuild, finishBuild, commit, tplFor,
    imageInfo, resolveEnv, can, isMember, projectsOf, live, readyCount, rolloutComplete, hpaFor, endpoints, terminate, http, routeByHost,
    tick, settle, age, suffix, clone, parseMem, parseCpu, repoKey, event, reconcile,
  };
})(typeof window !== 'undefined' ? window : globalThis);
