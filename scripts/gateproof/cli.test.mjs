import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { runGateProof } from './cli.mjs';
import { MUTATIONS } from './mutations.mjs';
import { scoreRoles } from '../score/role-scorer-core.mjs';

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const COPY_PATHS = [
  'recipes/contracts/role-scorer-gates.v1.json',
  'scripts/gateproof/audit.mjs',
  'scripts/gateproof/cases.mjs',
  'scripts/gateproof/cli.mjs',
  'scripts/gateproof/contract.mjs',
  'scripts/gateproof/fixtures/missing-timeline.json',
  'scripts/gateproof/fixtures/named-cases.json',
  'scripts/gateproof/invariants.mjs',
  'scripts/gateproof/mutations.mjs',
  'scripts/score/role-scorer-core.mjs',
];
const FIXED_NOW = new Date('2026-08-16T16:30:00.000Z');

function productionAdapter({ roles, profile }) {
  return { roles: scoreRoles(roles, profile) };
}
productionAdapter.adapter_id = 'production-role-scorer';

function violatingAdapter({ roles, profile }) {
  const scored = scoreRoles(roles, profile);
  return {
    roles: scored.map((role) => ({
      ...role,
      composite: role.composite + 1,
    })),
  };
}
violatingAdapter.adapter_id = 'test-production-violation';

function makeRepositoryCopy() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gateproof-cli-repo-'));
  for (const relativePath of COPY_PATHS) {
    const destination = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(REPOSITORY_ROOT, relativePath), destination);
  }
  return root;
}

function listTree(root) {
  const entries = [];
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(root, absolute);
      entries.push(`${entry.isDirectory() ? 'd' : 'f'}:${relative}`);
      if (entry.isDirectory()) visit(absolute);
    }
  }
  visit(root);
  return entries.sort();
}

function makeOutputDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gateproof-cli-output-'));
  const logsDir = path.join(root, 'logs');
  const reportsDir = path.join(root, 'reports');
  fs.mkdirSync(logsDir);
  fs.mkdirSync(reportsDir);
  return { root, logsDir, reportsDir };
}

function assertBoundedStdout(stdout, maximumLines) {
  const lines = stdout.trim().split('\n');
  assert.ok(lines.length <= maximumLines, `stdout has ${lines.length} lines; expected at most ${maximumLines}`);
  assert.doesNotMatch(stdout, /\b(?:safe|certified)\b/i);
}

