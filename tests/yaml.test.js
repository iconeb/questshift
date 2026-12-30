'use strict';
const assert = require('node:assert');
const YAML = require('../game/yaml.js');

let failures = 0;
function test(name, fn) {
  try { fn(); console.log('ok - ' + name); }
  catch (e) { failures++; console.log('FAIL - ' + name + ': ' + e.message); }
}
function expectError(name, text, msgSubstr, line) {
  test(name, () => {
    let threw = null;
    try { YAML.parse(text); } catch (e) { threw = e; }
    assert.ok(threw, 'expected error, got none');
    assert.ok(threw.message.indexOf(msgSubstr) !== -1, 'message mismatch: ' + threw.message);
    assert.strictEqual(threw.line, line, 'line mismatch: got ' + threw.line);
    assert.ok(threw.message.indexOf('yaml: line ' + line + ':') === 0, 'prefix mismatch: ' + threw.message);
  });
}

// ---- happy paths ----

test('NetworkPolicy full', () => {
  const text = `
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-frontend
  namespace: shop
spec:
  podSelector: {}
  policyTypes:
  - Ingress
  ingress:
  - from:
    - namespaceSelector:
        matchLabels:
          team: frontend
      podSelector:
        matchLabels:
          app: web
    ports:
    - protocol: TCP
      port: 8080
`;
  const [doc] = YAML.parse(text);
  assert.strictEqual(doc.apiVersion, 'networking.k8s.io/v1');
  assert.strictEqual(doc.kind, 'NetworkPolicy');
  assert.deepStrictEqual(doc.spec.podSelector, {});
  assert.deepStrictEqual(doc.spec.policyTypes, ['Ingress']);
  const ing = doc.spec.ingress[0];
  assert.strictEqual(ing.from[0].namespaceSelector.matchLabels.team, 'frontend');
  assert.strictEqual(ing.from[0].podSelector.matchLabels.app, 'web');
  assert.strictEqual(ing.ports[0].protocol, 'TCP');
  assert.strictEqual(ing.ports[0].port, 8080);
});

test('multi-doc file', () => {
  const text = `
foo: 1
---
bar: 2
---
baz: 3
...
`;
  const docs = YAML.parse(text);
  assert.strictEqual(docs.length, 3);
  assert.strictEqual(docs[0].foo, 1);
  assert.strictEqual(docs[1].bar, 2);
  assert.strictEqual(docs[2].baz, 3);
});

test('ACM Policy nested policy-templates', () => {
  const text = `
apiVersion: policy.open-cluster-management.io/v1
kind: Policy
metadata:
  name: policy-pod
  annotations:
    policy.open-cluster-management.io/categories: ""
spec:
  remediationAction: inform
  policy-templates:
  - objectDefinition:
      apiVersion: policy.open-cluster-management.io/v1
      kind: ConfigurationPolicy
      spec:
        object-templates:
        - complianceType: musthave
          objectDefinition:
            apiVersion: v1
            kind: Pod
            metadata:
              name: nginx
  - objectDefinition:
      kind: ConfigurationPolicy
`;
  const [doc] = YAML.parse(text);
  assert.strictEqual(doc.kind, 'Policy');
  assert.strictEqual(doc.metadata.annotations['policy.open-cluster-management.io/categories'], '');
  const tmpls = doc.spec['policy-templates'];
  assert.strictEqual(tmpls.length, 2);
  const objTmpl = tmpls[0].objectDefinition.spec['object-templates'][0];
  assert.strictEqual(objTmpl.complianceType, 'musthave');
  assert.strictEqual(objTmpl.objectDefinition.metadata.name, 'nginx');
  assert.strictEqual(tmpls[1].objectDefinition.kind, 'ConfigurationPolicy');
});

// ---- edge cases ----

test('empty doc skipped', () => {
  const text = `
---
# just a comment

---
foo: 1
`;
  const docs = YAML.parse(text);
  assert.strictEqual(docs.length, 1);
  assert.strictEqual(docs[0].foo, 1);
});

test('comments stripped, not inside quotes', () => {
  const text = `
foo: bar # a comment
msg: "a # not a comment"
note: 'b # also not a comment'
host: 8080-tcp# attached, not a comment
`;
  const [doc] = YAML.parse(text);
  assert.strictEqual(doc.foo, 'bar');
  assert.strictEqual(doc.msg, 'a # not a comment');
  assert.strictEqual(doc.note, 'b # also not a comment');
  assert.strictEqual(doc.host, '8080-tcp# attached, not a comment');
});

test('quoted empty string stays empty, not null', () => {
  const text = `
policy-group.network.openshift.io/ingress: ""
other: ''
nothing:
`;
  const [doc] = YAML.parse(text);
  assert.strictEqual(doc['policy-group.network.openshift.io/ingress'], '');
  assert.strictEqual(doc.other, '');
  assert.strictEqual(doc.nothing, null);
});

