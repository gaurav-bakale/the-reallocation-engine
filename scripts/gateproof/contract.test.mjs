import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  canonicalJson,
  checkDrift,
  deriveSnapshotClassification,
  deriveSnapshotClassificationRegistry,
  fingerprintSourceSet,
  loadContract,
  parseLinkedArtifactFrontmatter,
  reconcileSnapshotClassification,
  validateContract,
} from './contract.mjs';

const APPROVED_RULES = {
  G1: ['book-backed', 'zero-gate-annihilation'],
  G2: ['book-backed', 'vote-non-rescue'],
  G3: ['book-backed', 'gate-monotonicity'],
  G4: ['book-backed', 'gate-commutativity-for-arithmetic'],
  G5: ['implementation-snapshot', 'role-permutation-independence'],
  G6: ['verified-data', 'provenance-noninterference'],
  G7: ['book-backed', 'override-isolation'],
  G8: ['verified-data', 'fail-closed-evidence'],
  G9: ['verified-data', 'trace-reconciliation'],
  G10: ['implementation-snapshot', 'deterministic-decision-content'],
};

const valid = {
  contract_id: 'role-scorer-hard-gates',
  contract_version: '1.1.0',
  fixture_domain: 'gateproof-v1',
  allowed_sources: ['record', 'model-judgment', 'your-input'],
  recommendation_order: { Skip: 0, Consider: 1, Apply: 2 },
  required_gates: {
    liveness: { path: 'liveness.factor', min: 0, max: 1 },
    timeline: { path: 'timeline.factor', min: 0, max: 1 },
  },
  rules: Object.entries(APPROVED_RULES).map(([id, [evidence_level, relation]]) => ({
    id,
    evidence_level,
    relation,
  })),
  mutation_registry: [
    { id: 'gate-as-vote', targeted_rules: ['G1'] },
    { id: 'liveness-ignored', targeted_rules: ['G1'] },
    { id: 'timeline-ignored', targeted_rules: ['G1'] },
    { id: 'missing-is-healthy', targeted_rules: ['G8'] },
    { id: 'invalid-value-clamped', targeted_rules: ['G8'] },
    { id: 'override-rewrites-machine', targeted_rules: ['G7'] },
    { id: 'provenance-dropped', targeted_rules: ['G6'] },
  ],
  implementation_snapshot: {
    contract_version: '1.1.0',
    weights: { sponsorship: 0.35, fit: 0.30, role_quality: 0 },
    apply_threshold: 0.30,
    consider_floor: 0.20,
    gate_zero: 0.05,
    soft_timeline_threshold: 0.6,
    unsettled: ['weights.role_quality', 'consider_floor', 'gate_zero', 'soft_timeline_threshold'],
  },
  linked_artifacts: {
    recipe: 'recipes/gateproof.md',
    card: 'recipes/gateproof.card.md',
  },
};

test('primary contract version is a semantic version', () => {
  for (const contractVersion of ['latest', '1', '01.1.0', '1.01.0', '1.1.00', 'v1.1.0']) {
    const candidate = structuredClone(valid);
    candidate.contract_version = contractVersion;
    candidate.implementation_snapshot.contract_version = contractVersion;
    assert.throws(() => validateContract(candidate), /contract_version must be a semantic version/, contractVersion);
  }
  assert.equal(validateContract(structuredClone(valid)).contract_version, '1.1.0');
});

test('contract snapshot requires the declared soft-timeline asymmetry threshold', () => {
  const missing = structuredClone(valid);
  delete missing.implementation_snapshot.soft_timeline_threshold;
  const malformed = structuredClone(valid);
  malformed.implementation_snapshot.soft_timeline_threshold = '0.6';

  assert.throws(() => validateContract(missing), /missing required key: soft_timeline_threshold/);
  assert.throws(() => validateContract(malformed), /soft_timeline_threshold must be a finite number/);
});

test('stored contract labels the soft-timeline threshold as unsettled policy', () => {
  const storedContract = loadContract('recipes/contracts/role-scorer-gates.v1.json');
  assert.ok(storedContract.implementation_snapshot.unsettled.includes('soft_timeline_threshold'));
});

