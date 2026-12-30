'use strict';
/* Chapter 7 + finale: multi-cluster management from an RHACM-style hub. Contexts: hub, prod-east, prod-west, dev-1, edge-7. */
(function (G) {
  const S = G.Sim, C = G.CRD, F = G.Fleet;
  const SET = F.SET_LABEL;
  const MANAGED = [
    { name: 'prod-east', region: 'us-east-1', cloud: 'Amazon' },
    { name: 'prod-west', region: 'us-west-2', cloud: 'Amazon' },
    { name: 'dev-1', region: 'eu-central-1', cloud: 'Azure' },
    { name: 'edge-7', region: 'ap-south-1', cloud: 'BareMetal', online: false },
  ];
  const hubOf = (W) => W.clusters.hub;
  const mc = (W, n) => C.get(hubOf(W), 'managedclusters', null, n);
  const lbl = (W, n) => (mc(W, n) || { metadata: {} }).metadata.labels || {};
  const decided = (W, ns, pl) => F.decisions(hubOf(W), ns, pl).slice().sort().join(',');
  const apply = (c, ns, yaml) => C.applyDocs(c, G.YAML.parse(yaml), { file: 'setup', verb: 'apply', ns, user: 'admin' });
  const route = (cl, name, ns) => `${name}-${ns}.apps.${cl}.example.com`;

  // Stage builders: each quest starts from the state the previous quests would leave.
  function fleet(stage) {
    const W = F.mkFleet({ managed: MANAGED.map((m) => ({ ...m })), hubNamespaces: ['rollouts'] });
    const hub = hubOf(W);
    if (stage >= 1) {
      for (const [n, env] of [['prod-east', 'prod'], ['prod-west', 'prod'], ['dev-1', 'dev'], ['edge-7', 'dev']]) lbl(W, n).env = env;
      apply(hub, null, 'apiVersion: cluster.open-cluster-management.io/v1beta2\nkind: ManagedClusterSet\nmetadata:\n  name: prod\nspec:\n  clusterSelector:\n    selectorType: ExclusiveClusterSetLabel\n---\napiVersion: cluster.open-cluster-management.io/v1beta2\nkind: ManagedClusterSetBinding\nmetadata:\n  name: prod\n  namespace: policies\nspec:\n  clusterSet: prod');
      lbl(W, 'prod-east')[SET] = 'prod'; lbl(W, 'prod-west')[SET] = 'prod';
    }
    if (stage >= 2) apply(hub, 'policies', 'apiVersion: cluster.open-cluster-management.io/v1beta1\nkind: Placement\nmetadata:\n  name: prod-clusters\n  namespace: policies\nspec:\n  clusterSets:\n  - prod\n  predicates:\n  - requiredClusterSelector:\n      labelSelector:\n        matchLabels:\n          env: prod');
    if (stage >= 3) {
      apply(hub, 'openshift-gitops', 'apiVersion: cluster.open-cluster-management.io/v1beta1\nkind: Placement\nmetadata:\n  name: all-openshift-clusters\n  namespace: openshift-gitops\nspec:\n  clusterSets:\n  - global\n  predicates:\n  - requiredClusterSelector:\n      labelSelector:\n        matchExpressions:\n        - key: local-cluster\n          operator: DoesNotExist\n  tolerations:\n  - key: cluster.open-cluster-management.io/unreachable\n    operator: Exists\n---\napiVersion: apps.open-cluster-management.io/v1beta1\nkind: GitOpsCluster\nmetadata:\n  name: argo-acm-importer\n  namespace: openshift-gitops\nspec:\n  argoServer:\n    cluster: local-cluster\n    argoNamespace: openshift-gitops\n  placementRef:\n    kind: Placement\n    apiVersion: cluster.open-cluster-management.io/v1beta1\n    name: all-openshift-clusters');
    }
    F.reconcile(W, true);
    S.settle(W, 4);
    return W;
  }

  const POLICY = `apiVersion: policy.open-cluster-management.io/v1
kind: Policy
metadata:
  name: shop-zero-trust
  namespace: policies
spec:
  remediationAction: inform        # start by only reporting
  disabled: false
  policy-templates:
  - objectDefinition:
      apiVersion: policy.open-cluster-management.io/v1
      kind: ConfigurationPolicy
      metadata:
        name: shop-zero-trust
      spec:
        severity: high
        object-templates:
        - complianceType: musthave
          objectDefinition:
            apiVersion: v1
            kind: Namespace
            metadata:
              name: shop
        - complianceType: <TODO:compliance-type>
          objectDefinition:
            apiVersion: networking.k8s.io/v1
            kind: NetworkPolicy
            metadata:
              name: default-deny
              namespace: shop
            spec:
              podSelector: {}
              policyTypes:
              - Ingress
---
apiVersion: policy.open-cluster-management.io/v1
kind: PlacementBinding
metadata:
  name: shop-zero-trust
  namespace: policies
placementRef:
  apiGroup: cluster.open-cluster-management.io
  kind: Placement
  name: <TODO:placement>
subjects:
- apiGroup: policy.open-cluster-management.io
  kind: Policy
  name: shop-zero-trust
`;
  const APPSET = `apiVersion: cluster.open-cluster-management.io/v1beta1
kind: Placement
metadata:
  name: storefront-prod
  namespace: openshift-gitops
spec:
  clusterSets:
  - global
  predicates:
  - requiredClusterSelector:
      labelSelector:
        matchLabels:
          env: <TODO:env>
---
apiVersion: argoproj.io/v1alpha1
kind: ApplicationSet
metadata:
  name: storefront
  namespace: openshift-gitops
spec:
  generators:
  - clusterDecisionResource:
      configMapRef: acm-placement
      labelSelector:
        matchLabels:
          cluster.open-cluster-management.io/placement: <TODO:placement-name>
      requeueAfterSeconds: 180
  template:
    metadata:
      name: '{{name}}-storefront'
    spec:
      project: default
      source:
        repoURL: https://github.com/northwind/fleet-apps.git
        targetRevision: main
        path: <TODO:repo-path>
      destination:
        server: '{{server}}'
        namespace: storefront
      syncPolicy:
        automated:
          prune: true
          selfHeal: true
        syncOptions:
        - <TODO:sync-option>
`;

  const QUESTS = [
    {
      id: 'hub', chapter: 6, title: 'The Hub', xp: 350,
      brief: `<p>Northwind now runs <b>five OpenShift clusters</b>, managed from one <b>hub</b> with Red Hat Advanced Cluster Management (RHACM). Each managed cluster runs an agent that reports to the hub.</p>
<p>Your kubeconfig already holds a context for every cluster (user <code>admin</code>). Get to know the fleet, and find out why one cluster has gone quiet. On the map, walking onto another island switches your context.</p>`,
      setup: () => fleet(0),
      solution: ['oc get managedclusters', 'oc describe managedcluster edge-7', 'oc config get-contexts', 'oc config use-context prod-west', 'oc get nodes', 'oc config use-context hub'],
      objectives: [
        { id: 'list', text: 'List the managed clusters from the hub', check: (st, h) => h.ev('get', (e) => e.kind === 'managedclusters') },
        { id: 'why', text: 'Find out why <code>edge-7</code> is not Available', check: (st, h) => h.ev('describe', (e) => e.kind === 'managedclusters' && e.name === 'edge-7') },
        { id: 'ctx', text: 'List your kubeconfig contexts', check: (st, h) => h.ev('get-contexts') },
        { id: 'west', text: 'Switch to <code>prod-west</code> and list its nodes', check: (st, h) => h.ev('get', (e) => e.kind === 'nodes' && e.cluster === 'prod-west') },
        { id: 'back', text: 'Return to the hub context', after: 'west', check: (st, h, W) => W.current === 'hub' },
      ],
      hints: ['Hub-side cluster objects are ManagedClusters (short name: mcl). Their conditions tell you whether the agent still reports in.', 'oc describe managedcluster edge-7 shows the conditions. oc config get-contexts lists contexts and oc config use-context NAME switches.', 'oc get managedclusters · oc describe managedcluster edge-7 · oc config get-contexts · oc config use-context prod-west · oc get nodes · oc config use-context hub'],
      learn: ['<b>AVAILABLE=Unknown</b> means the klusterlet agent stopped renewing its lease. The cluster may be down, or only its network path to the hub.', 'The hub also manages itself as <code>local-cluster</code>.', 'Every managed cluster has a namespace of the same name on the hub. Add-ons and per-cluster policies live there.'],
    },
    {
      id: 'sets', chapter: 6, title: 'Sets and Labels', xp: 360,
      brief: `<p>Labels drive everything in fleet management. Tag clusters by environment, then group the production clusters into a <b>ManagedClusterSet</b> called <code>prod</code> that the <code>policies</code> namespace may use.</p>
<p>A cluster belongs to exactly one set through the label <code>${SET}</code>. A namespace may only target sets bound to it by a <b>ManagedClusterSetBinding</b>.</p>`,
      setup: () => fleet(0),
      files: {
        'clusterset.yaml': `apiVersion: cluster.open-cluster-management.io/v1beta2
kind: ManagedClusterSet
metadata:
  name: prod
spec:
  clusterSelector:
    selectorType: ExclusiveClusterSetLabel
---
apiVersion: cluster.open-cluster-management.io/v1beta2
kind: ManagedClusterSetBinding
metadata:
  name: <TODO:binding-name>      # a binding must be named after the set it binds
  namespace: policies
spec:
  clusterSet: prod
`,
      },
      forms: { 'clusterset.yaml': { 'binding-name': { q: 'What must the ManagedClusterSetBinding be named?', options: ['prod', 'policies', 'prod-binding', 'default'] } } },
      solution: ['oc label managedcluster prod-east env=prod', 'oc label managedcluster prod-west env=prod', 'oc label managedcluster dev-1 env=dev', { fill: 'clusterset.yaml', with: { 'binding-name': 'prod' } }, 'oc apply -f clusterset.yaml',
        `oc label managedcluster prod-east ${SET}=prod --overwrite`, `oc label managedcluster prod-west ${SET}=prod --overwrite`, 'oc get managedclustersets'],
      objectives: [
        { id: 'prod', text: 'Label <code>prod-east</code> and <code>prod-west</code> with <code>env=prod</code>', check: (st, h, W) => lbl(W, 'prod-east').env === 'prod' && lbl(W, 'prod-west').env === 'prod' },
        { id: 'dev', text: 'Label <code>dev-1</code> with <code>env=dev</code>', check: (st, h, W) => lbl(W, 'dev-1').env === 'dev' },
        { id: 'set', text: 'Create the ManagedClusterSet <code>prod</code>', check: (st, h, W) => !!C.get(hubOf(W), 'managedclustersets', null, 'prod') },
        { id: 'members', text: 'The <code>prod</code> set holds exactly prod-east and prod-west', check: (st, h, W) => F.setMembers(hubOf(W), 'prod').sort().join(',') === 'prod-east,prod-west' },
        { id: 'bind', text: 'Bind <code>prod</code> to the <code>policies</code> namespace', check: (st, h, W) => C.list(hubOf(W), 'managedclustersetbindings', 'policies').some((b) => b.metadata.name === 'prod' && b.spec.clusterSet === 'prod') },
      ],
      hints: ['oc label managedcluster NAME key=value works like labels anywhere. Use --overwrite to change an existing value.', `Moving a cluster into a set means setting its ${SET} label (it starts as "default"). The binding YAML has one blank.`, `oc label managedcluster prod-east env=prod (and prod-west) · oc label managedcluster dev-1 env=dev · fill clusterset.yaml with "prod" and apply · oc label managedcluster prod-east ${SET}=prod --overwrite (and prod-west)`],
      learn: ['ManagedClusterSets are also an RBAC boundary: who may <i>bind</i> a set decides who may deploy to its clusters.', 'The built-in <code>global</code> set contains every cluster. <code>default</code> collects clusters that have no other set.', 'Use labels for <i>what a cluster is</i> (env, region, tier) and sets for <i>who may use it</i>.'],
    },
    {
      id: 'placement', chapter: 6, title: 'Choose Wisely', xp: 380,
      brief: `<p>A <b>Placement</b> picks clusters: it takes the sets bound to its namespace, filters them with label predicates, skips unreachable clusters, and records the result in a <b>PlacementDecision</b>. Policies and apps follow those decisions.</p>
<p>Write the <code>prod-clusters</code> placement in <code>policies</code>. Then repair the <code>canary</code> placement in <code>rollouts</code>, which selects nothing and nobody knows why.</p>`,
      setup: () => { const W = fleet(1); apply(hubOf(W), 'rollouts', 'apiVersion: cluster.open-cluster-management.io/v1beta1\nkind: Placement\nmetadata:\n  name: canary\n  namespace: rollouts\nspec:\n  numberOfClusters: 1\n  clusterSets:\n  - prod\n  predicates:\n  - requiredClusterSelector:\n      labelSelector:\n        matchLabels:\n          env: prod'); F.reconcile(W, true); return W; },
      files: {
        'placement.yaml': `apiVersion: cluster.open-cluster-management.io/v1beta1
kind: Placement
metadata:
  name: prod-clusters
  namespace: policies
spec:
  clusterSets:
  - <TODO:cluster-set>
  predicates:
  - requiredClusterSelector:
      labelSelector:
        matchLabels:
          <TODO:label-key>: <TODO:label-value>
`,
        'rollouts-binding.yaml': `apiVersion: cluster.open-cluster-management.io/v1beta2
kind: <TODO:kind>
metadata:
  name: prod
  namespace: <TODO:namespace>
spec:
  clusterSet: prod
`,
      },
      forms: {
        'placement.yaml': { 'cluster-set': { q: 'Which ManagedClusterSet holds the production clusters?', options: ['prod', 'global', 'default', 'policies'] }, 'label-key': { q: 'Which label key marks the environment?', options: ['env', 'region', 'vendor', 'name'] }, 'label-value': { q: 'Which value marks production?', options: ['prod', 'production', 'true', 'us-east-1'] } },
        'rollouts-binding.yaml': { kind: { q: 'Which kind lets a namespace use a ManagedClusterSet?', options: ['ManagedClusterSetBinding', 'PlacementBinding', 'RoleBinding', 'ClusterSetRef'] }, namespace: { q: 'Which namespace holds the canary placement?', options: ['rollouts', 'policies', 'open-cluster-management', 'default'] } },
      },
      solution: [{ fill: 'placement.yaml', with: { 'cluster-set': 'prod', 'label-key': 'env', 'label-value': 'prod' } }, 'oc apply -f placement.yaml', 'oc get placementdecisions -n policies', 'oc describe placement canary -n rollouts',
        { fill: 'rollouts-binding.yaml', with: { kind: 'ManagedClusterSetBinding', namespace: 'rollouts' } }, 'oc apply -f rollouts-binding.yaml', 'oc get placements -A'],
      objectives: [
        { id: 'pl', text: 'Placement <code>prod-clusters</code> is satisfied', check: (st, h, W) => { const p = C.get(hubOf(W), 'placements', 'policies', 'prod-clusters'); return !!p && (p.status.conditions || []).some((x) => x.type === 'PlacementSatisfied' && x.status === 'True'); } },
        { id: 'dec', text: 'Its decision is exactly prod-east and prod-west', check: (st, h, W) => decided(W, 'policies', 'prod-clusters') === 'prod-east,prod-west' },
        { id: 'read', text: 'Read the PlacementDecision', check: (st, h) => h.ev('get', (e) => e.kind === 'placementdecisions') || h.ev('describe', (e) => e.kind === 'placementdecisions') },
        { id: 'diag', text: 'Diagnose <code>canary</code>: describe it', check: (st, h) => h.ev('describe', (e) => e.kind === 'placements' && e.name === 'canary') },
        { id: 'canary', text: '<code>canary</code> now selects one production cluster', check: (st, h, W) => ['prod-east', 'prod-west'].includes(decided(W, 'rollouts', 'canary')) },
      ],
      hints: ['A Placement only sees clusters in ManagedClusterSets bound to its own namespace.', 'oc describe placement canary -n rollouts shows a PlacementMisconfigured condition. The rollouts namespace has no binding for the prod set.', 'Fill placement.yaml with prod · env · prod. Fill rollouts-binding.yaml with ManagedClusterSetBinding · rollouts. Apply both.'],
      learn: ['Placement pipeline: bound sets → predicates (labels, claims) → taints/tolerations → prioritizers → <code>numberOfClusters</code>.', 'Unreachable clusters get the taint <code>cluster.open-cluster-management.io/unreachable</code> and drop out of decisions unless the placement tolerates it.', 'Many consumers read the same decisions: policies, ApplicationSets, add-ons.'],
    },
    {
      id: 'governance', chapter: 6, title: 'Law of the Land', xp: 420,
      brief: `<p>Every production cluster must have a <code>shop</code> namespace with a <b>default-deny NetworkPolicy</b>, and must keep it. A governance <b>Policy</b> describes the desired state. A <b>PlacementBinding</b> attaches it to your <code>prod-clusters</code> placement.</p>
<p>Roll it out safely: <b>inform</b> first to see who is non-compliant, then <b>enforce</b> so the hub fixes the clusters. Afterwards, test it with a little sabotage.</p>`,
      setup: () => { const W = fleet(2); S.mkProject(W.clusters['prod-west'], 'shop', 'admin'); return W; },
      files: { 'policy.yaml': POLICY },
      forms: { 'policy.yaml': { 'compliance-type': { q: 'The NetworkPolicy must exist. Which complianceType?', options: ['musthave', 'mustnothave', 'mustonlyhave', 'enforce'] }, placement: { q: 'Which Placement should this policy follow?', options: ['prod-clusters', 'canary', 'shop-zero-trust', 'global'] } } },
      solution: [{ fill: 'policy.yaml', with: { 'compliance-type': 'musthave', placement: 'prod-clusters' } }, 'oc apply -f policy.yaml', 4, 'oc get policies -n policies', 'oc describe policy shop-zero-trust -n policies',
        `oc patch policy shop-zero-trust -n policies --type=merge -p '{"spec":{"remediationAction":"enforce"}}'`, 4, 'oc config use-context prod-east', 'oc get networkpolicy -n shop', 'oc config use-context prod-west', 'oc delete networkpolicy default-deny -n shop', 8, 'oc get networkpolicy -n shop'],
      objectives: [
        { id: 'inform', text: 'The policy reports <b>NonCompliant</b> in inform mode', check: (st, h, W) => { const p = C.get(hubOf(W), 'policies', 'policies', 'shop-zero-trust'); return !!p && /inform/i.test(p.spec.remediationAction || 'inform') && p.status.compliant === 'NonCompliant'; } },
        { id: 'why', text: 'Read why it is non-compliant (describe the policy)', check: (st, h) => h.ev('describe', (e) => e.kind === 'policies') },
        { id: 'enforce', text: 'Enforce it: Compliant on both prod clusters', after: 'inform', check: (st, h, W) => { const p = C.get(hubOf(W), 'policies', 'policies', 'shop-zero-trust'); return !!p && /enforce/i.test(p.spec.remediationAction) && p.status.compliant === 'Compliant' && p.status.status.length === 2; } },
        { id: 'see', text: 'On <code>prod-east</code>, see the NetworkPolicy the hub created', after: 'enforce', check: (st, h) => h.ev('get', (e) => e.kind === 'networkpolicies' && e.cluster === 'prod-east') },
        { id: 'drift', text: 'Delete it on <code>prod-west</code> and watch it come back', after: 'enforce', check: (st, h, W) => h.ev('delete', (e) => e.kind === 'networkpolicies' && e.cluster === 'prod-west') && !!C.get(W.clusters['prod-west'], 'networkpolicies', 'shop', 'default-deny') },
      ],
      hints: ['policy.yaml has two blanks: the complianceType for "this object must exist", and the placement name. Apply it on the hub.', 'oc describe policy shows per-cluster messages. Switch to enforce by patching spec.remediationAction, or editing the file and re-applying. Policies re-evaluate every few seconds.', `Fill musthave · prod-clusters, apply · oc patch policy shop-zero-trust -n policies --type=merge -p '{"spec":{"remediationAction":"enforce"}}' · oc config use-context prod-east · oc get networkpolicy -n shop · switch to prod-west and oc delete networkpolicy default-deny -n shop`],
      learn: ['<b>inform</b> reports drift and <b>enforce</b> fixes it. Roll out with inform, review, then enforce.', 'The hub copies each policy into the managed-cluster namespaces (<code>policies.shop-zero-trust</code> in <code>prod-east</code>). Run <code>oc get policy -A</code> to see them.', 'Object templates apply in order, so the Namespace must come before objects inside it.'],
    },
    {
      id: 'gitops', chapter: 6, title: 'Ship to the Fleet', xp: 420,
      brief: `<p>Deploy the storefront to <b>every production cluster</b> with OpenShift GitOps (Argo CD). An <b>ApplicationSet</b> with the <code>clusterDecisionResource</code> generator stamps out one Application per cluster that a Placement selects.</p>
<p>The hub already registers the managed clusters with Argo CD (<code>GitOpsCluster</code> in <code>openshift-gitops</code>). The manifests live in <code>https://github.com/northwind/fleet-apps.git</code>, directory <code>storefront</code>.</p>`,
      setup: () => fleet(3),
      files: { 'appset.yaml': APPSET },
      forms: { 'appset.yaml': { env: { q: 'Which env label selects production clusters?', options: ['prod', 'dev', 'production', 'global'] }, 'placement-name': { q: 'Which placement feeds the generator?', options: ['storefront-prod', 'all-openshift-clusters', 'prod-clusters', 'storefront'] }, 'repo-path': { q: 'Which repo directory holds the storefront manifests?', options: ['storefront', 'apps/storefront', '/', 'inventory'] }, 'sync-option': { q: 'The storefront namespace does not exist yet. Which sync option creates it?', options: ['CreateNamespace=true', 'Prune=true', 'Replace=true', 'Validate=false'] } } },
      solution: [{ fill: 'appset.yaml', with: { env: 'prod', 'placement-name': 'storefront-prod', 'repo-path': 'storefront', 'sync-option': 'CreateNamespace=true' } }, 'oc apply -f appset.yaml', 20, 'oc get applications -n openshift-gitops', `curl http://${route('prod-east', 'storefront', 'storefront')}`, `curl http://${route('prod-west', 'storefront', 'storefront')}`],
      objectives: [
        { id: 'apps', text: 'One Application per prod cluster is generated', check: (st, h, W) => C.list(hubOf(W), 'applications', 'openshift-gitops').map((a) => a.metadata.name).sort().join(',') === 'prod-east-storefront,prod-west-storefront' },
        { id: 'healthy', text: 'Both Applications are <b>Synced</b> and <b>Healthy</b>', check: (st, h, W) => { const as = C.list(hubOf(W), 'applications', 'openshift-gitops'); return as.length === 2 && as.every((a) => a.status.sync.status === 'Synced' && a.status.health.status === 'Healthy'); } },
        { id: 'look', text: 'Check the Applications from the hub', check: (st, h) => h.ev('get', (e) => e.kind === 'applications') },
        { id: 'east', text: 'Storefront answers on prod-east', check: (st, h) => h.ev('curl', (e) => e.status === 200 && e.app === 'storefront' && e.cluster === 'prod-east') },
        { id: 'westc', text: 'Storefront answers on prod-west', check: (st, h) => h.ev('curl', (e) => e.status === 200 && e.app === 'storefront' && e.cluster === 'prod-west') },
      ],
      hints: ['appset.yaml contains a Placement and an ApplicationSet. The generator finds the placement through a label selector.', 'If Applications stay OutOfSync with "namespaces not found", look at syncOptions. oc describe application NAME -n openshift-gitops shows the reason. Routes are storefront-storefront.apps.<cluster>.example.com.', 'Fill: prod · storefront-prod · storefront · CreateNamespace=true. Apply it, then curl http://storefront-storefront.apps.prod-east.example.com and the prod-west equivalent.'],
      learn: ['Placement plus ApplicationSet means a new cluster labeled <code>env=prod</code> gets the storefront automatically.', '<code>{{name}}</code> and <code>{{server}}</code> come from each PlacementDecision entry.', 'Git stays the source of truth: <code>selfHeal</code> reverts manual changes on the clusters.'],
    },
    {
      id: 'submariner', chapter: 6, title: 'Across the Divide', xp: 450,
      brief: `<p>The storefront on <b>prod-west</b> needs live stock numbers, but the <code>inventory</code> service only runs on <b>prod-east</b>. Pods on different clusters cannot reach each other by default.</p>
<p><b>Submariner</b> connects cluster networks within a ManagedClusterSet and adds DNS names like <code>svc.ns.svc.clusterset.local</code> for <i>exported</i> services. The storefront already points at that name. Make it resolve.</p>`,
      setup: () => {
        const W = fleet(1);
        const hub = hubOf(W);
        apply(hub, 'prod-east', 'apiVersion: addon.open-cluster-management.io/v1alpha1\nkind: ManagedClusterAddOn\nmetadata:\n  name: submariner\n  namespace: prod-east\nspec:\n  installNamespace: submariner-operator');
        const east = W.clusters['prod-east'], west = W.clusters['prod-west'];
        const se = S.mkProject(east, 'stock', 'admin');
        S.mkDeployment(east, se, 'inventory', 'quay.io/northwind/inventory:1.2', { replicas: 2 }); S.mkService(east, se, 'inventory', 'inventory', 8080);
        const sw = S.mkProject(west, 'storefront', 'admin');
        S.mkDeployment(west, sw, 'storefront', 'quay.io/northwind/storefront:3.0', { replicas: 2, env: { INVENTORY_URL: 'http://inventory.stock.svc.clusterset.local:8080' } }); S.mkService(west, sw, 'storefront', 'storefront', 8080); S.mkRoute(west, sw, 'storefront', 'storefront');
        S.settle(W, 14); return W;
      },
      files: {
        'submariner-addon.yaml': `apiVersion: addon.open-cluster-management.io/v1alpha1
kind: ManagedClusterAddOn
metadata:
  name: submariner
  namespace: <TODO:cluster-namespace>   # add-ons live in the hub namespace named after the managed cluster
spec:
  installNamespace: submariner-operator
`,
      },
      forms: { 'submariner-addon.yaml': { 'cluster-namespace': { q: 'In which hub namespace do you enable an add-on for prod-west?', options: ['prod-west', 'submariner-operator', 'open-cluster-management', 'policies'] } } },
      solution: [`curl http://${route('prod-west', 'storefront', 'storefront')}`, 'oc get managedclusteraddons -A', { fill: 'submariner-addon.yaml', with: { 'cluster-namespace': 'prod-west' } }, 'oc apply -f submariner-addon.yaml', 'oc config use-context prod-east', 'subctl export service --namespace stock inventory', 'subctl show connections', `curl http://${route('prod-west', 'storefront', 'storefront')}`],
      objectives: [
        { id: 'see', text: 'See the problem: the storefront on prod-west shows inventory unavailable', check: (st, h) => h.ev('curl', (e) => e.cluster === 'prod-west' && /inventory: unavailable/.test(e.body)) },
        { id: 'addon', text: 'Enable the Submariner add-on for <code>prod-west</code> (from the hub)', check: (st, h, W) => !!C.get(hubOf(W), 'managedclusteraddons', 'prod-west', 'submariner') },
        { id: 'export', text: 'Export the <code>inventory</code> service on prod-east', check: (st, h, W) => !!C.get(W.clusters['prod-east'], 'serviceexports', 'stock', 'inventory') },
        { id: 'conn', text: 'Check the tunnels with <code>subctl show connections</code>', check: (st, h) => h.ev('subctl-show') },
        { id: 'ok', text: 'The prod-west storefront shows stock served from prod-east', check: (st, h) => h.ev('curl', (e) => e.cluster === 'prod-west' && /from prod-east/.test(e.body)) },
      ],
      hints: ['Cross-cluster service discovery needs Submariner on both ends, both clusters in the same ManagedClusterSet, and the service exported where it runs.', 'oc get managedclusteraddons -A on the hub shows which clusters run the add-on. Exporting happens on the cluster that owns the service: switch context, then use subctl export service.', 'Fill submariner-addon.yaml with prod-west and apply it on the hub · oc config use-context prod-east · subctl export service --namespace stock inventory · curl the prod-west storefront route'],
      learn: ['Submariner builds encrypted tunnels between gateway nodes. <b>Lighthouse</b> serves DNS for <code>clusterset.local</code>.', 'A <code>ServiceExport</code> publishes a service. Peer clusters see a matching <code>ServiceImport</code>.', 'Overlapping pod CIDRs need <b>Globalnet</b>. Plan non-overlapping networks for new clusters.'],
    },
    {
      id: 'regiondown', chapter: 7, title: 'Region Down', xp: 600, timed: true,
      brief: `<p class="alarm"><b>SEV-1 · 03:14</b> AWS <b>us-east-1</b> is having a bad night. <code>prod-east</code> has gone dark, and it was the only cluster serving the storefront.</p>
<p>Production must run on a <b>healthy prod cluster</b>, and on nothing else. Work from the hub. Someone "simplified" a few things last week.</p>`,
      setup: () => {
        const W = fleet(3);
        const hub = hubOf(W);
        lbl(W, 'dev-1').env = 'prod';
        apply(hub, 'openshift-gitops', G.Quests.fillTodos(APPSET, { env: 'prod', 'placement-name': 'storefront-prod', 'repo-path': 'storefront', 'sync-option': 'CreateNamespace=true' }));
        const pl = C.get(hub, 'placements', 'openshift-gitops', 'storefront-prod');
        pl.spec.numberOfClusters = 1;
        pl.spec.predicates = [{ requiredClusterSelector: { labelSelector: { matchLabels: { region: 'us-east-1' } } } }];
        F.reconcile(W, true); S.settle(W, 20);
        W.clusters['prod-east'].online = false;
        F.reconcile(W, true); S.settle(W, 2);
        return W;
      },
      solution: ['oc get managedclusters --show-labels', 'oc describe placement storefront-prod -n openshift-gitops', 'oc label managedcluster dev-1 env=dev --overwrite',
        `oc patch placement storefront-prod -n openshift-gitops --type=merge -p '{"spec":{"predicates":[{"requiredClusterSelector":{"labelSelector":{"matchLabels":{"env":"prod"}}}}]}}'`, 20, 'oc get applications -n openshift-gitops', `curl http://${route('prod-west', 'storefront', 'storefront')}`],
      objectives: [
        { id: 'triage', text: 'Confirm from the hub which cluster is unreachable', check: (st, h) => h.ev('get', (e) => e.kind === 'managedclusters') || h.ev('describe', (e) => e.kind === 'managedclusters') },
        { id: 'west', text: 'The storefront Application on <code>prod-west</code> is Healthy', check: (st, h, W) => { const a = C.get(hubOf(W), 'applications', 'openshift-gitops', 'prod-west-storefront'); return !!a && a.status.health.status === 'Healthy'; } },
        { id: 'nodev', text: 'No production storefront on dev clusters', after: 'west', check: (st, h, W) => !(W.clusters['dev-1'].projects.storefront && W.clusters['dev-1'].projects.storefront.deployments.storefront) && lbl(W, 'dev-1').env !== 'prod' },
        { id: 'verify', text: 'Verify: the prod-west storefront answers 200', check: (st, h) => h.ev('curl', (e) => e.status === 200 && e.app === 'storefront' && e.cluster === 'prod-west') },
      ],
      hints: ['Follow the chain: ManagedCluster status → Placement storefront-prod → ApplicationSet → Applications. Look at labels with --show-labels.', 'The placement is pinned to region=us-east-1 with numberOfClusters: 1. Unreachable clusters drop out on their own, but a mislabeled cluster sorts first.', `oc label managedcluster dev-1 env=dev --overwrite · oc patch placement storefront-prod -n openshift-gitops --type=merge -p '{"spec":{"predicates":[{"requiredClusterSelector":{"labelSelector":{"matchLabels":{"env":"prod"}}}}]}}' · curl the prod-west storefront route`],
      learn: ['Select by <b>what a cluster is</b> (env=prod), not <b>where it is</b>, so failover needs no edits.', 'Labels are part of production configuration. Guard them with RBAC and review them like code (GitOps for the hub itself).', 'For active-active, run the app on N clusters (numberOfClusters ≥ 2) behind a global load balancer.'],
    },
  ];

  G.Quests.QUESTS.push(...QUESTS);
})(typeof window !== 'undefined' ? window : globalThis);
