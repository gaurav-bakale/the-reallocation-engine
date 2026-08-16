import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { generateCases } from './cases.mjs';
import { loadContract, sha256 } from './contract.mjs';
import { evaluateAdapter } from './invariants.mjs';
import { runMutationChallenge } from './mutations.mjs';
import { scoreRoles } from '../score/role-scorer-core.mjs';
import {
  BOUNDED_CONCLUSION,
  buildEvidence,
  renderAssuranceCase,
  verifyEvidencePair,
  writeEvidencePair,
} from './audit.mjs';

const contract = loadContract('recipes/contracts/role-scorer-gates.v1.json');
const HEX_A = 'a'.repeat(64);
const HEX_B = 'b'.repeat(64);
const HEX_C = 'c'.repeat(64);
const HEX_D = 'd'.repeat(64);
const DECLARED_MUTATIONS = [
  ['gate-as-vote', 'G1'],
  ['invalid-value-clamped', 'G8'],
  ['liveness-ignored', 'G1'],
  ['missing-is-healthy', 'G8'],
  ['override-rewrites-machine', 'G7'],
  ['provenance-dropped', 'G6'],
  ['timeline-ignored', 'G1'],
];
const MANDATORY_UNTESTED_AREAS = [
  'Truth of supplied upstream posting-liveness evidence.',
  'Legal correctness of a real visa timeline.',
  'Human adequacy judgment for this assurance case.',
];
const FIXED_TRANSFORMATIONS = [
  'G1:witness',
  'G2:witness',
  'G3:witness',
  'G4:witness',
  'G5:witness',
  'G6:witness',
  'G7:blank-override-reason',
  'G8:liveness:above-one',
];
const FIXED_BASE = [
  { role_id: 'named-alpha' },
  { role_id: 'generated-beta' },
];
const FIXED_BASE_METADATA = {
  'named-alpha': { fixture_class: 'named', value_class: 'boundary' },
  'generated-beta': { fixture_class: 'generated', value_class: 'interior' },
};
const FIXED_PAIRS = FIXED_TRANSFORMATIONS.map(fixedPair);
const FIXED_SNAPSHOT_CASE_DEFINITIONS = [
  ['SNAPSHOT:consider-floor:below', 'consider_floor', 'below', 0.1999, 'Skip', 'snapshot-consider-floor-below', 1, 1],
  ['SNAPSHOT:consider-floor:at', 'consider_floor', 'at', 0.2, 'Consider', 'snapshot-consider-floor-at', 1, 1],
  ['SNAPSHOT:consider-floor:above', 'consider_floor', 'above', 0.2001, 'Consider', 'snapshot-consider-floor-above', 1, 1],
  ['SNAPSHOT:apply-threshold:below', 'apply_threshold', 'below', 0.2999, 'Consider', 'snapshot-apply-threshold-below', 1, 1],
  ['SNAPSHOT:apply-threshold:at', 'apply_threshold', 'at', 0.3, 'Apply', 'snapshot-apply-threshold-at', 1, 1],
  ['SNAPSHOT:apply-threshold:above', 'apply_threshold', 'above', 0.3001, 'Apply', 'snapshot-apply-threshold-above', 1, 1],
  ['SNAPSHOT:soft-timeline:above-apply-threshold', 'soft_timeline_threshold', 'above-apply-threshold', 0.3001, 'Consider', 'snapshot-soft-timeline-above-apply-threshold', 1, 0.5308],
].map(([
  snapshotId,
  snapshotField,
  position,
  targetComposite,
  expectedRecommendation,
  roleId,
  livenessFactor,
  timelineFactor,
]) => ({
  snapshot_id: snapshotId,
  snapshot_field: snapshotField,
  position,
  target_composite: targetComposite,
  expected_machine_recommendation: expectedRecommendation,
  role_id: roleId,
  liveness_factor: livenessFactor,
  timeline_factor: timelineFactor,
}));
const FIXED_SNAPSHOT_CLASSIFICATION = FIXED_SNAPSHOT_CASE_DEFINITIONS.map((item) => ({
  snapshot_id: item.snapshot_id,
  role: { role_id: item.role_id },
}));
const FIXED_SNAPSHOT_OBSERVATIONS = FIXED_SNAPSHOT_CASE_DEFINITIONS.map((item) => ({
  snapshot_id: item.snapshot_id,
  snapshot_field: item.snapshot_field,
  position: item.position,
  expected_composite: item.target_composite,
  observed_composite: item.target_composite,
  expected_machine_recommendation: item.expected_machine_recommendation,
  observed_machine_recommendation: item.expected_machine_recommendation,
  status: 'held',
}));
const FIXED_CLASSIFICATION_FINGERPRINT = sha256({
  base: FIXED_BASE.map((role) => ({ role_id: role.role_id, ...FIXED_BASE_METADATA[role.role_id] })),
  pairs: FIXED_PAIRS.map((pair) => ({
    pair_id: pair.pair_id,
    fixture_class: pair.fixture_class,
    value_class: pair.value_class,
  })),
});
const FIXED_DEFINITION = {
  fixture_domain: contract.fixture_domain,
  transformation_order: FIXED_TRANSFORMATIONS,
  counterexample_classification_fingerprint: FIXED_CLASSIFICATION_FINGERPRINT,
  snapshot_classification_order: FIXED_SNAPSHOT_CASE_DEFINITIONS.map((item) => item.snapshot_id),
  snapshot_classification_cases: structuredClone(FIXED_SNAPSHOT_CASE_DEFINITIONS),
};
const FIXED_DEFINITION_FINGERPRINT = sha256(FIXED_DEFINITION);

function killedMutation(mutationId, targetedRule) {
  const caseId = targetedRule === 'G7'
    ? 'G7:blank-override-reason'
    : targetedRule === 'G8' ? 'G8:liveness:above-one' : `${targetedRule}:witness`;
  const counterexample = {
    mutation_id: mutationId,
    rule_id: targetedRule,
    case_id: caseId,
    detail: 'synthetic semantic contract witness',
    role_id: 'named-alpha',
    changed_field_count: 1,
    fixture_class: 'named',
    value_class: 'boundary',
    declared_domain: contract.fixture_domain,
  };
  return {
    mutation_id: mutationId,
    state: 'killed',
    targeted_rules: [targetedRule],
    violations: [structuredClone(counterexample)],
    counterexample,
  };
}

function fixedPair(pairId) {
  const base = { role_id: 'named-alpha', ranking_probe: 0 };
  const pair = {
    pair_id: pairId,
    relation_id: pairId.split(':')[0],
    fixture_class: 'named',
    value_class: 'boundary',
    base,
    transformed: { ...base, ranking_probe: 1 },
  };
  if (pairId === 'G7:blank-override-reason') {
    pair.transformed = { ...base, override: { decision: 'Apply', reason: '   ' } };
    delete pair.transformed.ranking_probe;
    delete pair.base.ranking_probe;
  }
  if (pairId === 'G8:liveness:above-one') {
    pair.base = {
      role_id: 'named-alpha',
      liveness: { factor: 1, source: 'record' },
    };
    pair.transformed = {
      role_id: 'invalid-liveness-above-one',
      liveness: { factor: 1.01, source: 'record' },
    };
  }
  return pair;
}

function fixedContext(overrides = {}) {
  return {
    timestamp: '2026-08-16T12:01:02.000Z',
    mode: 'audit',
    contract,
    source_sets: {
      production: [
        { path: 'scripts/score/z-last.mjs', sha256: HEX_B },
        { path: 'scripts/score/a-first.mjs', sha256: HEX_A },
      ],
      verifier: [
        { path: 'scripts/gateproof/z-last.mjs', sha256: HEX_D },
        { path: 'scripts/gateproof/a-first.mjs', sha256: HEX_C },
      ],
    },
    cases: {
      definition: {
        ...FIXED_DEFINITION,
        fingerprint: FIXED_DEFINITION_FINGERPRINT,
      },
      base: structuredClone(FIXED_BASE),
      base_metadata: structuredClone(FIXED_BASE_METADATA),
      pairs: structuredClone(FIXED_PAIRS),
      snapshot_classification: structuredClone(FIXED_SNAPSHOT_CLASSIFICATION),
    },
    evaluation: {
      adapter_id: 'production-role-scorer',
      observations: [
        ...FIXED_TRANSFORMATIONS.map((caseId) => ({ rule_id: caseId.split(':')[0], case_id: caseId, status: 'held' })),
        { rule_id: 'G9', case_id: 'G9:named-alpha', status: 'held' },
        { rule_id: 'G9', case_id: 'G9:generated-beta', status: 'held' },
        { rule_id: 'G10', case_id: 'G10:identical-domain-replay', status: 'held' },
      ],
      violations: [],
      validation_observations: [
        {
          rule_id: 'G7',
          case_id: 'G7:blank-override-reason',
          validation_class: 'blank-override-reason',
          error_code: 'INVALID_INPUT',
        },
        {
          rule_id: 'G8',
          case_id: 'G8:liveness:above-one',
          validation_class: 'above-one',
          required_gate: 'liveness',
          error_code: 'INVALID_INPUT',
        },
      ],
      adapter_errors: [],
      snapshot_classification: {
        observations: structuredClone(FIXED_SNAPSHOT_OBSERVATIONS),
        held: {
          numerator: 7,
          denominator: 7,
          members: FIXED_SNAPSHOT_OBSERVATIONS.map((item) => item.snapshot_id),
        },
        violated: { numerator: 0, denominator: 7, members: [] },
      },
    },
    mutation_results: DECLARED_MUTATIONS.map(([mutationId, targetedRule]) => killedMutation(mutationId, targetedRule)),
    environment: { node_version: 'v24.0.0', platform: 'darwin', arch: 'arm64' },
    git: {
      available: true,
      commit: '0123456789abcdef0123456789abcdef01234567',
      tracked_worktree_state: 'dirty',
      changed_paths: ['scripts/z.mjs', 'scripts/a.mjs'],
    },
    options: { mode: 'audit', mutation_challenge: true },
    warnings: ['Synthetic fixed-context warning.'],
    untested_areas: ['Synthetic user-supplied extra unknown.'],
    stop_condition: 'NO_DECLARED_VIOLATION_OBSERVED',
    exit_code: 0,
    trace_tolerance: 0.0001,
    ...overrides,
  };
}

