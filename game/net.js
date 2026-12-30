'use strict';
/*
 * In-cluster networking for the simulator: service DNS, endpoints, NetworkPolicy (ingress),
 * EgressFirewall (OVN-Kubernetes) and Submariner cross-cluster services (*.svc.clusterset.local).
 * Network failures look like real curl errors: NXDOMAIN, connection refused, or a silent drop (timeout).
 */
(function (G) {
  const S = G.Sim;

  // Traffic from the default IngressController (router) originates in openshift-ingress.
  const ROUTER = {
    ns: 'openshift-ingress',
    nsLabels: { 'kubernetes.io/metadata.name': 'openshift-ingress', 'policy-group.network.openshift.io/ingress': '' },
    labels: { 'ingresscontroller.operator.openshift.io/deployment-ingresscontroller': 'default' },
    ip: '10.0.1.20',
  };
  const EXTERNAL = {
    'payments.example.com': { ip: '203.0.113.10', body: ['{"gateway":"ok"}'] },
    'api.github.com': { ip: '140.82.112.6', body: ['{"current_user_url":"https://api.github.com/user"}'] },
    'registry.npmjs.org': { ip: '104.16.24.35', body: ['{"db_name":"registry"}'] },
    'exfil.badactor.example.net': { ip: '198.51.100.66', body: ['thanks for the data :)'] },
    'updates.northwind.example.com': { ip: '192.0.2.44', body: ['{"latest":"3.0.2"}'] },
  };

  // ---- label selectors ----
  function selMatch(sel, labels) {
    if (!sel) return false;
    labels = labels || {};
    for (const [k, v] of Object.entries(sel.matchLabels || {})) if (String(labels[k]) !== String(v ?? '')) return false;
    for (const ex of sel.matchExpressions || []) {
      const has = Object.prototype.hasOwnProperty.call(labels, ex.key);
      const vals = (ex.values || []).map(String);
      switch (ex.operator) {
        case 'In': if (!has || !vals.includes(String(labels[ex.key]))) return false; break;
        case 'NotIn': if (has && vals.includes(String(labels[ex.key]))) return false; break;
        case 'Exists': if (!has) return false; break;
        case 'DoesNotExist': if (has) return false; break;
        default: return false;
      }
    }
    return true;
  }
  const podLabels = (p, pod) => ({ ...(p.deployments[pod.owner] || {}).labels, ...(pod.labels || {}), 'pod-template-hash': pod.hash });
  const sourceOf = (c, p, pod) => ({ ns: p.name, nsLabels: p.labels, labels: podLabels(p, pod), ip: pod.ip, cluster: c.name });

  function ipToInt(ip) { return ip.split('.').reduce((a, o) => (a << 8) + Number(o), 0) >>> 0; }
  function inCidr(ip, cidr) {
    const [base, bits] = String(cidr).split('/');
    if (!ip || !base) return false;
    const n = Number(bits ?? 32);
    const mask = n === 0 ? 0 : (~0 << (32 - n)) >>> 0;
    return (ipToInt(ip) & mask) === (ipToInt(base) & mask);
  }

  // ---- NetworkPolicy (ingress only) ----
  const policies = (p) => Object.values((p.crs && p.crs.networkpolicies) || {});
  function peerMatch(peer, src, p) {
    if (peer.ipBlock) return !!src.ip && inCidr(src.ip, peer.ipBlock.cidr) && !(peer.ipBlock.except || []).some((x) => inCidr(src.ip, x));
    if (src.remote) return false; // Submariner traffic keeps a remote pod IP; label selectors cannot match it
    const nsOk = peer.namespaceSelector ? selMatch(peer.namespaceSelector, src.nsLabels) : src.ns === p.name;
    const podOk = peer.podSelector ? selMatch(peer.podSelector, src.labels) : true;
    return nsOk && podOk;
  }
  function portMatch(pt, port) { return pt.port === undefined || pt.port === null || Number(pt.port) === Number(port) || (pt.port === 'http' && Number(port) === 8080); }
  function allows(c, p, pod, src, port) {
    const labels = podLabels(p, pod);
    const pols = policies(p).filter((np) => {
      const types = (np.spec && np.spec.policyTypes) || ['Ingress'];
      return types.includes('Ingress') && selMatch(np.spec.podSelector || {}, labels);
    });
    if (!pols.length) return true;
    for (const np of pols) {
      for (const rule of np.spec.ingress || []) {
        const portsOk = !rule.ports || !rule.ports.length || rule.ports.some((pt) => portMatch(pt, port));
        const fromOk = !rule.from || !rule.from.length || rule.from.some((peer) => peerMatch(peer, src, p));
        if (portsOk && fromOk) return true;
      }
    }
    return false;
  }

  // ---- EgressFirewall ----
  function egressAllowed(p, host, ip) {
    const fw = p.crs && p.crs.egressfirewalls && p.crs.egressfirewalls.default;
    if (!fw) return true;
    for (const rule of fw.spec.egress || []) {
      const to = rule.to || {};
      const hit = (to.dnsName && (to.dnsName === host || (to.dnsName.startsWith('*.') && host.endsWith(to.dnsName.slice(1))))) || (to.cidrSelector && inCidr(ip, to.cidrSelector));
      if (hit) return rule.type === 'Allow';
    }
    return true;
  }

  // ---- connections from a pod ----
  const timeout = (host, port) => ({ err: `curl: (28) Failed to connect to ${host} port ${port} after 5001 ms: Timeout was reached` });
  const refused = (host, port) => ({ err: `curl: (7) Failed to connect to ${host} port ${port} after 2 ms: Couldn't connect to server` });

  function toService(c, p, svc, port, src, host, path) {
    if (Number(port) !== Number(svc.port)) return timeout(host, port);
    const eps = S.endpoints(c, p, svc);
    if (!eps.length) return refused(host, port);
    const pod = eps[c.tick % eps.length];
    const tpl = S.tplFor(p.deployments[pod.owner], pod.hash);
    const img = S.imageInfo(c, tpl.image);
    if (!allows(c, p, pod, src, svc.targetPort)) return timeout(host, port);
    if (!img || svc.targetPort !== img.port) return refused(host, port);
    if (!img.health) return { err: 'curl: (1) Received HTTP/0.9 when not allowed' };
    return { status: 200, body: S.appBody(c, p, pod, img, path), cluster: c.name, ns: p.name, pod: pod.name, app: img.app };
  }

  function sameClusterSet(W, a, b) {
    const hub = Object.values(W.clusters).find((x) => x.crs && x.crs.managedclusters);
    if (!hub) return false;
    const mc = hub.crs.managedclusters;
    const set = (n) => mc[n] && mc[n].metadata.labels && mc[n].metadata.labels['cluster.open-cluster-management.io/clusterset'];
    const addon = (n) => hub.projects[n] && hub.projects[n].crs.managedclusteraddons && hub.projects[n].crs.managedclusteraddons.submariner;
    return !!set(a) && set(a) === set(b) && !!addon(a) && !!addon(b);
  }

  // Resolve and call a URL from inside pod (c, p, pod). Returns { status, body } or { err }.
  function connect(c, p, pod, url) {
    const m = /^(?:(https?):\/\/)?([^/:\s]+)(?::(\d+))?(\/[^\s]*)?$/.exec(url || '');
    if (!m) return { err: 'curl: (3) URL rejected: Malformed input to a URL function' };
    const scheme = m[1] || 'http', host = m[2].toLowerCase(), path = m[4] || '/';
    const port = Number(m[3] || (scheme === 'https' ? 443 : 80));
    const src = sourceOf(c, p, pod);
    const W = c.world;
    // Cross-cluster (Submariner Lighthouse DNS)
    let mm = /^([a-z0-9-]+)\.([a-z0-9-]+)\.svc\.clusterset\.local$/.exec(host);
    if (mm) {
      const [, svcName, ns] = mm;
      if (!W) return { err: `curl: (6) Could not resolve host: ${host}` };
      const targets = Object.values(W.clusters).filter((t) => {
        const tp = t.projects[ns];
        return t.online && tp && tp.services[svcName] && tp.crs.serviceexports && tp.crs.serviceexports[svcName] && (t === c || sameClusterSet(W, c.name, t.name));
      });
      if (!targets.length) return { err: `curl: (6) Could not resolve host: ${host}` };
      const t = targets.find((x) => x === c) || targets[0];
      const remoteSrc = t === c ? src : { remote: true, ip: pod.ip.replace(/^10\.128/, '10.132'), cluster: c.name };
      return toService(t, t.projects[ns], t.projects[ns].services[svcName], port, remoteSrc, host, path);
    }
    // In-cluster service DNS: svc | svc.ns | svc.ns.svc | svc.ns.svc.cluster.local
    mm = /^([a-z0-9-]+)(?:\.([a-z0-9-]+)(?:\.svc(?:\.cluster\.local)?)?)?$/.exec(host);
    if (mm && !EXTERNAL[host]) {
      const [, svcName, ns = p.name] = mm;
      const tp = c.projects[ns];
      if (!tp || !tp.services[svcName]) return { err: `curl: (6) Could not resolve host: ${host}` };
      return toService(c, tp, tp.services[svcName], port, src, host, path);
    }
    // Route hosts (hairpin through the router)
    const hit = S.routeByHost(W || c, host);
    if (hit) return S.http(W || c, `${scheme}://${host}${path}`);
    // External internet, subject to EgressFirewall
    const ext = EXTERNAL[host];
    if (!ext) return { err: `curl: (6) Could not resolve host: ${host}` };
    if (!egressAllowed(p, host, ext.ip)) return timeout(host, port);
    return { status: 200, body: ext.body, external: true };
  }

  G.Net = { ROUTER, EXTERNAL, selMatch, podLabels, allows, egressAllowed, connect, inCidr, sourceOf };
})(typeof window !== 'undefined' ? window : globalThis);
