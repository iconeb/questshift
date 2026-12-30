'use strict';
/* Chapter 6: networking quests. You act as cluster-admin ("admin") on the lab cluster. */
(function (G) {
  const S = G.Sim, N = G.Net;
  const { healthy, F1, API, PG } = G.Quests.H;
  const host = (name, ns) => `${name}-${ns}.apps.cluster.example.com`;

  function lab(projects) {
    const c = S.cluster('cluster', { admins: ['admin'] });
    c.user = 'admin'; c.server = c.api; c.token = 'sha256~' + S.suffix(30);
    for (const n of projects) S.mkProject(c, n, 'admin');
    c.project = projects[0];
    return c;
  }
  const app = (c, ns, name, image, o = {}) => {
    const p = c.projects[ns];
    const d = S.mkDeployment(c, p, name, image, { replicas: o.replicas || 1, env: o.env });
    if (o.svc !== false) S.mkService(c, p, name, o.selector || name, o.port || 8080, o.targetPort || o.port || 8080);
    if (o.route) S.mkRoute(c, p, name, name, typeof o.route === 'object' ? o.route : {});
    return d;
  };
  const pod = (st, ns, owner) => { const d = st.projects[ns] && st.projects[ns].deployments[owner]; return d && S.live(d).find((x) => x.status === 'Running'); };
  // Would traffic from a pod of `from` reach a pod of `to` on its container port?
  function reach(st, ns, from, to) {
    const p = st.projects[ns], src = pod(st, ns, from), dst = pod(st, ns, to);
    if (!src || !dst) return null;
    return N.allows(st, p, dst, N.sourceOf(st, p, src), S.tplFor(p.deployments[to], dst.hash).port);
  }
  const np = (st, ns) => Object.values((st.projects[ns] && st.projects[ns].crs.networkpolicies) || {});

  const QUESTS = [
    {
      id: 'endpoints', chapter: 5, title: 'Nobody Home', xp: 320,
      brief: `<p>You are now <b>cluster-admin</b> on the network lab cluster. <b>Ticket #5102:</b> "checkout says the payment gateway is unreachable, but the payments pods are all green!"</p>
<p>checkout calls <code>http://payments.payments.svc:8080</code>. A Service only forwards to the pods it <i>selects</i>, and only on the port they actually listen on.</p>`,
      setup: () => {
        const c = lab(['payments']);
        app(c, 'payments', 'payments', 'quay.io/northwind/payments:1.0', { replicas: 2, selector: 'payment', targetPort: 8443 });
        app(c, 'payments', 'checkout', 'quay.io/northwind/checkout:2.0', { env: { PAYMENT_TOKEN: 'tok_test_42', PAYMENT_GATEWAY: 'http://payments.payments.svc:8080/v1/health' }, route: true });
        S.settle(c, 16); return c;
      },
      solution: ['oc get endpoints', 'oc describe svc payments', 'oc get pods --show-labels', 'oc set selector svc/payments app=payments', `oc patch svc payments -p '{"spec":{"ports":[{"port":8080,"targetPort":8080}]}}'`, 4, `curl http://${host('checkout', 'payments')}`],
      objectives: [
        { id: 'ep', text: 'Look at the Service endpoints', check: (st, h) => h.ev('get', (e) => e.kind === 'endpoints') || h.ev('describe', (e) => e.kind === 'services') },
        { id: 'sel', text: 'The <code>payments</code> Service selects the payments pods', check: (st) => st.projects.payments.services.payments.selector === 'payments' },
        { id: 'port', text: 'Its <code>targetPort</code> matches the container port', check: (st) => st.projects.payments.services.payments.targetPort === 8080 },
        { id: 'ok', text: 'checkout reports <code>"payment_gateway":"reachable"</code> (curl its route)', check: (st, h) => h.ev('curl', (e) => e.status === 200 && /"payment_gateway":"reachable"/.test(e.body)) },
      ],
      hints: [
        'A Service has no endpoints when no ready pod matches its selector, or traffic goes to a port nobody listens on.',
        'Compare "Selector" and "TargetPort" in oc describe svc payments with oc get pods --show-labels and the Port in oc describe pod. Fix them with oc set selector and oc patch svc.',
        `oc set selector svc/payments app=payments  ·  oc patch svc payments -p '{"spec":{"ports":[{"port":8080,"targetPort":8080}]}}'`,
      ],
      learn: ['<code>oc get endpoints</code> (or EndpointSlices) is the quickest check of whether a Service actually has pods behind it.', '<b>port</b> is what clients dial on the Service IP. <b>targetPort</b> is the container port the traffic lands on.', 'Selector typos fail silently. Nothing crashes; traffic just has nowhere to go.'],
    },
    {
      id: 'dns', chapter: 5, title: 'Lost in DNS', xp: 320,
      brief: `<p>The storefront runs in project <code>web</code>, the inventory service in project <code>stock</code>. The storefront page says <i>inventory: unavailable</i>.</p>
<p>Reproduce the failure <b>from inside a storefront pod</b>, then fix how the storefront addresses inventory.</p>`,
      setup: () => {
        const c = lab(['web', 'stock']);
        app(c, 'web', 'storefront', 'quay.io/northwind/storefront:3.0', { replicas: 2, env: { INVENTORY_URL: 'http://inventory:8080' }, route: true });
        app(c, 'stock', 'inventory', 'quay.io/northwind/inventory:1.2');
        S.settle(c, 16); return c;
      },
      solution: ['oc exec $POD:storefront -- curl -s http://inventory:8080', 'oc exec $POD:storefront -- nslookup inventory.stock.svc', 'oc set env deployment/storefront INVENTORY_URL=http://inventory.stock.svc:8080', 20, `curl http://${host('storefront', 'web')}`],
      objectives: [
        { id: 'repro', text: 'Reproduce it: <code>oc exec</code> a <code>curl</code> from a storefront pod', check: (st, h) => h.ev('exec-curl', (e) => e.owner === 'storefront') },
        { id: 'fix', text: 'storefront addresses inventory by a name that resolves across projects', check: (st) => { const d = st.projects.web.deployments.storefront; const pd = pod(st, 'web', 'storefront'); return !!pd && pd.hash === d.hash && N.connect(st, st.projects.web, pd, d.template.env.INVENTORY_URL || '').status === 200; } },
        { id: 'roll', text: 'All storefront pods on the new revision', after: 'fix', check: (st) => healthy(st.projects.web.deployments.storefront) },
        { id: 'see', text: 'The storefront page shows items in stock', check: (st, h) => h.ev('curl', (e) => e.status === 200 && /items in stock/.test(e.body)) },
      ],
      hints: [
        'A short name like "inventory" is looked up only in the caller\'s own namespace (search path web.svc.cluster.local).',
        'Cross-namespace names are <service>.<namespace>.svc or <service>.<namespace>.svc.cluster.local. Test with oc exec <pod> -- nslookup <name>.',
        'oc set env deployment/storefront INVENTORY_URL=http://inventory.stock.svc:8080',
      ],
      learn: ['Pod DNS search domains: <code>&lt;ns&gt;.svc.cluster.local</code>, <code>svc.cluster.local</code>, <code>cluster.local</code>.', 'Use the full <code>svc.ns.svc.cluster.local</code> form in config shared across projects. It is unambiguous.', '<code>oc exec POD -- curl</code> tests the network from the workload\'s own point of view, which no outside test can.'],
    },
    {
      id: 'netpol', chapter: 5, title: 'Zero Trust', xp: 380,
      brief: `<p><b>Security audit finding:</b> in project <code>shop</code>, <i>any</i> pod can reach the database, including the forgotten <code>toolbox</code> debug pod.</p>
<p>Lock the project down with <b>NetworkPolicies</b>. Deny everything, then allow only <b>router → frontend</b>, <b>frontend → api</b> and <b>api → postgresql</b>. Templates are ready: <code>ls</code>, <code>edit FILE</code>, <code>oc apply -f FILE</code>.</p>`,
      setup: () => {
        const c = lab(['shop']);
        app(c, 'shop', 'frontend', F1, { replicas: 2, route: true });
        app(c, 'shop', 'postgresql', PG, { port: 5432, env: { POSTGRESQL_USER: 'shop', POSTGRESQL_PASSWORD: 'n0rthw1nd', POSTGRESQL_DATABASE: 'orders' } });
        S.settle(c, 8);
        app(c, 'shop', 'api', API, { env: { DATABASE_URL: 'postgresql://postgresql:5432/orders' } });
        app(c, 'shop', 'toolbox', 'registry.redhat.io/rhel9/support-tools:latest', { svc: false });
        S.settle(c, 16); return c;
      },
      files: {
        'deny-all.yaml': `apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny
  namespace: shop
spec:
  podSelector: <TODO:select-all>   # which pods does this policy cover?
  policyTypes:
  - Ingress
  # no "ingress:" rules at all = nothing may connect in
`,
        'allow-router.yaml': `apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-from-router
  namespace: shop
spec:
  podSelector:
    matchLabels:
      app: frontend
  ingress:
  - from:
    - namespaceSelector:
        matchLabels:
          <TODO:router-ns-label>: ""   # the label OpenShift puts on the router's namespace
    ports:
    - port: 8080
`,
        'app-tiers.yaml': `apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-frontend-to-api
  namespace: shop
spec:
  podSelector:
    matchLabels:
      app: api
  ingress:
  - from:
    - podSelector:
        matchLabels:
          app: <TODO:api-client>
    ports:
    - port: 8080
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-api-to-db
  namespace: shop
spec:
  podSelector:
    matchLabels:
      app: <TODO:db-app>
  ingress:
  - from:
    - podSelector:
        matchLabels:
          app: api
    ports:
    - port: <TODO:db-port>   # the container port of the database
`,
      },
      forms: {
        'deny-all.yaml': { 'select-all': { q: 'Which podSelector selects every pod in the namespace?', options: ['{}', '"*"', 'all', '[]'] } },
        'allow-router.yaml': { 'router-ns-label': { q: 'Which namespace label identifies the OpenShift router (ingress) namespace?', options: ['policy-group.network.openshift.io/ingress', 'openshift.io/router', 'app: router', 'kubernetes.io/ingress'] } },
        'app-tiers.yaml': {
          'api-client': { q: 'Which app may call the api?', options: ['frontend', 'api', 'toolbox', 'postgresql'] },
          'db-app': { q: 'Which pods does the second policy protect?', options: ['postgresql', 'api', 'frontend', 'database'] },
          'db-port': { q: 'Which port does PostgreSQL listen on?', options: ['5432', '8080', '3306', '443'] },
        },
      },
      solution: [{ fill: 'deny-all.yaml', with: { 'select-all': '{}' } }, 'oc apply -f deny-all.yaml', { fill: 'allow-router.yaml', with: { 'router-ns-label': 'policy-group.network.openshift.io/ingress' } }, 'oc apply -f allow-router.yaml',
        { fill: 'app-tiers.yaml', with: { 'api-client': 'frontend', 'db-app': 'postgresql', 'db-port': '5432' } }, 'oc apply -f app-tiers.yaml', 'oc get networkpolicy', 'oc exec $POD:toolbox -- curl -s -m 3 http://api:8080', `curl http://${host('frontend', 'shop')}`],
      objectives: [
        { id: 'deny', text: 'Default deny: <code>toolbox</code> can no longer reach postgresql', check: (st) => np(st, 'shop').length > 0 && reach(st, 'shop', 'toolbox', 'postgresql') === false },
        { id: 'router', text: 'The router still reaches frontend (the shop route answers 200)', after: 'deny', check: (st) => S.http(st, `http://${host('frontend', 'shop')}`).status === 200 },
        { id: 'fe', text: 'frontend → api allowed, toolbox → api blocked', after: 'deny', check: (st) => reach(st, 'shop', 'frontend', 'api') === true && reach(st, 'shop', 'toolbox', 'api') === false },
        { id: 'db', text: 'api → postgresql allowed, frontend → postgresql blocked', after: 'deny', check: (st) => reach(st, 'shop', 'api', 'postgresql') === true && reach(st, 'shop', 'frontend', 'postgresql') === false },
        { id: 'prove', text: 'Prove it: a curl from the toolbox pod to the api times out', after: 'deny', check: (st, h) => h.evAfter('deny', 'exec-curl', (e) => e.owner === 'toolbox' && !e.ok) },
      ],
      hints: [
        'NetworkPolicies add up: once any policy selects a pod for Ingress, only traffic some policy explicitly allows gets in. podSelector: {} selects every pod.',
        'Router traffic comes from the openshift-ingress namespace, which carries the label policy-group.network.openshift.io/ingress. NetworkPolicy ports are container ports, not Service ports.',
        'Fill: deny-all → {} · allow-router → policy-group.network.openshift.io/ingress · app-tiers → frontend, postgresql, 5432. Then oc apply -f each file.',
      ],
      learn: ['Start every project from <b>default-deny</b>, then add allow rules per tier. An unlisted path is a closed path.', 'A peer with only <code>podSelector</code> means "pods in <i>this</i> namespace". Add <code>namespaceSelector</code> for other namespaces.', 'Dropped packets show up as <b>timeouts</b>, not "connection refused". That is the telltale sign of a NetworkPolicy block.'],
    },
    {
      id: 'tls', chapter: 5, title: 'Seal the Edge', xp: 340,
      brief: `<p>The shop still serves customers over plain <b>HTTP</b>. Compliance wants TLS everywhere: <b>HTTPS</b> at the router, and every <code>http://</code> request <b>redirected</b> to <code>https://</code>.</p>
<p>The cluster's wildcard certificate covers <code>*.apps.cluster.example.com</code>, so an <b>edge</b> route needs no certificate of its own.</p>`,
      setup: () => { const c = lab(['shop']); app(c, 'shop', 'frontend', F1, { replicas: 2, route: true }); S.settle(c, 14); return c; },
      solution: [`oc patch route frontend -p '{"spec":{"tls":{"termination":"edge","insecureEdgeTerminationPolicy":"Redirect"}}}'`, `curl -I http://${host('frontend', 'shop')}`, `curl https://${host('frontend', 'shop')}`, `curl -L http://${host('frontend', 'shop')}`],
      objectives: [
        { id: 'edge', text: 'The <code>frontend</code> route uses <b>edge</b> TLS termination', check: (st) => st.projects.shop.routes.frontend && st.projects.shop.routes.frontend.tls === 'edge' },
        { id: 'redir', text: '<code>http://</code> answers <b>302</b> with a redirect to https', check: (st, h) => h.ev('curl', (e) => e.status === 302 && /^https:/.test(e.location || '') && e.host === host('frontend', 'shop')) },
        { id: 'https', text: '<code>https://</code> answers 200', check: (st, h) => h.ev('curl', (e) => e.status === 200 && e.scheme === 'https' && e.tls === 'edge') },
        { id: 'follow', text: 'A browser-like client (<code>curl -L</code>) lands on the secure page', check: (st, h) => h.ev('curl', (e) => e.followed && e.status === 200) },
      ],
      hints: [
        'Edge termination: the router decrypts with its certificate and talks plain HTTP to the pod. insecureEdgeTerminationPolicy decides what happens to http:// requests.',
        'Recreate the route (oc delete route frontend; oc create route edge frontend --service=frontend --insecure-policy=Redirect) or patch spec.tls on the existing one. curl -I shows the status and location header.',
        `oc patch route frontend -p '{"spec":{"tls":{"termination":"edge","insecureEdgeTerminationPolicy":"Redirect"}}}'`,
      ],
      learn: ['<b>edge</b>: TLS ends at the router. <b>reencrypt</b>: the router opens a new TLS connection to the pod. <b>passthrough</b>: the pod terminates TLS itself.', '<code>insecureEdgeTerminationPolicy</code>: <code>None</code> (refuse HTTP), <code>Allow</code> or <code>Redirect</code>.', 'For custom hostnames, supply <code>--cert</code>/<code>--key</code>, or let cert-manager issue certificates.'],
    },
    {
      id: 'egress', chapter: 5, title: 'No Exfiltration', xp: 380,
      brief: `<p><b>Threat intel:</b> a compromised npm package in checkout may phone home to <code>exfil.badactor.example.net</code>. Checkout legitimately needs exactly one outside service: <code>payments.example.com</code>.</p>
<p>Show the leak, then lock outbound traffic for project <code>checkout</code> with an OVN-Kubernetes <b>EgressFirewall</b> (template: <code>egress.yaml</code>).</p>`,
      setup: () => {
        const c = lab(['checkout']);
        app(c, 'checkout', 'checkout', 'quay.io/northwind/checkout:2.0', { replicas: 2, env: { PAYMENT_TOKEN: 'tok_live_77' }, route: true });
        S.settle(c, 14); return c;
      },
      files: {
        'egress.yaml': `apiVersion: k8s.ovn.org/v1
kind: EgressFirewall
metadata:
  name: <TODO:name>        # OVN-Kubernetes allows exactly one EgressFirewall per namespace, and its name is fixed
  namespace: checkout
spec:
  egress:                  # evaluated top to bottom - the first matching rule wins
  - type: Allow
    to:
      dnsName: <TODO:allowed-host>
  - type: <TODO:last-rule-type>
    to:
      cidrSelector: <TODO:everything-else>
`,
      },
      forms: {
        'egress.yaml': {
          name: { q: 'What must the EgressFirewall be called?', options: ['default', 'checkout', 'egress', 'deny-all'] },
          'allowed-host': { q: 'Which host must stay reachable?', options: ['payments.example.com', 'exfil.badactor.example.net', '*.example.com', 'api.github.com'] },
          'last-rule-type': { q: 'What should happen to all other destinations?', options: ['Deny', 'Allow', 'Drop', 'Reject'] },
          'everything-else': { q: 'Which CIDR matches every IPv4 address?', options: ['0.0.0.0/0', '0.0.0.0/32', '10.0.0.0/8', '*'] },
        },
      },
      solution: ['oc exec $POD:checkout -- curl -s https://exfil.badactor.example.net', { fill: 'egress.yaml', with: { name: 'default', 'allowed-host': 'payments.example.com', 'last-rule-type': 'Deny', 'everything-else': '0.0.0.0/0' } }, 'oc apply -f egress.yaml', 'oc exec $POD:checkout -- curl -s -m 5 https://exfil.badactor.example.net', `curl http://${host('checkout', 'checkout')}`],
      objectives: [
        { id: 'leak', text: 'Show the leak: a checkout pod can reach <code>exfil.badactor.example.net</code>', check: (st, h) => h.ev('exec-curl', (e) => /badactor/.test(e.url) && e.ok) },
        { id: 'fw', text: 'An EgressFirewall is active in <code>checkout</code>', check: (st) => !!(st.projects.checkout.crs.egressfirewalls || {}).default },
        { id: 'block', text: 'The exfiltration host is blocked', after: 'fw', check: (st) => !N.egressAllowed(st.projects.checkout, 'exfil.badactor.example.net', N.EXTERNAL['exfil.badactor.example.net'].ip) },
        { id: 'pay', text: 'Payments still work: checkout reports the gateway <code>reachable</code>', after: 'fw', check: (st, h) => N.egressAllowed(st.projects.checkout, 'payments.example.com', N.EXTERNAL['payments.example.com'].ip) && h.evAfter('fw', 'curl', (e) => /"payment_gateway":"reachable"/.test(e.body)) },
        { id: 'prove', text: 'Prove the block from inside a pod (the curl times out)', after: 'fw', check: (st, h) => h.evAfter('fw', 'exec-curl', (e) => /badactor/.test(e.url) && !e.ok) },
      ],
      hints: [
        'Egress rules run in order and the first match wins, so the specific Allow must come before a catch-all Deny.',
        'An EgressFirewall must be named "default" (one per namespace). 0.0.0.0/0 matches every IPv4 destination. dnsName rules follow the host\'s DNS answers.',
        'Fill egress.yaml with: default · payments.example.com · Deny · 0.0.0.0/0, then oc apply -f egress.yaml',
      ],
      learn: ['EgressFirewall controls traffic <b>leaving the cluster</b>. NetworkPolicy egress rules can also limit pod-to-pod traffic.', 'For stable source IPs toward partner firewalls, look at <b>EgressIP</b>.', 'Default-deny egress also blocks DNS and package mirrors. List everything an app really needs before you enforce.'],
    },
  ];

  G.Quests.QUESTS.push(...QUESTS);
})(typeof window !== 'undefined' ? window : globalThis);