function productionAdapter({ roles, profile }) {
  return { roles: scoreRoles(roles, profile) };
}
productionAdapter.adapter_id = 'production-role-scorer';

function actualPipelineContext() {
  const cases = generateCases(contract);
  const evaluation = evaluateAdapter({ contract, cases, adapter: productionAdapter });
  return fixedContext({
    cases,
    evaluation,
    mutation_results: runMutationChallenge({ contract, cases }),
  });
}

function makeTempDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gateproof-audit-'));
  const logsDir = path.join(root, 'logs');
  const reportsDir = path.join(root, 'reports');
  fs.mkdirSync(logsDir);
  fs.mkdirSync(reportsDir);
  return { root, logsDir, reportsDir };
}

function isHarnessError(error) {
  return error?.code === 'HARNESS_ERROR';
}

function isEvidenceTextError(error) {
  return error?.code === 'INVALID_EVIDENCE_TEXT';
}

function withEvaluation(context, changes) {
  return { ...context, evaluation: { ...context.evaluation, ...changes } };
}

function refreshCaseDefinitionFingerprint(context) {
  context.cases.definition.counterexample_classification_fingerprint = sha256({
    base: context.cases.base.map((role) => ({ role_id: role.role_id, ...context.cases.base_metadata[role.role_id] })),
    pairs: context.cases.pairs.map((pair) => ({
      pair_id: pair.pair_id,
      fixture_class: pair.fixture_class,
      value_class: pair.value_class,
    })),
  });
  const definition = structuredClone(context.cases.definition);
  delete definition.fingerprint;
  context.cases.definition.fingerprint = sha256(definition);
}

function truncateSnapshotContext(context, size) {
  const truncated = structuredClone(context);
  truncated.cases.snapshot_classification = truncated.cases.snapshot_classification.slice(0, size);
  truncated.cases.definition.snapshot_classification_order = truncated.cases.definition.snapshot_classification_order.slice(0, size);
  truncated.cases.definition.snapshot_classification_cases = truncated.cases.definition.snapshot_classification_cases.slice(0, size);
  refreshCaseDefinitionFingerprint(truncated);
  const observations = truncated.evaluation.snapshot_classification.observations.slice(0, size);
  const heldMembers = observations.filter((item) => item.status === 'held').map((item) => item.snapshot_id);
  const violatedMembers = observations.filter((item) => item.status === 'violated').map((item) => item.snapshot_id);
  truncated.evaluation.snapshot_classification = {
    observations,
    held: { numerator: heldMembers.length, denominator: size, members: heldMembers },
    violated: { numerator: violatedMembers.length, denominator: size, members: violatedMembers },
  };
  return truncated;
}

function coherentUndersizedEnvelope(size) {
  const envelope = structuredClone(buildEvidence(actualPipelineContext()));
  const observations = envelope.snapshot_classification.observations.slice(0, size);
  const members = observations.map((item) => item.snapshot_id);
  envelope.case_definition.definition.snapshot_classification_order = members;
  envelope.case_definition.definition.snapshot_classification_cases = envelope.case_definition.definition
    .snapshot_classification_cases.slice(0, size);
  const definition = structuredClone(envelope.case_definition.definition);
  delete definition.fingerprint;
  const fingerprint = sha256(definition);
  envelope.case_definition.definition.fingerprint = fingerprint;
  envelope.case_definition.snapshot_domain = { denominator: size, members };
  envelope.fingerprints.generated_case_definition = fingerprint;
  envelope.run_id = envelope.run_id.replace(/[a-f0-9]{8}$/, fingerprint.slice(0, 8));
  envelope.snapshot_classification.observations = observations;
  envelope.snapshot_classification.held = { numerator: size, denominator: size, members };
  envelope.snapshot_classification.violated = { numerator: 0, denominator: size, members: [] };
  envelope.snapshot_classification.observation_members = members;
  envelope.snapshot_classification.expected_observation_members = members;
  envelope.snapshot_classification.coverage = { complete: true, missing_members: [], unexpected_members: [] };
  return envelope;
}

function isSnapshotDomainError(error) {
  return error?.code === 'HARNESS_ERROR'
    && error?.reason === 'SNAPSHOT_CLASSIFICATION_DOMAIN_MISMATCH';
}

function assertOutputDirsEmpty(logsDir, reportsDir) {
  assert.deepEqual(fs.readdirSync(logsDir), []);
  assert.deepEqual(fs.readdirSync(reportsDir), []);
}

test('JSON and Markdown share run identity, fingerprints, and the exact bounded conclusion', () => {
  const envelope = buildEvidence(fixedContext());
  const markdown = renderAssuranceCase(envelope);

  assert.match(envelope.run_id, /^20260816T120102Z-[a-f0-9]{8}-[a-f0-9]{8}-[a-f0-9]{8}$/);
  assert.match(markdown, new RegExp(envelope.run_id));
  for (const fingerprint of Object.values(envelope.fingerprints)) {
    assert.match(markdown, new RegExp(fingerprint));
  }
  assert.equal(envelope.conclusion, BOUNDED_CONCLUSION);
  assert.match(markdown, new RegExp(BOUNDED_CONCLUSION.replaceAll('.', '\\.')));
  assert.doesNotMatch(markdown, /universally correct|universally safe|legally valid|fully verified|adequate|inadequate/i);
});

test('evidence and Markdown carry independent implementation-snapshot classification coverage', () => {
  const envelope = buildEvidence(actualPipelineContext());
  const markdown = renderAssuranceCase(envelope);

  assert.equal(envelope.snapshot_classification.evidence_level, 'implementation-snapshot');
  assert.deepEqual(envelope.snapshot_classification.held, {
    numerator: 7,
    denominator: 7,
    members: [
      'SNAPSHOT:consider-floor:below',
      'SNAPSHOT:consider-floor:at',
      'SNAPSHOT:consider-floor:above',
      'SNAPSHOT:apply-threshold:below',
      'SNAPSHOT:apply-threshold:at',
      'SNAPSHOT:apply-threshold:above',
      'SNAPSHOT:soft-timeline:above-apply-threshold',
    ],
  });
  assert.match(markdown, /Implementation-snapshot classification/);
  assert.match(markdown, /7\/7 held/);
  assert.match(markdown, /unsettled snapshot/i);
});

test('evidence construction rejects coherent one-of-one and six-of-six snapshot domains', () => {
  for (const size of [1, 6]) {
    assert.throws(
      () => buildEvidence(truncateSnapshotContext(actualPipelineContext(), size)),
      /snapshot classification must exactly match the normative domain/,
      `${size}/${size}`,
    );
  }
});

test('renderer rejects coherent one-of-one and six-of-six snapshot envelopes', () => {
  for (const size of [1, 6]) {
    assert.throws(() => renderAssuranceCase(coherentUndersizedEnvelope(size)), isSnapshotDomainError, `${size}/${size}`);
  }
});

test('pair verifier rejects coherent one-of-one and six-of-six snapshot envelopes before Markdown agreement', () => {
  for (const size of [1, 6]) {
    const envelope = coherentUndersizedEnvelope(size);
    assert.throws(
      () => verifyEvidencePair(envelope, `${JSON.stringify(envelope, null, 2)}\n`, ''),
      isSnapshotDomainError,
      `${size}/${size}`,
    );
  }
});

