'use strict';
/*
 * Quest campaign. Each quest builds a fresh simulated cluster in setup(),
 * then checks objectives against cluster state (st) and the player's command events (h).
 * Difficulty rises by chapter: early briefings name the exact command, later ones only the goal.
 */
(function (G) {
  const S = G.Sim;
  const F1 = 'quay.io/northwind/frontend:v1';
  const F2 = 'quay.io/northwind/frontend:v2';
  const API = 'quay.io/northwind/api:1.4';
  const PG = 'registry.redhat.io/rhel9/postgresql-15:latest';
  const host = (name, ns) => `${name}-${ns}.${S.DOMAIN}`;

  // ---- setup helpers ----
  function base(o = {}) {
    const c = S.cluster();
    if (o.login !== false) { c.user = 'developer'; c.server = S.API_URL; c.token = 'sha256~' + S.suffix(30); }
    return c;
  }
  function shop(c, ns = 'shop') { S.mkProject(c, ns, 'developer', ns === 'shop' ? 'Northwind Shop' : ''); c.project = c.project || ns; return c.projects[ns]; }
  function frontend(c, p, o = {}) {
    const d = S.mkDeployment(c, p, 'frontend', F1, { replicas: o.replicas || 1, cause: o.cause });
    S.mkImageStream(c, p, 'frontend', 'v1', F1);
    S.mkService(c, p, 'frontend', 'frontend', 8080);
    if (o.route !== false) S.mkRoute(c, p, 'frontend', 'frontend');
    return d;
  }
  function postgres(c, p, db = 'orders') {
    S.mkDeployment(c, p, 'postgresql', PG, { env: { POSTGRESQL_USER: 'shop', POSTGRESQL_PASSWORD: 'n0rthw1nd', POSTGRESQL_DATABASE: db } });
    S.mkService(c, p, 'postgresql', 'postgresql', 5432);
  }
  function api(c, p, env) {
    S.mkDeployment(c, p, 'api', API, { env: env || {}, replicas: 2 });
    S.mkService(c, p, 'api', 'api', 8080);
    S.mkRoute(c, p, 'api', 'api');
  }

  // ---- check helpers ----
  const P = (st, ns = 'shop') => st.projects[ns];
  const D = (st, name, ns = 'shop') => (P(st, ns) || { deployments: {} }).deployments[name];
  const healthy = (d) => !!d && d.replicas > 0 && S.rolloutComplete(d);
  const curlOk = (h, hostName, test) => h.ev('curl', (e) => e.host === hostName && e.status === 200 && (!test || test(e.body)));

  const CHAPTERS = [
    { id: 0, name: 'Chapter 1 · Cadet', blurb: 'Log in, make a project, ship and expose your first app.' },
    { id: 1, name: 'Chapter 2 · Operator', blurb: 'Scale, inspect, configure and keep secrets.' },
    { id: 2, name: 'Chapter 3 · Engineer', blurb: 'Troubleshoot broken apps from the clues they leave.' },
    { id: 3, name: 'Chapter 4 · Architect', blurb: 'Autoscaling, storage, access control and source builds.' },
    { id: 4, name: 'Chapter 5 · Incident', blurb: 'Production is down. Restore service against the clock.' },
    { id: 5, name: 'Chapter 6 · Network Engineer', blurb: 'Services, DNS, NetworkPolicy, TLS routes and egress control.' },
    { id: 6, name: 'Chapter 7 · Fleet Commander', blurb: 'Manage many clusters from an RHACM-style hub: sets, placement, governance, GitOps, Submariner.' },
    { id: 7, name: 'Finale · Region Down', blurb: 'A whole region goes dark. Move production before the losses pile up.' },
  ];

  const QUESTS = [
    // ===================== Chapter 1 =====================
    {
      id: 'login', chapter: 0, title: 'First Contact', xp: 100,
      solution: ['oc login -u developer -p developer https://api.cluster.example.com:6443', 'oc whoami'],
      brief: `<p>Welcome to the platform team at <b>Northwind Outfitters</b>. Your first job: connect to the company's OpenShift cluster.</p>
<p>Everything you do goes through the cluster's <b>API server</b>. The <code>oc</code> CLI authenticates once and stores a token for later commands.</p>
<ul class="facts"><li>API server: <code>https://api.cluster.example.com:6443</code></li><li>Username: <code>developer</code> · Password: <code>developer</code></li></ul>
<p class="try">Command shape: <code>oc login -u &lt;user&gt; -p &lt;password&gt; &lt;server&gt;</code></p>`,
      setup: () => base({ login: false }),
      objectives: [
        { id: 'in', text: 'Log in to the cluster as <code>developer</code>', check: (st) => st.user === 'developer' },
        { id: 'who', text: 'Confirm who you are with <code>oc whoami</code>', check: (st, h) => h.ev('whoami', (e) => e.user === 'developer') },
      ],
      hints: [
        'oc login needs three things: who you are (-u), your password (-p) and which cluster (the API server URL).',
        'Leave out -p and oc will prompt for the password without echoing it, which is the safer habit.',
        'oc login -u developer -p developer https://api.cluster.example.com:6443   then   oc whoami',
      ],
      learn: ['<code>oc login</code> saves the token in <code>~/.kube/config</code>. <code>kubectl</code> can use it as well.', '<code>oc whoami -t</code> prints your token. <code>oc whoami --show-console</code> prints the web console URL.', 'Most teams log in through SSO in the web console and use <i>Copy login command</i> to get a token-based <code>oc login</code>.'],
    },
    {
      id: 'project', chapter: 0, title: 'A Place of Your Own', xp: 100,
      solution: ['oc new-project shop', 'oc projects', 'oc project'],
      brief: `<p>On OpenShift, a <b>project</b> is a Kubernetes namespace plus access control and quotas. Every app you deploy lives in one.</p>
<p>The web shop team needs a project called <code>shop</code>.</p>
<p class="try">Commands: <code>oc new-project &lt;name&gt;</code> · <code>oc projects</code> · <code>oc project</code></p>`,
      setup: () => base(),
      objectives: [
        { id: 'mk', text: 'Create the project <code>shop</code>', check: (st) => !!P(st) },
        { id: 'list', text: 'List the projects you can access', check: (st, h) => h.ev('projects') || h.ev('get', (e) => e.kind === 'projects') },
        { id: 'cur', text: 'Confirm <code>shop</code> is your active project with <code>oc project</code>', check: (st, h) => st.project === 'shop' && h.ev('project-show') },
      ],
      hints: ['new-project creates a project and switches you into it.', 'oc projects lists projects. oc project with no argument shows the current one.', 'oc new-project shop  →  oc projects  →  oc project'],
      learn: ['Project names must be lowercase DNS labels (<code>a-z</code>, <code>0-9</code>, <code>-</code>).', 'Switch between projects with <code>oc project NAME</code>, or target one for a single command with <code>-n NAME</code>.', 'You become <b>admin</b> of any project you create. Run <code>oc get rolebindings</code> to see that binding.'],
    },
    {
      id: 'deploy', chapter: 0, title: 'Ship It', xp: 120,
      solution: ['oc new-app --image=quay.io/northwind/frontend:v1 --name=frontend', 'oc get pods', 12],
      brief: `<p>The storefront is packaged as a container image: <code>${F1}</code>.</p>
<p><code>oc new-app</code> creates a <b>Deployment</b> (keeps pods running) and a <b>Service</b> (stable internal address) in one command.</p>
<p class="try">Command shape: <code>oc new-app --image=&lt;image&gt; --name=frontend</code>, then watch with <code>oc get pods</code></p>`,
      setup: () => { const c = base(); shop(c); return c; },
      objectives: [
        { id: 'app', text: 'Deploy the image as an app named <code>frontend</code>', check: (st) => !!D(st, 'frontend') && D(st, 'frontend').template.image === F1 },
        { id: 'pods', text: 'List the pods in the project', check: (st, h) => h.ev('get', (e) => e.kind === 'pods' || e.kind === 'all') },
        { id: 'run', text: 'Wait until the frontend pod is <b>Running</b> and ready (<code>1/1</code>)', check: (st) => healthy(D(st, 'frontend')) },
      ],
      hints: ['A pod starts in ContainerCreating while the image is pulled. Run oc get pods again after a moment.', 'Image references are exact: registry/org/name:tag.', `oc new-app --image=${F1} --name=frontend   then   oc get pods`],
      learn: ['<code>new-app</code> also created an <b>ImageStream</b>, which tracks the image. Run <code>oc get all</code> to see everything it made.', 'Pod names look like <code>frontend-&lt;replicaset-hash&gt;-&lt;random&gt;</code>. The hash changes every time the pod template changes.', 'Prefer plain Kubernetes? <code>oc create deployment</code> works too, but it does not create a Service.'],
    },
    {
      id: 'route', chapter: 0, title: 'Open the Doors', xp: 120,
      solution: ['oc get svc', 'oc expose service/frontend', 'oc get route', 'curl http://frontend-shop.apps.cluster.example.com'],
      brief: `<p>The frontend runs, but only inside the cluster. Its <b>Service</b> has a cluster-internal IP.</p>
<p>A <b>Route</b> publishes a Service through the OpenShift router on a public hostname under <code>*.${S.DOMAIN}</code>.</p>
<p class="try">Commands: <code>oc get svc</code> · <code>oc expose service/&lt;name&gt;</code> · <code>oc get route</code> · <code>curl http://&lt;host&gt;</code></p>`,
      setup: () => { const c = base(); const p = shop(c); frontend(c, p, { route: false }); S.settle(c, 12); return c; },
      objectives: [
        { id: 'svc', text: 'Inspect the services in <code>shop</code>', check: (st, h) => h.ev('get', (e) => e.kind === 'services' || e.kind === 'all') },
        { id: 'rt', text: 'Create a route for the <code>frontend</code> service', check: (st) => Object.values((P(st) || { routes: {} }).routes).some((r) => r.service === 'frontend') },
        { id: 'curl', text: 'Reach the shop from outside with <code>curl</code> (HTTP 200)', check: (st, h) => h.ev('curl', (e) => e.status === 200 && e.app === 'frontend') },
      ],
      hints: ['oc get route shows the generated HOST. Click the route in the cluster view to paste a curl command.', 'Routes default to <route-name>-<project>.apps.<cluster-domain>.', `oc expose service/frontend   then   curl http://${host('frontend', 'shop')}`],
      learn: ['<code>oc expose svc/X</code> creates an HTTP route. For TLS terminated at the router, use <code>oc create route edge --service=X</code>.', 'The router sends traffic straight to <b>ready</b> pod endpoints. Run <code>oc describe svc frontend</code> to see them.', 'Without a route, other pods can still reach the app at <code>frontend.shop.svc:8080</code>.'],
    },
    // ===================== Chapter 2 =====================
    {
      id: 'scale', chapter: 1, title: 'Traffic Spike', xp: 150,
      solution: ['oc scale deployment/frontend --replicas=3', 16, 'oc delete pod $POD:frontend', 16, 'oc get pods'],
      brief: `<p>A marketing email just went out and the single frontend pod is struggling. Run more copies.</p>
<p>Then check that OpenShift <b>heals itself</b>: delete a pod on purpose and watch the Deployment replace it.</p>
<p class="try">Commands to use: <code>oc scale</code>, <code>oc delete pod</code></p>`,
      setup: () => { const c = base(); const p = shop(c); frontend(c, p); S.settle(c, 12); return c; },
      objectives: [
        { id: 'sc', text: 'Scale <code>frontend</code> to <b>3</b> replicas', check: (st) => D(st, 'frontend').replicas === 3 },
        { id: 'r3', text: 'All 3 replicas Running and ready', after: 'sc', check: (st) => healthy(D(st, 'frontend')) && D(st, 'frontend').replicas === 3 },
        { id: 'del', text: 'Delete one frontend pod by name', after: 'r3', check: (st, h) => h.ev('delete', (e) => e.kind === 'pods' && e.owner === 'frontend') },
        { id: 'heal', text: 'Watch the Deployment bring it back to 3 ready pods', after: 'del', check: (st) => healthy(D(st, 'frontend')) && D(st, 'frontend').replicas === 3 },
      ],
      hints: ['Scaling targets the Deployment, not the pods. Tab completes resource and pod names.', 'Copy a pod name from oc get pods (or click a pod in the cluster view) to delete it.', 'oc scale deployment/frontend --replicas=3   ·   oc delete pod <frontend-pod-name>   ·   oc get pods'],
      learn: ['A Deployment manages a ReplicaSet, and the ReplicaSet keeps the requested number of pods running. Deleted pods come back with new names.', 'Never "fix" an app by deleting its pods one by one. Change the Deployment instead.', 'Later you will let a <b>HorizontalPodAutoscaler</b> pick the replica count.'],
    },
    {
      id: 'inspect', chapter: 1, title: 'Read the Signs', xp: 150,
      solution: ['oc logs deployment/frontend', 'oc describe pod $POD:frontend', 'oc get events', 'oc status'],
      brief: `<p>Before you can fix things you have to read what the cluster tells you. Get to know the four everyday inspection tools on a healthy app.</p>
<p class="try">Commands to use: <code>oc logs</code>, <code>oc describe</code>, <code>oc get events</code>, <code>oc status</code></p>`,
      setup: () => { const c = base(); const p = shop(c); frontend(c, p, { replicas: 2 }); S.settle(c, 14); return c; },
      objectives: [
        { id: 'logs', text: 'Read the logs of a frontend pod', check: (st, h) => h.ev('logs', (e) => e.owner === 'frontend') },
        { id: 'desc', text: 'Describe a frontend pod (state, probes, events)', check: (st, h) => h.ev('describe', (e) => e.kind === 'pods' && e.owner === 'frontend') },
        { id: 'ev', text: 'List recent events in the project', check: (st, h) => h.ev('get', (e) => e.kind === 'events') },
        { id: 'st', text: 'Get a project summary with <code>oc status</code>', check: (st, h) => h.ev('status') },
      ],
      hints: ['oc logs accepts a pod name or deployment/<name>, which picks a pod for you.', 'oc describe pod <name> ends with an Events table, the first place to look when a pod misbehaves.', 'oc logs deployment/frontend · oc describe pod <pod> · oc get events · oc status'],
      learn: ['<code>oc logs --previous</code> shows the logs of the last crashed container. That is vital for crash loops.', 'Events expire after about an hour, so read them soon after a failure.', '<code>oc get pods -o wide</code> adds the pod IP and node. <code>-o yaml</code> shows the full object.'],
    },
    {
      id: 'config', chapter: 1, title: "Configure, Don't Rebuild", xp: 170,
      solution: ['oc create configmap frontend-config --from-literal=THEME=dark', 'oc set env deployment/frontend --from=configmap/frontend-config', 20, 'curl http://frontend-shop.apps.cluster.example.com'],
      brief: `<p>Marketing wants the storefront in <b>dark mode</b>. The frontend reads its theme from the <code>THEME</code> environment variable.</p>
<p>Keep configuration out of the image: put it in a <b>ConfigMap</b> named <code>frontend-config</code> and inject it into the Deployment. Changing the pod template starts a rolling update.</p>
<p class="try">Commands to use: <code>oc create configmap … --from-literal=KEY=VALUE</code>, <code>oc set env … --from=configmap/…</code></p>`,
      setup: () => { const c = base(); const p = shop(c); frontend(c, p, { replicas: 2 }); S.settle(c, 14); return c; },
      objectives: [
        { id: 'cm', text: 'Create ConfigMap <code>frontend-config</code> with <code>THEME=dark</code>', check: (st) => { const cm = P(st).configmaps['frontend-config']; return !!cm && cm.data.THEME === 'dark'; } },
        { id: 'inj', text: 'Inject the ConfigMap into the <code>frontend</code> deployment', check: (st) => { const v = D(st, 'frontend').template.env.THEME; return v && v.ref === 'configmap' && v.name === 'frontend-config'; } },
        { id: 'roll', text: 'Rolling update finishes: all pods on the new revision', after: 'inj', check: (st) => healthy(D(st, 'frontend')) },
        { id: 'see', text: 'Confirm with <code>curl</code> that the page now says <code>theme: dark</code>', check: (st, h) => curlOk(h, host('frontend', 'shop'), (b) => b.includes('theme: dark')) },
      ],
      hints: ['ConfigMaps hold plain key/value settings. Deployments can turn each key into an environment variable.', 'Changing env vars changes the pod template, so OpenShift replaces pods gradually. Watch the cluster view.', `oc create configmap frontend-config --from-literal=THEME=dark · oc set env deployment/frontend --from=configmap/frontend-config · curl http://${host('frontend', 'shop')}`],
      learn: ['Editing a ConfigMap later does <b>not</b> restart pods, because env vars are read at container start. Run <code>oc rollout restart deployment/frontend</code> to pick up changes.', 'ConfigMaps can also be mounted as files with <code>oc set volume … --type=configmap</code>.', '<code>oc set env deployment/frontend --list</code> shows where each variable comes from.'],
    },
    {
      id: 'secret', chapter: 1, title: 'Keep It Secret', xp: 170,
      solution: ['oc create secret generic partner-api --from-literal=API_KEY=nw-live-58c1', 'oc get secret partner-api -o yaml', 'oc set env deployment/frontend --from=secret/partner-api', 20, 'curl http://frontend-shop.apps.cluster.example.com'],
      brief: `<p>The storefront's partner widgets need an API key: <code>nw-live-58c1</code>. Passwords and keys belong in a <b>Secret</b>, not a ConfigMap.</p>
<p>Create Secret <code>partner-api</code> with key <code>API_KEY</code>, inject it into <code>frontend</code>, and look at how the Secret is stored.</p>
<p class="try">Commands to use: <code>oc create secret generic</code>, <code>oc set env --from=secret/…</code>, <code>oc get secret … -o yaml</code></p>`,
      setup: () => {
        const c = base(); const p = shop(c); const d = frontend(c, p, { replicas: 2 });
        p.configmaps['frontend-config'] = { name: 'frontend-config', data: { THEME: 'dark' }, created: c.tick };
        d.template.env.THEME = { ref: 'configmap', name: 'frontend-config', key: 'THEME' }; S.commit(c, p, d, 'oc set env deployment/frontend --from=configmap/frontend-config');
        S.settle(c, 16); return c;
      },
      objectives: [
        { id: 'sec', text: 'Create Secret <code>partner-api</code> with <code>API_KEY=nw-live-58c1</code>', check: (st) => { const s = P(st).secrets['partner-api']; return !!s && s.data.API_KEY === 'nw-live-58c1'; } },
        { id: 'yaml', text: 'View the Secret as YAML. Notice the value is only base64-encoded.', check: (st, h) => h.ev('get', (e) => e.kind === 'secrets' && (e.output === 'yaml' || e.output === 'json')) },
        { id: 'inj', text: 'Inject the Secret into <code>frontend</code>', check: (st) => { const v = D(st, 'frontend').template.env.API_KEY; return v && v.ref === 'secret' && v.name === 'partner-api'; } },
        { id: 'see', text: 'Confirm with <code>curl</code>: <code>partner widgets: enabled</code>', check: (st, h) => curlOk(h, host('frontend', 'shop'), (b) => b.includes('partner widgets: enabled')) },
      ],
      hints: ['Secrets are created like ConfigMaps but with a type, usually "generic".', 'Base64 is encoding, not encryption. Try: oc get secret partner-api -o yaml, then echo <value> | base64 -d', `oc create secret generic partner-api --from-literal=API_KEY=nw-live-58c1 · oc get secret partner-api -o yaml · oc set env deployment/frontend --from=secret/partner-api`],
      learn: ['Anyone who can <code>get secrets</code> in a project can read them. Protect Secrets with RBAC. The built-in <b>view</b> role cannot read Secrets.', 'For production, enable etcd encryption and consider an external store (for example, Vault through the External Secrets Operator).', 'Secret values appear as <code>&lt;set to the key …&gt;</code> in <code>oc describe</code>, never in plain text.'],
    },
    // ===================== Chapter 3 =====================
    {
      id: 'crashloop', chapter: 2, title: 'CrashLoopBackOff', xp: 220,
      solution: ['oc get pods', 'oc logs deployment/api', 'oc set env deployment/postgresql --list', 'oc set env deployment/api DATABASE_URL=postgresql://postgresql:5432/orders', 20, 'curl http://api-shop.apps.cluster.example.com'],
      brief: `<p><b>Ticket #4211:</b> "The new <code>api</code> service never comes up. Its route returns <i>Application is not available</i>."</p>
<p>The api should talk to the shop's PostgreSQL database, which runs in the same project. Find out why it keeps crashing and fix it <b>without changing the image</b>.</p>`,
      setup: () => { const c = base(); const p = shop(c); frontend(c, p); postgres(c, p, 'orders'); api(c, p); S.settle(c, 24); return c; },
      objectives: [
        { id: 'spot', text: 'Find the failing pods', check: (st, h) => h.ev('get', (e) => e.kind === 'pods' || e.kind === 'all') || h.ev('status') },
        { id: 'why', text: 'Read the crashing container\'s logs', check: (st, h) => h.ev('logs', (e) => e.owner === 'api') },
        { id: 'fix', text: 'All <code>api</code> pods Running and ready', check: (st) => healthy(D(st, 'api')) },
        { id: 'curl', text: 'The api route answers HTTP 200', check: (st, h) => curlOk(h, host('api', 'shop')) },
      ],
      hints: ['A pod in CrashLoopBackOff starts, exits, and is retried with growing delays. The container log says why it exited.', 'The connection details are already in the cluster: oc get svc shows the database host and port. oc set env deployment/postgresql --list shows the database name.', 'oc set env deployment/api DATABASE_URL=postgresql://postgresql:5432/orders'],
      learn: ['<b>Debug order:</b> <code>oc get pods</code> → <code>oc logs</code> (or <code>--previous</code>) → <code>oc describe pod</code> → <code>oc get events</code>.', 'Services give a stable DNS name: <code>&lt;svc&gt;</code> inside the project, <code>&lt;svc&gt;.&lt;project&gt;.svc</code> from other projects.', 'Real credentials belong in a Secret. Here the URL needed no password, to keep the exercise focused.'],
    },
    {
      id: 'imagepull', chapter: 2, title: 'Lost in the Registry', xp: 220,
      solution: ['oc describe pod $POD:promo', 'oc set image deployment/promo promo=quay.io/northwind/frontend:v1', 14, 'curl http://promo-shop.apps.cluster.example.com'],
      brief: `<p><b>Ticket #4230:</b> "We added a <code>promo</code> landing page this morning. It has never served a single request."</p>
<p>The promo page should run the same image as the frontend. Something stops its pods before the container even starts.</p>`,
      setup: () => {
        const c = base(); const p = shop(c); frontend(c, p);
        S.mkDeployment(c, p, 'promo', 'quay.io/northwind/frontned:v1'); S.mkService(c, p, 'promo', 'promo', 8080); S.mkRoute(c, p, 'promo', 'promo');
        S.settle(c, 20); return c;
      },
      objectives: [
        { id: 'desc', text: 'Find the reason in the failing pod\'s events', check: (st, h) => h.ev('describe', (e) => e.kind === 'pods' && e.owner === 'promo') || h.ev('get', (e) => e.kind === 'events') },
        { id: 'fix', text: 'Point <code>promo</code> at a valid image so its pod runs', check: (st) => healthy(D(st, 'promo')) },
        { id: 'curl', text: 'The promo route answers HTTP 200', check: (st, h) => curlOk(h, host('promo', 'shop')) },
      ],
      hints: ['When a container never starts, there are no logs. Look at the pod events instead.', 'Compare the image in oc describe pod with the frontend image. Fix the image with oc set image (the container is named after the deployment).', `oc set image deployment/promo promo=${F1}`],
      learn: ['<b>ErrImagePull / ImagePullBackOff</b>: wrong name or tag, a private registry without a pull secret, or no network path to the registry.', 'For private registries: <code>oc create secret docker-registry …</code>, then <code>oc secrets link default &lt;secret&gt; --for=pull</code>.', 'Pin images to tags or digests you control. A missing tag means <code>:latest</code>.'],
    },
    {
      id: 'rollback', chapter: 2, title: 'Bad Release', xp: 240,
      solution: ['oc rollout history deployment/frontend', 'oc rollout undo deployment/frontend', 20, 'oc rollout status deployment/frontend'],
      brief: `<p>Someone pushed frontend <b>v2</b> straight to the shop. The site still loads, but the rollout is stuck halfway and pagers are buzzing.</p>
<p>Work out what changed and roll the <code>frontend</code> back to the last good revision.</p>`,
      setup: () => {
        const c = base(); const p = shop(c); const d = frontend(c, p, { replicas: 3, cause: `oc new-app --image=${F1} --name=frontend` });
        S.settle(c, 14);
        d.template.image = F2; S.commit(c, p, d, `oc set image deployment/frontend frontend=${F2}`);
        S.settle(c, 12); return c;
      },
      objectives: [
        { id: 'hist', text: 'Inspect the rollout history of <code>frontend</code>', check: (st, h) => h.ev('rollout-history', (e) => e.name === 'frontend') },
        { id: 'undo', text: 'Roll back to the previous revision', check: (st, h) => h.ev('rollout-undo', (e) => e.name === 'frontend') },
        { id: 'ok', text: 'Every frontend replica runs <code>v1</code> and is ready', check: (st) => { const d = D(st, 'frontend'); return d.template.image === F1 && healthy(d) && d.replicas === 3; } },
      ],
      hints: ['Rolling updates keep old pods serving until new ones are ready. That is why the site survived. Look at the new pod\'s logs.', 'oc rollout history shows each revision. oc rollout undo returns to the previous one, or use --to-revision=N.', 'oc rollout history deployment/frontend · oc rollout undo deployment/frontend'],
      learn: ['Rolling back makes a <b>new</b> revision number that reuses the old pod template and ReplicaSet.', '<code>maxSurge</code> and <code>maxUnavailable</code> (25% by default) set how many pods can be added or missing during a rollout.', 'Add readiness probes (next quest) so a broken version never takes traffic.'],
    },
    {
      id: 'probes', chapter: 2, title: 'Are You Healthy?', xp: 240,
      solution: ['oc logs deployment/frontend', 'oc set probe deployment/frontend --readiness --liveness --get-url=http://:8080/healthz', 24],
      brief: `<p>Without health checks, OpenShift sends traffic to a pod as soon as its process starts, and keeps a hung process alive forever.</p>
<p>Give <code>frontend</code> a <b>readiness</b> probe (gate traffic) and a <b>liveness</b> probe (restart hung containers). The app logs which health endpoint it serves. Use the wrong path and the new pods never become ready.</p>`,
      setup: () => { const c = base(); const p = shop(c); frontend(c, p, { replicas: 2 }); S.settle(c, 14); return c; },
      objectives: [
        { id: 'rd', text: 'Readiness probe on the correct health endpoint', check: (st) => { const r = D(st, 'frontend').template.readiness; return !!r && r.path === '/healthz' && r.port === 8080; } },
        { id: 'lv', text: 'Liveness probe on the correct health endpoint', check: (st) => { const r = D(st, 'frontend').template.liveness; return !!r && ((r.type === 'http' && r.path === '/healthz') || r.type === 'tcp') && r.port === 8080; } },
        { id: 'ok', text: 'Rollout complete: all pods ready with both probes', after: 'lv', check: (st) => { const d = D(st, 'frontend'); return d.template.readiness && d.template.liveness && healthy(d); } },
      ],
      hints: ['Read the frontend logs: the app prints its health check endpoint and port.', 'oc set probe deployment/NAME --readiness --get-url=http://:PORT/PATH (same again with --liveness). A wrong path shows up as "Readiness probe failed: 404" in oc describe pod.', 'oc set probe deployment/frontend --readiness --liveness --get-url=http://:8080/healthz'],
      learn: ['<b>Readiness</b> failing removes the pod from Service endpoints. <b>Liveness</b> failing restarts the container.', 'Add <b>startup</b> probes for slow-booting apps so liveness does not kill them during startup.', 'Keep liveness checks cheap and local. Never make them depend on a database, or a DB outage will restart every pod.'],
    },
    // ===================== Chapter 4 =====================
    {
      id: 'autoscale', chapter: 3, title: 'Elastic Storefront', xp: 300,
      solution: ['oc set resources deployment/frontend --requests=cpu=100m,memory=128Mi --limits=cpu=500m,memory=256Mi', 'oc autoscale deployment/frontend --min=2 --max=8 --cpu-percent=70', 20, 'oc get hpa'],
      brief: `<p>Black Friday is coming. The frontend should scale <b>between 2 and 8</b> pods and aim for <b>70%</b> average CPU use.</p>
<p>An autoscaler measures CPU as a percentage of each pod's <i>request</i>. Also cap memory so a leak cannot starve the node. The app needs about 96&nbsp;Mi to boot.</p>`,
      setup: () => { const c = base(); const p = shop(c); frontend(c, p, { replicas: 2 }); S.settle(c, 14); return c; },
      objectives: [
        { id: 'req', text: 'Set a CPU <b>request</b> on <code>frontend</code>', check: (st) => !!(D(st, 'frontend').template.resources.requests || {}).cpu },
        { id: 'lim', text: 'Set a memory <b>limit</b>, and keep the pods healthy', check: (st) => { const d = D(st, 'frontend'); return !!(d.template.resources.limits || {}).memory && healthy(d); } },
        { id: 'hpa', text: 'Autoscale <code>frontend</code>: min 2, max 8, 70% CPU', check: (st) => Object.values(P(st).hpas).some((x) => x.target === 'frontend' && x.min === 2 && x.max === 8 && x.cpu === 70) },
        { id: 'met', text: 'Check that the autoscaler reports real CPU metrics', after: 'hpa', check: (st, h) => h.ev('get', (e) => e.kind === 'hpas') && !!(D(st, 'frontend').template.resources.requests || {}).cpu },
      ],
      hints: ['oc set resources takes --requests and --limits as comma-separated cpu=…,memory=… lists. A memory limit below what the app needs gets it OOMKilled.', 'oc autoscale deployment/frontend --min … --max … --cpu-percent …, then oc get hpa (TARGETS shows <unknown> until a CPU request exists).', 'oc set resources deployment/frontend --requests=cpu=100m,memory=128Mi --limits=cpu=500m,memory=256Mi · oc autoscale deployment/frontend --min=2 --max=8 --cpu-percent=70 · oc get hpa'],
      learn: ['<b>Requests</b> decide scheduling and are guaranteed. <b>Limits</b> are hard caps: too much CPU gets throttled, too much memory gets OOMKilled.', 'Projects often have a LimitRange (defaults) and a ResourceQuota (totals). Check them with <code>oc describe quota</code>.', 'Once an HPA owns a deployment, manual <code>oc scale</code> changes are overridden.'],
    },
    {
      id: 'storage', chapter: 3, title: 'Data That Survives', xp: 300,
      solution: ['oc logs deployment/postgresql', 'oc set volume deployment/postgresql --add --name=pgdata --type=pvc --claim-name=pgdata --claim-size=1Gi --mount-path=/var/lib/pgsql/data', 16, 'oc delete pod $POD:postgresql', 16, 'oc logs deployment/postgresql'],
      brief: `<p><b>Incident review:</b> last night the PostgreSQL pod was rescheduled and <b>every order vanished</b>. Container filesystems are thrown away with the pod.</p>
<p>Give the database a 1&nbsp;Gi <b>PersistentVolumeClaim</b> mounted on its data directory. The database logs tell you which directory. Then prove the data survives a pod deletion.</p>`,
      setup: () => { const c = base(); const p = shop(c); frontend(c, p); postgres(c, p, 'orders'); api(c, p, { DATABASE_URL: 'postgresql://postgresql:5432/orders' }); S.settle(c, 24); return c; },
      objectives: [
        { id: 'log', text: 'Read the database logs to find its data directory', check: (st, h) => h.ev('logs', (e) => e.owner === 'postgresql') },
        { id: 'pvc', text: 'Mount a 1Gi PVC on the database data directory', check: (st) => D(st, 'postgresql').template.volumes.some((v) => v.type === 'pvc' && v.mountPath === '/var/lib/pgsql/data' && P(st).pvcs[v.claim]) },
        { id: 'up', text: 'PostgreSQL Running on the new storage', after: 'pvc', check: (st) => healthy(D(st, 'postgresql')) },
        { id: 'prove', text: 'Delete the database pod and see the data survive', after: 'up', check: (st, h) => h.evAfter('up', 'delete', (e) => e.kind === 'pods' && e.owner === 'postgresql') && healthy(D(st, 'postgresql')) },
      ],
      hints: ['The postgresql logs print the data directory and warn that nothing is mounted there.', 'oc set volume deployment/NAME --add --type=pvc --claim-name=… --claim-size=1Gi --mount-path=… creates the claim and mounts it in one go.', 'oc set volume deployment/postgresql --add --name=pgdata --type=pvc --claim-name=pgdata --claim-size=1Gi --mount-path=/var/lib/pgsql/data'],
      learn: ['A PVC asks for storage. A StorageClass provisions a PersistentVolume dynamically and <b>binds</b> it to the claim.', 'Block storage is usually <b>ReadWriteOnce</b>: one node at a time. Databases with replicas use one PVC per pod, through a StatefulSet.', 'Mounting a volume is not a backup. Use volume snapshots or OADP (OpenShift API for Data Protection).'],
    },
    {
      id: 'rbac', chapter: 3, title: 'Least Privilege', xp: 300,
      solution: ['oc policy add-role-to-user view alice', 'oc policy add-role-to-user edit bob', 'oc policy who-can delete pods', 'oc login -u alice -p alice', 'oc delete pod $POD:frontend'],
      brief: `<p>Two colleagues need access to <code>shop</code>: <b>alice</b> (auditor) should only <i>look</i>. <b>bob</b> (developer) needs to deploy and change apps, but not manage access.</p>
<p>Grant built-in cluster roles at project scope, check who can do what, then log in as alice to see her limits yourself. Her password is <code>alice</code>.</p>`,
      setup: () => { const c = base(); const p = shop(c); frontend(c, p, { replicas: 2 }); S.settle(c, 14); return c; },
      objectives: [
        { id: 'a', text: 'Give <code>alice</code> the <b>view</b> role in <code>shop</code>', check: (st) => P(st).rolebindings.some((r) => r.role === 'view' && r.subjects.includes('alice')) },
        { id: 'b', text: 'Give <code>bob</code> the <b>edit</b> role in <code>shop</code>', check: (st) => P(st).rolebindings.some((r) => r.role === 'edit' && r.subjects.includes('bob')) },
        { id: 'who', text: 'Check who can delete pods in <code>shop</code>', check: (st, h) => h.ev('who-can', (e) => e.verb === 'delete') },
        { id: 'deny', text: 'As alice, try to delete a pod and get <b>Forbidden</b>', check: (st, h) => h.ev('forbidden', (e) => e.user === 'alice') && !S.can(st, 'alice', 'shop', 'delete', 'pods') },
      ],
      hints: ['Project-level access is granted with oc policy add-role-to-user ROLE USER (or oc adm policy …).', 'oc policy who-can VERB RESOURCE lists who is allowed. Then oc login -u alice -p alice and try oc delete pod <name>.', 'oc policy add-role-to-user view alice · oc policy add-role-to-user edit bob · oc policy who-can delete pods · oc login -u alice -p alice · oc delete pod <pod>'],
      learn: ['<b>view</b>: read-only, Secrets excluded. <b>edit</b>: change most objects, but not RBAC. <b>admin</b>: full control of the project, including RoleBindings.', 'Bind roles to <b>groups</b> (synced from your identity provider) rather than to individual users.', 'Cluster-wide permissions use ClusterRoleBindings (<code>oc adm policy add-cluster-role-to-user</code>). Grant them sparingly.'],
    },
    {
      id: 's2i', chapter: 3, title: 'From Source', xp: 320,
      solution: ['oc new-app nodejs~https://github.com/northwind/catalog.git --name=catalog', 'oc logs -f bc/catalog', 16, 'oc expose svc/catalog', 'curl http://catalog-shop.apps.cluster.example.com'],
      brief: `<p>The new <b>catalog</b> service has no container image yet, only source code at <code>https://github.com/northwind/catalog.git</code>.</p>
<p>OpenShift's <b>Source-to-Image (S2I)</b> builds an image inside the cluster from a builder image plus your code, then deploys it. Pick the right builder for the language.</p>`,
      setup: () => { const c = base(); const p = shop(c); frontend(c, p); S.settle(c, 12); return c; },
      objectives: [
        { id: 'bc', text: 'Create the <code>catalog</code> app from source', check: (st) => !!P(st).bcs.catalog },
        { id: 'log', text: 'Follow the build logs', check: (st, h) => h.ev('logs', (e) => e.owner === 'catalog' && e.build) },
        { id: 'done', text: 'A catalog build completes successfully', check: (st) => Object.values(P(st).builds).some((b) => b.bc === 'catalog' && b.phase === 'Complete') },
        { id: 'run', text: 'The catalog pod is Running', check: (st) => healthy(D(st, 'catalog')) },
        { id: 'curl', text: 'Expose it and get HTTP 200 from its route', check: (st, h) => h.ev('curl', (e) => e.status === 200 && e.app === 'catalog') },
      ],
      hints: ['oc new-app accepts builder~repo to choose a builder, or a bare repo URL to auto-detect the language. The repository has a package.json.', 'oc logs -f bc/catalog follows the build. If a build fails with the wrong builder, remove everything with oc delete all -l app=catalog and try again.', `oc new-app nodejs~https://github.com/northwind/catalog.git --name=catalog · oc logs -f bc/catalog · oc expose svc/catalog · curl http://${host('catalog', 'shop')}`],
      learn: ['A <b>BuildConfig</b> describes how to build. Each run is a <b>Build</b>, and the result is pushed to an <b>ImageStream</b> in the internal registry.', 'Add a webhook trigger to rebuild on every git push. <code>oc start-build catalog</code> rebuilds by hand.', 'For CI/CD pipelines, OpenShift Pipelines (Tekton) and OpenShift GitOps (Argo CD) build on these same primitives.'],
    },
    // ===================== Final =====================
    {
      id: 'incident', chapter: 4, title: 'Black Friday Outage', xp: 500, timed: true,
      solution: ['oc project prod', 'oc status --suggest', 'oc scale deployment/frontend --replicas=2', 'oc set route-backends shop frontend=100', 'oc create secret generic payment-creds --from-literal=PAYMENT_TOKEN=tok_live_1', 20, 'curl https://shop.apps.cluster.example.com'],
      brief: `<p class="alarm"><b>SEV-1 · 09:02</b> The storefront <code>https://shop.${S.DOMAIN}</code> returns <i>Application is not available</i>, and checkout is down. Every second costs money.</p>
<p>Production runs in the <code>prod</code> project. Overnight changes broke more than one thing. Find every fault and restore service. Nobody will tell you the commands.</p>`,
      setup: () => {
        const c = base(); shop(c); const p = shop(c, 'prod');
        const d = S.mkDeployment(c, p, 'frontend', F1, { replicas: 2 }); S.mkService(c, p, 'frontend', 'frontend', 8080);
        S.mkRoute(c, p, 'shop', 'frontend-v0', { host: 'shop.' + S.DOMAIN });
        S.mkDeployment(c, p, 'checkout', 'quay.io/northwind/checkout:2.0', { replicas: 2, env: { PAYMENT_TOKEN: { ref: 'secret', name: 'payment-creds', key: 'PAYMENT_TOKEN' } } });
        S.mkService(c, p, 'checkout', 'checkout', 8080); S.mkRoute(c, p, 'checkout', 'checkout');
        S.settle(c, 14);
        d.replicas = 0; S.event(c, p, 'Normal', 'ScalingReplicaSet', 'deployment/frontend', `Scaled down replica set frontend-${d.hash} to 0`);
        S.settle(c, 6);
        c.project = 'shop';
        return c;
      },
      objectives: [
        { id: 'front', text: 'Storefront has at least 2 ready replicas', check: (st) => { const d = D(st, 'frontend', 'prod'); return !!d && d.replicas >= 2 && S.readyCount(d) >= 2; } },
        { id: 'route', text: 'The <code>shop</code> route sends traffic to a live service', check: (st) => { const p = P(st, 'prod'); const r = p && p.routes.shop; return !!r && !!p.services[r.service] && S.endpoints(st, p, p.services[r.service]).length > 0; } },
        { id: 'pay', text: 'Checkout healthy: all pods ready', check: (st) => healthy(D(st, 'checkout', 'prod')) },
        { id: 'verify', text: 'Verify with <code>curl</code>: storefront answers HTTP 200', check: (st, h) => curlOk(h, 'shop.' + S.DOMAIN) },
      ],
      hints: ['Switch to the prod project first. oc status and oc get all give an overview, and oc describe explains whatever looks wrong.', 'There are three faults: a deployment scaled to zero, a route aimed at a service that does not exist, and pods waiting for a Secret that is missing (oc describe pod shows which key they expect).', `oc project prod · oc scale deployment/frontend --replicas=2 · oc set route-backends shop frontend=100 · oc create secret generic payment-creds --from-literal=PAYMENT_TOKEN=tok_live_1 · curl https://shop.${S.DOMAIN}`],
      learn: ['Triage wide first (<code>oc status</code>, <code>oc get all</code>, <code>oc get events</code>), then go deep on each fault.', 'Pods in <b>CreateContainerConfigError</b> recover on their own once the missing ConfigMap or Secret appears.', 'Write the post-incident review: who scaled to zero, who renamed the service, and which guardrail (GitOps, admission policy, alerts) would have caught it.'],
    },
  ];

  const SANDBOX = {
    id: 'sandbox', chapter: -1, title: 'Sandbox', xp: 0, sandbox: true,
    brief: `<p>A blank cluster to experiment in. You are logged in as <code>developer</code> with an empty project <code>sandbox</code>.</p>
<p>Images available: <code>${F1}</code>, <code>${F2}</code> (broken), <code>${API}</code>, <code>quay.io/northwind/checkout:2.0</code>, <code>${PG}</code>. Source repo: <code>https://github.com/northwind/catalog.git</code>.</p>`,
    setup: () => { const c = base(); shop(c, 'sandbox'); return c; },
    objectives: [], hints: ['Type help for game commands, oc help for the CLI.', 'Try: oc new-app --image=quay.io/northwind/frontend:v1 --name=web', 'Nothing to win here, so break things freely.'], learn: [],
  };

  const fillTodos = (text, values) => String(text).replace(/<TODO:([\w.-]+)>/g, (m, id) => (values[id] !== undefined ? values[id] : m));
  // Chapters unlock as a whole: the first is open, each next one opens when the previous is cleared.
  // A chapter with any finished quest stays open (older saves), and skipAhead opens everything.
  function chapterState(done, skipAhead) {
    const isDone = (q) => done[q.id] !== undefined;
    const out = [];
    for (const ch of CHAPTERS) {
      const qs = QUESTS.filter((q) => q.chapter === ch.id);
      if (!qs.length) continue;
      const prev = out[out.length - 1];
      out.push({ id: ch.id, quests: qs, cleared: qs.every(isDone), unlocked: !prev || !!skipAhead || prev.cleared || qs.some(isDone) });
    }
    return out;
  }

  G.Quests = { CHAPTERS, QUESTS, SANDBOX, fillTodos, chapterState, H: { base, shop, frontend, postgres, api, healthy, curlOk, P, D, F1, F2, API, PG } };
})(typeof window !== 'undefined' ? window : globalThis);