test('--check exits 0, reports bounded relation evidence, and creates no repository file', () => {
  const root = makeRepositoryCopy();
  try {
    const before = listTree(root);
    const result = spawnSync(process.execPath, [path.join(root, 'scripts/gateproof/cli.mjs'), '--check'], {
      cwd: root,
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.signal, null);
    assert.match(result.stdout, /Contract version: 1\.0\.0/);
    assert.match(result.stdout, /Production fingerprint: [a-f0-9]{12}/);
    for (let rule = 1; rule <= 10; rule += 1) assert.match(result.stdout, new RegExp(`G${rule}: \\d+ observations`));
    assert.match(result.stdout, /Linked recipe\/card versions: provisional until Task 8 artifacts exist/);
    assert.match(result.stdout, /No declared contract violation was observed over this recorded run domain\./);
    assertBoundedStdout(result.stdout, 16);
    assert.deepEqual(listTree(root), before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('--audit exits 0 and creates exactly one agreeing JSON/Markdown pair', () => {
  const root = makeRepositoryCopy();
  try {
    const logsDir = path.join(root, 'logs');
    const reportsDir = path.join(root, 'reports/generated');
    fs.mkdirSync(logsDir);
    fs.mkdirSync(reportsDir, { recursive: true });
    const result = spawnSync(process.execPath, [path.join(root, 'scripts/gateproof/cli.mjs'), '--audit'], {
      cwd: root,
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, result.stderr);
    const jsonNames = fs.readdirSync(logsDir);
    const markdownNames = fs.readdirSync(reportsDir);
    assert.deepEqual(jsonNames.map((name) => path.extname(name)), ['.json']);
    assert.deepEqual(markdownNames.map((name) => path.extname(name)), ['.md']);
    const jsonPath = path.join(logsDir, jsonNames[0]);
    const markdownPath = path.join(reportsDir, markdownNames[0]);
    const stored = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    const markdown = fs.readFileSync(markdownPath, 'utf8');
    assert.match(markdown, new RegExp(stored.run_id));
    assert.ok(stored.source_sets.production.coverage.members.includes('scripts/gateproof/cli.mjs'));
    for (const mutation of MUTATIONS) assert.match(result.stdout, new RegExp(`${mutation.id}: killed`));
    assert.match(result.stdout, new RegExp(jsonPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(result.stdout, new RegExp(markdownPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assertBoundedStdout(result.stdout, 28);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('malformed contract exits 2 without evidence output', () => {
  const root = makeRepositoryCopy();
  const output = makeOutputDirs();
  try {
    const contractPath = path.join(root, 'recipes/contracts/role-scorer-gates.v1.json');
    const contract = JSON.parse(fs.readFileSync(contractPath, 'utf8'));
    contract.unapproved_key = true;
    fs.writeFileSync(contractPath, `${JSON.stringify(contract)}\n`);

    const result = runGateProof({
      mode: 'audit',
      root,
      logsDir: output.logsDir,
      reportsDir: output.reportsDir,
      now: FIXED_NOW,
    });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stopCondition, 'INVALID_INPUT');
    assert.deepEqual(fs.readdirSync(output.logsDir), []);
    assert.deepEqual(fs.readdirSync(output.reportsDir), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(output.root, { recursive: true, force: true });
  }
});

test('an injected production violation exits 3 and is unavailable from CLI arguments', () => {
  const root = makeRepositoryCopy();
  try {
    const result = runGateProof({ mode: 'check', root, adapter: violatingAdapter, now: FIXED_NOW });
    assert.equal(result.exitCode, 3);
    assert.equal(result.stopCondition, 'CONTRACT_VIOLATION');
    assert.ok(result.evaluation.violations.length > 0);

    const cli = spawnSync(process.execPath, [path.join(root, 'scripts/gateproof/cli.mjs'), '--check', '--adapter=test'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(cli.status, 2);
    assert.match(`${cli.stdout}${cli.stderr}`, /Usage: .*cli\.mjs --(?:check|audit)/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an injected declared mutation survivor exits 4', () => {
  const root = makeRepositoryCopy();
  const output = makeOutputDirs();
  try {
    const mutationSet = MUTATIONS.map((mutation) => (
      mutation.id === 'gate-as-vote' ? { ...mutation, adapter: productionAdapter } : mutation
    ));
    const result = runGateProof({
      mode: 'audit',
      root,
      logsDir: output.logsDir,
      reportsDir: output.reportsDir,
      now: FIXED_NOW,
      mutationSet,
    });

    assert.equal(result.exitCode, 4);
    assert.equal(result.stopCondition, 'MUTATION_SURVIVED');
    assert.equal(result.mutationResults.find((item) => item.mutation_id === 'gate-as-vote').state, 'survived');
    assert.equal(result.envelope.outcome.status, 'failed');
    assert.ok(result.evidencePaths.jsonPath);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(output.root, { recursive: true, force: true });
  }
});

test('a linked recipe version mismatch exits 5 before evaluation', () => {
  const root = makeRepositoryCopy();
  try {
    fs.writeFileSync(path.join(root, 'recipes/gateproof.md'), '---\ncontract_version: 9.0.0\n---\n');
    fs.writeFileSync(path.join(root, 'recipes/gateproof.card.md'), '---\ncontract_version: 1.0.0\n---\n');
    const result = runGateProof({ mode: 'check', root, now: FIXED_NOW });
    assert.equal(result.exitCode, 5);
    assert.equal(result.stopCondition, 'CONTRACT_DRIFT');
    assert.deepEqual(result.drift.mismatches.map((item) => item.path), [
      'linked_artifacts.recipe.contract_version',
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an audit output collision exits 6 and preserves the first pair byte-for-byte', () => {
  const root = makeRepositoryCopy();
  const output = makeOutputDirs();
  try {
    const options = {
      mode: 'audit',
      root,
      logsDir: output.logsDir,
      reportsDir: output.reportsDir,
      now: FIXED_NOW,
    };
    const first = runGateProof(options);
    assert.equal(first.exitCode, 0);
    const json = fs.readFileSync(first.evidencePaths.jsonPath);
    const markdown = fs.readFileSync(first.evidencePaths.markdownPath);

    const collision = runGateProof(options);
    assert.equal(collision.exitCode, 6);
    assert.equal(collision.stopCondition, 'HARNESS_ERROR');
    assert.deepEqual(fs.readFileSync(first.evidencePaths.jsonPath), json);
    assert.deepEqual(fs.readFileSync(first.evidencePaths.markdownPath), markdown);
    assert.equal(fs.readdirSync(output.logsDir).length, 1);
    assert.equal(fs.readdirSync(output.reportsDir).length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(output.root, { recursive: true, force: true });
  }
});

test('unknown CLI arguments print usage and exit 2', () => {
  const root = makeRepositoryCopy();
  try {
    const result = spawnSync(process.execPath, [path.join(root, 'scripts/gateproof/cli.mjs'), '--unknown'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(result.status, 2);
    assert.match(`${result.stdout}${result.stderr}`, /Usage: .*cli\.mjs --(?:check|audit)/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