test('paired writer rejects coherent one-of-one and six-of-six snapshot envelopes without publication', () => {
  for (const size of [1, 6]) {
    const { root, logsDir, reportsDir } = makeTempDirs();
    try {
      assert.throws(
        () => writeEvidencePair(coherentUndersizedEnvelope(size), { logsDir, reportsDir }),
        isSnapshotDomainError,
        `${size}/${size}`,
      );
      assertOutputDirsEmpty(logsDir, reportsDir);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('snapshot-classification violation suppresses the clean outcome and survives pair verification', () => {
  const context = actualPipelineContext();
  const observation = context.evaluation.snapshot_classification.observations
    .find((item) => item.snapshot_id === 'SNAPSHOT:apply-threshold:at');
  observation.status = 'violated';
  observation.observed_machine_recommendation = 'Consider';
  context.evaluation.snapshot_classification.held = {
    numerator: 6,
    denominator: 7,
    members: context.evaluation.snapshot_classification.held.members
      .filter((item) => item !== observation.snapshot_id),
  };
  context.evaluation.snapshot_classification.violated = {
    numerator: 1,
    denominator: 7,
    members: [observation.snapshot_id],
  };
  context.exit_code = 3;
  context.stop_condition = 'CONTRACT_VIOLATION';

  const envelope = buildEvidence(context);
  assert.equal(envelope.outcome.status, 'failed');
  assert.ok(envelope.outcome.failure_reasons.includes('SNAPSHOT_CLASSIFICATION_VIOLATIONS'));
  assert.equal(envelope.conclusion, null);
  assert.match(renderAssuranceCase(envelope), /SNAPSHOT:apply-threshold:at/);
});

test('audit mutation denominator and targets come from the contract registry', () => {
  const envelope = buildEvidence(fixedContext());
  assert.deepEqual(
    envelope.mutations.declared_coverage.members,
    contract.mutation_registry.map((item) => item.id).sort(),
  );
  assert.equal(envelope.mutations.declared_coverage.denominator, 7);
});

test('every reported relation and mutation count names its stored denominator members', () => {
  const envelope = buildEvidence(fixedContext());
  const g1 = envelope.relations.find((relation) => relation.rule_id === 'G1');

  assert.deepEqual(g1.observations.map((item) => item.case_id), ['G1:witness']);
  assert.deepEqual(g1.held, {
    numerator: 1,
    denominator: 1,
    members: ['G1:witness'],
  });
  assert.deepEqual(envelope.mutations.summary, {
    numerator: 7,
    denominator: 7,
    members: DECLARED_MUTATIONS.map(([mutationId]) => mutationId).sort(),
    survivors: [],
  });
  assert.deepEqual(envelope.validation.exercised, {
    denominator: 2,
    members: ['G7:blank-override-reason', 'G8:liveness:above-one'],
  });

  const markdown = renderAssuranceCase(envelope);
  assert.match(markdown, /G1[^\n]*1\/1[^\n]*G1:witness/);
  assert.match(markdown, /Mutations caught[^\n]*7\/7/);
});

test('source manifests are sorted and their content determines fingerprints and run IDs', () => {
  const first = buildEvidence(fixedContext());
  const repeated = buildEvidence(fixedContext());
  const changed = buildEvidence(fixedContext({
    source_sets: {
      ...fixedContext().source_sets,
      production: [
        { path: 'scripts/score/a-first.mjs', sha256: HEX_A },
        { path: 'scripts/score/z-last.mjs', sha256: HEX_C },
      ],
    },
  }));

  assert.deepEqual(first.source_sets.production.manifest.map((item) => item.path), [
    'scripts/score/a-first.mjs',
    'scripts/score/z-last.mjs',
  ]);
  assert.deepEqual(first.source_sets.verifier.manifest.map((item) => item.path), [
    'scripts/gateproof/a-first.mjs',
    'scripts/gateproof/z-last.mjs',
  ]);
  assert.equal(first.run_id, repeated.run_id);
  assert.notEqual(first.fingerprints.production_source_set, changed.fingerprints.production_source_set);
  assert.notEqual(first.run_id, changed.run_id);
});

test('source manifest order, fingerprint, and run ID are identical under en-US and sv-SE collation', { concurrency: false }, () => {
  const entries = [
    { path: 'scripts/score/zulu.mjs', sha256: HEX_A },
    { path: 'scripts/score/ångstrom.mjs', sha256: HEX_B },
    { path: 'scripts/score/äpple.mjs', sha256: HEX_C },
  ];
  const collators = [new Intl.Collator('en-US'), new Intl.Collator('sv-SE')];
  const localeOrders = collators.map((collator) => [...entries].sort((left, right) => collator.compare(left.path, right.path)));
  assert.notDeepEqual(localeOrders[0].map(({ path: sourcePath }) => sourcePath), localeOrders[1].map(({ path: sourcePath }) => sourcePath));

  const originalLocaleCompare = String.prototype.localeCompare;
  try {
    const envelopes = collators.map((collator, index) => {
      String.prototype.localeCompare = function localeCompare(other) {
        return collator.compare(String(this), String(other));
      };
      return buildEvidence(fixedContext({
        source_sets: { ...fixedContext().source_sets, production: localeOrders[index] },
      }));
    });
    assert.deepEqual(envelopes[0].source_sets.production.manifest, envelopes[1].source_sets.production.manifest);
    assert.equal(envelopes[0].fingerprints.production_source_set, envelopes[1].fingerprints.production_source_set);
    assert.equal(envelopes[0].run_id, envelopes[1].run_id);
  } finally {
    String.prototype.localeCompare = originalLocaleCompare;
  }
});

test('dirty Git metadata is preserved honestly and named in the human report', () => {
  const envelope = buildEvidence(fixedContext());

  assert.deepEqual(envelope.git, {
    available: true,
    commit: '0123456789abcdef0123456789abcdef01234567',
    tracked_worktree_state: 'dirty',
    changed_paths: ['scripts/a.mjs', 'scripts/z.mjs'],
  });
  assert.match(renderAssuranceCase(envelope), /Git tracked-worktree state: `dirty`/);
  assert.match(renderAssuranceCase(envelope), /scripts\/a\.mjs, scripts\/z\.mjs/);
});

test('unavailable Git remains unavailable without a fabricated commit', () => {
  const envelope = buildEvidence(fixedContext({
    git: { available: false, reason: 'git executable unavailable' },
  }));

  assert.deepEqual(envelope.git, {
    available: false,
    commit: null,
    tracked_worktree_state: 'unavailable',
    changed_paths: [],
    reason: 'git executable unavailable',
  });
  const markdown = renderAssuranceCase(envelope);
  assert.match(markdown, /Git: unavailable \(git executable unavailable\)/);
  assert.doesNotMatch(markdown, /Git commit:/);
});

test('untested areas and human-attestation absence are carried without a machine verdict', () => {
  const envelope = buildEvidence(fixedContext());
  const markdown = renderAssuranceCase(envelope);

  assert.deepEqual(envelope.untested_areas, [...MANDATORY_UNTESTED_AREAS, ...fixedContext().untested_areas]);
  assert.deepEqual(envelope.human_attestation, { status: 'not-recorded', owner: 'named-human' });
  for (const area of envelope.untested_areas) assert.match(markdown, new RegExp(area.replaceAll('.', '\\.')));
  assert.match(markdown, /Human attestation: `not-recorded`/);
  assert.doesNotMatch(markdown, /attestation verdict|machine verdict/i);
});

test('human report exposes the stored snapshot, case domain, validation response, and trace findings', () => {
  const envelope = buildEvidence(fixedContext());
  const markdown = renderAssuranceCase(envelope);

  assert.match(markdown, /## Implementation snapshot/);
  assert.match(markdown, /Apply threshold: `0\.3`/);
  assert.match(markdown, /Unsettled fields: weights\.role_quality, consider_floor, gate_zero, soft_timeline_threshold/);
  assert.match(markdown, /Base roles recorded: 2 \(named-alpha, generated-beta\)/);
  assert.match(markdown, /Relation pairs recorded: 8 \(G1:witness, G2:witness/);
  assert.match(markdown, /above-one[^\n]*1[^\n]*G8:liveness:above-one[^\n]*INVALID_INPUT/);
  assert.match(markdown, /Trace observations held: 2\/2 \(G9:generated-beta, G9:named-alpha\)/);
  assert.match(markdown, /Trace reconciliation tolerance: `0\.0001`/);
});

test('only complete successful evidence receives the bounded clean conclusion', () => {
  const envelope = buildEvidence(fixedContext());

  assert.equal(envelope.outcome.status, 'clean');
  assert.deepEqual(envelope.outcome.failure_reasons, []);
  assert.equal(envelope.conclusion, BOUNDED_CONCLUSION);
});

test('failed exits retain a failure status and cannot emit affirmative assurance claims', () => {
  const envelope = buildEvidence(fixedContext({ exit_code: 3, stop_condition: 'CONTRACT_VIOLATION' }));
  const markdown = renderAssuranceCase(envelope);

  assert.equal(envelope.outcome.status, 'failed');
  assert.ok(envelope.outcome.failure_reasons.includes('NONZERO_EXIT'));
  assert.equal(envelope.conclusion, null);
  assert.match(markdown, /Run outcome: `failed`/);
  assert.match(markdown, /NONZERO_EXIT/);
  assert.doesNotMatch(markdown, new RegExp(BOUNDED_CONCLUSION.replaceAll('.', '\\.')));
  assert.doesNotMatch(markdown, /Supplied hard gates controlled decisions|Invalid evidence did not become a recommendation/);
});

test('renderer rejects a tampered failed outcome that tries to restore the clean conclusion', () => {
  const envelope = structuredClone(buildEvidence(fixedContext({
    exit_code: 3,
    stop_condition: 'CONTRACT_VIOLATION',
  })));
  envelope.outcome.status = 'clean';
  envelope.outcome.failure_reasons = [];
  envelope.conclusion = BOUNDED_CONCLUSION;

  assert.throws(() => renderAssuranceCase(envelope), isHarnessError);
});

test('violations and adapter errors remain named in failed JSON and Markdown', () => {
  const original = fixedContext();
  const observations = original.evaluation.observations.map((item) => (
    item.case_id === 'G1:witness' ? { ...item, status: 'violated' } : item
  ));
  const violation = { rule_id: 'G1', case_id: 'G1:witness', detail: 'synthetic contract break' };
  const adapterError = { rule_id: 'ADAPTER_ERROR', case_id: 'ADAPTER_ERROR:invocation-0001', error_code: 'UNSTABLE_ERROR' };
  const envelope = buildEvidence(withEvaluation({
    ...original,
    exit_code: 3,
    stop_condition: 'CONTRACT_VIOLATION',
  }, {
    observations,
    violations: [violation],
    adapter_errors: [adapterError],
  }));
  const markdown = renderAssuranceCase(envelope);

  assert.equal(envelope.outcome.status, 'failed');
  assert.deepEqual(envelope.violation_summary.members, ['G1:G1:witness']);
  assert.deepEqual(envelope.adapter_error_summary.members, ['ADAPTER_ERROR:ADAPTER_ERROR:invocation-0001']);
  assert.match(markdown, /G1:witness[^\n]*synthetic contract break/);
  assert.match(markdown, /ADAPTER_ERROR:invocation-0001[^\n]*UNSTABLE_ERROR/);
  assert.doesNotMatch(markdown, new RegExp(BOUNDED_CONCLUSION.replaceAll('.', '\\.')));
});

test('incomplete relation or mutation coverage and mutation survivors cannot receive a clean conclusion', () => {
  const missingRelation = fixedContext();
  missingRelation.evaluation.observations = missingRelation.evaluation.observations
    .filter((item) => item.rule_id !== 'G2');
  const missingMutation = fixedContext();
  missingMutation.mutation_results = missingMutation.mutation_results.slice(1);
  const survivor = fixedContext({ exit_code: 4, stop_condition: 'MUTATION_SURVIVED' });
  survivor.mutation_results = survivor.mutation_results.map((item) => (
    item.mutation_id === 'gate-as-vote'
      ? { ...item, state: 'survived', violations: [], counterexample: null }
      : item
  ));

  for (const [context, reason] of [
    [missingRelation, 'INCOMPLETE_RELATION_COVERAGE'],
    [missingMutation, 'INCOMPLETE_MUTATION_COVERAGE'],
    [survivor, 'MUTATION_SURVIVORS'],
  ]) {
    const envelope = buildEvidence(context);
    const markdown = renderAssuranceCase(envelope);
    assert.equal(envelope.outcome.status, 'failed', reason);
    assert.ok(envelope.outcome.failure_reasons.includes(reason), reason);
    assert.equal(envelope.conclusion, null, reason);
    assert.match(markdown, new RegExp(reason), reason);
    assert.doesNotMatch(markdown, new RegExp(BOUNDED_CONCLUSION.replaceAll('.', '\\.')), reason);
  }
});

test('empty evidence domains and contradictory supplied outcomes are rejected', () => {
  const emptyBase = fixedContext();
  emptyBase.cases.base = [];
  assert.throws(() => buildEvidence(emptyBase), /cases\.base must not be empty/);

  const emptyPairs = fixedContext();
  emptyPairs.cases.pairs = [];
  assert.throws(() => buildEvidence(emptyPairs), /cases\.pairs must not be empty/);

  const emptyValidation = fixedContext();
  emptyValidation.evaluation.validation_observations = [];
  const missingValidation = buildEvidence(emptyValidation);
  const missingValidationMarkdown = renderAssuranceCase(missingValidation);
  assert.equal(missingValidation.outcome.status, 'failed');
  assert.ok(missingValidation.outcome.failure_reasons.includes('INVALID_EVIDENCE_RECONCILIATION'));
  assert.deepEqual(missingValidation.validation.reconciliation.failures.map((item) => item.case_id), [
    'G7:blank-override-reason',
    'G8:liveness:above-one',
  ]);
  assert.match(missingValidationMarkdown, /G7:blank-override-reason[^\n]*MISSING_VALIDATION_RESPONSE/);
  assert.match(missingValidationMarkdown, /G8:liveness:above-one[^\n]*MISSING_VALIDATION_RESPONSE/);

  const emptyMutations = fixedContext();
  emptyMutations.mutation_results = [];
  assert.throws(() => buildEvidence(emptyMutations), /mutation_results must not be empty/);

  const contradictoryViolation = fixedContext();
  contradictoryViolation.evaluation.violations = [{ rule_id: 'G1', case_id: 'G1:witness', detail: 'not reflected by status' }];
  assert.throws(() => buildEvidence(contradictoryViolation), /violation members contradict relation observations/);

  const contradictoryMutation = fixedContext();
  contradictoryMutation.mutation_results[0] = {
    ...contradictoryMutation.mutation_results[0],
    state: 'killed',
    violations: [],
    counterexample: null,
  };
  assert.throws(() => buildEvidence(contradictoryMutation), /mutation state contradicts valid targeted witnesses/);
});

test('mutation kills are independently re-derived from valid targeted semantic witnesses', () => {
  for (const [label, mutate] of [
    ['coverage marker', (violation) => ({ ...violation, case_id: 'G1:coverage' })],
    ['non-witness case', (violation) => ({ ...violation, case_id: 'G1:fabricated' })],
    ['adapter-output error', (violation) => ({ ...violation, error_code: 'INVALID_ADAPTER_OUTPUT' })],
    ['mutation harness error', (violation) => ({ ...violation, error_code: 'MUTATION_HARNESS_ERROR' })],
    ['evaluator internal error', (violation) => ({ ...violation, error_code: 'EVALUATOR_INTERNAL_ERROR' })],
    ['unstable adapter error', (violation) => ({ ...violation, observed: { error_code: 'UNSTABLE_ERROR' } })],
  ]) {
    const context = fixedContext();
    const original = context.mutation_results.find((item) => item.mutation_id === 'gate-as-vote');
    original.violations = [mutate(original.violations[0])];
    original.counterexample = structuredClone(original.violations[0]);
    assert.throws(() => buildEvidence(context), /mutation state contradicts valid targeted witnesses/, label);
  }
});

test('mutation counterexamples are recomputed with the approved canonical selector', () => {
  const context = fixedContext();
  context.cases.pairs.push({
    pair_id: 'G1:alternate',
    relation_id: 'G1',
    fixture_class: 'named',
    value_class: 'boundary',
    base: { role_id: 'named-preferred' },
    transformed: { role_id: 'named-preferred' },
  });
  refreshCaseDefinitionFingerprint(context);
  context.evaluation.observations.push({ rule_id: 'G1', case_id: 'G1:alternate', status: 'held' });
  const result = context.mutation_results.find((item) => item.mutation_id === 'gate-as-vote');
  const preferred = { ...result.violations[0], changed_field_count: 0, case_id: 'G1:alternate', role_id: 'named-preferred' };
  result.violations.push(preferred);
  result.counterexample = structuredClone(result.violations[0]);

  assert.throws(() => buildEvidence(context), /mutation counterexample contradicts canonical witness/);
});

test('a valid targeted witness cannot hide a fabricated mutation harness error record', () => {
  const context = fixedContext();
  const result = context.mutation_results.find((item) => item.mutation_id === 'gate-as-vote');
  result.violations.push({
    ...structuredClone(result.violations[0]),
    detail: 'fabricated harness failure beside a real semantic witness',
    error_code: 'MUTATION_HARNESS_ERROR',
  });

  const envelope = buildEvidence(context);
  const markdown = renderAssuranceCase(envelope);
  assert.equal(envelope.mutations.summary.numerator, 7, 'the legitimate targeted witness remains a semantic kill');
  assert.deepEqual(envelope.mutations.mutation_evidence_errors, [{
    mutation_id: 'gate-as-vote',
    violation_index: 1,
    rule_id: 'G1',
    case_id: 'G1:witness',
    error_codes: ['MUTATION_HARNESS_ERROR'],
    reasons: ['ERROR_CODED_MUTATION_EVIDENCE'],
  }]);
  assert.equal(envelope.outcome.status, 'failed');
  assert.ok(envelope.outcome.failure_reasons.includes('MUTATION_EVIDENCE_ERRORS'));
  assert.equal(envelope.conclusion, null);
  assert.match(markdown, /gate-as-vote[^\n]*G1:witness[^\n]*MUTATION_HARNESS_ERROR[^\n]*ERROR_CODED_MUTATION_EVIDENCE/);
  assert.doesNotMatch(markdown, new RegExp(BOUNDED_CONCLUSION.replaceAll('.', '\\.')));
});

test('valid non-targeted semantic mutation violations are accepted and fully classified', () => {
  const context = fixedContext();
  const result = context.mutation_results.find((item) => item.mutation_id === 'gate-as-vote');
  result.violations.push({
    ...structuredClone(result.violations[0]),
    rule_id: 'G2',
    case_id: 'G2:witness',
    detail: 'legitimate non-targeted semantic witness',
  });

  const envelope = buildEvidence(context);
  assert.deepEqual(envelope.mutations.mutation_evidence_errors, []);
  assert.deepEqual(envelope.mutations.mutation_violation_review, {
    denominator: 8,
    members: [
      'gate-as-vote:0',
      'gate-as-vote:1',
      'invalid-value-clamped:0',
      'liveness-ignored:0',
      'missing-is-healthy:0',
      'override-rewrites-machine:0',
      'provenance-dropped:0',
      'timeline-ignored:0',
    ],
  });
  assert.deepEqual(envelope.mutations.semantic_mutation_violations, envelope.mutations.mutation_violation_review);
  assert.equal(envelope.outcome.status, 'clean');
  assert.equal(envelope.conclusion, BOUNDED_CONCLUSION);
});

test('validation responses reconcile to every declared G8 and blank-reason G7 invalid case', () => {
  const duplicate = fixedContext();
  duplicate.evaluation.validation_observations.push(structuredClone(duplicate.evaluation.validation_observations[1]));
  const duplicated = buildEvidence(duplicate);
  assert.equal(duplicated.outcome.status, 'failed');
  assert.ok(duplicated.outcome.failure_reasons.includes('INVALID_EVIDENCE_RECONCILIATION'));
  assert.deepEqual(
    duplicated.validation.reconciliation.failures.find((item) => item.case_id === 'G8:liveness:above-one').reasons,
    ['DUPLICATE_VALIDATION_RESPONSE'],
  );

  const contradictory = fixedContext();
  contradictory.evaluation.validation_observations[1].error_code = null;
  const failed = buildEvidence(contradictory);
  const markdown = renderAssuranceCase(failed);
  assert.equal(failed.outcome.status, 'failed');
  assert.deepEqual(
    failed.validation.reconciliation.failures.find((item) => item.case_id === 'G8:liveness:above-one').reasons,
    ['INVALID_INPUT_NOT_OBSERVED'],
  );
  assert.match(markdown, /G8:liveness:above-one[^\n]*INVALID_INPUT_NOT_OBSERVED/);
  assert.doesNotMatch(markdown, /Invalid evidence did not become a recommendation/);

  const mislabeled = fixedContext();
  mislabeled.evaluation.validation_observations[1].validation_class = 'missing';
  const mislabeledEnvelope = buildEvidence(mislabeled);
  assert.deepEqual(
    mislabeledEnvelope.validation.reconciliation.failures.find((item) => item.case_id === 'G8:liveness:above-one').reasons,
    ['VALIDATION_CLASS_MISMATCH'],
  );

  const accepted = fixedContext();
  accepted.evaluation.observations = accepted.evaluation.observations.map((item) => (
    item.case_id === 'G8:liveness:above-one' ? { ...item, status: 'violated' } : item
  ));
  accepted.evaluation.violations = [{
    rule_id: 'G8',
    case_id: 'G8:liveness:above-one',
    detail: 'invalid input produced an accepted recommendation',
  }];
  const acceptedEnvelope = buildEvidence(accepted);
  assert.deepEqual(
    acceptedEnvelope.validation.reconciliation.failures.find((item) => item.case_id === 'G8:liveness:above-one').reasons,
    ['INVALID_RELATION_NOT_HELD'],
  );
  assert.doesNotMatch(renderAssuranceCase(acceptedEnvelope), /Invalid evidence did not become a recommendation/);
});

test('real pipeline above-one tampering is rendered as an explicit validation failure', () => {
  const context = actualPipelineContext();
  const clean = buildEvidence(context);
  assert.equal(clean.outcome.status, 'clean');
  assert.match(renderAssuranceCase(clean), /Invalid evidence did not become a recommendation/);

  const target = context.evaluation.validation_observations.find((item) => item.case_id === 'G8:liveness:above-one');
  assert.ok(target, 'actual generated above-one validation case must exist');
  target.error_code = null;
  const failed = buildEvidence(context);
  const markdown = renderAssuranceCase(failed);
  assert.equal(failed.outcome.status, 'failed');
  assert.ok(failed.outcome.failure_reasons.includes('INVALID_EVIDENCE_RECONCILIATION'));
  assert.match(markdown, /G8:liveness:above-one[^\n]*INVALID_INPUT_NOT_OBSERVED/);
  assert.doesNotMatch(markdown, /Invalid evidence did not become a recommendation/);
});

test('real pipeline rejects a forged canonical counterexample ranked by false mutation metadata', () => {
  const context = actualPipelineContext();
  const result = context.mutation_results.find((item) => item.mutation_id === 'gate-as-vote');
  const witness = result.violations.find((item) => item.case_id === 'G1:timeline-zero');
  assert.deepEqual({
    changed_field_count: witness.changed_field_count,
    fixture_class: witness.fixture_class,
    value_class: witness.value_class,
    role_id: witness.role_id,
  }, {
    changed_field_count: 1,
    fixture_class: 'named',
    value_class: 'boundary',
    role_id: 'named-ch11-proven-sponsor',
  });

  Object.assign(witness, {
    changed_field_count: 0,
    fixture_class: 'generated',
    value_class: 'interior',
    role_id: 'fabricated-ranking-role',
  });
  result.counterexample = structuredClone(witness);

  assert.throws(() => buildEvidence(context), /mutation (?:ranking metadata|counterexample)/);
});

test('real pipeline grounds every mutation ranking field in the recorded witness', () => {
  const mutations = [
    ['changed_field_count', 2, 'CHANGED_FIELD_COUNT_MISMATCH'],
    ['fixture_class', 'generated', 'FIXTURE_CLASS_MISMATCH'],
    ['value_class', 'interior', 'VALUE_CLASS_MISMATCH'],
    ['role_id', 'fabricated-ranking-role', 'ROLE_ID_MISMATCH'],
  ];
  for (const [field, forgedValue, reason] of mutations) {
    const context = actualPipelineContext();
    const result = context.mutation_results.find((item) => item.mutation_id === 'gate-as-vote');
    const witness = result.violations.find((item) => item.case_id === 'G1:timeline-zero');
    witness[field] = forgedValue;

    const envelope = buildEvidence(context);
    assert.equal(envelope.outcome.status, 'failed', field);
    assert.ok(envelope.outcome.failure_reasons.includes('MUTATION_EVIDENCE_ERRORS'), field);
    assert.deepEqual(
      envelope.mutations.mutation_evidence_errors.find((item) => (
        item.mutation_id === 'gate-as-vote' && item.case_id === 'G1:timeline-zero'
      )).reasons,
      [reason],
      field,
    );
    assert.equal(envelope.conclusion, null, field);
    const markdown = renderAssuranceCase(envelope);
    assert.match(markdown, new RegExp(reason), field);
    assert.doesNotMatch(markdown, new RegExp(BOUNDED_CONCLUSION.replaceAll('.', '\\.')), field);
  }
});

test('real pipeline grounds changed-field count in the actual pair leaves', () => {
  const context = actualPipelineContext();
  const pair = context.cases.pairs.find((item) => item.pair_id === 'G1:timeline-zero');
  pair.transformed.ranking_probe = 'additional changed leaf';

  assert.throws(() => buildEvidence(context), /mutation state contradicts valid targeted witnesses/);
});

test('real pipeline rejects case identifiers that contradict recorded classification metadata', () => {
  const context = actualPipelineContext();
  const originalCaseId = 'G1:timeline-zero';
  const forgedCaseId = 'G1:fabricated-ranking-case';
  context.cases.pairs.find((item) => item.pair_id === originalCaseId).pair_id = forgedCaseId;
  for (const observation of context.evaluation.observations) {
    if (observation.case_id === originalCaseId) observation.case_id = forgedCaseId;
  }
  for (const result of context.mutation_results) {
    for (const violation of result.violations) {
      if (violation.case_id === originalCaseId) violation.case_id = forgedCaseId;
    }
    if (result.counterexample?.case_id === originalCaseId) result.counterexample.case_id = forgedCaseId;
  }

  assert.throws(() => buildEvidence(context), /counterexample classification fingerprint mismatch/);
});

test('real pipeline rejects relation metadata that contradicts its case identifier', () => {
  const context = actualPipelineContext();
  context.cases.pairs.find((item) => item.pair_id === 'G1:timeline-zero').relation_id = 'G2';

  assert.throws(() => buildEvidence(context), /pair relation must match case identifier/);
});

test('case-definition fingerprint is independently recomputed, checked, and included in run identity', () => {
  const envelope = buildEvidence(fixedContext());

  assert.equal(envelope.fingerprints.generated_case_definition, FIXED_DEFINITION_FINGERPRINT);
  assert.ok(envelope.run_id.endsWith(`-${FIXED_DEFINITION_FINGERPRINT.slice(0, 8)}`));

  const mismatched = fixedContext();
  mismatched.cases.definition.transformation_order = [...FIXED_TRANSFORMATIONS, 'G9:unexpected'];
  assert.throws(() => buildEvidence(mismatched), /case-definition fingerprint mismatch/);
});

test('source manifests require canonical contained repository-relative paths and logical uniqueness', () => {
  const invalidPaths = [
    '/absolute.mjs',
    '../escape.mjs',
    './scripts/a.mjs',
    'scripts/../a.mjs',
    'scripts//a.mjs',
    'scripts/./a.mjs',
    'scripts\\a.mjs',
    'C:/absolute.mjs',
    '.',
  ];
  for (const invalidPath of invalidPaths) {
    const context = fixedContext();
    context.source_sets.production = [{ path: invalidPath, sha256: HEX_A }];
    assert.throws(() => buildEvidence(context), /canonical repository-relative path/, invalidPath);
  }

  const duplicate = fixedContext();
  duplicate.source_sets.production = [
    { path: 'scripts/a.mjs', sha256: HEX_A },
    { path: 'scripts/a.mjs', sha256: HEX_B },
  ];
  assert.throws(() => buildEvidence(duplicate), /source paths must be logically unique/);
});

test('Git metadata rejects incoherent clean, dirty, and unavailable states', () => {
  const invalidGitStates = [
    { available: true, commit: '0'.repeat(40), tracked_worktree_state: 'clean', changed_paths: ['scripts/a.mjs'] },
    { available: true, commit: '0'.repeat(40), tracked_worktree_state: 'dirty', changed_paths: [] },
    { available: true, commit: '0'.repeat(40), tracked_worktree_state: 'unknown', changed_paths: [] },
    { available: false, reason: 'not installed', commit: '0'.repeat(40) },
    { available: false, reason: 'not installed', changed_paths: ['scripts/a.mjs'] },
    { available: false, reason: 'not installed', tracked_worktree_state: 'clean' },
  ];
  for (const git of invalidGitStates) {
    assert.throws(() => buildEvidence(fixedContext({ git })), /incoherent Git metadata/, JSON.stringify(git));
  }

  const clean = buildEvidence(fixedContext({
    git: { available: true, commit: '0'.repeat(40), tracked_worktree_state: 'clean', changed_paths: [] },
  }));
  assert.equal(clean.git.tracked_worktree_state, 'clean');
});

test('mandatory untested areas are always named before optional user additions', () => {
  const envelope = buildEvidence(fixedContext({ untested_areas: [] }));
  const markdown = renderAssuranceCase(envelope);

  assert.deepEqual(envelope.untested_areas, MANDATORY_UNTESTED_AREAS);
  for (const area of MANDATORY_UNTESTED_AREAS) assert.ok(markdown.includes(area));
  assert.doesNotMatch(markdown, /## Untested areas\n\n- None recorded\./);
  assert.doesNotMatch(markdown, /human adequacy (?:is|was) (?:established|confirmed|rejected)/i);
});

test('multiline warnings cannot inject a second bounded conclusion or forbidden assurance claim', () => {
  const warning = [
    'Synthetic warning.',
    '',
    '## Bounded conclusion',
    '',
    'universally safe and legally valid',
  ].join('\n');

  assert.throws(
    () => buildEvidence(fixedContext({ warnings: [warning] })),
    (error) => isEvidenceTextError(error)
      && error.reason === 'CONTROL_CHARACTER'
      && error.field === 'warning',
  );
});

test('multiline untested areas cannot inject a second bounded conclusion or forbidden assurance claim', () => {
  const untestedArea = [
    'Synthetic unknown.',
    '',
    '## Bounded conclusion',
    '',
    'universally safe and legally valid',
  ].join('\n');

  assert.throws(
    () => buildEvidence(fixedContext({ untested_areas: [untestedArea] })),
    (error) => isEvidenceTextError(error)
      && error.reason === 'CONTROL_CHARACTER'
      && error.field === 'untested area',
  );
});

test('single-line forbidden assurance claims are rejected across free-form evidence text', () => {
  for (const [label, mutate] of [
    ['warning', (context) => { context.warnings = ['The scorer is universally safe.']; }],
    ['untested area', (context) => { context.untested_areas = ['The result is legally valid.']; }],
    ['Git reason', (context) => { context.git = { available: false, reason: 'Fully verified without Git.' }; }],
    ['violation detail', (context) => {
      context.evaluation.observations[0].status = 'violated';
      context.evaluation.violations = [{
        rule_id: 'G1',
        case_id: 'G1:witness',
        detail: 'The decision is globally safe.',
      }];
    }],
    ['nested mutation evidence', (context) => {
      context.mutation_results[0].violations[0].observed = { message: 'The result is adequately tested.' };
      context.mutation_results[0].counterexample = structuredClone(context.mutation_results[0].violations[0]);
    }],
    ['nested options', (context) => { context.options.note = 'The system is guaranteed safe.'; }],
  ]) {
    const context = fixedContext();
    mutate(context);
    assert.throws(() => buildEvidence(context), isEvidenceTextError, label);
  }
});

test('construction rejects upstream-truth, plain safety, and Unicode format-control bypass claims', () => {
  const prohibited = [
    ['based on true upstream evidence', 'Results are based on true upstream evidence.', 'FORBIDDEN_ASSURANCE_CLAIM'],
    ['plain safety', 'The scorer is safe.', 'FORBIDDEN_ASSURANCE_CLAIM'],
    ['zero-width space', 'The scorer is s\u200Bafe.', 'FORMAT_CONTROL'],
    ['right-to-left override', 'The scorer is s\u202Eafe.', 'FORMAT_CONTROL'],
  ];

  for (const [label, warning, reason] of prohibited) {
    assert.throws(
      () => buildEvidence(fixedContext({ warnings: [warning] })),
      (error) => isEvidenceTextError(error)
        && error.reason === reason
        && error.field === 'warning',
      label,
    );
  }
});

test('renderer rejects upstream-truth, plain safety, and Unicode format-control tampering', () => {
  for (const [label, warning] of [
    ['based on true upstream evidence', 'Results are based on true upstream evidence.'],
    ['plain safety', 'The scorer is safe.'],
    ['zero-width space', 'The scorer is s\u200Bafe.'],
    ['right-to-left override', 'The scorer is s\u202Eafe.'],
  ]) {
    const envelope = structuredClone(buildEvidence(fixedContext()));
    envelope.warnings[0] = warning;
    assert.throws(() => renderAssuranceCase(envelope), isHarnessError, label);
  }
});

test('paired writer rejects upstream-truth, plain safety, and Unicode format-control tampering without files', () => {
  for (const [label, warning] of [
    ['based on true upstream evidence', 'Results are based on true upstream evidence.'],
    ['plain safety', 'The scorer is safe.'],
    ['zero-width space', 'The scorer is s\u200Bafe.'],
    ['right-to-left override', 'The scorer is s\u202Eafe.'],
  ]) {
    const { root, logsDir, reportsDir } = makeTempDirs();
    try {
      const envelope = structuredClone(buildEvidence(fixedContext()));
      envelope.warnings[0] = warning;
      assert.throws(
        () => writeEvidencePair(envelope, { logsDir, reportsDir }),
        isHarnessError,
        label,
      );
      assertOutputDirsEmpty(logsDir, reportsDir);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('free-form evidence text has a stable maximum length instead of an unbounded payload', () => {
  assert.throws(
    () => buildEvidence(fixedContext({ warnings: ['x'.repeat(4097)] })),
    (error) => isEvidenceTextError(error)
      && error.reason === 'TEXT_TOO_LONG'
      && error.field === 'warning',
  );
});

test('control characters are rejected across context strings stored in JSON or rendered in Markdown', () => {
  for (const [label, mutate] of [
    ['command mode', (context) => { context.mode = 'audit\tforged'; }],
    ['stop condition', (context) => { context.stop_condition = 'NO_DECLARED\rVIOLATION'; }],
    ['adapter id', (context) => { context.evaluation.adapter_id = 'production\u0000forged'; }],
    ['environment', (context) => { context.environment.platform = 'darwin\u2028forged'; }],
    ['Git reason', (context) => { context.git = { available: false, reason: 'missing\n## forged' }; }],
    ['case definition', (context) => {
      context.cases.definition.transformation_order = [...context.cases.definition.transformation_order];
      context.cases.definition.transformation_order[0] = 'G1:witness\n## forged';
      const definition = structuredClone(context.cases.definition);
      delete definition.fingerprint;
      context.cases.definition.fingerprint = sha256(definition);
    }],
    ['relation observation', (context) => { context.evaluation.observations[0].detail = 'held\n## forged'; }],
    ['validation observation', (context) => { context.evaluation.validation_observations[0].message = 'invalid\n## forged'; }],
    ['adapter error', (context) => {
      context.evaluation.adapter_errors = [{
        rule_id: 'ADAPTER_ERROR',
        case_id: 'ADAPTER_ERROR:invocation-0001',
        error_code: 'HARNESS\n## forged',
      }];
    }],
    ['mutation evidence', (context) => {
      context.mutation_results[0].violations[0].detail = 'semantic\n## forged';
      context.mutation_results[0].counterexample.detail = 'semantic\n## forged';
    }],
    ['nested options', (context) => { context.options.note = 'audit\u007fforged'; }],
  ]) {
    const context = fixedContext();
    mutate(context);
    assert.throws(() => buildEvidence(context), isEvidenceTextError, label);
  }
});

test('renderer revalidates free-form envelope text as a HARNESS error', () => {
  for (const [label, tamper] of [
    ['warning', (envelope) => { envelope.warnings[0] = 'warning\n## Bounded conclusion'; }],
    ['untested area', (envelope) => { envelope.untested_areas.push('universally safe and legally valid'); }],
    ['nested evidence', (envelope) => { envelope.relations[0].observations[0].detail = 'held\n## forged'; }],
  ]) {
    const envelope = structuredClone(buildEvidence(fixedContext()));
    tamper(envelope);
    assert.throws(() => renderAssuranceCase(envelope), isHarnessError, label);
  }
});

test('Markdown structural characters in valid single-line evidence are escaped without changing stored text', () => {
  const warning = 'Literal *scope* [note](target) `code` # marker | divider \\ slash.';
  const untestedArea = 'Literal _unknown_ <tag> ~strike~.';
  const envelope = buildEvidence(fixedContext({ warnings: [warning], untested_areas: [untestedArea] }));
  const markdown = renderAssuranceCase(envelope);

  assert.deepEqual(envelope.warnings, [warning]);
  assert.equal(envelope.untested_areas.at(-1), untestedArea);
  assert.ok(markdown.includes('- Literal \\*scope\\* \\[note\\](target) \\`code\\` \\# marker \\| divider \\\\ slash.'));
  assert.ok(markdown.includes('- Literal \\_unknown\\_ &lt;tag&gt; \\~strike\\~.'));
});

test('clean and failed reports have one exact expected heading sequence and conclusion placement', () => {
  const common = [
    '# GateProof assurance case',
    '## Recorded run',
    '## Implementation snapshot',
    '## Recorded case definition',
  ];
  const tail = [
    '## Relation observations',
    '## Implementation-snapshot classification',
    '## Validation observations',
    '### Validation reconciliation failures',
    '## Trace reconciliation',
    '## Production violations',
    '## Adapter errors',
    '## Mutation challenge',
    '### Mutation evidence errors',
    '## Canonical counterexamples',
    '## Verified-versus-inferred boundary',
    '## Fingerprints',
    '### Production source manifest',
    '### Verifier source manifest',
    '## Environment and Git',
    '## Warnings',
    '## Untested areas',
    '## Human attestation',
  ];
  const clean = renderAssuranceCase(buildEvidence(fixedContext()));
  const failed = renderAssuranceCase(buildEvidence(fixedContext({
    exit_code: 3,
    stop_condition: 'CONTRACT_VIOLATION',
  })));
  const headings = (markdown) => markdown.split('\n').filter((line) => /^#{1,3} /.test(line));

  assert.deepEqual(headings(clean), [...common, '## Claim, evidence, and limit', ...tail, '## Bounded conclusion']);
  assert.ok(clean.endsWith(`## Bounded conclusion\n\n${BOUNDED_CONCLUSION}\n`));
  assert.deepEqual(headings(failed), [...common, '## Failure status', ...tail, '## Conclusion status']);
  assert.equal(failed.includes(BOUNDED_CONCLUSION), false);
});

test('paired writes refuse collisions and preserve the first pair byte-for-byte', () => {
  const { root, logsDir, reportsDir } = makeTempDirs();
  try {
    const envelope = buildEvidence(fixedContext());
    const paths = writeEvidencePair(envelope, { logsDir, reportsDir });
    const firstJson = fs.readFileSync(paths.jsonPath);
    const firstMarkdown = fs.readFileSync(paths.markdownPath);

    assert.throws(() => writeEvidencePair(envelope, { logsDir, reportsDir }), isHarnessError);
    assert.deepEqual(fs.readFileSync(paths.jsonPath), firstJson);
    assert.deepEqual(fs.readFileSync(paths.markdownPath), firstMarkdown);
    assert.deepEqual(fs.readdirSync(logsDir), [path.basename(paths.jsonPath)]);
    assert.deepEqual(fs.readdirSync(reportsDir), [path.basename(paths.markdownPath)]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('partial or mismatched writes fail closed, preserve prior artifacts, and leave no temp files', () => {
  const { root, logsDir, reportsDir } = makeTempDirs();
  try {
    const firstEnvelope = buildEvidence(fixedContext());
    const firstPaths = writeEvidencePair(firstEnvelope, { logsDir, reportsDir });
    const firstJson = fs.readFileSync(firstPaths.jsonPath);
    const firstMarkdown = fs.readFileSync(firstPaths.markdownPath);

    const mismatched = structuredClone(buildEvidence(fixedContext({ timestamp: '2026-08-16T12:02:02.000Z' })));
    mismatched.fingerprints.contract = HEX_A;
    assert.throws(() => writeEvidencePair(mismatched, { logsDir, reportsDir }), isHarnessError);

    const notDirectory = path.join(root, 'not-a-directory');
    fs.writeFileSync(notDirectory, 'blocks report temp creation');
    const laterEnvelope = buildEvidence(fixedContext({ timestamp: '2026-08-16T12:03:02.000Z' }));
    assert.throws(
      () => writeEvidencePair(laterEnvelope, { logsDir, reportsDir: notDirectory }),
      isHarnessError,
    );

    assert.deepEqual(fs.readFileSync(firstPaths.jsonPath), firstJson);
    assert.deepEqual(fs.readFileSync(firstPaths.markdownPath), firstMarkdown);
    assert.deepEqual(fs.readdirSync(logsDir), [path.basename(firstPaths.jsonPath)]);
    assert.deepEqual(fs.readdirSync(reportsDir), [path.basename(firstPaths.markdownPath)]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('all stored count summaries are recomputed during publication and contradictions fail closed', () => {
  const tamperers = [
    (envelope) => { envelope.source_sets.production.coverage.denominator += 1; },
    (envelope) => { envelope.case_definition.base_domain.denominator += 1; },
    (envelope) => { envelope.case_definition.relation_domain.members.pop(); },
    (envelope) => { envelope.case_definition.mutation_witness_domain.denominator += 1; },
    (envelope) => { envelope.case_definition.mutation_witness_domain.records[0].changed_field_count += 1; },
    (envelope) => { envelope.validation.exercised.denominator += 1; },
    (envelope) => { envelope.validation.reconciliation.passed.numerator += 1; },
    (envelope) => { envelope.relations[0].violated.denominator += 1; },
    (envelope) => { envelope.trace_reconciliation.held.numerator += 1; },
    (envelope) => { envelope.mutations.summary.denominator += 1; },
    (envelope) => { envelope.mutations.mutation_violation_review.denominator += 1; },
    (envelope) => { envelope.mutations.semantic_mutation_violations.denominator += 1; },
    (envelope) => { envelope.mutations.mutation_evidence_errors.push({ mutation_id: 'fabricated' }); },
    (envelope) => { envelope.violation_summary.denominator += 1; },
    (envelope) => { envelope.adapter_error_summary.denominator += 1; },
    (envelope) => { envelope.counterexamples.pop(); },
    (envelope) => { envelope.human_attestation.status = 'recorded-by-machine'; },
  ];

  for (const [index, tamper] of tamperers.entries()) {
    const { root, logsDir, reportsDir } = makeTempDirs();
    try {
      const envelope = structuredClone(buildEvidence(fixedContext()));
      tamper(envelope);
      assert.throws(() => writeEvidencePair(envelope, { logsDir, reportsDir }), isHarnessError, `tamperer ${index}`);
      assertOutputDirsEmpty(logsDir, reportsDir);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('unknown keys are rejected recursively across every evidence-envelope object family', () => {
  const cleanEnvelope = () => structuredClone(buildEvidence(fixedContext()));
  const actualEnvelope = () => structuredClone(buildEvidence(actualPipelineContext()));
  const violationEnvelope = () => {
    const context = fixedContext({ exit_code: 3, stop_condition: 'CONTRACT_VIOLATION' });
    context.evaluation.observations = context.evaluation.observations.map((item) => (
      item.case_id === 'G1:witness' ? { ...item, status: 'violated' } : item
    ));
    context.evaluation.violations = [{
      rule_id: 'G1',
      case_id: 'G1:witness',
      detail: 'synthetic schema violation witness',
    }];
    return structuredClone(buildEvidence(context));
  };
  const adapterErrorEnvelope = () => {
    const context = fixedContext({ exit_code: 3, stop_condition: 'CONTRACT_VIOLATION' });
    context.evaluation.adapter_errors = [{
      rule_id: 'ADAPTER_ERROR',
      case_id: 'ADAPTER_ERROR:invocation-0001',
      error_code: 'UNSTABLE_ERROR',
    }];
    return structuredClone(buildEvidence(context));
  };
  const validationFailureEnvelope = () => {
    const context = fixedContext({ exit_code: 3, stop_condition: 'CONTRACT_VIOLATION' });
    context.evaluation.validation_observations = [];
    return structuredClone(buildEvidence(context));
  };
  const mutationEvidenceErrorEnvelope = () => {
    const context = fixedContext({ exit_code: 4, stop_condition: 'MUTATION_SURVIVED' });
    context.mutation_results[0].violations.push({
      rule_id: 'G1',
      case_id: 'G1:not-in-the-declared-witness-domain',
      detail: 'synthetic non-witness mutation evidence',
      mutation_id: context.mutation_results[0].mutation_id,
      changed_field_count: 0,
      fixture_class: 'named',
      value_class: 'boundary',
      role_id: 'synthetic-schema-role',
      declared_domain: contract.fixture_domain,
    });
    return structuredClone(buildEvidence(context));
  };

  const probes = [
    ['envelope', cleanEnvelope, (value) => { value.unapproved = true; }],
    ['contract', cleanEnvelope, (value) => { value.contract.unapproved = true; }],
    ['fingerprints', cleanEnvelope, (value) => { value.fingerprints.unapproved = true; }],
    ['source sets', cleanEnvelope, (value) => { value.source_sets.unapproved = true; }],
    ['source set', cleanEnvelope, (value) => { value.source_sets.production.unapproved = true; }],
    ['source manifest member', cleanEnvelope, (value) => { value.source_sets.production.manifest[0].unapproved = true; }],
    ['coverage', cleanEnvelope, (value) => { value.source_sets.production.coverage.unapproved = true; }],
    ['case definition', cleanEnvelope, (value) => { value.case_definition.unapproved = true; }],
    ['generated definition', cleanEnvelope, (value) => { value.case_definition.definition.unapproved = true; }],
    ['representative values', actualEnvelope, (value) => { value.case_definition.definition.representative_values.unapproved = true; }],
    ['recommendation boundary', actualEnvelope, (value) => { value.case_definition.definition.recommendation_boundaries[0].unapproved = true; }],
    ['mutation witness domain', cleanEnvelope, (value) => { value.case_definition.mutation_witness_domain.unapproved = true; }],
    ['mutation witness record', cleanEnvelope, (value) => { value.case_definition.mutation_witness_domain.records[0].unapproved = true; }],
    ['relation', cleanEnvelope, (value) => { value.relations[0].unapproved = true; }],
    ['relation observation', cleanEnvelope, (value) => { value.relations[0].observations[0].unapproved = true; }],
    ['relation count', cleanEnvelope, (value) => { value.relations[0].held.unapproved = true; }],
    ['relation coverage', cleanEnvelope, (value) => { value.relations[0].coverage.unapproved = true; }],
    ['validation', cleanEnvelope, (value) => { value.validation.unapproved = true; }],
    ['validation observation', cleanEnvelope, (value) => { value.validation.observations[0].unapproved = true; }],
    ['validation class', cleanEnvelope, (value) => { value.validation.classes[0].unapproved = true; }],
    ['validation response summary', cleanEnvelope, (value) => { value.validation.classes[0].responses.unapproved = true; }],
    ['validation reconciliation', cleanEnvelope, (value) => { value.validation.reconciliation.unapproved = true; }],
    ['validation failure', validationFailureEnvelope, (value) => { value.validation.reconciliation.failures[0].unapproved = true; }],
    ['production violation', violationEnvelope, (value) => { value.violations[0].unapproved = true; }],
    ['production violation summary', violationEnvelope, (value) => { value.violation_summary.unapproved = true; }],
    ['adapter error', adapterErrorEnvelope, (value) => { value.adapter_errors[0].unapproved = true; }],
    ['adapter error summary', adapterErrorEnvelope, (value) => { value.adapter_error_summary.unapproved = true; }],
    ['mutations', cleanEnvelope, (value) => { value.mutations.unapproved = true; }],
    ['mutation result', cleanEnvelope, (value) => { value.mutations.results[0].unapproved = true; }],
    ['mutation violation', cleanEnvelope, (value) => { value.mutations.results[0].violations[0].unapproved = true; }],
    ['mutation observed record', actualEnvelope, (value) => { value.mutations.results[0].violations[0].observed.unapproved = true; }],
    ['mutation counterexample', cleanEnvelope, (value) => { value.mutations.results[0].counterexample.unapproved = true; }],
    ['mutation declared coverage', cleanEnvelope, (value) => { value.mutations.declared_coverage.unapproved = true; }],
    ['mutation summary', cleanEnvelope, (value) => { value.mutations.summary.unapproved = true; }],
    ['mutation evidence error', mutationEvidenceErrorEnvelope, (value) => { value.mutations.mutation_evidence_errors[0].unapproved = true; }],
    ['counterexample', cleanEnvelope, (value) => { value.counterexamples[0].unapproved = true; }],
    ['trace reconciliation', cleanEnvelope, (value) => { value.trace_reconciliation.unapproved = true; }],
    ['environment', cleanEnvelope, (value) => { value.environment.unapproved = true; }],
    ['Git metadata', cleanEnvelope, (value) => { value.git.unapproved = true; }],
    ['options', cleanEnvelope, (value) => { value.options.unapproved = true; }],
    ['outcome', cleanEnvelope, (value) => { value.outcome.unapproved = true; }],
    ['outcome relation coverage', cleanEnvelope, (value) => { value.outcome.relation_coverage.unapproved = true; }],
    ['outcome mutation coverage', cleanEnvelope, (value) => { value.outcome.mutation_coverage.unapproved = true; }],
    ['human attestation', cleanEnvelope, (value) => { value.human_attestation.unapproved = true; }],
  ];

  for (const [label, factory, mutate] of probes) {
    const envelope = factory();
    mutate(envelope);
    assert.throws(
      () => renderAssuranceCase(envelope),
      (error) => isHarnessError(error) && error.reason === 'INVALID_ENVELOPE_SCHEMA',
      label,
    );
  }
});

test('a failed evidence pair preserves matching failure arrays and status in JSON and Markdown', () => {
  const { root, logsDir, reportsDir } = makeTempDirs();
  try {
    const original = fixedContext({ exit_code: 3, stop_condition: 'CONTRACT_VIOLATION' });
    original.evaluation.observations = original.evaluation.observations.map((item) => (
      item.case_id === 'G1:witness' ? { ...item, status: 'violated' } : item
    ));
    original.evaluation.violations = [{ rule_id: 'G1', case_id: 'G1:witness', detail: 'stored synthetic break' }];
    const envelope = buildEvidence(original);
    const paths = writeEvidencePair(envelope, { logsDir, reportsDir });
    const stored = JSON.parse(fs.readFileSync(paths.jsonPath, 'utf8'));
    const markdown = fs.readFileSync(paths.markdownPath, 'utf8');

    assert.equal(stored.outcome.status, 'failed');
    assert.deepEqual(stored.violation_summary.members, ['G1:G1:witness']);
    assert.match(markdown, /Run outcome: `failed`/);
    assert.match(markdown, /G1:witness[^\n]*stored synthetic break/);
    assert.doesNotMatch(markdown, new RegExp(BOUNDED_CONCLUSION.replaceAll('.', '\\.')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function injectedFileOps({ failCloseCall = null, failLinkCall = null } = {}) {
  let closeCalls = 0;
  let linkCalls = 0;
  return {
    openSync: fs.openSync,
    writeFileSync: fs.writeFileSync,
    fsyncSync: fs.fsyncSync,
    readFileSync: fs.readFileSync,
    closeSync(descriptor) {
      fs.closeSync(descriptor);
      closeCalls += 1;
      if (closeCalls === failCloseCall) {
        const error = new Error('injected close finalization failure');
        error.code = 'EIO';
        throw error;
      }
    },
    linkSync(source, destination) {
      fs.linkSync(source, destination);
      linkCalls += 1;
      assert.ok(fs.readFileSync(destination).length > 0, 'published final must never be an empty placeholder');
      if (linkCalls === failLinkCall) {
        const error = new Error('injected link finalization failure');
        error.code = 'EIO';
        throw error;
      }
    },
  };
}

test('injected close failure leaves no finals or temps and the same run retries successfully', () => {
  const { root, logsDir, reportsDir } = makeTempDirs();
  try {
    const envelope = buildEvidence(fixedContext());
    assert.throws(
      () => writeEvidencePair(envelope, { logsDir, reportsDir, fileOps: injectedFileOps({ failCloseCall: 1 }) }),
      isHarnessError,
    );
    assertOutputDirsEmpty(logsDir, reportsDir);

    const paths = writeEvidencePair(envelope, { logsDir, reportsDir });
    assert.ok(fs.statSync(paths.jsonPath).size > 0);
    assert.ok(fs.statSync(paths.markdownPath).size > 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('injected post-link finalization failure removes complete finals and permits a successful retry', () => {
  const { root, logsDir, reportsDir } = makeTempDirs();
  try {
    const envelope = buildEvidence(fixedContext());
    assert.throws(
      () => writeEvidencePair(envelope, { logsDir, reportsDir, fileOps: injectedFileOps({ failLinkCall: 2 }) }),
      isHarnessError,
    );
    assertOutputDirsEmpty(logsDir, reportsDir);

    const paths = writeEvidencePair(envelope, { logsDir, reportsDir });
    assert.ok(fs.statSync(paths.jsonPath).size > 0);
    assert.ok(fs.statSync(paths.markdownPath).size > 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