test('normative snapshot registry independently derives the exact seven current semantics', () => {
  assert.deepEqual(deriveSnapshotClassificationRegistry(valid), [
    { snapshot_id: 'SNAPSHOT:consider-floor:below', snapshot_field: 'consider_floor', position: 'below', role_id: 'snapshot-consider-floor-below', expected_composite: 0.1999, expected_machine_recommendation: 'Skip', liveness_factor: 1, timeline_factor: 1 },
    { snapshot_id: 'SNAPSHOT:consider-floor:at', snapshot_field: 'consider_floor', position: 'at', role_id: 'snapshot-consider-floor-at', expected_composite: 0.2, expected_machine_recommendation: 'Consider', liveness_factor: 1, timeline_factor: 1 },
    { snapshot_id: 'SNAPSHOT:consider-floor:above', snapshot_field: 'consider_floor', position: 'above', role_id: 'snapshot-consider-floor-above', expected_composite: 0.2001, expected_machine_recommendation: 'Consider', liveness_factor: 1, timeline_factor: 1 },
    { snapshot_id: 'SNAPSHOT:apply-threshold:below', snapshot_field: 'apply_threshold', position: 'below', role_id: 'snapshot-apply-threshold-below', expected_composite: 0.2999, expected_machine_recommendation: 'Consider', liveness_factor: 1, timeline_factor: 1 },
    { snapshot_id: 'SNAPSHOT:apply-threshold:at', snapshot_field: 'apply_threshold', position: 'at', role_id: 'snapshot-apply-threshold-at', expected_composite: 0.3, expected_machine_recommendation: 'Apply', liveness_factor: 1, timeline_factor: 1 },
    { snapshot_id: 'SNAPSHOT:apply-threshold:above', snapshot_field: 'apply_threshold', position: 'above', role_id: 'snapshot-apply-threshold-above', expected_composite: 0.3001, expected_machine_recommendation: 'Apply', liveness_factor: 1, timeline_factor: 1 },
    { snapshot_id: 'SNAPSHOT:soft-timeline:above-apply-threshold', snapshot_field: 'soft_timeline_threshold', position: 'above-apply-threshold', role_id: 'snapshot-soft-timeline-above-apply-threshold', expected_composite: 0.3001, expected_machine_recommendation: 'Consider', liveness_factor: 1, timeline_factor: 0.5308 },
  ]);
});

test('normative snapshot reconciliation derives status and rejects coherent expected-field forgeries', () => {
  const observed = deriveSnapshotClassificationRegistry(valid).map((item) => ({
    snapshot_id: item.snapshot_id,
    snapshot_field: item.snapshot_field,
    position: item.position,
    observed_composite: item.expected_composite,
    observed_machine_recommendation: item.expected_machine_recommendation,
  }));
  const clean = deriveSnapshotClassification(valid, observed);
  assert.equal(clean.held.numerator, 7);

  const wrongObserved = structuredClone(observed);
  wrongObserved[0].observed_composite = 0.9;
  wrongObserved[0].observed_machine_recommendation = 'Apply';
  const derivedWrong = deriveSnapshotClassification(valid, wrongObserved);
  assert.deepEqual(derivedWrong.violated.members, ['SNAPSHOT:consider-floor:below']);
  assert.equal(derivedWrong.observations[0].expected_composite, 0.1999);
  assert.equal(derivedWrong.observations[0].expected_machine_recommendation, 'Skip');

  const coherentForge = structuredClone(clean);
  Object.assign(coherentForge.observations[0], {
    expected_composite: 0.9,
    observed_composite: 0.9,
    expected_machine_recommendation: 'Apply',
    observed_machine_recommendation: 'Apply',
  });
  assert.throws(() => reconcileSnapshotClassification(valid, coherentForge), /contradicts the normative derivation/);
});

