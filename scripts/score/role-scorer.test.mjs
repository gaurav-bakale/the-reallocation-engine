import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import * as scoreCore from './role-scorer-core.mjs';

const { RoleValidationError, scoreRoles } = scoreCore;

const rolesPath = path.resolve('data/examples/ch11-roles.json');
const roles = JSON.parse(fs.readFileSync(rolesPath, 'utf8'));

test('production publishes the v1.1 snapshot field that governs soft-timeline classification', () => {
  assert.equal(scoreCore.CONTRACT_VERSION, '1.1.0');
  assert.equal(scoreCore.CONFIG.soft_timeline_threshold, 0.6);
});

function expectInvalidInput(action, issues) {
  assert.throws(action, (error) => {
    assert.ok(error instanceof RoleValidationError);
    assert.equal(error.code, 'INVALID_INPUT');
    assert.deepEqual(error.issues, issues);
    return true;
  });
}

function runCliWithPayload(payload) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateproof-cli-payload-'));
  const inputPath = path.join(tempDir, 'roles.json');
  const outDir = path.join(tempDir, 'output');
  fs.writeFileSync(inputPath, payload);
  const result = spawnSync(process.execPath, ['scripts/score/role-scorer.mjs', inputPath, '--out-dir', outDir], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  return { result, outDir };
}

test('core preserves the observed Chapter 11 role composites and recommendations', () => {
  const scored = scoreRoles(roles, null);
  const byId = Object.fromEntries(scored.map((role) => [role.role_id, role]));

  assert.deepEqual(
    Object.fromEntries(Object.entries(byId).map(([roleId, role]) => [roleId, {
      composite: role.composite,
      recommendation: role.recommendation,
      machine_recommendation: role.machine_recommendation,
    }])),
    {
      'biotech-data': { composite: 0.4462, recommendation: 'Apply', machine_recommendation: 'Apply' },
      'household-nonsponsor': { composite: 0.1785, recommendation: 'Skip', machine_recommendation: 'Skip' },
      'ghost-posting': { composite: 0, recommendation: 'Skip', machine_recommendation: 'Skip' },
      'likely-soft': { composite: 0.4185, recommendation: 'Consider', machine_recommendation: 'Consider' },
      'override-demo': { composite: 0.1934, recommendation: 'Apply', machine_recommendation: 'Skip' },
    },
  );
});

test('CLI writes the observed Chapter 11 decisions to a temporary output directory', () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateproof-score-'));
  const result = spawnSync(process.execPath, ['scripts/score/role-scorer.mjs', rolesPath, '--out-dir', outDir], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(fs.readFileSync(path.join(outDir, 'role-scores.json'), 'utf8'));
  assert.deepEqual(
    output.roles.map(({ role_id, composite, recommendation, machine_recommendation }) => ({
      role_id, composite, recommendation, machine_recommendation,
    })),
    [
      { role_id: 'biotech-data', composite: 0.4462, recommendation: 'Apply', machine_recommendation: 'Apply' },
      { role_id: 'household-nonsponsor', composite: 0.1785, recommendation: 'Skip', machine_recommendation: 'Skip' },
      { role_id: 'ghost-posting', composite: 0, recommendation: 'Skip', machine_recommendation: 'Skip' },
      { role_id: 'likely-soft', composite: 0.4185, recommendation: 'Consider', machine_recommendation: 'Consider' },
      { role_id: 'override-demo', composite: 0.1934, recommendation: 'Apply', machine_recommendation: 'Skip' },
    ],
  );
});

test('CLI invoked through a symlink writes the observed Chapter 11 scores', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateproof-symlink-'));
  const outDir = path.join(tempDir, 'output');
  const symlinkPath = path.join(tempDir, 'role-scorer.mjs');
  fs.symlinkSync(path.resolve('scripts/score/role-scorer.mjs'), symlinkPath);

  const result = spawnSync(process.execPath, [symlinkPath, rolesPath, '--out-dir', outDir], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  const jsonPath = path.join(outDir, 'role-scores.json');
  assert.ok(fs.existsSync(jsonPath), 'symlinked CLI did not write role-scores.json');
  const output = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  assert.equal(output.roles.find((role) => role.role_id === 'biotech-data').machine_recommendation, 'Apply');
});

test('importing the CLI module does not execute its file-writing entry point', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'gateproof-import-'));
  const cliPath = path.resolve('scripts/score/role-scorer.mjs');
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', `import ${JSON.stringify(cliPath)}`], {
    cwd,
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('missing timeline fails closed before any role is scored', () => {
  const validRole = structuredClone(roles[0]);
  const missingTimeline = structuredClone(roles[1]);
  delete missingTimeline.timeline;

  expectInvalidInput(
    () => scoreRoles([validRole, missingTimeline], null),
    [
      { role_id: 'household-nonsponsor', path: 'timeline.factor', reason: 'must be a finite number in [0, 1]' },
      { role_id: 'household-nonsponsor', path: 'timeline.source', reason: 'must be an allowed evidence source label' },
    ],
  );
});

for (const value of [-0.01, 1.01, Number.NaN, Number.POSITIVE_INFINITY, '1']) {
  test(`invalid liveness ${String(value)} produces no score`, () => {
    const role = structuredClone(roles[0]);
    role.liveness.factor = value;
    expectInvalidInput(
      () => scoreRoles([role], null),
      [{ role_id: 'biotech-data', path: 'liveness.factor', reason: 'must be a finite number in [0, 1]' }],
    );
  });
}

