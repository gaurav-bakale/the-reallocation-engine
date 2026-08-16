import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  canonicalJson,
  checkDrift,
  fingerprintSourceSet,
  loadContract,
  validateContract,
} from './contract.mjs';

const valid = {
  contract_id: 'role-scorer-hard-gates',
  contract_version: '1.0.0',
  fixture_domain: 'gateproof-v1',
  allowed_sources: ['record', 'model-judgment', 'your-input'],
  recommendation_order: { Skip: 0, Consider: 1, Apply: 2 },
  required_gates: {
    liveness: { path: 'liveness.factor', min: 0, max: 1 },
    timeline: { path: 'timeline.factor', min: 0, max: 1 },
  },
  rules: [{ id: 'G1', evidence_level: 'book-backed', relation: 'zero-gate-annihilation' }],
  implementation_snapshot: {
    contract_version: '1.0.0',
    weights: { sponsorship: 0.35, fit: 0.30, role_quality: 0 },
    apply_threshold: 0.30,
    consider_floor: 0.20,
    gate_zero: 0.05,
    unsettled: ['weights.role_quality', 'consider_floor', 'gate_zero'],
  },
  linked_artifacts: {
    recipe: 'recipes/gateproof.md',
    card: 'recipes/gateproof.card.md',
  },
};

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
  const implementation = { contract_version: '1.0.0', implementation_snapshot: { ...valid.implementation_snapshot, gate_zero: 0.10 } };
  const snapshotDrift = checkDrift(valid, implementation, { recipe: '1.0.0', card: '1.0.0', fixture_domain: 'gateproof-v1' });
  assert.deepEqual(snapshotDrift, {
    ok: false,
    mismatches: [{ path: 'implementation_snapshot.gate_zero', expected: 0.05, observed: 0.10 }],
  });

  const versionDrift = checkDrift(valid, { contract_version: '1.0.0', implementation_snapshot: valid.implementation_snapshot }, { recipe: '1.1.0', card: '0.9.0', fixture_domain: 'other-domain' });
  assert.equal(versionDrift.ok, false);
  assert.deepEqual(versionDrift.mismatches, [
    { path: 'linked_artifacts.recipe.contract_version', expected: '1.0.0', observed: '1.1.0' },
    { path: 'linked_artifacts.card.contract_version', expected: '1.0.0', observed: '0.9.0' },
    { path: 'fixture_domain', expected: 'gateproof-v1', observed: 'other-domain' },
  ]);
});

test('drift checker returns one mismatch when an implementation snapshot field is missing', () => {
  const implementationSnapshot = { ...valid.implementation_snapshot };
  delete implementationSnapshot.unsettled;
  assert.deepEqual(
    checkDrift(valid, { contract_version: '1.0.0', implementation_snapshot: implementationSnapshot }, { recipe: '1.0.0', card: '1.0.0', fixture_domain: 'gateproof-v1' }),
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