test('block scalars | |- > >-', () => {
  const text = `
literal: |
  line one
  line two
stripped: |-
  no trailing newline
folded: >
  folded
  text
foldedStripped: >-
  a
  b
`;
  const [doc] = YAML.parse(text);
  assert.strictEqual(doc.literal, 'line one\nline two\n');
  assert.strictEqual(doc.stripped, 'no trailing newline');
  assert.strictEqual(doc.folded, 'folded text\n');
  assert.strictEqual(doc.foldedStripped, 'a b');
});

test('flow maps and seqs nested', () => {
  const text = `
a: {b: 1, c: [x, "y", 'z'], d: {e: true}}
list: [1, 2, 3]
`;
  const [doc] = YAML.parse(text);
  assert.deepStrictEqual(doc.a, { b: 1, c: ['x', 'y', 'z'], d: { e: true } });
  assert.deepStrictEqual(doc.list, [1, 2, 3]);
});

test('scalar typing: numbers vs strings', () => {
  const text = `
version: v1
port: 8080
cidr: 10.0.0.0/8
anyCidr: 0.0.0.0/0
proto: "8080-tcp"
quotedNum: "42"
pi: 3.14
neg: -5
empty: ~
isNull: null
flag: true
glob: "*.example.com"
`;
  const [doc] = YAML.parse(text);
  assert.strictEqual(doc.version, 'v1');
  assert.strictEqual(doc.port, 8080);
  assert.strictEqual(doc.cidr, '10.0.0.0/8');
  assert.strictEqual(doc.anyCidr, '0.0.0.0/0');
  assert.strictEqual(doc.proto, '8080-tcp');
  assert.strictEqual(doc.quotedNum, '42');
  assert.strictEqual(doc.pi, 3.14);
  assert.strictEqual(doc.neg, -5);
  assert.strictEqual(doc.empty, null);
  assert.strictEqual(doc.isNull, null);
  assert.strictEqual(doc.flag, true);
  assert.strictEqual(doc.glob, '*.example.com');
});

test('sequence under key at same indent and deeper indent', () => {
  const text = `
same:
- a
- b
deeper:
  - c
  - d
`;
  const [doc] = YAML.parse(text);
  assert.deepStrictEqual(doc.same, ['a', 'b']);
  assert.deepStrictEqual(doc.deeper, ['c', 'd']);
});

test('nested list and list-of-mappings continuation (RHACM Placement)', () => {
  const text = `
apiVersion: cluster.open-cluster-management.io/v1beta1
kind: Placement
spec:
  predicates:
  - requiredClusterSelector:
      labelSelector:
        matchExpressions:
        - key: region
          operator: In
          values:
          - us-east
          - us-west
  tolerations:
  - key: cluster.open-cluster-management.io/unreachable
    operator: Exists
`;
  const [doc] = YAML.parse(text);
  const pred = doc.spec.predicates[0];
  const expr = pred.requiredClusterSelector.labelSelector.matchExpressions[0];
  assert.strictEqual(expr.key, 'region');
  assert.deepStrictEqual(expr.values, ['us-east', 'us-west']);
  assert.strictEqual(doc.spec.tolerations[0]['cluster.open-cluster-management.io/unreachable'], undefined);
  assert.strictEqual(doc.spec.tolerations[0].key, 'cluster.open-cluster-management.io/unreachable');
  assert.strictEqual(doc.spec.tolerations[0].operator, 'Exists');
});

test('quoted keys and keys with / . -', () => {
  const text = `
"quoted key": 1
cluster.open-cluster-management.io/placement: x
policy-group.network.openshift.io/ingress: ""
`;
  const [doc] = YAML.parse(text);
  assert.strictEqual(doc['quoted key'], 1);
  assert.strictEqual(doc['cluster.open-cluster-management.io/placement'], 'x');
  assert.strictEqual(doc['policy-group.network.openshift.io/ingress'], '');
});

// ---- error cases ----

expectError('tab indentation', 'foo:\n\tbar: 1\n', 'found character that cannot start any token', 2);

expectError('bad indentation / stray extra indent', 'foo: bar\n  baz: qux\n', 'mapping values are not allowed in this context', 2);

expectError('stray text, not a key', 'foo: bar\nbaz qux\n', 'did not find expected key', 2);

expectError('unclosed double-quote', 'foo: "bar\n', 'found unexpected end of stream', 1);

expectError('unclosed single-quote', "foo: 'bar\n", 'found unexpected end of stream', 1);

expectError('unclosed flow mapping', 'foo: {a: 1\n', 'found unexpected end of stream', 1);

expectError('unclosed flow sequence', 'foo: [1, 2\n', 'found unexpected end of stream', 1);

expectError('duplicate key', 'foo: 1\nfoo: 2\n', 'mapping key "foo" already defined at line 1', 2);

if (failures > 0) {
  console.log(failures + ' test(s) failed');
  process.exit(1);
} else {
  console.log('all tests passed');
}