test('normative snapshot derivation rejects missing, duplicate, unknown, and reordered members', () => {
  const observed = deriveSnapshotClassificationRegistry(valid).map((item) => ({
    snapshot_id: item.snapshot_id,
    snapshot_field: item.snapshot_field,
    position: item.position,
    observed_composite: item.expected_composite,
    observed_machine_recommendation: item.expected_machine_recommendation,
  }));
  const variants = [
    observed.slice(0, 6),
    [...observed.slice(0, 6), structuredClone(observed[0])],
    observed.map((item, index) => index === 0 ? { ...item, snapshot_id: 'SNAPSHOT:unknown' } : item),
    [observed[1], observed[0], ...observed.slice(2)],
  ];
  for (const variant of variants) {
    assert.throws(() => deriveSnapshotClassification(valid, variant), /exactly match the normative domain/);
  }
});

test('contract independently pins the exact seven mutation IDs and targeted rules', () => {
  const missing = structuredClone(valid);
  missing.mutation_registry.pop();
  const retargeted = structuredClone(valid);
  retargeted.mutation_registry[0].targeted_rules = ['G2'];
  const extra = structuredClone(valid);
  extra.mutation_registry.push({ id: 'unreviewed-mutant', targeted_rules: ['G1'] });

  assert.throws(() => validateContract(missing), /mutation_registry must exactly match/);
  assert.throws(() => validateContract(retargeted), /gate-as-vote targeted_rules must exactly match G1/);
  assert.throws(() => validateContract(extra), /mutation_registry must exactly match/);
});

test('canonical JSON ignores object insertion order', () => {
  assert.equal(canonicalJson({ b: 2, a: 1 }), canonicalJson({ a: 1, b: 2 }));
});

test('contract reader rejects unknown keys and empty rules', () => {
  assert.throws(() => validateContract({ ...valid, surprise: true }), /unknown key: surprise/);
  assert.throws(() => validateContract({ ...valid, rules: [] }), /rules must not be empty/);
});

test('contract reader rejects duplicate rule IDs, invalid domains, and unknown evidence levels', () => {
  assert.throws(() => validateContract({ ...valid, rules: [...valid.rules, { ...valid.rules[0] }] }), /duplicate rule id: G1/);
  assert.throws(() => validateContract({ ...valid, required_gates: { ...valid.required_gates, liveness: { ...valid.required_gates.liveness, min: 1, max: 0 } } }), /required_gates\.liveness: min must be <= max/);
  assert.throws(() => validateContract({ ...valid, rules: [{ ...valid.rules[0], evidence_level: 'invented' }] }), /rules\[0\]\.evidence_level: unknown evidence level: invented/);
});

test('contract reader requires the exact G1-G10 evaluator registry and approved relation names', () => {
  const withoutG10 = { ...valid, rules: valid.rules.filter((rule) => rule.id !== 'G10') };
  const withG11 = {
    ...valid,
    rules: [...valid.rules, { id: 'G11', evidence_level: 'book-backed', relation: 'unknown-relation' }],
  };
  const mismatchedRelation = {
    ...valid,
    rules: valid.rules.map((rule) => (
      rule.id === 'G1' ? { ...rule, relation: 'every-role-must-apply' } : rule
    )),
  };

  assert.throws(() => validateContract(withoutG10), /rules must declare exact evaluator registry G1-G10/);
  assert.throws(() => validateContract(withG11), /rules must declare exact evaluator registry G1-G10/);
  assert.throws(() => validateContract(mismatchedRelation), /G1 relation must be zero-gate-annihilation/);
});

test('contract v1 rejects semantic changes to hardcoded gates and rule evidence levels', () => {
  const livenessUsesTimeline = structuredClone(valid);
  livenessUsesTimeline.required_gates.liveness.path = 'timeline.factor';
  const expandedRange = structuredClone(valid);
  expandedRange.required_gates.liveness.max = 2;
  const relabeledG5 = structuredClone(valid);
  relabeledG5.rules.find((rule) => rule.id === 'G5').evidence_level = 'book-backed';

  assert.throws(() => validateContract(livenessUsesTimeline), /required_gates\.liveness\.path must be liveness\.factor/);
  assert.throws(() => validateContract(expandedRange), /required_gates\.liveness must use range \[0, 1\]/);
  assert.throws(() => validateContract(relabeledG5), /G5 evidence_level must be implementation-snapshot/);
});