test('aggregate validation reports every invalid role before scoring', () => {
  const missingTimeline = structuredClone(roles[0]);
  delete missingTimeline.timeline;
  const invalidLiveness = structuredClone(roles[1]);
  invalidLiveness.liveness.factor = -0.01;

  expectInvalidInput(
    () => scoreRoles([missingTimeline, invalidLiveness], null),
    [
      { role_id: 'biotech-data', path: 'timeline.factor', reason: 'must be a finite number in [0, 1]' },
      { role_id: 'biotech-data', path: 'timeline.source', reason: 'must be an allowed evidence source label' },
      { role_id: 'household-nonsponsor', path: 'liveness.factor', reason: 'must be a finite number in [0, 1]' },
    ],
  );
});

test('missing or unsupported evidence source fails closed', () => {
  const missingSource = structuredClone(roles[0]);
  delete missingSource.liveness.source;
  const unsupportedSource = structuredClone(roles[1]);
  unsupportedSource.timeline.source = 'unverified';

  expectInvalidInput(
    () => scoreRoles([missingSource, unsupportedSource], null),
    [
      { role_id: 'biotech-data', path: 'liveness.source', reason: 'must be an allowed evidence source label' },
      { role_id: 'household-nonsponsor', path: 'timeline.source', reason: 'must be an allowed evidence source label' },
    ],
  );
});

test('blank role identifiers and malformed overrides fail closed', () => {
  const blankId = structuredClone(roles[0]);
  blankId.role_id = '  ';
  const unsupportedDecision = structuredClone(roles[1]);
  unsupportedDecision.override = { decision: 'Defer', reason: 'Need more information.' };
  const blankReason = structuredClone(roles[2]);
  blankReason.override = { decision: 'Apply', reason: '  ' };

  expectInvalidInput(
    () => scoreRoles([blankId, unsupportedDecision, blankReason], null),
    [
      { role_id: null, path: 'role_id', reason: 'must be a nonblank string' },
      { role_id: 'household-nonsponsor', path: 'override.decision', reason: 'must be Apply, Consider, or Skip' },
      { role_id: 'ghost-posting', path: 'override.reason', reason: 'must be a nonblank string' },
    ],
  );
});

test('validation functions return validated roles and identify invalid input', () => {
  assert.equal(typeof scoreCore.validateRole, 'function');
  assert.equal(typeof scoreCore.validateRoles, 'function');
  assert.equal(scoreCore.validateRole(roles[0]), roles[0]);
  expectInvalidInput(
    () => scoreCore.validateRoles([{ ...roles[0], role_id: '' }]),
    [{ role_id: null, path: 'role_id', reason: 'must be a nonblank string' }],
  );
});

test('role_quality remains optional only when its property is absent', () => {
  const absent = structuredClone(roles[0]);
  const valid = structuredClone(roles[0]);
  valid.role_quality = { p: 0.8, source: 'record' };
  const explicitNull = structuredClone(roles[0]);
  explicitNull.role_quality = null;
  const missingSource = structuredClone(roles[0]);
  missingSource.role_quality = { p: 0.8 };
  const invalidValue = structuredClone(roles[0]);
  invalidValue.role_quality = { p: 1.01, source: 'record' };

  assert.doesNotThrow(() => scoreCore.validateRole(absent));
  assert.equal(scoreRoles([valid], null)[0].composite, scoreRoles([absent], null)[0].composite);
  expectInvalidInput(
    () => scoreCore.validateRole(explicitNull),
    [{ role_id: 'biotech-data', path: 'role_quality', reason: 'must be an evidence object' }],
  );
  expectInvalidInput(
    () => scoreCore.validateRole(missingSource),
    [{ role_id: 'biotech-data', path: 'role_quality.source', reason: 'must be an allowed evidence source label' }],
  );
  expectInvalidInput(
    () => scoreCore.validateRole(invalidValue),
    [{ role_id: 'biotech-data', path: 'role_quality.p', reason: 'must be a finite number in [0, 1]' }],
  );
});

test('CLI exits 2 with no output artifacts when timeline evidence is missing', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateproof-invalid-score-'));
  const outDir = path.join(tempDir, 'output');
  const fixture = path.resolve('scripts/gateproof/fixtures/missing-timeline.json');
  const result = spawnSync(process.execPath, ['scripts/score/role-scorer.mjs', fixture, '--out-dir', outDir], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });

  assert.equal(result.status, 2);
  assert.match(result.stderr, /INVALID_INPUT timeline\.factor/);
  assert.equal(fs.existsSync(outDir), false);
  assert.equal(fs.existsSync(path.join(outDir, 'role-scores.json')), false);
  assert.equal(fs.existsSync(path.join(outDir, 'role-scores.md')), false);
});

test('CLI accepts an object whose roles property is an array', () => {
  const { result, outDir } = runCliWithPayload(JSON.stringify({ roles }));

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(fs.readFileSync(path.join(outDir, 'role-scores.json'), 'utf8'));
  assert.deepEqual(
    output.roles.map(({ role_id, composite, recommendation, machine_recommendation }) => ({ role_id, composite, recommendation, machine_recommendation })),
    scoreRoles(roles, null).map(({ role_id, composite, recommendation, machine_recommendation }) => ({ role_id, composite, recommendation, machine_recommendation })),
  );
});

for (const [label, payload, issue] of [
  ['unexpected object', '{"unexpected":true}', { role_id: null, path: 'roles', reason: 'must be an array or an object with a roles array' }],
  ['null', 'null', { role_id: null, path: 'roles', reason: 'must be an array or an object with a roles array' }],
  ['invalid JSON', '{', { role_id: null, path: 'input', reason: 'must be valid JSON' }],
]) {
  test(`CLI rejects ${label} top-level payload without creating output`, () => {
    const { result, outDir } = runCliWithPayload(payload);

    assert.equal(result.status, 2);
    assert.equal(result.stderr, `INVALID_INPUT ${issue.path}: ${issue.reason}\n`);
    assert.equal(fs.existsSync(outDir), false);
  });
}
