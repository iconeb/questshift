'use strict';
/*
 * Manifest support: kind registry (core + OpenShift + RHACM + Argo CD + Submariner), strict schema
 * validation with kubectl-style errors, and apply/create/delete of parsed YAML documents.
 * Custom resources live in p.crs[resource][name] (namespaced) or c.crs[resource][name] (cluster-scoped).
 */
(function (G) {
  const S = G.Sim;

  // ---- kind registry ----
  const OCM = 'cluster.open-cluster-management.io';
  const K = {
    NetworkPolicy: { av: 'networking.k8s.io/v1', res: 'networkpolicies', short: ['netpol', 'networkpolicy', 'networkpolicies'], ns: true },
    EgressFirewall: { av: 'k8s.ovn.org/v1', res: 'egressfirewalls', short: ['egressfirewall', 'egressfirewalls'], ns: true, admin: true },
    LimitRange: { av: 'v1', res: 'limitranges', short: ['limitrange', 'limitranges', 'limits'], ns: true },
    ManagedCluster: { av: OCM + '/v1', res: 'managedclusters', short: ['managedcluster', 'managedclusters', 'mcl'], ns: false, hub: true },
    ManagedClusterSet: { av: OCM + '/v1beta2', res: 'managedclustersets', short: ['managedclusterset', 'managedclustersets', 'mclset', 'mclsets', 'clusterset', 'clustersets'], ns: false, hub: true },
    ManagedClusterSetBinding: { av: OCM + '/v1beta2', res: 'managedclustersetbindings', short: ['managedclustersetbinding', 'managedclustersetbindings', 'mclsetbinding', 'mclsetbindings'], ns: true, hub: true },
    Placement: { av: OCM + '/v1beta1', res: 'placements', short: ['placement', 'placements'], ns: true, hub: true },
    PlacementDecision: { av: OCM + '/v1beta1', res: 'placementdecisions', short: ['placementdecision', 'placementdecisions'], ns: true, hub: true, readonly: true },
    Policy: { av: 'policy.open-cluster-management.io/v1', res: 'policies', short: ['policy', 'policies', 'plc'], ns: true, hub: true },
    PlacementBinding: { av: 'policy.open-cluster-management.io/v1', res: 'placementbindings', short: ['placementbinding', 'placementbindings', 'pb'], ns: true, hub: true },
    ApplicationSet: { av: 'argoproj.io/v1alpha1', res: 'applicationsets', short: ['applicationset', 'applicationsets', 'appset', 'appsets'], ns: true, hub: true },
    Application: { av: 'argoproj.io/v1alpha1', res: 'applications', short: ['application', 'applications', 'app', 'apps'], ns: true, hub: true, readonly: true },
    GitOpsCluster: { av: 'apps.open-cluster-management.io/v1beta1', res: 'gitopsclusters', short: ['gitopscluster', 'gitopsclusters'], ns: true, hub: true },
    ManagedClusterAddOn: { av: 'addon.open-cluster-management.io/v1alpha1', res: 'managedclusteraddons', short: ['managedclusteraddon', 'managedclusteraddons', 'mca'], ns: true, hub: true },
    ServiceExport: { av: 'multicluster.x-k8s.io/v1alpha1', res: 'serviceexports', short: ['serviceexport', 'serviceexports', 'svcex'], ns: true, submariner: true },
    ServiceImport: { av: 'multicluster.x-k8s.io/v1alpha1', res: 'serviceimports', short: ['serviceimport', 'serviceimports', 'svcim'], ns: true, submariner: true, readonly: true },
  };
  const CORE = {
    Namespace: { av: 'v1', disp: 'namespace' }, Service: { av: 'v1', disp: 'service' }, ConfigMap: { av: 'v1', disp: 'configmap' }, Secret: { av: 'v1', disp: 'secret' },
    Route: { av: 'route.openshift.io/v1', disp: 'route.route.openshift.io' }, Deployment: { av: 'apps/v1', disp: 'deployment.apps' },
  };
  const BY_RES = {};
  const ALIAS = {};
  for (const [kind, k] of Object.entries(K)) {
    k.kind = kind; k.group = k.av.includes('/') ? k.av.split('/')[0] : '';
    k.disp = kind.toLowerCase() + (k.group ? '.' + k.group : '');
    BY_RES[k.res] = k;
    for (const a of k.short) ALIAS[a] = k.res;
  }
  const kindOf = (w) => ALIAS[String(w || '').toLowerCase()] || null;

  // ---- schemas (unknown fields are rejected like kubectl's strict decoding) ----
  const sel = { matchLabels: '*', matchExpressions: [{ key: 's', operator: 's', values: ['s'] }] };
  const port = { port: 'sn', protocol: 's', endPort: 'n' };
  const peer = { podSelector: sel, namespaceSelector: sel, ipBlock: { cidr: 's', except: ['s'] } };
  const container = { name: 's', image: 's', ports: [{ containerPort: 'n', protocol: 's', name: 's' }], env: [{ name: 's', value: 's', valueFrom: 'any' }], envFrom: 'any', resources: 'any', readinessProbe: 'any', livenessProbe: 'any', startupProbe: 'any', volumeMounts: 'any', imagePullPolicy: 's', terminationMessagePath: 's', terminationMessagePolicy: 's', command: 'any', args: 'any', securityContext: 'any' };
  const SCHEMA = {
    NetworkPolicy: { spec: { podSelector: sel, policyTypes: ['s'], ingress: [{ from: [peer], ports: [port] }], egress: [{ to: [peer], ports: [port] }] } },
    EgressFirewall: { spec: { egress: [{ type: 's', to: { cidrSelector: 's', dnsName: 's', nodeSelector: sel }, ports: [port] }] } },
    LimitRange: { spec: { limits: 'any' } },
    ManagedCluster: { spec: { hubAcceptsClient: 'b', leaseDurationSeconds: 'n', managedClusterClientConfigs: 'any', taints: 'any' } },
    ManagedClusterSet: { spec: { clusterSelector: { selectorType: 's', labelSelector: sel } } },
    ManagedClusterSetBinding: { spec: { clusterSet: 's' } },
    Placement: { spec: { clusterSets: ['s'], numberOfClusters: 'n', predicates: [{ requiredClusterSelector: { labelSelector: sel, claimSelector: sel, celSelector: 'any' } }], tolerations: [{ key: 's', operator: 's', value: 's', effect: 's', tolerationSeconds: 'n' }], prioritizerPolicy: 'any', spreadPolicy: 'any', decisionStrategy: 'any' } },
    PlacementDecision: {},
    Policy: { spec: { remediationAction: 's', disabled: 'b', 'policy-templates': [{ objectDefinition: 'cfgpolicy', extraDependencies: 'any', ignorePending: 'b' }], dependencies: 'any', policySets: 'any', copyPolicyMetadata: 'b' } },
    PlacementBinding: { placementRef: { name: 's', kind: 's', apiGroup: 's' }, subjects: [{ name: 's', kind: 's', apiGroup: 's' }], bindingOverrides: 'any', subFilter: 's' },
    ApplicationSet: { spec: { generators: [{ clusterDecisionResource: { configMapRef: 's', labelSelector: sel, requeueAfterSeconds: 'n', name: 's' }, list: 'any', clusters: 'any', git: 'any', matrix: 'any' }], template: { metadata: { name: 's', namespace: 's', labels: '*', annotations: '*' }, spec: { project: 's', source: { repoURL: 's', path: 's', targetRevision: 's', helm: 'any', kustomize: 'any', directory: 'any' }, destination: { server: 's', namespace: 's', name: 's' }, syncPolicy: { automated: { prune: 'b', selfHeal: 'b', allowEmpty: 'b' }, syncOptions: ['s'], retry: 'any' }, ignoreDifferences: 'any' } }, syncPolicy: 'any', goTemplate: 'b', goTemplateOptions: ['s'] } },
    Application: {},
    GitOpsCluster: { spec: { argoServer: { cluster: 's', argoNamespace: 's' }, placementRef: { kind: 's', apiVersion: 's', name: 's' }, managedServiceAccountRef: 'any', createBlankClusterSecrets: 'b' } },
    ManagedClusterAddOn: { spec: { installNamespace: 's', configs: 'any' } },
    ServiceExport: { spec: 'any' },
    ServiceImport: {},
    Namespace: { spec: 'any' },
    Service: { spec: { selector: '*', ports: [{ name: 's', port: 'n', targetPort: 'sn', protocol: 's', nodePort: 'n', appProtocol: 's' }], type: 's', clusterIP: 's', clusterIPs: ['s'], sessionAffinity: 's', ipFamilies: 'any', ipFamilyPolicy: 's', internalTrafficPolicy: 's' } },
    ConfigMap: { data: '*', binaryData: '*', immutable: 'b' },
    Secret: { data: '*', stringData: '*', type: 's', immutable: 'b' },
    Route: { spec: { host: 's', path: 's', to: { kind: 's', name: 's', weight: 'n' }, port: { targetPort: 'sn' }, tls: { termination: 's', insecureEdgeTerminationPolicy: 's', certificate: 's', key: 's', caCertificate: 's', destinationCACertificate: 's' }, wildcardPolicy: 's', alternateBackends: 'any' } },
    Deployment: { spec: { replicas: 'n', selector: sel, strategy: 'any', revisionHistoryLimit: 'n', progressDeadlineSeconds: 'n', minReadySeconds: 'n', paused: 'b', template: { metadata: { labels: '*', annotations: '*', creationTimestamp: 'any' }, spec: { containers: [container], volumes: 'any', securityContext: 'any', nodeSelector: '*', serviceAccountName: 's', restartPolicy: 's', terminationGracePeriodSeconds: 'n', dnsPolicy: 's', schedulerName: 's' } } } },
  };
  const CFGPOLICY = { apiVersion: 's', kind: 's', metadata: { name: 's', namespace: 's', labels: '*', annotations: '*' }, spec: { remediationAction: 's', severity: 's', namespaceSelector: { include: ['s'], exclude: ['s'], matchLabels: '*', matchExpressions: 'any' }, 'object-templates': [{ complianceType: 's', objectDefinition: 'any', metadataComplianceType: 's', recordDiff: 's' }], pruneObjectBehavior: 's', evaluationInterval: 'any', customMessage: 'any' } };
  const META = { name: 's', namespace: 's', labels: '*', annotations: '*', generateName: 's', creationTimestamp: 'any', uid: 'any', resourceVersion: 'any', generation: 'any', managedFields: 'any', ownerReferences: 'any', finalizers: 'any' };

  const tname = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
  function check(v, sch, path) {
    if (sch === 'any' || v === null || v === undefined) return null;
    if (sch === 'cfgpolicy') return check(v, CFGPOLICY, path);
    if (sch === 's') return typeof v === 'string' ? null : `${path}: expected string, got ${tname(v)}`;
    if (sch === 'n') return Number.isInteger(v) ? null : `${path}: expected integer, got ${tname(v)}${typeof v === 'string' ? ` "${v}"` : ''}`;
    if (sch === 'b') return typeof v === 'boolean' ? null : `${path}: expected boolean, got ${tname(v)}`;
    if (sch === 'sn') return typeof v === 'string' || Number.isInteger(v) ? null : `${path}: expected string or integer, got ${tname(v)}`;
    if (sch === '*') {
      if (tname(v) !== 'object') return `${path}: expected map, got ${tname(v)}`;
      for (const [k, x] of Object.entries(v)) if (x !== null && typeof x !== 'string') return `json: cannot unmarshal ${tname(x)} into Go struct field ${path}.${k} of type string (quote it: "${x}")`;
      return null;
    }
    if (Array.isArray(sch)) {
      if (!Array.isArray(v)) return `${path}: expected list, got ${tname(v)} (start list items with "- ")`;
      for (let i = 0; i < v.length; i++) { const e = check(v[i], sch[0], `${path}[${i}]`); if (e) return e; }
      return null;
    }
    if (tname(v) !== 'object') return `${path}: expected object, got ${tname(v)}`;
    for (const [k, x] of Object.entries(v)) {
      if (!(k in sch)) return `unknown field "${path ? path + '.' : ''}${k}"`;
      const e = check(x, sch[k], path ? `${path}.${k}` : k);
      if (e) return e;
    }
    return null;
  }
  function validate(doc, kind) {
    const top = { apiVersion: 's', kind: 's', metadata: META, status: 'any', ...SCHEMA[kind] };
    const err = check(doc, top, '');
    if (err) return err;
    if (!doc.metadata || !doc.metadata.name) return 'metadata.name: Required value: name or generateName is required';
    if (!/^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/.test(doc.metadata.name)) return `metadata.name: Invalid value: "${doc.metadata.name}": a lowercase RFC 1123 subdomain must consist of lower case alphanumeric characters, '-' or '.'`;
    const spec = doc.spec || {};
    switch (kind) {
      case 'NetworkPolicy':
        if (!doc.spec || doc.spec.podSelector === undefined) return 'spec.podSelector: Required value (use podSelector: {} to select every pod)';
        for (const t of spec.policyTypes || []) if (!['Ingress', 'Egress'].includes(t)) return `spec.policyTypes: Unsupported value: "${t}": supported values: "Ingress", "Egress"`;
        break;
      case 'EgressFirewall':
        if (doc.metadata.name !== 'default') return `metadata.name: Invalid value: "${doc.metadata.name}": metadata.name in body should match '^default$'`;
        for (const [i, r] of (spec.egress || []).entries()) {
          if (!['Allow', 'Deny'].includes(r.type)) return `spec.egress[${i}].type: Unsupported value: "${r.type}": supported values: "Allow", "Deny"`;
          const to = r.to || {};
          if (!!to.cidrSelector + !!to.dnsName + !!to.nodeSelector !== 1) return `spec.egress[${i}].to: Invalid value: exactly one of cidrSelector, dnsName or nodeSelector must be set`;
        }
        break;
      case 'Policy': {
        const ra = spec.remediationAction;
        if (ra && !/^(inform|enforce)$/i.test(ra)) return `spec.remediationAction: Unsupported value: "${ra}": supported values: "Inform", "Enforce", "inform", "enforce"`;
        for (const [i, t] of (spec['policy-templates'] || []).entries()) {
          const od = t.objectDefinition || {};
          if (od.kind !== 'ConfigurationPolicy') return `spec.policy-templates[${i}].objectDefinition.kind: this simulator evaluates ConfigurationPolicy templates only (got "${od.kind}")`;
          for (const [j, ot] of ((od.spec || {})['object-templates'] || []).entries()) {
            if (!['musthave', 'mustonlyhave', 'mustnothave'].includes(ot.complianceType)) return `spec.policy-templates[${i}].objectDefinition.spec.object-templates[${j}].complianceType: Unsupported value: "${ot.complianceType}": supported values: "musthave", "mustonlyhave", "mustnothave"`;
            if (!ot.objectDefinition || !ot.objectDefinition.kind) return `spec.policy-templates[${i}].objectDefinition.spec.object-templates[${j}].objectDefinition.kind: Required value`;
          }
        }
        break;
      }
      case 'Placement':
        if (spec.numberOfClusters !== undefined && spec.numberOfClusters < 0) return 'spec.numberOfClusters: Invalid value: must be >= 0';
        break;
      case 'PlacementBinding':
        if (!doc.placementRef || !doc.placementRef.name) return 'placementRef: Required value';
        if (!doc.subjects || !doc.subjects.length) return 'subjects: Required value';
        break;
      case 'Service':
        if (!spec.ports || !spec.ports.length) return 'spec.ports: Required value';
        break;
    }
    return null;
  }

  // Find unreplaced <TODO:...> markers left from a template.
  function todos(text) {
    const out = [];
    String(text).split('\n').forEach((l, i) => { for (const m of l.matchAll(/<TODO:([\w.-]+)>/g)) out.push({ id: m[1], line: i + 1 }); });
    return out;
  }

  // ---- stores ----
  const hubOf = (W) => Object.values(W.clusters).find((c) => c.acm) || null;
  function submarinerOn(c) {
    const W = c.world;
    const hub = W && hubOf(W);
    if (!hub) return false;
    const mcName = c === hub ? 'local-cluster' : c.name;
    return !!(hub.projects[mcName] && hub.projects[mcName].crs.managedclusteraddons && hub.projects[mcName].crs.managedclusteraddons.submariner);
  }
  function available(c, k) { return !((k.hub && !c.acm) || (k.submariner && !submarinerOn(c))); }
  function store(c, k, ns, create) {
    const host = k.ns ? c.projects[ns] : c;
    if (!host) return null;
    if (!host.crs[k.res] && create) host.crs[k.res] = {};
    return host.crs[k.res] || {};
  }
  const meta = (o) => o.metadata;
  const clean = (o) => JSON.parse(JSON.stringify(o, (k, v) => (k.startsWith('_') ? undefined : v)));

  function deepSubset(want, have) {
    if (want === null || want === undefined) return true;
    if (Array.isArray(want)) return Array.isArray(have) && want.every((w) => have.some((h) => deepSubset(w, h)));
    if (typeof want === 'object') return !!have && typeof have === 'object' && Object.entries(want).every(([k, v]) => deepSubset(v, have[k]));
    return String(want) === String(have);
  }

  // ---- core object conversion ----
  function coreToObj(c, p, kind, name) {
    switch (kind) {
      case 'Namespace': return c.projects[name] ? { apiVersion: 'v1', kind, metadata: { name, labels: c.projects[name].labels } } : null;
      case 'Service': { const s = p && p.services[name]; return s ? { apiVersion: 'v1', kind, metadata: { name, namespace: p.name }, spec: { selector: { app: s.selector }, ports: [{ port: s.port, targetPort: s.targetPort, protocol: 'TCP' }] } } : null; }
      case 'ConfigMap': { const o = p && p.configmaps[name]; return o ? { apiVersion: 'v1', kind, metadata: { name, namespace: p.name }, data: o.data } : null; }
      case 'Secret': { const o = p && p.secrets[name]; return o ? { apiVersion: 'v1', kind, metadata: { name, namespace: p.name }, stringData: o.data } : null; }
      case 'Route': { const r = p && p.routes[name]; return r ? { apiVersion: 'route.openshift.io/v1', kind, metadata: { name, namespace: p.name }, spec: { host: r.host, to: { kind: 'Service', name: r.service }, tls: r.tls ? { termination: r.tls, insecureEdgeTerminationPolicy: r.insecure } : undefined } } : null; }
      case 'Deployment': { const d = p && p.deployments[name]; return d ? { apiVersion: 'apps/v1', kind, metadata: { name, namespace: p.name, labels: d.labels }, spec: { replicas: d.replicas, template: { metadata: { labels: d.labels }, spec: { containers: [{ name, image: d.template.image }] } } } } : null; }
    }
    return null;
  }

  // Create or update one core object. Returns 'created' | 'configured' | 'unchanged' or throws Error(msg).
  function putCore(c, p, doc, user) {
    const kind = doc.kind, name = doc.metadata.name, spec = doc.spec || {};
    switch (kind) {
      case 'Namespace': {
        if (!c.admins.includes(user) && user !== 'system:admin') throw new Error(`namespaces is forbidden: User "${user}" cannot create resource "namespaces" in API group "" at the cluster scope (use oc new-project)`);
        if (c.projects[name]) {
          const before = JSON.stringify(c.projects[name].labels);
          Object.assign(c.projects[name].labels, (doc.metadata.labels || {}));
          return before === JSON.stringify(c.projects[name].labels) ? 'unchanged' : 'configured';
        }
        const np = S.mkProject(c, name, user);
        Object.assign(np.labels, doc.metadata.labels || {});
        return 'created';
      }
      case 'Service': {
        const pt = spec.ports[0];
        const selApp = (spec.selector || {}).app;
        if (!selApp) throw new Error('this simulator matches services on the "app" label: set spec.selector.app');
        const tp = Number(pt.targetPort ?? pt.port);
        const s = p.services[name];
        if (!s) { S.mkService(c, p, name, selApp, pt.port, tp); return 'created'; }
        const before = JSON.stringify([s.selector, s.port, s.targetPort]);
        Object.assign(s, { selector: selApp, port: pt.port, targetPort: tp });
        return before === JSON.stringify([s.selector, s.port, s.targetPort]) ? 'unchanged' : 'configured';
      }
      case 'ConfigMap': case 'Secret': {
        const st = kind === 'ConfigMap' ? p.configmaps : p.secrets;
        const data = { ...(doc.data || {}) };
        if (kind === 'Secret') { for (const k of Object.keys(data)) { try { data[k] = decodeURIComponent(escape(atob(data[k]))); } catch { throw new Error(`illegal base64 data at input byte 0 (data.${k}) - use stringData for plain text`); } } Object.assign(data, doc.stringData || {}); }
        const o = st[name];
        if (!o) { st[name] = { name, data, type: doc.type || 'Opaque', created: c.tick }; return 'created'; }
        const before = JSON.stringify(o.data); o.data = data;
        return before === JSON.stringify(data) ? 'unchanged' : 'configured';
      }
      case 'Route': {
        const to = (spec.to || {}).name;
        if (!to) throw new Error('spec.to.name: Required value');
        const tls = spec.tls ? spec.tls.termination : null;
        if (tls && !['edge', 'passthrough', 'reencrypt'].includes(tls)) throw new Error(`spec.tls.termination: Unsupported value: "${tls}": supported values: "edge", "passthrough", "reencrypt"`);
        const ins = spec.tls ? spec.tls.insecureEdgeTerminationPolicy || 'None' : null;
        if (ins && !['None', 'Allow', 'Redirect'].includes(ins)) throw new Error(`spec.tls.insecureEdgeTerminationPolicy: Unsupported value: "${ins}": supported values: "None", "Allow", "Redirect"`);
        const r = p.routes[name];
        if (!r) { S.mkRoute(c, p, name, to, { host: spec.host, tls, insecure: ins }); return 'created'; }
        const before = JSON.stringify([r.service, r.tls, r.insecure, r.host]);
        Object.assign(r, { service: to, tls, insecure: ins }, spec.host ? { host: spec.host } : {});
        return before === JSON.stringify([r.service, r.tls, r.insecure, r.host]) ? 'unchanged' : 'configured';
      }
      case 'Deployment': {
        const ct = ((((spec.template || {}).spec || {}).containers) || [])[0];
        if (!ct || !ct.image) throw new Error('spec.template.spec.containers: Required value');
        const labels = ((spec.template || {}).metadata || {}).labels || { app: name };
        if (!labels.app) throw new Error('this simulator needs an "app" label on the pod template');
        const env = {};
        for (const e of ct.env || []) {
          if (e.value !== undefined) env[e.name] = String(e.value);
          else if (e.valueFrom) { const r = e.valueFrom.secretKeyRef || e.valueFrom.configMapKeyRef; if (r) env[e.name] = { ref: e.valueFrom.secretKeyRef ? 'secret' : 'configmap', name: r.name, key: r.key }; }
        }
        let d = p.deployments[name];
        if (!d) { d = S.mkDeployment(c, p, name, ct.image, { replicas: spec.replicas ?? 1, env, port: ((ct.ports || [])[0] || {}).containerPort }); d.labels = { ...labels }; return 'created'; }
        const before = JSON.stringify([d.replicas, d.labels]);
        if (spec.replicas !== undefined) d.replicas = spec.replicas;
        d.labels = { ...labels, app: d.labels.app };
        d.template.image = ct.image;
        if (ct.env) d.template.env = env;
        const rolled = S.commit(c, p, d, 'oc apply');
        return rolled || before !== JSON.stringify([d.replicas, d.labels]) ? 'configured' : 'unchanged';
      }
    }
    throw new Error(`unsupported kind ${kind}`);
  }

  function putCR(c, k, ns, doc) {
    const st = store(c, k, ns, true);
    const name = doc.metadata.name;
    const prev = st[name];
    const obj = clean(doc);
    obj.apiVersion = k.av; obj.kind = k.kind;
    obj.metadata = { ...obj.metadata, ...(k.ns ? { namespace: ns } : {}) };
    delete obj.status;
    if (prev) {
      const was = JSON.stringify({ m: prev.metadata.labels, s: prev.spec, r: prev.placementRef, j: prev.subjects });
      const now = JSON.stringify({ m: obj.metadata.labels, s: obj.spec, r: obj.placementRef, j: obj.subjects });
      Object.assign(prev, obj, { status: prev.status });
      return was === now ? 'unchanged' : 'configured';
    }
    Object.defineProperty(obj, '_t', { value: c.tick, enumerable: false, writable: true });
    obj.status = {};
    st[name] = obj;
    return 'created';
  }

  // Apply parsed documents. opts: { file, verb: 'apply'|'create'|'delete', ns, user, dryRun }. Returns [{t, cls}]
  function applyDocs(c, docs, opts) {
    const lines = [];
    const out = (t, cls) => lines.push({ t, cls });
    const when = opts.verb === 'create' ? 'creating' : opts.verb === 'delete' ? 'deleting' : 'creating';
    for (const doc of docs) {
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) { out(`error: error validating "${opts.file}": error validating data: invalid object: the document must be a map with apiVersion and kind`, 'err'); continue; }
      if (!doc.kind || !doc.apiVersion) {
        const miss = [!doc.apiVersion && 'apiVersion not set', !doc.kind && 'kind not set'].filter(Boolean).join(', ');
        out(`error: error validating "${opts.file}": error validating data: [${miss}]`, 'err');
        continue;
      }
      const k = K[doc.kind], core = CORE[doc.kind];
      const name = (doc.metadata || {}).name || '';
      if ((!k && !core) || (k && k.av !== doc.apiVersion) || (core && core.av !== doc.apiVersion) || (k && !available(c, k))) {
        out(`error: resource mapping not found for name: "${name}" namespace: "${(doc.metadata || {}).namespace || ''}" from "${opts.file}": no matches for kind "${doc.kind}" in version "${doc.apiVersion}"`, 'err');
        const want = k ? k.av : core ? core.av : null;
        if (want && want !== doc.apiVersion) out(`hint: ${doc.kind} uses apiVersion ${want}`, 'dim');
        else if (k && k.hub && !c.acm) out(`hint: ${doc.kind} only exists on the ACM hub cluster - check your context (oc config current-context)`, 'dim');
        else if (k && k.submariner) out('hint: the ServiceExport API arrives with the Submariner add-on for this cluster', 'dim');
        else out('ensure CRDs are installed first', 'dim');
        continue;
      }
      if (opts.verb !== 'delete') {
        const err = validate(doc, doc.kind);
        if (err) {
          const strict = /^unknown field|^json:/.test(err);
          out(`Error from server (${strict ? 'BadRequest' : 'Invalid'}): error when ${when} "${opts.file}": ${strict ? `${doc.kind} in version "${doc.apiVersion.split('/').pop()}" cannot be handled as a ${doc.kind}: strict decoding error: ${err}` : `${doc.kind} "${name}" is invalid: ${err}`}`, 'err');
          continue;
        }
      }
      const disp = k ? k.disp : core.disp;
      const isNs = k ? k.ns : doc.kind !== 'Namespace';
      const ns = isNs ? ((doc.metadata || {}).namespace || opts.ns) : null;
      if (isNs && !ns) { out(`error: no namespace set for ${disp}/${name} - add metadata.namespace or use -n`, 'err'); continue; }
      if (isNs && !c.projects[ns]) { out(`Error from server (NotFound): error when ${when} "${opts.file}": namespaces "${ns}" not found`, 'err'); continue; }
      const res = k ? k.res : doc.kind.toLowerCase() + 's';
      const verb = opts.verb === 'delete' ? 'delete' : 'create';
      if (k && k.readonly) { out(`Error from server (Forbidden): ${res} are managed by a controller and cannot be ${verb}d directly`, 'err'); continue; }
      if ((k && (k.admin || !k.ns || k.hub)) && !c.admins.includes(opts.user)) { out(`Error from server (Forbidden): error when ${when} "${opts.file}": ${res}.${k.group} is forbidden: User "${opts.user}" cannot ${verb} resource "${res}" in API group "${k.group}"${ns ? ` in the namespace "${ns}"` : ' at the cluster scope'}`, 'err'); continue; }
      if (isNs && !S.can(c, opts.user, ns, verb, res)) { out(`Error from server (Forbidden): error when ${when} "${opts.file}": ${res} is forbidden: User "${opts.user}" cannot ${verb} resource "${res}" in the namespace "${ns}"`, 'err'); continue; }
      if (opts.verb === 'delete') {
        if (k) { const st = store(c, k, ns); if (!st || !st[name]) { out(`Error from server (NotFound): error when deleting "${opts.file}": ${res}.${k.group} "${name}" not found`, 'err'); continue; } if (!opts.dryRun) delete st[name]; }
        else {
          const p = c.projects[ns];
          const map = { Service: p && p.services, ConfigMap: p && p.configmaps, Secret: p && p.secrets, Route: p && p.routes, Deployment: p && p.deployments }[doc.kind];
          if (doc.kind === 'Namespace') { if (!opts.dryRun) delete c.projects[name]; }
          else if (!map || !map[name]) { out(`Error from server (NotFound): error when deleting "${opts.file}": ${res} "${name}" not found`, 'err'); continue; }
          else if (!opts.dryRun) delete map[name];
        }
        out(`${disp} "${name}" deleted${opts.dryRun ? ' (dry run)' : ''}`);
        continue;
      }
      const exists = k ? !!(store(c, k, ns) || {})[name] : !!coreToObj(c, isNs ? c.projects[ns] : null, doc.kind, name);
      if (opts.verb === 'create' && exists) { out(`Error from server (AlreadyExists): error when creating "${opts.file}": ${k ? res + '.' + k.group : res} "${name}" already exists`, 'err'); continue; }
      if (opts.dryRun) { out(`${disp}/${name} ${exists ? 'configured' : 'created'} (dry run)`); continue; }
      try {
        const r = k ? putCR(c, k, ns, doc) : putCore(c, isNs ? c.projects[ns] : null, doc, opts.user);
        out(`${disp}/${name} ${r}`);
        if (isNs) S.event(c, c.projects[ns], 'Normal', r === 'created' ? 'Created' : 'Updated', `${doc.kind.toLowerCase()}/${name}`, `${doc.kind} ${name} ${r} via oc ${opts.verb}`);
      } catch (e) {
        out(`Error from server (Invalid): error when ${when} "${opts.file}": ${doc.kind} "${name}" is invalid: ${e.message}`, 'err');
      }
    }
    return lines;
  }

  // ---- read helpers used by oc get / describe / controllers ----
  function list(c, res, ns) {
    const k = BY_RES[res];
    if (!k.ns) return Object.values(c.crs[res] || {});
    return Object.values(((c.projects[ns] || {}).crs || {})[res] || {});
  }
  function get(c, res, ns, name) { return list(c, res, ns).find((o) => meta(o).name === name) || null; }
  function remove(c, res, ns, name) {
    const k = BY_RES[res];
    const st = store(c, k, ns);
    if (!st || !st[name]) return false;
    delete st[name];
    return true;
  }
  const selStr = (s) => { if (!s) return '<none>'; const m = Object.entries(s.matchLabels || {}).map(([a, b]) => `${a}=${b}`); const e = (s.matchExpressions || []).map((x) => `${x.key} ${x.operator} (${(x.values || []).join(',')})`); return m.concat(e).join(',') || '<none>'; };
  const cond = (o, type) => ((o.status && o.status.conditions) || []).find((x) => x.type === type) || {};
  function table(c, res, objs) {
    const age = (o) => S.age(c, o._t ?? 0);
    switch (res) {
      case 'networkpolicies': return [['NAME', 'POD-SELECTOR', 'AGE'], ...objs.map((o) => [meta(o).name, selStr(o.spec.podSelector), age(o)])];
      case 'egressfirewalls': return [['NAME', 'EGRESSFIREWALL STATUS'], ...objs.map((o) => [meta(o).name, 'EgressFirewall Rules applied'])];
      case 'managedclusters': return [['NAME', 'HUB ACCEPTED', 'MANAGED CLUSTER URLS', 'JOINED', 'AVAILABLE', 'AGE'], ...objs.map((o) => [meta(o).name, 'true', (o.status.url || ''), 'True', cond(o, 'ManagedClusterConditionAvailable').status || 'Unknown', age(o)])];
      case 'managedclustersets': return [['NAME', 'EMPTY', 'AGE'], ...objs.map((o) => [meta(o).name, String(!(o.status && o.status.members)), age(o)])];
      case 'placements': return [['NAME', 'SUCCEEDED', 'REASON', 'SELECTEDCLUSTERS', 'AGE'], ...objs.map((o) => [meta(o).name, cond(o, 'PlacementSatisfied').status || 'False', cond(o, 'PlacementSatisfied').reason || '', (o.status && o.status.numberOfSelectedClusters) || 0, age(o)])];
      case 'placementdecisions': return [['NAME', 'DECISIONS', 'AGE'], ...objs.map((o) => [meta(o).name, ((o.status && o.status.decisions) || []).map((x) => x.clusterName).join(',') || '<none>', age(o)])];
      case 'policies': return [['NAME', 'REMEDIATION ACTION', 'COMPLIANCE STATE', 'AGE'], ...objs.map((o) => [meta(o).name, o.spec.remediationAction || 'inform', (o.status && o.status.compliant) || '', age(o)])];
      case 'applications': return [['NAME', 'SYNC STATUS', 'HEALTH STATUS'], ...objs.map((o) => [meta(o).name, ((o.status || {}).sync || {}).status || 'Unknown', ((o.status || {}).health || {}).status || 'Unknown'])];
      case 'managedclusteraddons': return [['NAME', 'AVAILABLE', 'DEGRADED', 'PROGRESSING'], ...objs.map((o) => [meta(o).name, cond(o, 'Available').status || 'Unknown', '', 'False'])];
      case 'serviceimports': return [['NAME', 'TYPE', 'IP', 'AGE'], ...objs.map((o) => [meta(o).name, 'ClusterSetIP', '[242.1.255.253]', age(o)])];
      default: return [['NAME', 'AGE'], ...objs.map((o) => [meta(o).name, age(o)])];
    }
  }

  G.CRD = { K, CORE, BY_RES, kindOf, validate, todos, applyDocs, list, get, remove, table, store, available, hubOf, putCR, putCore, coreToObj, deepSubset, clean, selStr, submarinerOn };
})(typeof window !== 'undefined' ? window : globalThis);
