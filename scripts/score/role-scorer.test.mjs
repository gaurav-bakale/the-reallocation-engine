import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import { scoreRoles } from './role-scorer-core.mjs';

const rolesPath = path.resolve('data/examples/ch11-roles.json');
const roles = JSON.parse(fs.readFileSync(rolesPath, 'utf8'));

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
