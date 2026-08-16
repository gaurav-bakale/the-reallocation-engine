import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadContract } from './contract.mjs';
import {
  BOUNDED_CONCLUSION,
  buildEvidence,
  renderAssuranceCase,
  writeEvidencePair,
} from './audit.mjs';

const contract = loadContract('recipes/contracts/role-scorer-gates.v1.json');
const HEX_A = 'a'.repeat(64);
const HEX_B = 'b'.repeat(64);
const HEX_C = 'c'.repeat(64);
const HEX_D = 'd'.repeat(64);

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
        fixture_domain: contract.fixture_domain,
        fingerprint: HEX_D,
        transformation_order: ['G1:liveness-zero', 'G8:invalid-required-gate'],
      },
      base: [
        { role_id: 'named-alpha' },
        { role_id: 'generated-beta' },
      ],
      pairs: [
        { pair_id: 'G1:liveness-zero', relation_id: 'G1' },
        { pair_id: 'G1:timeline-zero', relation_id: 'G1' },
        { pair_id: 'G8:liveness:missing', relation_id: 'G8' },
      ],
    },
    evaluation: {
      adapter_id: 'production-role-scorer',
      observations: [
        { rule_id: 'G1', case_id: 'G1:liveness-zero', status: 'held' },
        { rule_id: 'G1', case_id: 'G1:timeline-zero', status: 'held' },
        { rule_id: 'G8', case_id: 'G8:liveness:missing', status: 'held' },
        { rule_id: 'G9', case_id: 'G9:named-alpha', status: 'held' },
      ],
      violations: [],
      validation_observations: [
        {
          rule_id: 'G8',
          case_id: 'G8:liveness:missing',
          validation_class: 'missing',
          error_code: 'INVALID_INPUT',
        },
      ],
      adapter_errors: [],
    },
    mutation_results: [
      {
        mutation_id: 'gate-as-vote',
        state: 'killed',
        targeted_rules: ['G1'],
        violations: [{ rule_id: 'G1', case_id: 'G1:liveness-zero' }],
        counterexample: {
          mutation_id: 'gate-as-vote',
          rule_id: 'G1',
          case_id: 'G1:liveness-zero',
          role_id: 'named-alpha',
          changed_field_count: 1,
          fixture_class: 'named',
          value_class: 'boundary',
          declared_domain: contract.fixture_domain,
        },
      },
      {
        mutation_id: 'liveness-ignored',
        state: 'killed',
        targeted_rules: ['G1'],
        violations: [{ rule_id: 'G1', case_id: 'G1:liveness-zero' }],
        counterexample: {
          mutation_id: 'liveness-ignored',
          rule_id: 'G1',
          case_id: 'G1:liveness-zero',
          role_id: 'named-alpha',
          changed_field_count: 1,
          fixture_class: 'named',
          value_class: 'boundary',
          declared_domain: contract.fixture_domain,
        },
      },
    ],
    environment: { node_version: 'v24.0.0', platform: 'darwin', arch: 'arm64' },
    git: {
      available: true,
      commit: '0123456789abcdef0123456789abcdef01234567',
      tracked_worktree_state: 'dirty',
      changed_paths: ['scripts/z.mjs', 'scripts/a.mjs'],
    },
    options: { mode: 'audit', mutation_challenge: true },
    warnings: ['Synthetic fixed-context warning.'],
    untested_areas: [
      'Truth of supplied posting-liveness evidence.',
      'Legal correctness of a real visa timeline.',
    ],
    stop_condition: 'NO_DECLARED_VIOLATION_OBSERVED',
    exit_code: 0,
    trace_tolerance: 0.0001,
    ...overrides,
  };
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

test('JSON and Markdown share run identity, fingerprints, and the exact bounded conclusion', () => {
  const envelope = buildEvidence(fixedContext());
  const markdown = renderAssuranceCase(envelope);

  assert.match(envelope.run_id, /^20260816T120102Z-[a-f0-9]{8}-[a-f0-9]{8}$/);
  assert.match(markdown, new RegExp(envelope.run_id));
  for (const fingerprint of Object.values(envelope.fingerprints)) {
    assert.match(markdown, new RegExp(fingerprint));
  }
  assert.equal(envelope.conclusion, BOUNDED_CONCLUSION);
  assert.match(markdown, new RegExp(BOUNDED_CONCLUSION.replaceAll('.', '\\.')));
  assert.doesNotMatch(markdown, /universally correct|universally safe|legally valid|fully verified|adequate|inadequate/i);
});

test('every reported relation and mutation count names its stored denominator members', () => {
  const envelope = buildEvidence(fixedContext());
  const g1 = envelope.relations.find((relation) => relation.rule_id === 'G1');

  assert.deepEqual(g1.observations.map((item) => item.case_id), ['G1:liveness-zero', 'G1:timeline-zero']);
  assert.deepEqual(g1.held, {
    numerator: 2,
    denominator: 2,
    members: ['G1:liveness-zero', 'G1:timeline-zero'],
  });
  assert.deepEqual(envelope.mutations.summary, {
    numerator: 2,
    denominator: 2,
    members: ['gate-as-vote', 'liveness-ignored'],
    survivors: [],
  });
  assert.deepEqual(envelope.validation.exercised, {
    denominator: 1,
    members: ['G8:liveness:missing'],
  });

  const markdown = renderAssuranceCase(envelope);
  assert.match(markdown, /G1[^\n]*2\/2[^\n]*G1:liveness-zero, G1:timeline-zero/);
  assert.match(markdown, /Mutations caught[^\n]*2\/2[^\n]*gate-as-vote, liveness-ignored/);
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

  assert.deepEqual(envelope.untested_areas, fixedContext().untested_areas);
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
  assert.match(markdown, /Unsettled fields: weights\.role_quality, consider_floor, gate_zero/);
  assert.match(markdown, /Base roles recorded: 2 \(named-alpha, generated-beta\)/);
  assert.match(markdown, /Relation pairs recorded: 3 \(G1:liveness-zero, G1:timeline-zero, G8:liveness:missing\)/);
  assert.match(markdown, /missing[^\n]*1[^\n]*G8:liveness:missing[^\n]*INVALID_INPUT/);
  assert.match(markdown, /Trace observations held: 1\/1 \(G9:named-alpha\)/);
  assert.match(markdown, /Trace reconciliation tolerance: `0\.0001`/);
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