test('contract v1 rejects missing, duplicate, reordered, or changed fixed label registries', () => {
  const missingSource = { ...valid, allowed_sources: valid.allowed_sources.slice(0, -1) };
  const duplicateSource = { ...valid, allowed_sources: [...valid.allowed_sources, 'record'] };
  const reorderedSources = { ...valid, allowed_sources: [...valid.allowed_sources].reverse() };
  const changedRecommendationOrder = {
    ...valid,
    recommendation_order: { Skip: 1, Consider: 2, Apply: 3 },
  };

  assert.throws(() => validateContract(missingSource), /allowed_sources must exactly match/);
  assert.throws(() => validateContract(duplicateSource), /allowed_sources must not contain duplicates: record/);
  assert.throws(() => validateContract(reorderedSources), /allowed_sources must exactly match/);
  assert.throws(() => validateContract(changedRecommendationOrder), /recommendation_order must exactly match/);
});

test('contract reader rejects missing keys and accepts a complete contract', () => {
  const { fixture_domain, ...missing } = valid;
  assert.throws(() => validateContract(missing), /missing required key: fixture_domain/);
  assert.deepEqual(validateContract(valid), valid);
});

test('source-set fingerprint is path-order independent and content-sensitive', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gateproof-contract-'));
  try {
    fs.mkdirSync(path.join(root, 'nested'));
    fs.writeFileSync(path.join(root, 'a.txt'), 'alpha');
    fs.writeFileSync(path.join(root, 'nested', 'b.txt'), 'beta');
    const first = fingerprintSourceSet(root, ['nested/b.txt', 'a.txt']);
    const reordered = fingerprintSourceSet(root, ['a.txt', 'nested/b.txt']);
    assert.equal(first.fingerprint, reordered.fingerprint);
    assert.deepEqual(first.files.map((file) => file.path), ['a.txt', 'nested/b.txt']);
    fs.writeFileSync(path.join(root, 'a.txt'), 'changed');
    assert.notEqual(first.fingerprint, fingerprintSourceSet(root, ['a.txt', 'nested/b.txt']).fingerprint);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('source-set manifest and fingerprint do not depend on en-US or sv-SE collation', { concurrency: false }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gateproof-contract-unicode-'));
  const paths = ['zulu.txt', 'ångstrom.txt', 'äpple.txt'];
  const collators = [new Intl.Collator('en-US'), new Intl.Collator('sv-SE')];
  const localeOrders = collators.map((collator) => [...paths].sort(collator.compare));
  assert.notDeepEqual(localeOrders[0], localeOrders[1]);
  const originalLocaleCompare = String.prototype.localeCompare;
  try {
    for (const filePath of paths) fs.writeFileSync(path.join(root, filePath), filePath);
    const results = collators.map((collator, index) => {
      String.prototype.localeCompare = function localeCompare(other) {
        return collator.compare(String(this), String(other));
      };
      return fingerprintSourceSet(root, localeOrders[index]);
    });
    assert.deepEqual(results[0].files, results[1].files);
    assert.equal(results[0].fingerprint, results[1].fingerprint);
  } finally {
    String.prototype.localeCompare = originalLocaleCompare;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('drift checker reports exact snapshot and linked-version mismatches', () => {
  const implementation = { contract_version: '1.1.0', implementation_snapshot: { ...valid.implementation_snapshot, gate_zero: 0.10 } };
  const snapshotDrift = checkDrift(valid, implementation, { recipe: '1.1.0', card: '1.1.0', fixture_domain: 'gateproof-v1' });
  assert.deepEqual(snapshotDrift, {
    ok: false,
    mismatches: [{ path: 'implementation_snapshot.gate_zero', expected: 0.05, observed: 0.10 }],
  });

  const versionDrift = checkDrift(valid, { contract_version: '1.1.0', implementation_snapshot: valid.implementation_snapshot }, { recipe: '1.2.0', card: '0.9.0', fixture_domain: 'other-domain' });
  assert.equal(versionDrift.ok, false);
  assert.deepEqual(versionDrift.mismatches, [
    { path: 'linked_artifacts.recipe.contract_version', expected: '1.1.0', observed: '1.2.0' },
    { path: 'linked_artifacts.card.contract_version', expected: '1.1.0', observed: '0.9.0' },
    { path: 'fixture_domain', expected: 'gateproof-v1', observed: 'other-domain' },
  ]);
});

test('drift checker returns one mismatch when an implementation snapshot field is missing', () => {
  const implementationSnapshot = { ...valid.implementation_snapshot };
  delete implementationSnapshot.unsettled;
  assert.deepEqual(
    checkDrift(valid, { contract_version: '1.1.0', implementation_snapshot: implementationSnapshot }, { recipe: '1.1.0', card: '1.1.0', fixture_domain: 'gateproof-v1' }),
    {
      ok: false,
      mismatches: [{
        path: 'implementation_snapshot.unsettled',
        expected: valid.implementation_snapshot.unsettled,
        observed: undefined,
      }],
    },
  );
});

test('real recipe and card frontmatter match the contract and an in-memory mismatch is detected', () => {
  const storedContract = loadContract('recipes/contracts/role-scorer-gates.v1.json');
  const recipeFrontmatter = parseLinkedArtifactFrontmatter(
    fs.readFileSync(storedContract.linked_artifacts.recipe, 'utf8'),
    storedContract.linked_artifacts.recipe,
  );
  const cardFrontmatter = parseLinkedArtifactFrontmatter(
    fs.readFileSync(storedContract.linked_artifacts.card, 'utf8'),
    storedContract.linked_artifacts.card,
  );
  const linkedVersions = {
    recipe: recipeFrontmatter.contract_version,
    card: cardFrontmatter.contract_version,
    fixture_domain: storedContract.fixture_domain,
  };
  const implementation = {
    contract_version: storedContract.contract_version,
    implementation_snapshot: storedContract.implementation_snapshot,
  };

  assert.deepEqual(checkDrift(storedContract, implementation, linkedVersions), {
    ok: true,
    mismatches: [],
  });
  assert.deepEqual(
    checkDrift(storedContract, implementation, { ...linkedVersions, card: '1.0.1' }),
    {
      ok: false,
      mismatches: [{
        path: 'linked_artifacts.card.contract_version',
      expected: '1.1.0',
        observed: '1.0.1',
      }],
    },
  );
});

const VALID_LINKED_FRONTMATTER = `---
status: DRAFT
todos_open: 0
last_gate: null
attestation: null
recipe_version: 0.1.0
contract_version: 1.0.0
---
`;

test('linked-artifact parser returns typed complete lifecycle frontmatter', () => {
  assert.deepEqual(parseLinkedArtifactFrontmatter(VALID_LINKED_FRONTMATTER, 'valid'), {
    status: 'DRAFT',
    todos_open: 0,
    last_gate: null,
    attestation: null,
    recipe_version: '0.1.0',
    contract_version: '1.0.0',
  });
  for (const status of ['DRAFT', 'SPECIFIED', 'RUNNABLE-SAMPLE', 'RUNNABLE-LIVE', 'VERIFIED']) {
    const source = VALID_LINKED_FRONTMATTER.replace('status: DRAFT', `status: ${status}`);
    assert.equal(parseLinkedArtifactFrontmatter(source, status).status, status);
  }
  const documentedGate = VALID_LINKED_FRONTMATTER
    .replace('last_gate: null', 'last_gate: "sample-run, 2026-06-14, logs/RUN_LOG.md#2026-06-14"')
    .replace('attestation: null', 'attestation: logs/attestations/gateproof-example.md');
  assert.deepEqual(
    {
      last_gate: parseLinkedArtifactFrontmatter(documentedGate, 'documented gate').last_gate,
      attestation: parseLinkedArtifactFrontmatter(documentedGate, 'documented gate').attestation,
    },
    {
      last_gate: 'sample-run, 2026-06-14, logs/RUN_LOG.md#2026-06-14',
      attestation: 'logs/attestations/gateproof-example.md',
    },
  );
});

test('linked-artifact parser preserves body text that is not a YAML document separator', () => {
  for (const bodyLine of [
    '----',
    '---body',
    '---#not-a-comment',
    ' ---',
    '....',
    '...body',
    '# Ordinary Markdown heading',
    '- ordinary Markdown list item',
  ]) {
    assert.equal(
      parseLinkedArtifactFrontmatter(`${VALID_LINKED_FRONTMATTER}${bodyLine}\n`, bodyLine).contract_version,
      '1.0.0',
    );
  }
});

const POST_FRONTMATTER_DOCUMENT_MARKERS = [
  ['inline scalar', '--- body text'],
  ['flow collection', '--- [a]'],
  ['tab content', '...\tbody'],
  ['comment', '--- # next document'],
  ['end', '...'],
];

for (const [label, bodyLine] of POST_FRONTMATTER_DOCUMENT_MARKERS) {
  test(`linked-artifact parser rejects a post-frontmatter YAML document marker followed by ${label}`, () => {
    assert.throws(
      () => parseLinkedArtifactFrontmatter(`${VALID_LINKED_FRONTMATTER}${bodyLine}\n`, label),
      (error) => error?.code === 'INVALID_LINKED_ARTIFACT_FRONTMATTER'
        && error?.reason === 'EXTRA_DOCUMENT_DELIMITER',
      label,
    );
  });
}

test('linked-artifact parser rejects malformed complete lifecycle frontmatter and unsafe YAML scalars', () => {
  const invalidSources = [
    ['no opening frontmatter', VALID_LINKED_FRONTMATTER.slice(4)],
    ['no closing frontmatter', VALID_LINKED_FRONTMATTER.replace('\n---\n', '\n')],
    ['missing required key', VALID_LINKED_FRONTMATTER.replace('contract_version: 1.0.0\n', '')],
    ['blank required value', VALID_LINKED_FRONTMATTER.replace('status: DRAFT', 'status:')],
    ['unknown key', VALID_LINKED_FRONTMATTER.replace('status: DRAFT', 'surprise: value\nstatus: DRAFT')],
    ['duplicate key', VALID_LINKED_FRONTMATTER.replace('status: DRAFT', 'status: DRAFT\nstatus: SPECIFIED')],
    ['indented key', VALID_LINKED_FRONTMATTER.replace('last_gate: null', ' last_gate: null')],
    ['indented comment', VALID_LINKED_FRONTMATTER.replace('status: DRAFT', ' # comment\nstatus: DRAFT')],
    ['nested mapping', VALID_LINKED_FRONTMATTER.replace('last_gate: null', 'last_gate:\n  child: value')],
    ['malformed mapping', VALID_LINKED_FRONTMATTER.replace('status: DRAFT', 'status DRAFT')],
    ['unclosed quote', VALID_LINKED_FRONTMATTER.replace('last_gate: null', 'last_gate: "sample-run')],
    ['malformed quote', VALID_LINKED_FRONTMATTER.replace('last_gate: null', 'last_gate: "bad\\q"')],
    ['exact status bracket', VALID_LINKED_FRONTMATTER.replace('status: DRAFT', 'status: [')],
    ['flow sequence', VALID_LINKED_FRONTMATTER.replace('last_gate: null', 'last_gate: [sample]')],
    ['flow mapping', VALID_LINKED_FRONTMATTER.replace('last_gate: null', 'last_gate: {sample: run}')],
    ['flow comma', VALID_LINKED_FRONTMATTER.replace('attestation: null', 'attestation: first, second')],
    ['literal block scalar', VALID_LINKED_FRONTMATTER.replace('last_gate: null', 'last_gate: |')],
    ['folded block scalar', VALID_LINKED_FRONTMATTER.replace('last_gate: null', 'last_gate: >')],
    ['tag', VALID_LINKED_FRONTMATTER.replace('last_gate: null', 'last_gate: !thing value')],
    ['anchor', VALID_LINKED_FRONTMATTER.replace('last_gate: null', 'last_gate: &gate value')],
    ['alias', VALID_LINKED_FRONTMATTER.replace('last_gate: null', 'last_gate: *gate')],
    ['directive', VALID_LINKED_FRONTMATTER.replace('status: DRAFT', '%YAML 1.2\nstatus: DRAFT')],
    ['control character', VALID_LINKED_FRONTMATTER.replace('status: DRAFT', 'status: DRAFT\u0007')],
    ['format character', VALID_LINKED_FRONTMATTER.replace('status: DRAFT', 'status: DRAFT\u200B')],
    ['format character in comment', VALID_LINKED_FRONTMATTER.replace('status: DRAFT', '# unsafe\u200B\nstatus: DRAFT')],
    ['line separator hidden unknown key', VALID_LINKED_FRONTMATTER.replace(
      'status: DRAFT',
      '# comment\u2028surprise: value\nstatus: DRAFT',
    )],
    ['paragraph separator hidden unknown key', VALID_LINKED_FRONTMATTER.replace(
      'status: DRAFT',
      '# comment\u2029surprise: value\nstatus: DRAFT',
    )],
    ['extra document delimiter', VALID_LINKED_FRONTMATTER.replace('\n---\n', '\n---\n---\n')],
    ['commented extra delimiter', VALID_LINKED_FRONTMATTER.replace('\n---\n', '\n---\n--- # next document\n')],
    ['tab-commented start delimiter', VALID_LINKED_FRONTMATTER.replace('\n---\n', '\n---\n---\t# next document\n')],
    ['tab-commented end delimiter', VALID_LINKED_FRONTMATTER.replace('\n---\n', '\n---\n...\t#\n')],
    ['comment-hidden extra delimiter', VALID_LINKED_FRONTMATTER.replace('\n---\n', '\n---\n# body comment\n---\n')],
    ['line separator hidden delimiter', VALID_LINKED_FRONTMATTER.replace('\n---\n', '\n---\n\u2028---\n')],
    ['paragraph separator hidden delimiter', VALID_LINKED_FRONTMATTER.replace('\n---\n', '\n---\n\u2029...\n')],
    ['document end marker', VALID_LINKED_FRONTMATTER.replace('\n---\n', '\n---\n...\n')],
    ['invalid status', VALID_LINKED_FRONTMATTER.replace('status: DRAFT', 'status: READY')],
    ['negative todos', VALID_LINKED_FRONTMATTER.replace('todos_open: 0', 'todos_open: -1')],
    ['fractional todos', VALID_LINKED_FRONTMATTER.replace('todos_open: 0', 'todos_open: 1.5')],
    ['boolean gate', VALID_LINKED_FRONTMATTER.replace('last_gate: null', 'last_gate: true')],
    ['numeric gate', VALID_LINKED_FRONTMATTER.replace('last_gate: null', 'last_gate: 123')],
    ['invalid recipe semver', VALID_LINKED_FRONTMATTER.replace('recipe_version: 0.1.0', 'recipe_version: 01.1.0')],
    ['invalid contract semver', VALID_LINKED_FRONTMATTER.replace('contract_version: 1.0.0', 'contract_version: latest')],
  ];
  for (const [label, source] of invalidSources) {
    assert.throws(
      () => parseLinkedArtifactFrontmatter(source, label),
      (error) => error?.code === 'INVALID_LINKED_ARTIFACT_FRONTMATTER',
      label,
    );
  }
});

test('loadContract resolves repository-relative paths from a nested directory', () => {
  const originalDirectory = process.cwd();
  const nestedDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'gateproof-contract-cwd-'));
  try {
    process.chdir(nestedDirectory);
    const contract = loadContract('recipes/contracts/role-scorer-gates.v1.json');
    assert.equal(contract.contract_id, valid.contract_id);
  } finally {
    process.chdir(originalDirectory);
    fs.rmSync(nestedDirectory, { recursive: true, force: true });
  }
});
